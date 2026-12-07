// The whole update chain, for real, in a throwaway home: a local stand-in for GitHub, two versions made from this
// checkout and one that never starts. Install, start, update (stop, install, start, plugin refresh), roll back by
// hand, and the update that does not start, gone back from by itself. Nothing here touches the real home.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LABEL, launchLabel } from '../../daemon/src/launch-label.ts';
import { fakeLaunchctl } from './fixtures/launchctl.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const arch = process.arch === 'x64' ? 'x64' : 'arm64';
const freePort = () => new Promise<number>((r) => { const s = netServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => r(port)); }); });

// The key these versions trust and sign with: a test key, written into each version's own copy of release-key.ts, so
// the chain runs the same whichever key this checkout holds. `theirs` signs a version Avec did not make.
const ours = generateKeyPairSync('ec', { namedCurve: 'P-256' }), theirs = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const trusted = ours.publicKey.export({ type: 'spki', format: 'pem' }).toString();

/**
 * A version made from this checkout, as a release archive: its own packages, this checkout's dependencies, trusting
 * the test key. Its checksum is signed by `signer`, or left unsigned (null).
 */
function makeVersion(dir: string, version: string, broken = false, signer: KeyObject | null = ours.privateKey): string {
  const stage = join(dir, `stage-${version}`), avec = join(stage, 'avec');
  mkdirSync(join(avec, 'bin'), { recursive: true });
  cpSync(join(root, 'package.json'), join(avec, 'package.json'));
  for (const pkg of ['cli', 'daemon', 'protocol']) {
    cpSync(join(root, 'packages', pkg, 'src'), join(avec, 'packages', pkg, 'src'), { recursive: true });
    cpSync(join(root, 'packages', pkg, 'package.json'), join(avec, 'packages', pkg, 'package.json'));
  }
  cpSync(join(root, 'packages', 'plugin'), join(avec, 'packages', 'plugin'), { recursive: true });
  const keyFile = join(avec, 'packages/daemon/src/release-key.ts');
  const keyed = readFileSync(keyFile, 'utf8').replace(/^export const RELEASE_PUBLIC_KEY: string \| undefined = .*;$/m, `export const RELEASE_PUBLIC_KEY: string | undefined = ${JSON.stringify(trusted)};`);
  assert.ok(keyed.includes(JSON.stringify(trusted)));
  writeFileSync(keyFile, keyed);
  const manifest = join(avec, 'packages/plugin/.claude-plugin/plugin.json');
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), version }, null, 2));
  mkdirSync(join(avec, 'scripts'));
  cpSync(join(root, 'scripts/install-release.sh'), join(avec, 'scripts/install-release.sh'));
  // Its own packages by its own links; everything else from this checkout.
  mkdirSync(join(avec, 'node_modules', '@avec'), { recursive: true });
  for (const entry of readdirSync(join(root, 'node_modules'))) if (entry !== '@avec' && entry !== 'avec-cli' && !entry.startsWith('.')) symlinkSync(join(root, 'node_modules', entry), join(avec, 'node_modules', entry));
  for (const pkg of ['daemon', 'protocol']) symlinkSync(`../../packages/${pkg}`, join(avec, 'node_modules', '@avec', pkg));
  symlinkSync(process.execPath, join(avec, 'bin/node'));
  writeFileSync(join(avec, 'bin/avec'), broken
    ? '#!/bin/sh\nexit 0\n' // A version that never starts.
    : '#!/bin/sh\nAVEC_INSTALL=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$AVEC_INSTALL/bin/node" "$AVEC_INSTALL/packages/cli/src/main.ts" "$@"\n');
  chmodSync(join(avec, 'bin/avec'), 0o755);
  const name = `avec-${version}-darwin-${arch}.tar.gz`;
  execFileSync('tar', ['-czf', join(dir, name), '-C', stage, 'avec']);
  execFileSync('/bin/sh', ['-c', `cd "${dir}" && shasum -a 256 "${name}" > "${name}.sha256"`]);
  if (signer) writeFileSync(join(dir, `${name}.sha256.sig`), sign('sha256', readFileSync(join(dir, `${name}.sha256`)), signer).toString('base64') + '\n');
  return name;
}

