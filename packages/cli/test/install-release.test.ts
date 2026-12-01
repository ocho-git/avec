// install-release.sh keeps the release it replaces as `previous`, for avec rollback, and removes older ones.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../../scripts/install-release.sh', import.meta.url));
const arch = process.arch === 'x64' ? 'x64' : 'arm64';

/** A stand-in archive: a node that only says its version. */
function archive(dir: string, version: string): string {
  const stage = join(dir, `stage-${version}`, 'avec', 'bin');
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, 'node'), `#!/bin/sh\necho v${version}\n`);
  chmodSync(join(stage, 'node'), 0o755);
  const name = `avec-${version}-darwin-${arch}.tar.gz`;
  execFileSync('tar', ['-czf', join(dir, name), '-C', join(dir, `stage-${version}`), 'avec']);
  execFileSync('/bin/sh', ['-c', `cd "${dir}" && shasum -a 256 "${name}" > "${name}.sha256"`]);
  return join(dir, name);
}

test('installing keeps one previous release and removes the rest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-install-'));
  const prefix = join(dir, 'prefix');
  try {
    const made = ['1.0.0', '1.1.0', '1.2.0'].map((version) => archive(dir, version));
    for (const path of made) execFileSync('/bin/sh', [script, path, prefix], { stdio: 'ignore' });
    assert.match(readlinkSync(join(prefix, 'current')), /avec-1\.2\.0-/);
    assert.match(readlinkSync(join(prefix, 'previous')), /avec-1\.1\.0-/);
    assert.deepEqual(readdirSync(join(prefix, 'releases')).filter((n) => !n.startsWith('.')).map((n) => n.replace(/-darwin.*/, '')).sort(), ['avec-1.1.0', 'avec-1.2.0']);
    // The same release again changes nothing.
    execFileSync('/bin/sh', [script, made[2]!, prefix], { stdio: 'ignore' });
    assert.match(readlinkSync(join(prefix, 'previous')), /avec-1\.1\.0-/);
    assert.ok(existsSync(join(prefix, 'bin', 'avec')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
