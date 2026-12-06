// An installed version updates itself, once per version, only when it is signed, Avec is idle, and the owner has not
// turned it off. The keys here are made for the test and thrown away.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { autoUpdate, downloadRelease, readRelease, setAutoUpdate, signedBy, startDaemon, UpdateChecker, type Fetch } from '../src/index.ts';

const dirs: string[] = [];
const temp = (name: string) => { const d = mkdtempSync(join(tmpdir(), `avec-auto-${name}-`)); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const arch = 'arm64';
const name = `avec-9.0.0-darwin-${arch}.tar.gz`;
const ours = generateKeyPairSync('ec', { namedCurve: 'P-256' }), theirs = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const publicKey = ours.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const archive = Buffer.from('a stand-in archive');
const sums = `${createHash('sha256').update(archive).digest('hex')}  ${name}\n`;
const signedWith = (key: typeof ours.privateKey) => sign('sha256', Buffer.from(sums), key).toString('base64');

const github = (signature?: string): Fetch => async (input) => {
  const url = String(input);
  if (url.endsWith('/releases/latest')) {
    const assets = [name, `${name}.sha256`, ...(signature ? [`${name}.sha256.sig`] : [])];
    return new Response(JSON.stringify({ tag_name: 'v9.0.0', html_url: 'https://github.com/ocho-git/avec/releases/tag/v9.0.0', assets: assets.map((n) => ({ name: n, browser_download_url: `https://github.com/ocho-git/avec/releases/download/v9.0.0/${n}` })) }), { status: 200 });
  }
  if (url.endsWith('.sig')) return new Response(signature ?? '', { status: 200 });
  if (url.endsWith('.sha256')) return new Response(sums, { status: 200 });
  return new Response(archive, { status: 200 });
};

const checker = (dir: string, idle: () => boolean, fetcher: Fetch, kind: 'release' | 'source' = 'release', key: string | null = publicKey) => {
  const installed: string[] = [], logs: string[] = [];
  const update = new UpdateChecker({ dir, fetch: fetcher, arch, env: {}, idle, publicKey: key ?? undefined, log: (l) => logs.push(l), installer: (v) => installed.push(v), install: { root: '/x/releases/avec-1', version: '1.0.0', kind, ...(kind === 'release' ? { prefix: '/x' } : {}) } });
  return { update, installed, logs };
};

test('the signature is the release key’s, over the checksum file', () => {
  assert.equal(signedBy(sums, signedWith(ours.privateKey), publicKey), true);
  assert.equal(signedBy(sums, signedWith(theirs.privateKey), publicKey), false);
  assert.equal(signedBy(sums + 'x', signedWith(ours.privateKey), publicKey), false);
  assert.equal(signedBy(sums, 'not base64 at all', publicKey), false);
  assert.equal(signedBy(sums, signedWith(ours.privateKey), undefined), false, 'no key: nothing counts as signed');
});

test('a download is checked against the signature before anything is kept; an auto update needs one', async () => {
  const release = (sig?: string) => readRelease({ tag_name: 'v9.0.0', assets: [name, `${name}.sha256`, ...(sig ? [`${name}.sha256.sig`] : [])].map((n) => ({ name: n, browser_download_url: `https://github.com/ocho-git/avec/releases/download/v9.0.0/${n}` })) }, arch)!;
  const good = signedWith(ours.privateKey), bad = signedWith(theirs.privateKey);
  assert.ok(await downloadRelease(release(good), temp('dl'), github(good), undefined, { publicKey }));
  await assert.rejects(downloadRelease(release(bad), temp('dl'), github(bad), undefined, { publicKey }), /not signed by Avec/);
  await assert.rejects(downloadRelease(release(), temp('dl'), github(), undefined, { publicKey, required: true }), /not signed/);
  await assert.rejects(downloadRelease(release(), temp('dl'), github(), undefined, { publicKey }), /This version is not signed/, 'once there is a key, by hand too');
  assert.ok(await downloadRelease(release(), temp('dl'), github(), undefined, { publicKey: undefined }), 'by hand, unsigned, as before');
});

test('a newer signed version is installed at an idle moment, and each version only once', async () => {
  const dir = temp('idle');
  let idle = false;
  const { update, installed } = checker(dir, () => idle, github(signedWith(ours.privateKey)));
  await update.check();
  assert.deepEqual(installed, [], 'not while a turn or a capture runs');
  idle = true;
  assert.equal(update.maybeInstall(), true);
  assert.deepEqual(installed, ['9.0.0']);
  assert.equal(update.maybeInstall(), false, 'tried once: a failed update does not loop');
  assert.equal(autoUpdate(dir).tried, '9.0.0');
});

test('unsigned, or with no release key yet, it does nothing by itself and says so once', async () => {
  for (const [fetcher, key] of [[github(), publicKey], [github(signedWith(ours.privateKey)), null]] as const) {
    const { update, installed, logs } = checker(temp('unsigned'), () => true, fetcher, 'release', key);
    await update.check();
    update.maybeInstall();
    assert.deepEqual(installed, []);
    assert.equal(logs.filter((l) => l.includes('installs by itself once versions are signed')).length, 1);
  }
});

test('avec update --off stops it, and a source checkout never installs', async () => {
  const dir = temp('off');
  setAutoUpdate(dir, { on: false });
  const off = checker(dir, () => true, github(signedWith(ours.privateKey)));
  await off.update.check();
  assert.deepEqual(off.installed, []);
  setAutoUpdate(dir, { on: true });
  const source = checker(dir, () => true, github(signedWith(ours.privateKey)), 'source');
  await source.update.check();
  assert.deepEqual(source.installed, []);
  assert.equal(source.update.status()?.available, true, 'it still says a newer version exists');
});

test('Avec refuses to stop for an update while a turn runs, and stops for one when quiet', async () => {
  const own = await startDaemon({ port: 0, home: temp('stop'), tidyStills: false });
  const stop = () => fetch(`http://127.0.0.1:${own.port}/stop`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ reason: 'update' }) });
  try {
    own.store.state.running['s_busy'] = 'turn_1';
    assert.equal((await stop()).status, 409);
    delete own.store.state.running['s_busy'];
    assert.equal((await stop()).status, 200);
  } finally { await own.close(); }
});

test('avec update or rollback run by hand stops Avec even when busy, and notes the previews for the next version to start again', async () => {
  const home = temp('hand');
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  own.store.state.running['s_busy'] = 'turn_1';
  const stopped = await fetch(`http://127.0.0.1:${own.port}/stop`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ reason: 'update', now: true }) });
  assert.equal(stopped.status, 200);
  for (let i = 0; i < 50 && !existsSync(join(own.store.dir, 'resume-previews.json')); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(existsSync(join(own.store.dir, 'resume-previews.json')), 'the previews to start again are noted');
  await own.close().catch(() => undefined);
  // Both paths the person runs by hand ask for it.
  const cli = readFileSync(new URL('../../cli/src/main.ts', import.meta.url), 'utf8');
  assert.match(cli, /} else await stopDaemon\(true\);/, 'avec update');
  assert.match(cli, /if \(running\) await stopDaemon\(true\);\n\s+let back/, 'avec rollback');
});
