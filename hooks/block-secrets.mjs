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

import { pathToFileURL } from 'node:url';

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

/** The secret path a tool call would read, or undefined when the call is fine. */
export function findSecret(toolName, input = {}) {
  switch (toolName) {
    case 'Read':
      return isSecretPath(input.file_path ?? '') ? input.file_path : undefined;
    case 'Grep':
      if (isSecretPath(input.path ?? '')) return input.path;
      return input.glob && globSelectsSecrets(input.glob) ? input.glob : undefined;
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
    const secret = findSecret(call.tool_name, call.tool_input);
    if (!secret) return;
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason:
            `Blocked by the Clicksign plugin: ${call.tool_name} would read "${secret}", a file that may hold secrets. ` +
            'Read only the variable names from .env.example or the configuration schema, never print a secret value, ' +
            'and never ask the developer to paste a real token into the chat.',
        },
      }),
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
