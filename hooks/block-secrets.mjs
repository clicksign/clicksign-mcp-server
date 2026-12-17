#!/usr/bin/env node
// PreToolUse hook for Claude Code: blocks reading files that hold secrets.
//
// It enforces the secrets rule the skills carry in text (never open a .env or a
// key file) so it does not depend on the model's judgment. It is a guardrail,
// not a sandbox: it catches the direct ways of opening a secret file (Read,
// Grep and common shell readers) and fails open on anything it cannot parse.
//
// Claude Code passes the tool call as JSON on stdin and reads the decision as
// JSON on stdout. Nothing is printed to allow the call.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Directories a search never needs to look into to find a stray secret file, and the
// limits that keep the scan cheap on a large repository.
const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'build', 'target', 'vendor', '.next', '__pycache__']);
const SCAN_MAX_ENTRIES = 5000;
const SCAN_MAX_DEPTH = 8;

/** The glob to give a search so it leaves the secret files out. */
export const EXCLUDE_GLOB = '!{.env,.env.*,*.pem,*.key,*.p12,*.pfx,id_rsa,id_dsa,id_ecdsa,id_ed25519,credentials,credentials.json}';

const EXAMPLE_SUFFIXES = new Set(['example', 'sample', 'template', 'dist', 'defaults']);
const KEY_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx'];
const KEY_NAMES = new Set(['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'credentials', 'credentials.json']);

// Programs that print or search the contents of the file they are given.
const READERS = /(^|[\s;&|(])(cat|type|less|more|head|tail|bat|nl|tac|grep|egrep|fgrep|rg|ag|sed|awk|cut|sort|uniq|strings|xxd|od|base64|source|get-content|gc|select-string|sls|findstr)(?=$|[\s;&|)])/i;

/** True when the path names a file that may hold secrets. */
export function isSecretPath(path) {
  const name = String(path).replaceAll('\\', '/').split('/').pop().toLowerCase();
  if (!name) return false;
  if (name === '.env' || name.startsWith('.env.')) {
    return !EXAMPLE_SUFFIXES.has(name.slice('.env.'.length));
  }
  if (KEY_NAMES.has(name)) return true;
  return KEY_EXTENSIONS.some((extension) => name.endsWith(extension));
}

// "*.{ts,pem}" -> ["*.ts", "*.pem"]
function expandBraces(glob) {
  const match = /^(.*?)\{([^{}]*)\}(.*)$/.exec(glob);
  if (!match) return [glob];
  return match[2].split(',').flatMap((option) => expandBraces(match[1] + option + match[3]));
}

// A glob such as ".env*" or "*.pem" that selects secret files. "!x" excludes, so it is fine.
function globSelectsSecrets(glob) {
  return expandBraces(String(glob))
    .flatMap((expanded) => expanded.split(/[,\s]+/))
    .filter((piece) => piece && !piece.startsWith('!'))
    .some((piece) => {
      const name = piece.replaceAll('\\', '/').split('/').pop().toLowerCase();
      return name.startsWith('.env') || KEY_EXTENSIONS.some((extension) => name.endsWith(extension)) || isSecretPath(name);
    });
}

// Excluding a secret file from a search is what the rule asks for; do not mistake it for reading it.
function withoutExclusions(command) {
  return command
    .replace(/--exclude(-dir|-from)?[=\s]+\S+/gi, ' ')
    .replace(/(--glob|-g)[=\s]+['"]?!\S+/gi, ' ')
    .replace(/['"]?:(!|\^|\(exclude\))\S+/gi, ' ');
}

function secretInCommand(command) {
  const cleaned = withoutExclusions(command);
  if (!READERS.test(cleaned)) return undefined;
  return cleaned
    .split(/[\s'"|;&<>()=,]+/)
    .find((token) => token && isSecretPath(token));
}

function globToRegExp(glob) {
  const source = glob
    .replaceAll('\\', '/')
    .replace(/^\.\//, '')
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replaceAll('\u0000', '(?:.*/)?')
    .replaceAll('\u0001', '.*');
  return new RegExp(`^${source}$`, 'i');
}

// ripgrep rule: a glob without "/" is matched against the file name, one with "/" against the path.
function globMatches(glob, relativePath) {
  const target = glob.includes('/') ? relativePath : relativePath.split('/').pop();
  return globToRegExp(glob).test(target);
}

// True when the search glob lets the file through: it is not excluded and, if there is a
// positive glob, it matches one.
function globIncludes(glob, relativePath) {
  const pieces = expandBraces(String(glob)).flatMap((expanded) => expanded.split(/[,\s]+/)).filter(Boolean);
  const excluded = pieces.filter((piece) => piece.startsWith('!')).map((piece) => piece.slice(1));
  const included = pieces.filter((piece) => !piece.startsWith('!'));
  if (excluded.some((piece) => globMatches(piece, relativePath))) return false;
  return included.length === 0 || included.some((piece) => globMatches(piece, relativePath));
}

// Secret files under `root` that a search of it would reach: not behind a skipped
// directory and not ignored by git (ripgrep, which the Grep tool uses, honors .gitignore).
function secretFilesIn(root) {
  const found = [];
  let entries = 0;
  const walk = (dir, depth) => {
    if (depth > SCAN_MAX_DEPTH || entries > SCAN_MAX_ENTRIES) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (++entries > SCAN_MAX_ENTRIES) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) walk(path, depth + 1);
      } else if (isSecretPath(entry.name)) {
        found.push(path);
      }
    }
  };
  walk(root, 0);
  return found.filter((path) => spawnSync('git', ['check-ignore', '-q', path], { cwd: root }).status !== 0);
}

// A Grep over a directory reaches every file in it, including a secret file the tool call
// never names. Returns the first one the search would read, or undefined.
function secretReachedBySearch(input, cwd) {
  if (input.type) return undefined; // a file type filter never selects these files
  try {
    const root = resolve(cwd ?? process.cwd(), input.path ?? '.');
    return secretFilesIn(root)
      .map((path) => relative(root, path).replaceAll('\\', '/'))
      .find((path) => !input.glob || globIncludes(input.glob, path));
  } catch {
    return undefined; // fail open
  }
}

/** The secret path a tool call would read, or undefined when the call is fine. */
export function findSecret(toolName, input = {}, cwd) {
  switch (toolName) {
    case 'Read':
      return isSecretPath(input.file_path ?? '') ? input.file_path : undefined;
    case 'Grep':
      if (isSecretPath(input.path ?? '')) return input.path;
      if (input.glob && globSelectsSecrets(input.glob)) return input.glob;
      return secretReachedBySearch(input, cwd);
    case 'Bash':
      return typeof input.command === 'string' ? secretInCommand(input.command) : undefined;
    default:
      return undefined;
  }
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => (raw += chunk));
  process.stdin.on('end', () => {
    let call;
    try {
      call = JSON.parse(raw);
    } catch {
      return; // fail open
    }
    const secret = findSecret(call.tool_name, call.tool_input, call.cwd);
    if (!secret) return;
    const retry =
      call.tool_name === 'Grep'
        ? ` To search anyway, repeat it with the glob "${EXCLUDE_GLOB}" so the secret files are left out.`
        : '';
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason:
            `Blocked by the Clicksign plugin: ${call.tool_name} would read "${secret}", a file that may hold secrets. ` +
            'Read only the variable names from .env.example or the configuration schema, never print a secret value, ' +
            'and never ask the developer to paste a real token into the chat.' +
            retry,
        },
      }),
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
