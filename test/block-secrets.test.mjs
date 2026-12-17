import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXCLUDE_GLOB, findSecret, isSecretPath } from '../hooks/block-secrets.mjs';

const HOOK = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'hooks', 'block-secrets.mjs');

function run(stdin, env = {}) {
  const result = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env: { ...process.env, ...env } });
  return { status: result.status, stdout: result.stdout };
}

const call = (tool_name, tool_input) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input });
const hasGit = spawnSync('git', ['--version']).status === 0;

describe('block-secrets hook', () => {
  it('recognizes secret files and lets example files through', () => {
    for (const path of ['.env', '.env.local', '.env.production', '.ENV', 'app/.env', 'C:\\app\\.env', 'cert.pem', 'private.key', 'id_rsa', 'credentials.json']) {
      assert.equal(isSecretPath(path), true, path);
    }
    for (const path of ['.env.example', '.env.sample', 'config/.env.template', 'src/env.ts', 'id_rsa.pub', 'README.md', '']) {
      assert.equal(isSecretPath(path), false, path);
    }
  });

  it('denies Read of a secret file', () => {
    const { status, stdout } = run(call('Read', { file_path: '/repo/.env' }));
    assert.equal(status, 0);
    const decision = JSON.parse(stdout).hookSpecificOutput;
    assert.equal(decision.hookEventName, 'PreToolUse');
    assert.equal(decision.permissionDecision, 'deny');
    assert.match(decision.permissionDecisionReason, /\.env\.example/);
  });

  it('allows Read of .env.example and of ordinary files', () => {
    assert.equal(run(call('Read', { file_path: '/repo/.env.example' })).stdout, '');
    assert.equal(run(call('Read', { file_path: '/repo/src/client.ts' })).stdout, '');
  });

  it('denies a Grep aimed at a secret file', () => {
    assert.ok(findSecret('Grep', { pattern: 'token', path: '/repo/.env.local' }));
  });

  it('ignores other tools and fails open on input it cannot parse', () => {
    assert.equal(run(call('Write', { file_path: '/repo/.env' })).stdout, '');
    assert.equal(run('not json').stdout, '');
    assert.equal(run('').stdout, '');
    assert.equal(run('not json').status, 0);
  });

  it('allows silently a JSON value that is not a tool call', () => {
    for (const stdin of ['null', '42', '"text"', '[]', '{}', '{"tool_name":"Read","tool_input":null}', '{"tool_name":"Bash","tool_input":"cat .env"}']) {
      const { status, stdout } = run(stdin);
      assert.equal(status, 0, stdin);
      assert.equal(stdout, '', stdin);
    }
  });

  it('denies a Read through a link to a secret file', (context) => {
    const dir = mkdtempSync(join(tmpdir(), 'clicksign-hook-'));
    after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, '.env'), 'TESTE=valor-ficticio\n');
    try {
      symlinkSync(join(dir, '.env'), join(dir, 'config.txt'));
    } catch {
      context.skip('this system does not allow creating links');
      return;
    }
    assert.equal(findSecret('Read', { file_path: 'config.txt' }, dir), 'config.txt');
    assert.equal(findSecret('Read', { file_path: join(dir, 'config.txt') }), join(dir, 'config.txt'));
    assert.equal(findSecret('Grep', { pattern: 'x', path: 'config.txt' }, dir), 'config.txt');
    writeFileSync(join(dir, 'notes.txt'), 'ok\n');
    assert.equal(findSecret('Read', { file_path: 'notes.txt' }, dir), undefined);
    assert.equal(findSecret('Read', { file_path: 'does-not-exist.txt' }, dir), undefined);
  });
});

