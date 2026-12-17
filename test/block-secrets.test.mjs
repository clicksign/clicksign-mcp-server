import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findSecret, isSecretPath } from '../hooks/block-secrets.mjs';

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
