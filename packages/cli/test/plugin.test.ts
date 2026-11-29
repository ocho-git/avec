// The plugin's own checks, run with the rest: Claude Code validates the plugin and runs its tests against the
// engine. Skipped, and said so, where Claude Code is not installed.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';

import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
// @ts-expect-error plain JavaScript with no types, shipped as is
import { loopback } from '../../plugin/bin/key.mjs';

const plugin = fileURLToPath(new URL('../../plugin', import.meta.url));
const hasClaude = spawnSync('claude', ['--version'], { stdio: 'ignore' }).status === 0;
const run = promisify(execFile);

test('the plugin validates', { skip: !hasClaude && 'Claude Code is not installed' }, async () => {
  const { stdout } = await run('claude', ['plugin', 'validate', plugin], { timeout: 120_000 });
  assert.match(stdout, /Validation passed/);
});

test('the plugin tests pass against the engine', { skip: !hasClaude && 'Claude Code is not installed' }, async () => {
  const result = await run('claude', ['plugin', 'test', plugin], { timeout: 120_000 }).catch((error: { stdout?: string; stderr?: string }) => error);
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  assert.match(out, /\b0 fail\b/, out);
  assert.match(out, /\b[1-9]\d* pass\b/, out);
});

test('the hook scripts send the agent key to this Mac only', () => {
  assert.equal(loopback('http://127.0.0.1:4799'), 'http://127.0.0.1:4799');
  assert.equal(loopback('http://localhost:4747/x'), 'http://localhost:4747');
  for (const away of ['https://evil.example', 'http://evil.example:4747', 'http://user:pw@127.0.0.1:4747', 'https://127.0.0.1:4747', 'file:///etc', undefined, '']) {
    assert.equal(loopback(away), undefined, String(away));
  }
});

