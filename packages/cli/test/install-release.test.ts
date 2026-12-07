// install-release.sh keeps the release it replaces as `previous`, for avec rollback, and removes older ones.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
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

test('rollback swaps current and previous, and refuses when there is nothing to go back to', async () => {
  const { swapReleases } = await import('../src/release-links.ts');
  const { symlinkSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'avec-rollback-'));
  try {
    assert.throws(() => swapReleases(dir), /no earlier version/);
    mkdirSync(join(dir, 'releases', 'a'), { recursive: true });
    mkdirSync(join(dir, 'releases', 'b'), { recursive: true });
    symlinkSync(join(dir, 'releases', 'b'), join(dir, 'current'));
    symlinkSync(join(dir, 'releases', 'a'), join(dir, 'previous'));
    swapReleases(dir);
    assert.equal(readlinkSync(join(dir, 'current')), join(dir, 'releases', 'a'));
    assert.equal(readlinkSync(join(dir, 'previous')), join(dir, 'releases', 'b'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('avec update --off and --on say so and are kept', async () => {
  const { autoUpdate } = await import('../../daemon/src/update.ts');
  const home = mkdtempSync(join(tmpdir(), 'avec-update-off-'));
  const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  try {
    const env = { ...process.env, AVEC_HOME: home, AVEC_PORT: '1' };
    assert.match(execFileSync(process.execPath, [cli, 'update', '--off'], { env, encoding: 'utf8' }), /no longer updates itself/);
    assert.equal(autoUpdate(home).on, false);
    assert.match(execFileSync(process.execPath, [cli, 'update', '--on'], { env, encoding: 'utf8' }), /updates itself again/);
    assert.equal(autoUpdate(home).on, true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a release is never made unsigned, or with a key kept in the repository', async () => {
  const { spawnSync } = await import('node:child_process');
  const script = fileURLToPath(new URL('../../../scripts/package-release.mjs', import.meta.url));
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  // A home of its own: the default key place (~/.avec-release) must never be the real one in a test.
  const home = mkdtempSync(join(tmpdir(), 'avec-release-home-'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.AVEC_RELEASE_KEY;
  const none = spawnSync(process.execPath, [script], { env, encoding: 'utf8', timeout: 30_000 });
  rmSync(home, { recursive: true, force: true });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /No release signing key at .*\.avec-release\/signing-key\.pem\. Make one once with npm run release:key/);
  assert.ok(!none.stderr.includes('    at '), 'one plain line, no stack trace');
  const inside = spawnSync(process.execPath, [script], { env: { ...env, AVEC_RELEASE_KEY: join(root, 'signing-key.pem') }, encoding: 'utf8', timeout: 30_000 });
  assert.notEqual(inside.status, 0);
  assert.match(inside.stderr, /outside the repository/);
  // A key of a kind macOS's own openssl cannot check is refused (a throwaway key, made for this test only).
  const { generateKeyPairSync } = await import('node:crypto');
  const away = mkdtempSync(join(tmpdir(), 'avec-key-'));
  try {
    writeFileSync(join(away, 'k.pem'), generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    const wrong = spawnSync(process.execPath, [script], { env: { ...env, AVEC_RELEASE_KEY: join(away, 'k.pem') }, encoding: 'utf8', timeout: 30_000 });
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /must be ECDSA P-256/);
  } finally { rmSync(away, { recursive: true, force: true }); }
});

test('every place that writes the version says the same one', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const version = JSON.parse(read('packages/plugin/.claude-plugin/plugin.json')).version;
  assert.equal(version, '0.5.1');
  assert.equal(JSON.parse(read('packages/plugin/.codex-plugin/plugin.json')).version, version);
  assert.equal(JSON.parse(read('packages/plugin/package.json')).version, version);
  assert.equal(JSON.parse(read('.claude-plugin/marketplace.json')).plugins.find((p: { name: string }) => p.name === 'avec').version, version);
  assert.equal(/const VERSION = '([^']+)'/.exec(read('packages/plugin/bin/tools.mjs'))?.[1], version);
});

test('npm run release:key makes the key once, yours alone, and writes its public half in; it never replaces one', async () => {
  const { spawnSync } = await import('node:child_process');
  const { cpSync, statSync } = await import('node:fs');
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  // A copy of the two files it touches, so the repository's own release-key.ts is never written by a test.
  const away = mkdtempSync(join(tmpdir(), 'avec-key-'));
  try {
    mkdirSync(join(away, 'repo/scripts'), { recursive: true });
    mkdirSync(join(away, 'repo/packages/daemon/src'), { recursive: true });
    cpSync(join(root, 'scripts/make-release-key.mjs'), join(away, 'repo/scripts/make-release-key.mjs'));
    cpSync(join(root, 'packages/daemon/src/release-key.ts'), join(away, 'repo/packages/daemon/src/release-key.ts'));
    const run = () => spawnSync(process.execPath, [join(away, 'repo/scripts/make-release-key.mjs')], { env: { ...process.env, AVEC_RELEASE_KEY: join(away, 'k/signing-key.pem') }, encoding: 'utf8' });
    const made = run();
    assert.equal(made.status, 0, made.stderr);
    assert.equal(statSync(join(away, 'k/signing-key.pem')).mode & 0o777, 0o600);
    assert.equal(statSync(join(away, 'k')).mode & 0o777, 0o700);
    assert.match(readFileSync(join(away, 'repo/packages/daemon/src/release-key.ts'), 'utf8'), /RELEASE_PUBLIC_KEY: string \| undefined = "-----BEGIN PUBLIC KEY-----\\n/);
    const again = run();
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /already\. It was left as it is/);
  } finally { rmSync(away, { recursive: true, force: true }); }
});
