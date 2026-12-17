import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXCLUDE_GLOB, findSecret, isSecretPath } from '../hooks/block-secrets.mjs';

const HOOK = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'hooks', 'block-secrets.mjs');

function run(stdin) {
  const result = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout };
}

const call = (tool_name, tool_input) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input });

describe('block-secrets hook', () => {
  it('recognizes secret files and lets example files through', () => {
    for (const path of ['.env', '.env.local', '.env.production', 'app/.env', 'C:\\app\\.env', 'cert.pem', 'private.key', 'id_rsa', 'credentials.json']) {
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

  it('denies a Grep aimed at a secret file or selecting one by glob', () => {
    assert.ok(findSecret('Grep', { pattern: 'token', path: '/repo/.env.local' }));
    assert.ok(findSecret('Grep', { pattern: 'token', glob: '.env*' }));
    assert.ok(findSecret('Grep', { pattern: 'token', glob: '*.{ts,pem}' }));
  });

  it('allows a Grep over the code, and a glob that excludes secrets', () => {
    assert.equal(findSecret('Grep', { pattern: 'token', path: '/repo/src' }), undefined);
    assert.equal(findSecret('Grep', { pattern: 'token', glob: '*.ts' }), undefined);
    assert.equal(findSecret('Grep', { pattern: 'token', glob: '!.env*' }), undefined);
  });

  it('denies shell readers on a secret file', () => {
    for (const command of ['cat .env', 'head -n 5 config/.env.production', 'grep TOKEN .env.local', 'Get-Content .env', 'cat < .env', 'source .env && echo ok', 'tail -f server.key']) {
      assert.ok(findSecret('Bash', { command }), command);
    }
  });

  it('allows shell commands that do not read a secret, including searches that exclude it', () => {
    for (const command of [
      'ls -la',
      'cat .env.example',
      'echo ".env" >> .gitignore',
      'git check-ignore .env',
      'grep -r token . --exclude=.env',
      'grep -r token . --exclude .env.local',
      "rg token --glob '!.env*'",
      "git grep token -- ':!.env'",
      'npm test',
    ]) {
      assert.equal(findSecret('Bash', { command }), undefined, command);
    }
  });

  it('ignores other tools and fails open on input it cannot parse', () => {
    assert.equal(run(call('Write', { file_path: '/repo/.env' })).stdout, '');
    assert.equal(run('not json').stdout, '');
    assert.equal(run('').stdout, '');
    assert.equal(run('not json').status, 0);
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

  const search = (dir, input = {}) => findSecret('Grep', { pattern: 'TESTE', ...input }, dir);

  it('denies a search over a directory that holds an unignored secret file', () => {
    const dir = project();
    assert.equal(search(dir), '.env');
    assert.equal(search(dir, { path: dir }), '.env');
    assert.equal(search(dir, { glob: '*' }), '.env');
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

  it('allows a search whose glob or type cannot reach the secret file', () => {
    const dir = project();
    assert.equal(search(dir, { glob: '*.ts' }), undefined);
    assert.equal(search(dir, { glob: 'src/**' }), undefined);
    assert.equal(search(dir, { type: 'ts' }), undefined);
    assert.equal(search(dir, { path: join(dir, 'src') }), undefined);
  });

  it('allows the search when the directory has no secret file, only the example', () => {
    const dir = project((root) => rmSync(join(root, '.env')));
    assert.equal(search(dir), undefined);
  });

  it('allows the search when git ignores the secret file', (t) => {
    const dir = project((root) => writeFileSync(join(root, '.gitignore'), '.env\n'));
    if (spawnSync('git', ['init', '-q'], { cwd: dir }).status !== 0) return t.skip('git is not available');
    assert.equal(search(dir), undefined);
  });

  it('ignores secret files behind node_modules and .git', () => {
    const dir = project((root) => {
      rmSync(join(root, '.env'));
      mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
      writeFileSync(join(root, 'node_modules', 'pkg', '.env'), 'X=1\n');
    });
    assert.equal(search(dir), undefined);
  });

  it('tells the agent how to repeat the search through the hook output', () => {
    const dir = project();
    const { stdout } = run(JSON.stringify({ tool_name: 'Grep', cwd: dir, tool_input: { pattern: 'TESTE' } }));
    const reason = JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason;
    assert.match(reason, /repeat it with the glob/);
    assert.equal(run(JSON.stringify({ tool_name: 'Grep', cwd: dir, tool_input: { pattern: 'TESTE', glob: EXCLUDE_GLOB } })).stdout, '');
  });
});