test('install, start, update, roll back, and go back by itself from a version that does not start', { timeout: 240_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-chain-'));
  const home = join(dir, 'home'), avecHome = join(home, 'avec'), prefix = join(home, 'prefix'), bin = join(dir, 'fakebin');
  for (const d of [home, avecHome, bin, join(home, 'claude', 'plugins'), join(home, 'codex')]) mkdirSync(d, { recursive: true });
  // Claude as far as the plugin refresh goes: a stand-in that writes down what it was asked.
  writeFileSync(join(home, 'claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'avec@avec': [] } }));
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "$@" >> "${join(dir, 'claude.log')}"\nexit 0\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  const versions = { '1.0.0': makeVersion(dir, '1.0.0'), '2.0.0': makeVersion(dir, '2.0.0'), '3.0.0': makeVersion(dir, '3.0.0', true), '4.0.0': makeVersion(dir, '4.0.0', false, null), '5.0.0': makeVersion(dir, '5.0.0', false, theirs.privateKey) };
  let latest: keyof typeof versions = '2.0.0';
  const github = createServer((req, res) => {
    const at = `http://127.0.0.1:${(github.address() as { port: number }).port}`;
    if (req.url === '/repos/ocho-git/avec/releases/latest') {
      const name = versions[latest];
      return void res.end(JSON.stringify({ tag_name: `v${latest}`, assets: [name, `${name}.sha256`, `${name}.sha256.sig`].filter((n) => existsSync(join(dir, n))).map((n) => ({ name: n, browser_download_url: `${at}/download/${n}` })) }));
    }
    const file = join(dir, decodeURIComponent((req.url ?? '').replace('/download/', '')));
    if (req.url?.startsWith('/download/') && existsSync(file)) return void res.end(readFileSync(file));
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => github.listen(0, '127.0.0.1', r));
  const port = await freePort();
  // launchd is a stand-in: the real one would load, start and stop a LaunchAgent for real.
  const launchd = fakeLaunchctl(dir);
  const env: NodeJS.ProcessEnv = {
    ...process.env, ...launchd.env, HOME: home, AVEC_HOME: avecHome, AVEC_PORT: String(port), AVEC_NO_UPDATE_CHECK: '1',
    AVEC_RELEASES: `http://127.0.0.1:${(github.address() as { port: number }).port}`,
    CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), PATH: `${bin}:${process.env.PATH}`,
  };
  delete env.AVEC_DAEMON; delete env.XPC_SERVICE_NAME;
  // Async: the stand-in for GitHub answers from this same process.
  const avec = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(join(prefix, 'bin', 'avec'), args, { env });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  const health = async () => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);
  const current = () => readlinkSync(join(prefix, 'current'));
  t.after(async () => {
    spawnSync(join(prefix, 'bin', 'avec'), ['stop'], { env, timeout: 30_000 });
    github.close();
    rmSync(dir, { recursive: true, force: true });
  });

  execFileSync('/bin/sh', [join(root, 'scripts/install-release.sh'), join(dir, versions['1.0.0']), prefix], { stdio: 'ignore' });
  assert.equal((await avec('start')).status, 0);
  assert.equal(await health(), true);
  const label = launchLabel(avecHome, port);
  assert.notEqual(label, DEFAULT_LABEL);
  assert.ok(existsSync(join(home, 'Library', 'LaunchAgents', `${label}.plist`)), 'the LaunchAgent is in the scratch home, under its own label');
  assert.ok(launchd.calls().some((c) => c.startsWith('bootstrap')));

  const updated = await avec('update');
  assert.equal(updated.status, 0, updated.stderr);
  assert.match(updated.stdout, /Updated Avec 1\.0\.0 to 2\.0\.0\./);
  // Open chats keep the plugin they started with: said once, with the two ways to move on.
  assert.match(updated.stdout, /Open Claude chats keep the plugin they started with: open a new chat, or type \/reload-plugins in one, to use the new plugin\./);
  assert.doesNotMatch(updated.stdout, /checksum alone/, 'a trusted key: the signature was checked');
  assert.match(current(), /avec-2\.0\.0-/);
  assert.match(readlinkSync(join(prefix, 'previous')), /avec-1\.0\.0-/);
  assert.equal(await health(), true, 'the new version runs');
  assert.match(readFileSync(join(dir, 'claude.log'), 'utf8'), /plugin update avec@avec/, 'and the Claude plugin was refreshed');

  const back = await avec('rollback');
  assert.equal(back.status, 0, back.stderr);
  assert.match(back.stdout, /Back on Avec 1\.0\.0\./);
  assert.match(current(), /avec-1\.0\.0-/);
  assert.equal(await health(), true);

  assert.equal((await avec('update')).status, 0);
  assert.match(current(), /avec-2\.0\.0-/);
  latest = '3.0.0';
  const failed = await avec('update');
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Avec 3\.0\.0 did not start, so Avec went back to 2\.0\.0\./);
  assert.match(current(), /avec-2\.0\.0-/);
  assert.equal(await health(), true, 'the version before runs again');
  assert.equal(JSON.parse(readFileSync(join(avecHome, 'auto-update.json'), 'utf8')).failed, '3.0.0');
  assert.equal(existsSync(join(prefix, 'previous')), false, 'and rollback cannot land on the version that failed');
  // A version with no signature, and one signed by another key, are refused before anything is installed.
  latest = '4.0.0';
  const unsigned = await avec('update');
  assert.notEqual(unsigned.status, 0);
  assert.match(unsigned.stderr, /This version is not signed\. Nothing was installed\./);
  latest = '5.0.0';
  const forged = await avec('update');
  assert.notEqual(forged.status, 0);
  assert.match(forged.stderr, /This download is not signed by Avec\. Nothing was installed\./);
  assert.match(current(), /avec-2\.0\.0-/);
  assert.ok(!readdirSync(join(prefix, 'releases')).some((n) => /avec-[45]\.0\.0-/.test(n)), 'neither was unpacked');
  assert.equal(await health(), true, 'and Avec runs on');
  assert.ok(launchd.calls().every((c) => !c.split(' ').some((a) => a.endsWith(`/${DEFAULT_LABEL}`))), 'never Avec\'s own label');
});
