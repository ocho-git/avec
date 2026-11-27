import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { CODEX_VERSION } from '../src/codex/rpc.ts';
import { compareVersions } from '../src/readiness.ts';

const require = createRequire(import.meta.url);

test('the pinned Codex version is the one installed', () => {
  const installed = JSON.parse(readFileSync(require.resolve('@openai/codex/package.json'), 'utf8')).version;
  assert.equal(CODEX_VERSION, installed, 'Change CODEX_VERSION and the daemon dependency together, then run npm run codex:types.');
  const declared = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies['@openai/codex'];
  assert.equal(declared, CODEX_VERSION);
});

test('versions compare by number, ignoring a pre-release tag', () => {
  assert.ok(compareVersions('2.1.331', '2.1.331') === 0);
  assert.ok(compareVersions('2.1.40', '2.1.331') < 0);
  assert.ok(compareVersions('2.2.0', '2.1.331') > 0);
  assert.ok(compareVersions('0.171.0-alpha.13.2', '0.169.1') > 0);
});
