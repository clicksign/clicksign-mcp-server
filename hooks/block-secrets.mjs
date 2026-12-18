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
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXAMPLE_SUFFIXES = new Set(['example', 'sample', 'template', 'dist', 'defaults']);
const KEY_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx'];
const KEY_NAMES = new Set(['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'credentials', 'credentials.json']);

// The only directories a search never enters. Everything else is looked at, because Grep
// can search it; what git ignores is handled through git itself.
const VCS_DIRECTORIES = new Set(['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']);
// The variable only exists so the tests can reach the limit without creating 20000 files.
const SCAN_MAX_ENTRIES = Number(process.env.CLICKSIGN_HOOK_SCAN_LIMIT) || 20000;
const GIT_TIMEOUT_MS = 10000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

// "[eE][nN][vV]": the Grep tool matches globs case-sensitively, and isSecretPath does not.
const anyCase = (text) => text.replace(/[a-z]/gi, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);

/** The glob to give a search so it leaves the secret files out. */
export const EXCLUDE_GLOB = `!{${['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'credentials', 'credentials.json']
  .map(anyCase)
  .join(',')}}`;

// When a directory is too big to scan, the search is allowed only if its glob provably leaves out
// every one of these, at the top level and in a subdirectory, in either case.
const PROBE_NAMES = [
  '.env', '.env.local', '.env.production', '.ENV', '.Env.Local', 'a.pem', 'a.PEM', 'a.key', 'a.KEY', 'a.p12', 'a.pfx',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'credentials', 'credentials.json', 'Credentials.JSON',
];
const PROBE_PATHS = [...PROBE_NAMES, ...PROBE_NAMES.map((name) => `sub/dir/${name}`)];

// Programs that print or search the contents of the file they are given.
const READERS = new Set([
  'cat', 'type', 'less', 'more', 'head', 'tail', 'bat', 'nl', 'tac', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'cut', 'sort', 'uniq',
  'strings', 'xxd', 'od', 'base64', 'source', '.', 'get-content', 'gc', 'select-string', 'sls', 'findstr',
]);
// For these the first argument is the pattern, not a file (unless an option gives it).
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'findstr', 'select-string', 'sls']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd']);
const WRAPPERS = new Set(['sudo', 'env', 'command', 'time', 'nice', 'nohup', 'exec', 'builtin', 'xargs']);

// What each reader's options mean. `value`: options that take a value, so the next word is not a
// file. `pattern`: the ones that give the pattern, so no positional pattern follows. `opens`: the
// ones whose value is a file the program reads. An option that is not listed takes no value:
// `sort -g .env` reads .env.
const options = (value = '', pattern = '', opens = '', extra = {}) => {
  const set = (text) => new Set(text.split(' ').filter(Boolean));
  return { value: set(value), pattern: set(pattern), opens: set(opens), ...extra };
};
const NO_OPTIONS = options();
const GREP = options(
  '-e -f -m -A -B -C -d -D --regexp --file --max-count --after-context --before-context --context --directories --devices --include --exclude --exclude-dir --exclude-from --label --binary-files --group-separator',
  '-e -f --regexp --file',
  '-f --file --exclude-from',
);
const READER_OPTIONS = {
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  rg: options(
    '-e -f -g -m -A -B -C -t -T -j -M -r -E -d --regexp --file --glob --iglob --max-count --after-context --before-context --context --type --type-not --threads --replace --encoding --max-depth --max-filesize --sort --sortr --path-separator --ignore-file --pre --pre-glob --type-add --colors --context-separator --engine',
    '-e -f --regexp --file',
    '-f --file --ignore-file',
  ),
  ag: options('-A -B -C -G -g -m -p -W --ignore --ignore-dir --file-search-regex --depth --context --after --before --pager --path-to-ignore --max-count --workers', '', '-p --path-to-ignore'),
  sed: options('-e -f -l --expression --file --line-length', '-e -f --expression --file', '-f --file'),
  awk: options('-f -F -v --file --field-separator --assign', '-f --file', '-f --file'),
  sort: options('-k -t -o -S -T --key --field-separator --output --buffer-size --temporary-directory --files0-from', '', '--files0-from'),
  head: options('-n -c --lines --bytes'),
  tail: options('-n -c -s --lines --bytes --sleep-interval'),
  cut: options('-d -f -c -b --delimiter --fields --characters --bytes'),
  uniq: options('-f -s -w --skip-fields --skip-chars --check-chars'),
  nl: options('-b -d -f -h -i -l -n -s -v -w'),
  od: options('-A -j -N -t -S'),
  xxd: options('-l -s -c -g -o'),
  strings: options('-n -t -e'),
  base64: options('-w --wrap'),
  less: options('-b -h -j -p -P -t -T -x -y -z'),
  more: options('-n'),
  bat: options('-l -r -H -m --language --line-range --highlight-line --map-syntax --theme --style --color'),
  findstr: options('/c /g /f /d /a', '/c /g', '/g /f', { ci: true, slash: true }),
  'select-string': options('-pattern -path -literalpath -include -exclude -encoding -context', '-pattern', '-path -literalpath', { ci: true }),
  sls: options('-pattern -path -literalpath -include -exclude -encoding -context', '-pattern', '-path -literalpath', { ci: true }),
  'get-content': options('-path -literalpath -totalcount -head -tail -first -last -readcount -delimiter -encoding -filter -include -exclude -stream', '', '-path -literalpath', { ci: true }),
  gc: options('-path -literalpath -totalcount -head -tail -first -last -readcount -delimiter -encoding -filter -include -exclude -stream', '', '-path -literalpath', { ci: true }),
};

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

// A shell word counts as secret by its value (backslashes read as escapes, as a POSIX shell does)
// or by its raw text (backslashes kept, as in a Windows path).
const isSecretWord = (value, raw) => isSecretPath(value) || (raw !== undefined && isSecretPath(raw));
// ...and, for an operand a command opens, also by the file a link points to.
const isSecretOperand = (value, raw, cwd) => isSecretWord(value, raw) || Boolean(secretFile(value, cwd));

// The secret file named by a path, or one it is a link to. Undefined when it is neither.
function secretFile(path, cwd) {
  if (typeof path !== 'string' || !path) return undefined;
  if (isSecretPath(path)) return path;
  try {
    if (isSecretPath(realpathSync(resolve(cwd ?? process.cwd(), path)))) return path;
  } catch {
    // The path does not exist or cannot be resolved: the name check above is all there is.
  }
  return undefined;
}

// "*.{ts,pem}" -> ["*.ts", "*.pem"]
const GLOB_TOO_COMPLEX = 'glob too complex to analyze';
function expandBraces(glob, budget = { count: 0 }) {
  const match = /^(.*?)\{([^{}]*)\}(.*)$/.exec(glob);
  if (!match) {
    if (++budget.count > 1000) throw new Error(GLOB_TOO_COMPLEX);
    return [glob];
  }
  return match[2].split(',').flatMap((option) => expandBraces(match[1] + option + match[3], budget));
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

// The files git lists, `undefined` when git cannot be used here (not a repository, not installed),
// and `null` when it ran out of time or output: the listing is then incomplete.
function gitFiles(root, args) {
  const result = spawnSync('git', ['ls-files', ...args, '-z'], { cwd: root, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
  if (result.error) return result.error.code === 'ENOENT' ? undefined : null;
  return result.status === 0 ? result.stdout.split('\0').filter(Boolean) : undefined;
}

// Adds the secret files under `start` to `found`, within the shared entry budget.
function walkForSecrets(root, start, budget, found) {
  let list;
  try {
    list = readdirSync(start, { withFileTypes: true });
  } catch {
    return; // a failure in one directory does not stop the others
  }
  for (const entry of list) {
    if (++budget.entries > SCAN_MAX_ENTRIES) {
      budget.exceeded = true;
      return;
    }
    const path = join(start, entry.name);
    if (entry.isDirectory()) {
      if (!VCS_DIRECTORIES.has(entry.name)) walkForSecrets(root, path, budget, found);
    } else if (isSecretPath(entry.name)) {
      found.push(relative(root, path).replaceAll('\\', '/'));
    }
    if (budget.exceeded) return;
  }
}

// Secret files under `root`, split into the ones a plain search reaches and the ones git ignores.
// The ignored ones only matter when the search has an include glob, which is what reaches them.
function secretCandidates(root, includeGiven) {
  const budget = { entries: 0, exceeded: false };
  const visible = gitFiles(root, ['-co', '--exclude-standard']);
  if (visible === null) return { visible: [], ignored: [], complete: false };

  if (visible) {
    const ignored = [];
    let complete = true;
    if (includeGiven) {
      const listing = gitFiles(root, ['-oi', '--exclude-standard', '--directory']);
      if (listing === null) complete = false;
      for (const entry of listing ?? []) {
        // --directory lists an ignored directory without its files: look inside it.
        if (entry.endsWith('/')) walkForSecrets(root, join(root, entry), budget, ignored);
        else if (isSecretPath(entry)) ignored.push(entry);
      }
      if (budget.exceeded) complete = false;
    }
    const secrets = visible.filter((path) => !path.endsWith('/') && isSecretPath(path) && existsSync(join(root, path)));
    return { visible: secrets, ignored, complete };
  }

  // Not a git repository: walk it.
  const found = [];
  walkForSecrets(root, root, budget, found);
  return { visible: found, ignored: [], complete: !budget.exceeded };
}

// A Grep over a directory reaches every file in it, including a secret file the tool call
// never names. Returns the first one the search would read, or undefined.
function secretReachedBySearch(input, cwd) {
  try {
    const root = resolve(cwd ?? process.cwd(), typeof input.path === 'string' ? input.path : '.');
    if (!statSync(root).isDirectory()) return undefined; // one file: its name was already checked
    const { include, exclude } = parseGlob(input.glob);
    const excluded = (path) => exclude.some((glob) => globMatches(glob, path));
    const included = (path) => include.some((glob) => globMatches(glob, path));
    // An explicit include glob wins over .gitignore in ripgrep, so it reaches ignored files too.
    const reaches = (path, isIgnored) =>
      !excluded(path) && (include.length === 0 || included(path)) && typeAllows(input.type, path) && (!isIgnored || included(path));

    const { visible, ignored, complete } = secretCandidates(root, include.length > 0);
    const hit = [...visible.map((path) => [path, false]), ...ignored.map((path) => [path, true])].find(([path, isIgnored]) => reaches(path, isIgnored));
    if (hit) return hit[0];
    // The list is incomplete: allow the search only when its glob provably leaves every secret file out.
    if (!complete && PROBE_PATHS.some((path) => reaches(path, false))) return '(directory too large to scan)';
    return undefined;
  } catch (error) {
    // A glob with too many brace groups is not analyzed, and not let through either.
    if (error instanceof Error && error.message === GLOB_TOO_COMPLEX) return `(${GLOB_TOO_COMPLEX})`;
    return undefined; // fail open
  }
}

// Splits a shell command line into words and operators, honoring quotes and backslash escapes.
// Each word keeps its raw text too (backslashes intact), so Windows paths can still be recognized.
// Redirect targets are marked: "out" is written, "in" is read, "text" is data fed to the command
// (here-string text, here-document delimiter). Here-document bodies are not commands; they are
// returned in `tokens.bodies`, to be looked at only when a shell reads them.
function tokenize(command) {
  const tokens = [];
  tokens.bodies = [];
  const pending = []; // here-document delimiters waiting for the end of the line
  let word = null;
  let raw = '';
  let quote = null;
  let redirect = null;
  let heredoc = null;
  const flush = () => {
    if (word === null) return;
    if (heredoc) {
      // The body is a script only when the command it feeds is a shell that is not given one with -c.
      let from = tokens.length;
      while (from > 0 && tokens[from - 1].type !== 'op') from -= 1;
      const line = tokens.slice(from);
      const shell = line.some((item) => SHELLS.has(nameOf(item))) && !line.some((item) => /^-c$/i.test(item.value));
      pending.push({ delimiter: word, dash: heredoc.dash, shell });
      heredoc = null;
    }
    tokens.push({ type: 'word', value: word, raw, redirect });
    word = null;
    raw = '';
    redirect = null;
  };
  const add = (value, rawValue = value) => {
    word = (word ?? '') + value;
    raw += rawValue;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    const next = command[i + 1];
    if (quote === "'") {
      if (char === "'") quote = null;
      else add(char);
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === '\\' && next !== undefined && '\\$"`\n'.includes(next)) {
        i += 1;
        if (next !== '\n') add(next, `\\${next}`);
      } else add(char);
      continue;
    }
    if (char === '\\' && next !== undefined) {
      i += 1;
      if (next === '\r' && command[i + 1] === '\n') i += 1;
      else if (next !== '\n') add(next, `\\${next}`); // a backslash-newline joins lines
      continue;
    }
    if (char === '#' && word === null) {
      // A comment runs to the end of the line; a "#" inside a word is just a character.
      while (i + 1 < command.length && command[i + 1] !== '\n') i += 1;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (char === ' ' || char === '\t' || char === '\r') {
      flush();
    } else if (char === '\n') {
      flush();
      tokens.push({ type: 'op' });
      for (const { delimiter, dash, shell } of pending) {
        // The body runs to the line that holds only the delimiter.
        const lines = [];
        let start = i + 1;
        while (start <= command.length) {
          let end = command.indexOf('\n', start);
          if (end === -1) end = command.length;
          let line = command.slice(start, end).replace(/\r$/, '');
          if (dash) line = line.replace(/^\t+/, '');
          start = end + 1;
          if (line === delimiter || end >= command.length) break;
          lines.push(line);
        }
        if (shell) tokens.bodies.push(lines.join('\n'));
        i = start - 1;
      }
      pending.length = 0;
    } else if (char === ';' || char === '(' || char === ')' || char === '`') {
      flush();
      tokens.push({ type: 'op' });
    } else if (char === '$' && next === '(') {
      flush();
      tokens.push({ type: 'op' });
      i += 1;
    } else if (char === '&' || char === '|') {
      if (char === '&' && next === '>') {
        flush();
        redirect = 'out';
        i += command[i + 2] === '>' ? 2 : 1;
      } else {
        flush();
        tokens.push({ type: 'op' });
        if (next === char) i += 1;
      }
    } else if (char === '>' || char === '<') {
      if (word !== null && /^\d+$/.test(word)) word = null; // "2>" is a redirect, not an argument
      flush();
      if (char === '<' && next === '>') {
        redirect = 'in'; // "<>" opens the file for reading and writing
        i += 1;
        continue;
      }
      let count = 1;
      while (command[i + 1] === char) {
        i += 1;
        count += 1;
      }
      if (char === '>') redirect = 'out';
      else if (count === 1) redirect = 'in';
      else {
        redirect = 'text'; // "<<<" here-string, "<<" here-document
        if (count === 2) {
          const dash = command[i + 1] === '-';
          if (dash) i += 1;
          heredoc = { dash };
        }
      }
    } else {
      add(char);
    }
  }
  flush();
  return tokens;
}

function commandName(word) {
  return word.replaceAll('\\', '/').split('/').pop().toLowerCase().replace(/\.exe$/, '');
}

// The program a word names: by value, or by raw text for a Windows path such as C:\tools\cat.exe.
function nameOf(item) {
  const byValue = commandName(item.value);
  if (READERS.has(byValue) || SHELLS.has(byValue) || WRAPPERS.has(byValue)) return byValue;
  return commandName(item.raw);
}

// One argument of a reader, as options. `-ie` is two short options, `--glob=x` one with a value.
// Returns undefined when the argument is not an option.
function splitOption(spec, arg) {
  if (spec.ci && (arg.startsWith('-') || (spec.slash && arg.startsWith('/')))) {
    const colon = arg.indexOf(':');
    const name = (colon === -1 ? arg : arg.slice(0, colon)).toLowerCase();
    return [{ name, value: colon === -1 ? undefined : arg.slice(colon + 1) }];
  }
  if (arg.startsWith('--')) {
    const equals = arg.indexOf('=');
    return [{ name: equals === -1 ? arg : arg.slice(0, equals), value: equals === -1 ? undefined : arg.slice(equals + 1) }];
  }
  if (arg.startsWith('-') && arg.length > 1) {
    const found = [];
    for (let k = 1; k < arg.length; k++) {
      const name = `-${arg[k]}`;
      if (spec.value.has(name)) {
        found.push({ name, value: arg.slice(k + 1) || undefined });
        break;
      }
      found.push({ name });
    }
    return found;
  }
  return undefined;
}

// The secret file the simple command `words` (already split from the pipeline) would read.
function secretInSimpleCommand(words, depth, cwd) {
  let index = 0;
  while (index < words.length) {
    const word = words[index].value;
    if (/^[A-Za-z_]\w*=/.test(word)) index += 1; // VAR=value before the command
    else if (WRAPPERS.has(nameOf(words[index]))) {
      index += 1;
      while (index < words.length && words[index].value.startsWith('-')) index += 1; // the wrapper's own options
    } else break;
  }
  if (index >= words.length) return undefined;
  let name = nameOf(words[index]);
  let rest = words.slice(index + 1);
  // "git grep" is grep over the repository; its pathspecs may exclude files (":!.env").
  let gitGrep = false;
  if (name === 'git') {
    let k = 0;
    while (k < rest.length && rest[k].value.startsWith('-')) k += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(rest[k].value) ? 2 : 1; // git's own options
    gitGrep = rest[k]?.value === 'grep';
    if (gitGrep) {
      name = 'grep';
      rest = rest.slice(k + 1);
    }
  }
  const args = rest.map((item) => item.value);
  const raws = rest.map((item) => item.raw);

  if (SHELLS.has(name) && depth < 3) {
    const flag = args.findIndex((arg) => /^(-c|-command|\/c)$/i.test(arg));
    if (flag !== -1 && args[flag + 1] !== undefined) {
      return secretInCommand(name === 'cmd' ? args.slice(flag + 1).join(' ') : args[flag + 1], depth + 1, cwd);
    }
  }
  if (!READERS.has(name)) return undefined;

  const spec = READER_OPTIONS[name] ?? NO_OPTIONS;
  let patternPending = PATTERN_FIRST.has(name);
  let optionsEnded = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!optionsEnded && arg === '--') {
      optionsEnded = true;
      continue;
    }
    if (gitGrep && /^:(!|\^|\(exclude\))/.test(arg)) continue; // a pathspec that leaves files out
    const parsed = optionsEnded ? undefined : splitOption(spec, arg);
    if (!parsed) {
      if (patternPending) patternPending = false;
      else if (isSecretOperand(arg, raws[i], cwd)) return arg;
      continue;
    }
    for (const option of parsed) {
      let { value } = option;
      let rawValue = value;
      const takesValue = spec.value.has(option.name);
      if (takesValue && value === undefined) {
        i += 1;
        value = args[i];
        rawValue = raws[i];
      }
      if (spec.pattern.has(option.name)) patternPending = false;
      if (value === undefined) continue;
      // The value of an option that opens a file is read. So is "--something=.env", which no table lists.
      if ((spec.opens.has(option.name) || !takesValue) && isSecretOperand(value, rawValue, cwd)) return value;
    }
  }
  return undefined;
}

function secretInCommand(command, depth = 0, cwd) {
  const tokens = tokenize(command);
  const segments = [[]];
  for (const token of tokens) {
    if (token.type === 'op') segments.push([]);
    else segments.at(-1).push(token);
  }
  for (const words of segments) {
    // Anything redirected from a secret file is read, whatever the command is.
    const input = words.find((item) => item.redirect === 'in' && isSecretOperand(item.value, item.raw, cwd));
    if (input) return input.value;
    const found = secretInSimpleCommand(words.filter((item) => item.redirect === null), depth, cwd);
    if (found) return found;
  }
  // A shell fed a here-document runs its body (the tokenizer keeps only those bodies).
  if (depth < 3) {
    for (const body of tokens.bodies) {
      const found = secretInCommand(body, depth + 1, cwd);
      if (found) return found;
    }
  }
  return undefined;
}

/** The secret path a tool call would read, or undefined when the call is fine. */
export function findSecret(toolName, input, cwd) {
  const args = input !== null && typeof input === 'object' ? input : {};
  switch (toolName) {
    case 'Read':
      return secretFile(args.file_path, cwd);
    case 'Grep':
      return secretFile(args.path, cwd) ?? secretReachedBySearch(args, cwd);
    case 'Bash':
      return typeof args.command === 'string' ? secretInCommand(args.command, 0, cwd) : undefined;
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
    if (call === null || typeof call !== 'object') return; // valid JSON, but not a tool call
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

// Node resolves links in import.meta.url but not in argv[1], so compare the real paths too.
function isEntryPoint() {
  if (!process.argv[1]) return false;
  if (import.meta.url === pathToFileURL(process.argv[1]).href) return true;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
