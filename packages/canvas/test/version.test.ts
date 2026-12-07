import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import config from '../vite.config.ts';
import { releaseVersion } from '../version.ts';

const manifest = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as { version?: string; plugins?: { name: string; version: string }[] };

test('the website shows the released version, read from the one place a release takes it from', () => {
  const released = manifest('../../plugin/.claude-plugin/plugin.json').version;
  assert.match(released ?? '', /^\d+\.\d+\.\d+$/);
  assert.equal(releaseVersion(), released);
  // The build puts that same version into the page.
  const define = (config as { define?: Record<string, string> }).define;
  assert.equal(define?.__AVEC_VERSION__, JSON.stringify(released));
  // And it agrees with the other copies the release script checks.
  assert.equal(manifest('../../plugin/package.json').version, released);
  assert.equal(manifest('../../../.claude-plugin/marketplace.json').plugins?.find((p) => p.name === 'avec')?.version, released);
});

test('no version is typed into the page by hand', () => {
  for (const file of ['../src/ui/account/Landing.tsx', '../src/release.ts']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\b\d+\.\d+\.\d+\b/, `${file} has a version written in`);
  }
  assert.match(readFileSync(new URL('../src/ui/account/Landing.tsx', import.meta.url), 'utf8'), /Version \{VERSION\}/);
});
