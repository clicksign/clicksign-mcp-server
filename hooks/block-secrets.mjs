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
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const EXAMPLE_SUFFIXES = new Set(['example', 'sample', 'template', 'dist', 'defaults']);
const KEY_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx'];
const KEY_NAMES = new Set(['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'credentials', 'credentials.json']);

// The only directories a search never enters. Everything else is looked at, because Grep
// can search it; what git ignores is handled through git itself.
const VCS_DIRECTORIES = new Set(['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']);
const SCAN_MAX_ENTRIES = 20000;

// "[eE][nN][vV]": the Grep tool matches globs case-sensitively, and isSecretPath does not.
const anyCase = (text) => text.replace(/[a-z]/gi, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);

/** The glob to give a search so it leaves the secret files out. */
export const EXCLUDE_GLOB = `!{${['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'credentials', 'credentials.json']
  .map(anyCase)
  .join(',')}}`;

// Names a search that excludes secrets has to exclude, used when a directory is too big to scan.
const PROBE_NAMES = ['.env', '.env.local', '.env.production', 'a.pem', 'a.key', 'a.p12', 'a.pfx', 'id_rsa', 'id_ed25519', 'credentials', 'credentials.json'];

// Programs that print or search the contents of the file they are given.
const READERS = new Set([
  'cat', 'type', 'less', 'more', 'head', 'tail', 'bat', 'nl', 'tac', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'cut', 'sort', 'uniq',
  'strings', 'xxd', 'od', 'base64', 'source', '.', 'get-content', 'gc', 'select-string', 'sls', 'findstr',
]);
// For these the first argument is the pattern, not a file (unless -e or -f gives it).
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'findstr', 'select-string', 'sls']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd']);
const WRAPPERS = new Set(['sudo', 'env', 'command', 'time', 'nice', 'nohup', 'exec', 'builtin', 'xargs']);
// Search options whose value names files to leave out, not files to read.
const EXCLUDING_OPTIONS = new Set(['--exclude', '--exclude-dir', '--glob', '-g', '--iglob']);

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

// Glob syntax of the Grep tool (ripgrep): *, **, ?, [abc], [!abc], case-sensitive.
function globToRegExp(glob) {
  const text = glob.replaceAll('\\', '/').replace(/^\.\//, '');
  let source = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '*') {
      if (text[i + 1] === '*') {
        if (text[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 2;
        } else {
          source += '.*';
          i += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      const end = text.indexOf(']', i + 2);
      if (end === -1) {
        source += '\\[';
      } else {
        const body = text.slice(i + 1, end);
        const negated = body.startsWith('!') || body.startsWith('^');
        source += `[${negated ? '^' : ''}${(negated ? body.slice(1) : body).replace(/[\\\]]/g, '\\$&')}]`;
        i = end;
      }
    } else {
      source += char.replace(/[.+^${}()|\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

// ripgrep rule: a glob without "/" is matched against the file name, one with "/" against the path.
function globMatches(glob, relativePath) {
  const target = glob.includes('/') ? relativePath : relativePath.split('/').pop();
  return globToRegExp(glob).test(target);
}

function parseGlob(glob) {
  const pieces = expandBraces(String(glob ?? '')).flatMap((expanded) => expanded.split(/[,\s]+/)).filter(Boolean);
  return {
    include: pieces.filter((piece) => !piece.startsWith('!')),
    exclude: pieces.filter((piece) => piece.startsWith('!')).map((piece) => piece.slice(1)),
  };
}

// File types of the Grep tool that matter here. A type that is not listed cannot be ruled out.
const TYPE_GLOBS = {
  js: ['*.js', '*.jsx', '*.mjs', '*.cjs'],
  ts: ['*.ts', '*.tsx', '*.mts', '*.cts'],
  py: ['*.py', '*.pyi'],
  json: ['*.json', '*.jsonl', '*.json5'],
  yaml: ['*.yaml', '*.yml'],
  md: ['*.md', '*.markdown'],
  markdown: ['*.md', '*.markdown'],
  go: ['*.go'],
  rust: ['*.rs'],
  java: ['*.java'],
  c: ['*.c', '*.h'],
  cpp: ['*.cpp', '*.cc', '*.cxx', '*.hpp', '*.h'],
  html: ['*.html', '*.htm'],
  css: ['*.css'],
  sh: ['*.sh', '*.bash'],
  ruby: ['*.rb'],
  php: ['*.php'],
  xml: ['*.xml'],
  toml: ['*.toml'],
  txt: ['*.txt'],
};

function typeAllows(type, relativePath) {
  if (!type) return true;
  const globs = TYPE_GLOBS[String(type).toLowerCase()];
  return !globs || globs.some((glob) => globMatches(glob, relativePath));
}

function gitFiles(root, args) {
  const result = spawnSync('git', ['ls-files', ...args, '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return result.status === 0 ? result.stdout.split('\0').filter(Boolean) : undefined;
}

// Secret files under `root`, split into the ones a plain search reaches and the ones git ignores.
function secretCandidates(root) {
  const visible = gitFiles(root, ['-co', '--exclude-standard']);
  if (visible) {
    const ignored = gitFiles(root, ['-oi', '--exclude-standard', '--directory']) ?? [];
    const secrets = (list, check) => list.filter((path) => !path.endsWith('/') && isSecretPath(path) && check(path));
    return { visible: secrets(visible, (path) => existsSync(join(root, path))), ignored: secrets(ignored, () => true), complete: true };
  }

  // Not a git repository: walk it. A failure in one directory does not stop the others.
  const found = [];
  let entries = 0;
  const walk = (dir) => {
    let list;
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of list) {
      if (++entries > SCAN_MAX_ENTRIES) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!VCS_DIRECTORIES.has(entry.name)) walk(path);
      } else if (isSecretPath(entry.name)) {
        found.push(relative(root, path).replaceAll('\\', '/'));
      }
    }
  };
  walk(root);
  return { visible: found, ignored: [], complete: entries <= SCAN_MAX_ENTRIES };
}

// A Grep over a directory reaches every file in it, including a secret file the tool call
// never names. Returns the first one the search would read, or undefined.
function secretReachedBySearch(input, cwd) {
  try {
    const root = resolve(cwd ?? process.cwd(), input.path ?? '.');
    const { visible, ignored, complete } = secretCandidates(root);
    const { include, exclude } = parseGlob(input.glob);
    const excluded = (path) => exclude.some((glob) => globMatches(glob, path));
    const included = (path) => include.some((glob) => globMatches(glob, path));
    // An explicit include glob wins over .gitignore in ripgrep, so it reaches ignored files too.
    const reaches = (path, isIgnored) =>
      !excluded(path) && (include.length === 0 || included(path)) && typeAllows(input.type, path) && (!isIgnored || included(path));

    const hit = [...visible.map((path) => [path, false]), ...ignored.map((path) => [path, true])].find(([path, isIgnored]) => reaches(path, isIgnored));
    if (hit) return hit[0];
    if (!complete && PROBE_NAMES.some((name) => reaches(name, false))) return '(directory too large to scan)';
    return undefined;
  } catch {
    return undefined; // fail open
  }
}

// Splits a shell command line into words and operators, honoring quotes. A backslash is not an
// escape, so Windows paths stay intact. Redirect targets are marked: "out" is written, "in" is read.
function tokenize(command) {
  const tokens = [];
  let word = null;
  let quote = null;
  let redirect = null;
  const flush = () => {
    if (word === null) return;
    tokens.push({ type: 'word', value: word, redirect });
    word = null;
    redirect = null;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (char === ' ' || char === '\t' || char === '\r') {
      flush();
    } else if (char === '\n' || char === ';' || char === '(' || char === ')' || char === '`') {
      flush();
      tokens.push({ type: 'op' });
    } else if (char === '$' && command[i + 1] === '(') {
      flush();
      tokens.push({ type: 'op' });
      i += 1;
    } else if (char === '&' || char === '|') {
      if (char === '&' && command[i + 1] === '>') {
        flush();
        redirect = 'out';
        i += command[i + 2] === '>' ? 2 : 1;
      } else {
        flush();
        tokens.push({ type: 'op' });
        if (command[i + 1] === char) i += 1;
      }
    } else if (char === '>' || char === '<') {
      if (word !== null && /^\d+$/.test(word)) word = null; // "2>" is a redirect, not an argument
      flush();
      redirect = char === '>' ? 'out' : 'in';
      while (command[i + 1] === char) i += 1; // ">>" and "<<"
    } else {
      word = (word ?? '') + char;
    }
  }
  flush();
  return tokens;
}

function commandName(word) {
  return word.replaceAll('\\', '/').split('/').pop().toLowerCase().replace(/\.exe$/, '');
}

// The secret file the simple command `words` (already split from the pipeline) would read.
function secretInSimpleCommand(words, depth) {
  let index = 0;
  while (index < words.length) {
    const word = words[index].value;
    if (/^[A-Za-z_]\w*=/.test(word)) index += 1; // VAR=value before the command
    else if (WRAPPERS.has(commandName(word))) {
      index += 1;
      while (index < words.length && words[index].value.startsWith('-')) index += 1; // the wrapper's own options
    } else break;
  }
  if (index >= words.length) return undefined;
  const name = commandName(words[index].value);
  const args = words.slice(index + 1).map((item) => item.value);

  if (SHELLS.has(name) && depth < 3) {
    const flag = args.findIndex((arg) => /^(-c|-command|\/c)$/i.test(arg));
    if (flag !== -1 && args[flag + 1] !== undefined) {
      return secretInCommand(name === 'cmd' ? args.slice(flag + 1).join(' ') : args[flag + 1], depth + 1);
    }
  }
  if (!READERS.has(name)) return undefined;

  let patternPending = PATTERN_FIRST.has(name) && !args.some((arg) => /^(-e|-f|--regexp|--file)(=|$)/.test(arg));
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (EXCLUDING_OPTIONS.has(arg)) {
      i += 1; // skip the glob it excludes
      continue;
    }
    if (/^--(exclude|exclude-dir|glob|iglob)=/.test(arg) || /^:(!|\^|\(exclude\))/.test(arg)) continue;
    if (arg.startsWith('-')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : '';
      if (value && isSecretPath(value)) return value; // for example --exclude-from=.env, which opens the file
      continue;
    }
    if (patternPending) {
      patternPending = false;
      continue;
    }
    if (isSecretPath(arg)) return arg;
  }
  return undefined;
}

function secretInCommand(command, depth = 0) {
  const tokens = tokenize(command);
  const segments = [[]];
  for (const token of tokens) {
    if (token.type === 'op') segments.push([]);
    else segments.at(-1).push(token);
  }
  for (const words of segments) {
    // Anything redirected from a secret file is read, whatever the command is.
    const input = words.find((item) => item.redirect === 'in' && isSecretPath(item.value));
    if (input) return input.value;
    const found = secretInSimpleCommand(words.filter((item) => item.redirect !== 'out' && item.redirect !== 'in'), depth);
    if (found) return found;
  }
  return undefined;
}

/** The secret path a tool call would read, or undefined when the call is fine. */
export function findSecret(toolName, input = {}, cwd) {
  switch (toolName) {
    case 'Read':
      return isSecretPath(input.file_path ?? '') ? input.file_path : undefined;
    case 'Grep':
      if (isSecretPath(input.path ?? '')) return input.path;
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