describe('block-secrets hook, shell commands', () => {
  const secret = (command) => findSecret('Bash', { command });

  it('denies readers on a secret file', () => {
    for (const command of [
      'cat .env',
      'head -n 5 config/.env.production',
      'grep TOKEN .env.local',
      'Get-Content .env',
      'cat < .env',
      'source .env && echo ok',
      '. .env',
      'tail -f server.key',
      'type C:\\app\\.env',
      '/bin/cat .env',
      'C:\\tools\\cat.exe .env',
      'sudo cat .env',
      'FOO=1 cat .env',
      'bash -c "cat .env"',
      'cmd /c type .env',
      'echo start; cat .env',
      'ls | grep x && cat .env',
      'grep -r token . --exclude-from=.env',
      'grep -r token . --exclude-from .env',
      'while read line; do echo $line; done < .env',
    ]) {
      assert.ok(secret(command), command);
    }
  });

  it('reads the pattern and file options of each reader, not only the separate form', () => {
    for (const command of [
      'grep -eTOKEN .env',
      'grep -ie TOKEN .env',
      'grep --regexp=TOKEN .env',
      'grep --regexp TOKEN .env',
      'rg -eTOKEN .env',
      'grep -fpatterns.txt .env',
      'grep -f .env src',
      'grep --file=.env src',
      'sed -n -e p .env',
      'sed -f .env x.txt',
      'awk -f .env',
      'Select-String -Path .env -Pattern TOKEN',
      'Select-String TOKEN -Path .env',
      'Get-Content -Path .env',
      'Get-Content -LiteralPath .env',
      'findstr /s TOKEN .env',
      'findstr /C:TOKEN .env',
      'findstr TOKEN /F:.env',
    ]) {
      assert.ok(secret(command), command);
    }
    for (const command of [
      'grep -eTOKEN src',
      'grep --regexp=.env src',
      'grep --regexp .env src',
      'rg -e .env src',
      'sed -n -e .env x.txt',
      'Select-String -Pattern .env -Path src.txt',
      'Get-Content -Path src.txt -Tail 5',
      'findstr /C:.env src.txt',
    ]) {
      assert.equal(secret(command), undefined, command);
    }
  });

  it('applies the exclusion options only to the readers that have them', () => {
    for (const command of ['sort -g .env', 'cat -g .env', 'head -g .env', 'uniq -g .env', 'sort -r -g .env']) {
      assert.ok(secret(command), command);
    }
    for (const command of ['sort -g notes.txt', 'sort -k 2 -t , data.csv', 'head -n 5 notes.txt', "rg token -g '!.env' src", 'grep -r token src --exclude-dir=.env']) {
      assert.equal(secret(command), undefined, command);
    }
  });

  it('reads backslash escapes the way a shell does, and keeps Windows paths', () => {
    for (const command of ['cat .e\\nv', 'cat .en\\v', 'cat "C:\\app\\.env"', 'cat C:\\app\\.env', 'cat .\\.env', "cat '.e'nv", 'cat .env\\\n', 'ca\\t .env', 'C:\\tools\\cat.exe C:\\app\\.env']) {
      assert.ok(secret(command), command);
    }
    for (const command of ['cat .env\\.example', 'echo .e\\nv', 'cat src\\client.ts']) {
      assert.equal(secret(command), undefined, command);
    }
  });

  it('reads git grep, "--", comments and "<>" as the shell does', () => {
    for (const command of ['git grep token .env', 'git grep -e token -- .env', 'git -C app grep token .env', 'cat -- .env', 'cat <> .env', 'grep --color TOKEN .env', 'od -w .env', 'echo ok\ncat .env # nota']) {
      assert.ok(secret(command), command);
    }
    for (const command of ["git grep token -- ':!.env'", 'echo ok # ; cat .env', 'echo a#b; ls', 'git log -- .env.example', 'bash --version\ncat <<EOF\nuse .env\nEOF']) {
      assert.equal(secret(command), undefined, command);
    }
  });

  it('follows a link to a secret file in a shell command', (context) => {
    const dir = mkdtempSync(join(tmpdir(), 'clicksign-hook-'));
    after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, '.env'), 'TESTE=valor-ficticio\n');
    try {
      symlinkSync(join(dir, '.env'), join(dir, 'config.txt'));
    } catch {
      context.skip('this system does not allow creating links');
      return;
    }
    assert.equal(findSecret('Bash', { command: 'cat config.txt' }, dir), 'config.txt');
    assert.equal(findSecret('Bash', { command: 'cat < config.txt' }, dir), 'config.txt');
    assert.equal(findSecret('Bash', { command: 'cat notes.txt' }, dir), undefined);
  });

  it('tells a here-document and a here-string from a file read', () => {
    for (const command of [
      'cat <<EOF\nhello\nEOF\ncat .env',
      'bash <<EOF\ncat .env\nEOF',
      'sh <<-EOF\n\tcat .env\n\tEOF',
      'cat <<EOF | grep x\nok\nEOF\ncat < .env',
    ]) {
      assert.ok(secret(command), command);
    }
    for (const command of [
      'cat <<EOF\nthe file is .env\ncat .env\nEOF',
      "cat <<'EOF' > notes.md\ncat .env\nEOF",
      'cat <<-EOF > notes.md\n\tcat .env\n\tEOF',
      'cat <<< ".env"',
      'grep x <<< .env',
      'git commit -F - <<EOF\nmensagem sobre .env\nEOF',
      'cat <<EOF\nsem fim\ncat .env',
    ]) {
      assert.equal(secret(command), undefined, command);
    }
  });

  it('allows commands that do not read a secret', () => {
    for (const command of [
      'ls -la',
      'cat .env.example',
      'echo ".env" >> .gitignore',
      'git check-ignore .env',
      'npm test',
      'cp .env.example .env',
      'cat .env.example > .env',
      'cat .env.example >> .env.local',
      'git commit -m "cat .env"',
      'echo "grep .env"',
      'grep -r ".env" src',
      'rg token src',
      'grep -r token . --exclude=.env',
      'grep -r token . --exclude .env.local',
      'grep -r token . --exclude-dir=.secrets',
      "rg token --glob '!.env*'",
      "git grep token -- ':!.env'",
    ]) {
      assert.equal(secret(command), undefined, command);
    }
  });
});

