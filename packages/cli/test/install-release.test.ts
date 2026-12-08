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

test('after an update by Avec 0.4.1, which keeps no previous, the release it left becomes previous', async () => {
  const { adoptPrevious, swapReleases } = await import('../src/release-links.ts');
  const { symlinkSync, writeFileSync, utimesSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'avec-adopt-'));
  try {
    const release = (name: string, age: number) => {
      mkdirSync(join(dir, 'releases', name, 'bin'), { recursive: true });
      writeFileSync(join(dir, 'releases', name, 'bin', 'node'), '');
      const t = Date.now() / 1000 - age;
      utimesSync(join(dir, 'releases', name), t, t);
    };
    release('avec-0.4.0-darwin-arm64-aaaaaaaaaaaa', 300);
    release('avec-0.4.1-darwin-arm64-bbbbbbbbbbbb', 200);
    release('avec-0.5.1-darwin-arm64-cccccccccccc', 100);
    mkdirSync(join(dir, 'releases', '.install-x'));
    symlinkSync(join(dir, 'releases', 'avec-0.5.1-darwin-arm64-cccccccccccc'), join(dir, 'current'));
    assert.equal(adoptPrevious(dir, '9.9.9'), undefined, 'no release of that version: nothing linked');
    assert.match(adoptPrevious(dir, '0.4.1') ?? '', /avec-0\.4\.1-darwin-arm64-bbbbbbbbbbbb$/);
    assert.equal(adoptPrevious(dir, '0.4.0'), undefined, 'a previous that exists is kept');
    swapReleases(dir);
    assert.match(readlinkSync(join(dir, 'current')), /avec-0\.4\.1-/);
    rmSync(join(dir, 'previous'));
    // Without a version (avec rollback): the newest other release.
    assert.match(adoptPrevious(dir) ?? '', /avec-0\.5\.1-/);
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
  // Nor through a link that looks outside.
  const link = mkdtempSync(join(tmpdir(), 'avec-link-'));
  const { symlinkSync } = await import('node:fs');
  symlinkSync(root, join(link, 'repo'));
  const linked = spawnSync(process.execPath, [script], { env: { ...env, AVEC_RELEASE_KEY: join(link, 'repo', 'signing-key.pem') }, encoding: 'utf8', timeout: 30_000 });
  rmSync(link, { recursive: true, force: true });
  assert.match(linked.stderr, /outside the repository/);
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
  assert.equal(version, '0.5.3');
  assert.equal(JSON.parse(read('packages/plugin/.codex-plugin/plugin.json')).version, version);
  assert.equal(JSON.parse(read('packages/plugin/package.json')).version, version);
  assert.equal(JSON.parse(read('.claude-plugin/marketplace.json')).plugins.find((p: { name: string }) => p.name === 'avec').version, version);
  assert.equal(/const VERSION = '([^']+)'/.exec(read('packages/plugin/bin/tools.mjs'))?.[1], version);
});

