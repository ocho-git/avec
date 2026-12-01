// An installed release updates itself, once per version, only when Avec is idle and the owner has not turned it off.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { autoUpdate, setAutoUpdate, UpdateChecker, type Fetch } from '../src/update.ts';

const arch = 'arm64';
const github: Fetch = async () => new Response(JSON.stringify({
  tag_name: 'v9.0.0', html_url: 'https://github.com/ocho-git/avec/releases/tag/v9.0.0',
  assets: [`avec-9.0.0-darwin-${arch}.tar.gz`, `avec-9.0.0-darwin-${arch}.tar.gz.sha256`].map((name) => ({ name, browser_download_url: `https://github.com/ocho-git/avec/releases/download/v9.0.0/${name}` })),
}), { status: 200 });

const checker = (dir: string, idle: () => boolean, kind: 'release' | 'source' = 'release') => {
  const installed: string[] = [];
  const update = new UpdateChecker({ dir, fetch: github, arch, env: {}, idle, log: () => {}, installer: (v) => installed.push(v), install: { root: '/x/releases/avec-1', version: '1.0.0', kind, ...(kind === 'release' ? { prefix: '/x' } : {}) } });
  return { update, installed };
};

test('a newer release is installed at an idle moment, and each version only once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-auto-'));
  try {
    let idle = false;
    const { update, installed } = checker(dir, () => idle);
    await update.check();
    assert.deepEqual(installed, [], 'not while a turn or a capture runs');
    idle = true;
    assert.equal(update.maybeInstall(), true);
    assert.deepEqual(installed, ['9.0.0']);
    assert.equal(update.maybeInstall(), false, 'tried once: a failed update does not loop');
    assert.equal(autoUpdate(dir).tried, '9.0.0');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('avec update --off stops it, and a source checkout never installs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-auto-off-'));
  try {
    setAutoUpdate(dir, { on: false });
    const off = checker(dir, () => true);
    await off.update.check();
    assert.deepEqual(off.installed, []);
    setAutoUpdate(dir, { on: true });
    const source = checker(dir, () => true, 'source');
    await source.update.check();
    assert.deepEqual(source.installed, []);
    assert.equal(source.update.status()?.available, true, 'it still says a newer version exists');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