describe('block-secrets hook, entry point', () => {
  it('runs when the plugin directory is reached through a link', (context) => {
    const dir = mkdtempSync(join(tmpdir(), 'clicksign-hook-'));
    after(() => rmSync(dir, { recursive: true, force: true }));
    const link = join(dir, 'linked-hooks');
    try {
      symlinkSync(dirname(HOOK), link, 'junction');
    } catch {
      context.skip('this system does not allow creating links');
      return;
    }
    const result = spawnSync(process.execPath, [join(link, 'block-secrets.mjs')], { input: call('Read', { file_path: '/repo/.env' }), encoding: 'utf8' });
    assert.match(result.stdout, /"permissionDecision":"deny"/);
  });
});

describe('block-secrets hook, search over a directory', () => {
  const dirs = [];
  after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  // A project with a secret file next to the code.
  function project(extra = () => {}) {
    const dir = mkdtempSync(join(tmpdir(), 'clicksign-hook-'));
    dirs.push(dir);
    writeFileSync(join(dir, '.env'), 'TESTE=valor-ficticio\n');
    writeFileSync(join(dir, '.env.example'), 'TESTE=\n');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'client.ts'), 'const a = 1;\n');
    extra(dir);
    return dir;
  }

  // The repository gets its own empty global ignore file, so the tests do not depend on the
  // core.excludesFile of whoever runs them (one that lists .env would hide the secret file).
  const gitProject = (extra = () => {}) =>
    project((dir) => {
      extra(dir);
      spawnSync('git', ['init', '-q'], { cwd: dir });
      const excludes = join(dir, '.git', 'empty-excludes');
      writeFileSync(excludes, '');
      spawnSync('git', ['config', 'core.excludesFile', excludes], { cwd: dir });
      const configured = spawnSync('git', ['config', '--get', 'core.excludesFile'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
      assert.equal(configured, excludes, 'the test repository must use its own excludes file');
    });

  const search = (dir, input = {}) => findSecret('Grep', { pattern: 'TESTE', ...input }, dir);

  it('denies a search over a directory that holds an unignored secret file', () => {
    const dir = project();
    assert.equal(search(dir), '.env');
    assert.equal(search(dir, { path: dir }), '.env');
    assert.equal(search(dir, { glob: '*' }), '.env');
    assert.equal(search(dir, { glob: '.env*' }), '.env');
    assert.equal(search(dir, { glob: '*.{ts,env}' }), '.env');
    assert.equal(search(dir, { output_mode: 'content' }), '.env');
  });

  it('finds a secret file in a subdirectory', () => {
    const dir = project((root) => {
      mkdirSync(join(root, 'config'));
      writeFileSync(join(root, 'config', 'credentials.json'), '{}');
      rmSync(join(root, '.env'));
    });
    assert.equal(search(dir), 'config/credentials.json');
  });

  it('allows the search once it excludes the secret files', () => {
    const dir = project();
    assert.equal(search(dir, { glob: EXCLUDE_GLOB }), undefined);
    assert.equal(search(dir, { glob: '!.env' }), undefined);
  });

  it('matches globs the way Grep does: case-sensitive, with character classes', () => {
    const dir = project();
    assert.equal(search(dir, { glob: '!.ENV' }), '.env');
    assert.equal(search(dir, { glob: '![.]env' }), undefined);
    const upper = project((root) => {
      rmSync(join(root, '.env'));
      writeFileSync(join(root, '.ENV'), 'TESTE=valor-ficticio\n');
    });
    assert.equal(search(upper), '.ENV');
    assert.equal(search(upper, { glob: EXCLUDE_GLOB }), undefined, 'the suggested glob covers .ENV too');
  });

  it('allows a search whose glob cannot reach the secret file', () => {
    const dir = project();
    assert.equal(search(dir, { glob: '*.ts' }), undefined);
    assert.equal(search(dir, { glob: 'src/**' }), undefined);
    assert.equal(search(dir, { glob: '.env.example' }), undefined);
    assert.equal(search(dir, { path: join(dir, 'src') }), undefined);
  });

  it('applies the file type filter to the secret files, which a type can still select', () => {
    const dir = project((root) => writeFileSync(join(root, 'credentials.json'), '{}'));
    assert.equal(search(dir, { type: 'ts' }), undefined);
    assert.equal(search(dir, { type: 'json' }), 'credentials.json');
    assert.equal(search(dir, { type: 'somethingnew' }), '.env', 'an unknown type cannot be ruled out');
  });

  it('allows a search aimed at one ordinary file, and denies a glob with too many groups', () => {
    const dir = project();
    assert.equal(search(dir, { path: join(dir, 'src', 'client.ts') }), undefined);
    assert.equal(search(dir, { path: join(dir, '.env.example') }), undefined);
    assert.match(search(dir, { glob: '{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}' }), /too complex/);
  });

  it('allows the search when the directory has no secret file, only the example', () => {
    const dir = project((root) => rmSync(join(root, '.env')));
    assert.equal(search(dir), undefined);
  });

  it('walks node_modules in a directory that is not a git repository', () => {
    const dir = project((root) => {
      rmSync(join(root, '.env'));
      mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
      writeFileSync(join(root, 'node_modules', 'pkg', '.env'), 'X=1\n');
    });
    assert.equal(search(dir), 'node_modules/pkg/.env');
  });

  describe('in a git repository', { skip: !hasGit && 'git is not available' }, () => {
    it('allows the search when git ignores the secret file', () => {
      const dir = gitProject((root) => writeFileSync(join(root, '.gitignore'), '.env\n'));
      assert.equal(search(dir), undefined);
    });

    it('lets an explicit include glob reach an ignored secret file, as ripgrep does', () => {
      const dir = gitProject((root) => writeFileSync(join(root, '.gitignore'), '.env\n'));
      assert.equal(search(dir, { glob: '*' }), '.env');
      assert.equal(search(dir, { glob: '.env*' }), '.env');
      assert.equal(search(dir, { glob: '*.ts' }), undefined);
    });

    it('does not scan an ignored node_modules', () => {
      const dir = gitProject((root) => {
        rmSync(join(root, '.env'));
        writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
        mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
        writeFileSync(join(root, 'node_modules', 'pkg', '.env'), 'X=1\n');
      });
      assert.equal(search(dir), undefined);
    });

    it('still denies a tracked or untracked secret file that is not ignored', () => {
      const dir = gitProject();
      assert.equal(search(dir), '.env');
    });

    it('looks inside an ignored directory when an include glob can reach it', () => {
      const dir = gitProject((root) => {
        rmSync(join(root, '.env'));
        writeFileSync(join(root, '.gitignore'), 'secrets/\n');
        mkdirSync(join(root, 'secrets', 'deep'), { recursive: true });
        writeFileSync(join(root, 'secrets', 'deep', '.env'), 'X=1\n');
      });
      assert.equal(search(dir), undefined, 'without an include glob the search skips ignored files');
      assert.equal(search(dir, { glob: '*' }), 'secrets/deep/.env');
      assert.equal(search(dir, { glob: 'secrets/**' }), 'secrets/deep/.env');
      assert.equal(search(dir, { glob: '*.ts' }), undefined);
      assert.equal(search(dir, { glob: ['*', EXCLUDE_GLOB].join(',') }), undefined);
    });
  });

  describe('when the directory is too big to scan', () => {
    const limit = { CLICKSIGN_HOOK_SCAN_LIMIT: '3' };
    const grep = (dir, input = {}) => run(JSON.stringify({ tool_name: 'Grep', cwd: dir, tool_input: { pattern: 'TESTE', ...input } }), limit).stdout;
    const big = () =>
      project((root) => {
        rmSync(join(root, '.env'));
        mkdirSync(join(root, 'zz'));
        writeFileSync(join(root, 'zz', '.env'), 'X=1\n');
        for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) writeFileSync(join(root, name), 'x\n');
        mkdirSync(join(root, 'sub'));
        writeFileSync(join(root, 'sub', 'e.ts'), 'x\n');
      });

    it('denies a search that does not exclude every secret file', () => {
      const dir = big();
      for (const input of [{}, { glob: '*' }, { glob: '!.env' }, { glob: '!{.env,.env.*}' }, { glob: '!sub/.env' }, { glob: '!*.pem' }]) {
        assert.match(grep(dir, input), /too large to scan/, JSON.stringify(input));
      }
    });

    it('allows a search that provably excludes them, or cannot reach them', () => {
      const dir = big();
      assert.equal(grep(dir, { glob: EXCLUDE_GLOB }), '');
      assert.equal(grep(dir, { glob: '*.ts' }), '');
      assert.equal(grep(dir, { type: 'ts' }), '');
    });
  });

  it('tells the agent how to repeat the search through the hook output', () => {
    const dir = project();
    const { stdout } = run(JSON.stringify({ tool_name: 'Grep', cwd: dir, tool_input: { pattern: 'TESTE' } }));
    const reason = JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason;
    assert.match(reason, /repeat it with the glob/);
    assert.equal(run(JSON.stringify({ tool_name: 'Grep', cwd: dir, tool_input: { pattern: 'TESTE', glob: EXCLUDE_GLOB } })).stdout, '');
  });
});