test('npm run release:key makes the key once, yours alone, writes its public half in, finishes a run cut short, and never lands in the repository', async () => {
  const { spawnSync } = await import('node:child_process');
  const { cpSync, statSync, symlinkSync } = await import('node:fs');
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  // A copy of what it touches, so the repository's own release-key.ts is never written by a test.
  const away = mkdtempSync(join(tmpdir(), 'avec-key-'));
  try {
    const repo = join(away, 'repo'), source = join(repo, 'packages/daemon/src/release-key.ts');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    mkdirSync(join(repo, 'packages/daemon/src'), { recursive: true });
    for (const f of ['make-release-key.mjs', 'release-paths.mjs']) cpSync(join(root, 'scripts', f), join(repo, 'scripts', f));
    // A scratch release-key.ts with no key yet, whatever key this checkout holds.
    const empty = readFileSync(join(root, 'packages/daemon/src/release-key.ts'), 'utf8').replace(/^export const RELEASE_PUBLIC_KEY: string \| undefined = .*;$/m, 'export const RELEASE_PUBLIC_KEY: string | undefined = undefined;');
    assert.match(empty, /= undefined;$/m);
    writeFileSync(source, empty);
    const run = (key: string) => spawnSync(process.execPath, [join(repo, 'scripts/make-release-key.mjs')], { env: { ...process.env, AVEC_RELEASE_KEY: key }, encoding: 'utf8' });
    // A link that looks outside but points into the repository is refused before anything is written.
    symlinkSync(repo, join(away, 'looks-outside'));
    const linked = run(join(away, 'looks-outside/k/signing-key.pem'));
    assert.notEqual(linked.status, 0);
    assert.match(linked.stderr, /outside the repository/);
    assert.ok(!existsSync(join(repo, 'k')), 'nothing written through the link');
    const key = join(away, 'k/signing-key.pem');
    const made = run(key);
    assert.equal(made.status, 0, made.stderr);
    assert.equal(statSync(key).mode & 0o777, 0o600);
    assert.equal(statSync(join(away, 'k')).mode & 0o777, 0o700);
    const pem = /= ("-----BEGIN PUBLIC KEY-----\\n[^"]+")/.exec(readFileSync(source, 'utf8'))?.[1];
    assert.ok(pem);
    assert.match(run(key).stdout, /Already done/, 'a second run changes nothing');
    // Cut short after the key was written: the next run finishes from that key, the same public half.
    writeFileSync(source, empty);
    const finished = run(key);
    assert.equal(finished.status, 0, finished.stderr);
    assert.equal(/= ("-----BEGIN PUBLIC KEY-----\\n[^"]+")/.exec(readFileSync(source, 'utf8'))?.[1], pem);
    // With a key already in release-key.ts, another key is never made.
    const other = run(join(away, 'other/signing-key.pem'));
    assert.notEqual(other.status, 0);
    assert.match(other.stderr, /already holds a public key/);
    assert.ok(!existsSync(join(away, 'other/signing-key.pem')));
    // A folder that was there already keeps its own permissions.
    mkdirSync(join(away, 'shared'), { mode: 0o755 });
    writeFileSync(source, empty);
    assert.equal(run(join(away, 'shared/other.pem')).status, 0);
    assert.equal(statSync(join(away, 'shared')).mode & 0o777, 0o755);
  } finally { rmSync(away, { recursive: true, force: true }); }
});

test('a release ships only what git tracks plus the canvas build, and never a key, a .env, a .git, Avec’s data, a cache or Codex’s program', async () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  // @ts-expect-error Plain JavaScript beside the release script.
  const { releaseFiles, forbidden, listAll, SHIPPED } = await import('../../../scripts/release-files.mjs');
  const files: string[] = releaseFiles(root);
  for (const needed of ['package-lock.json', 'packages/cli/src/main.ts', 'packages/plugin/bin/node-hook.sh', 'packages/daemon/src/release-key.ts', 'scripts/install-release.sh', 'packages/canvas/package.json']) assert.ok(files.includes(needed), needed);
  assert.equal(files.filter((f) => f.endsWith('.test.ts')).length, 0, 'no tests');
  assert.deepEqual(forbidden(files), [], 'nothing tracked is forbidden');
  assert.ok(files.every((f) => f.startsWith('packages/') || SHIPPED.some((s: string) => f === s || f.startsWith(`${s}/`))));
  // The last look over the staged copy catches each kind, wherever it is.
  const away = mkdtempSync(join(tmpdir(), 'avec-stage-'));
  try {
    const put = (path: string) => { mkdirSync(join(away, path, '..'), { recursive: true }); writeFileSync(join(away, path), 'x'); };
    for (const path of ['bin/avec', 'node_modules/ws/index.js', 'packages/plugin/bin/hook.mjs']) put(path);
    assert.deepEqual(forbidden(listAll(away)), [], 'a clean stage passes');
    for (const path of ['.git/HEAD', 'docs/.env', 'node_modules/x/signing-key.pem', 'packages/plugin/node_modules/y/index.js', 'Library/Application Support/Avec/owner-key', 'node_modules/.cache/z', 'node_modules/@openai/codex-darwin-arm64/package.json', 'p/.avec/a']) put(path);
    const found: string[] = forbidden(listAll(away));
    for (const what of ['a .git folder', 'a .env file', 'a key file', 'the plugin’s own node_modules', 'Avec’s own data', 'a package cache', 'Codex’s program', 'a project’s .avec folder']) assert.ok(found.some((f) => f.startsWith(what)), `${what}: ${found.join(' | ')}`);
  } finally { rmSync(away, { recursive: true, force: true }); }
});
