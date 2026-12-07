// The update check, against a stand-in GitHub: nothing here reaches the network.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { downloadAllowed, downloadRelease, freshUpdateLine, newer, notHereLine, readRelease, releaseLine, startDaemon, tagVersion, thisInstall, UpdateChecker, type Fetch, type Install } from '../src/index.ts';

const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'avec-update-')); dirs.push(dir); return dir; };
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

const asset = (name: string) => ({ name, browser_download_url: `https://github.com/ocho-git/avec/releases/download/v0.4.1/${name}` });
const release = (tag = 'v0.4.1', extra: object = {}) => ({
  tag_name: tag, html_url: `https://github.com/ocho-git/avec/releases/tag/${tag}`, draft: false, prerelease: false,
  assets: ['arm64', 'x64'].flatMap((arch) => [asset(`avec-${tag.slice(1)}-darwin-${arch}.tar.gz`), asset(`avec-${tag.slice(1)}-darwin-${arch}.tar.gz.sha256`)]),
  ...extra,
});
/** A stand-in fetch that answers every request with this body, and counts them. */
const github = (body: unknown, status = 200) => {
  const calls: { url: string; agent?: string }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), agent: (init?.headers as Record<string, string>)?.['user-agent'] });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as Fetch;
  return { fetcher, calls };
};
const installed: Install = { root: '/x', version: '0.4.0', kind: 'release', prefix: '/p' };

test('versions compare by number, and only plain vX.Y.Z tags count', () => {
  assert.equal(tagVersion('v0.10.0'), '0.10.0');
  assert.equal(tagVersion('v1.0.0-beta.1'), undefined);
  assert.equal(tagVersion('latest'), undefined);
  assert.ok(newer('0.10.0', '0.9.9'));
  assert.ok(newer('1.0.0', '0.99.99'));
  assert.ok(!newer('0.4.0', '0.4.0'));
  assert.ok(!newer('0.3.9', '0.4.0'));
});

test('only this Mac’s archive and its checksum are picked', () => {
  const arm = readRelease(release(), 'arm64')!;
  assert.equal(arm.archive?.name, 'avec-0.4.1-darwin-arm64.tar.gz');
  assert.equal(arm.checksum?.name, 'avec-0.4.1-darwin-arm64.tar.gz.sha256');
  assert.equal(readRelease(release(), 'x64')!.archive?.name, 'avec-0.4.1-darwin-x64.tar.gz');
  // Without its checksum, an archive is not offered.
  const bare = release('v0.4.1', { assets: [asset('avec-0.4.1-darwin-arm64.tar.gz'), asset('avec-0.4.1-linux-arm64.tar.gz.sha256')] });
  assert.equal(readRelease(bare, 'arm64')!.archive, undefined);
});

test('drafts and pre-releases are skipped', () => {
  assert.equal(readRelease(release('v0.5.0', { prerelease: true })), undefined);
  assert.equal(readRelease(release('v0.5.0', { draft: true })), undefined);
  assert.equal(readRelease(release('v0.5.0-rc.1')), undefined);
});

test('downloads only come from this repository’s releases on GitHub', async () => {
  assert.ok(downloadAllowed('https://github.com/ocho-git/avec/releases/download/v0.4.1/a.tar.gz'));
  assert.ok(downloadAllowed('https://objects.githubusercontent.com/github-production-release-asset/1/a'));
  assert.ok(!downloadAllowed('https://github.com/someone/avec/releases/download/v0.4.1/a.tar.gz'));
  assert.ok(!downloadAllowed('http://github.com/ocho-git/avec/releases/download/v0.4.1/a.tar.gz'));
  assert.ok(!downloadAllowed('https://example.com/ocho-git/avec/releases/download/v0.4.1/a.tar.gz'));
  assert.ok(!downloadAllowed('https://github.com.example.com/ocho-git/avec/releases/download/v0.4.1/a'));
  // An asset elsewhere is not offered at all.
  const elsewhere = release('v0.4.1', { assets: [{ name: 'avec-0.4.1-darwin-arm64.tar.gz', browser_download_url: 'https://example.com/a.tar.gz' }, asset('avec-0.4.1-darwin-arm64.tar.gz.sha256')] });
  assert.equal(readRelease(elsewhere, 'arm64')!.archive, undefined);
  // A redirect to another host is refused before anything is fetched from it.
  const seen: string[] = [];
  const redirecting = (async (url: string) => {
    seen.push(String(url));
    return new Response(null, { status: 302, headers: { location: 'https://example.com/evil' } });
  }) as unknown as Fetch;
  const dir = temp();
  await assert.rejects(downloadRelease(readRelease(release(), 'arm64')!, dir, redirecting), /Refused to download from example\.com/);
  assert.ok(seen.every((url) => !url.includes('example.com')));
  assert.deepEqual(readdirSync(dir), []);
});

test('a download that does not match its checksum is refused, and nothing is kept', async () => {
  const body = Buffer.from('archive bytes');
  const good = createHash('sha256').update(body).digest('hex');
  const serve = (sum: string) => (async (url: string) => new Response(String(url).endsWith('.sha256') ? `${sum}  avec-0.4.1-darwin-arm64.tar.gz\n` : body)) as unknown as Fetch;
  const found = readRelease(release(), 'arm64')!;
  const dir = temp();
  // The checksum alone, whichever key this checkout holds: the key is passed, never read from release-key.ts here.
  const noKey = { publicKey: undefined };
  await assert.rejects(downloadRelease(found, dir, serve('0'.repeat(64)), undefined, noKey), /does not match its checksum/);
  assert.deepEqual(readdirSync(dir), []);
  // With a trusted key, a signed checksum that does not match is refused just the same.
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const signedRelease = readRelease(release('v0.4.1', { assets: ['avec-0.4.1-darwin-arm64.tar.gz', 'avec-0.4.1-darwin-arm64.tar.gz.sha256', 'avec-0.4.1-darwin-arm64.tar.gz.sha256.sig'].map(asset) }), 'arm64')!;
  const signedServe = (sum: string) => (async (url: string) => {
    const sums = `${sum}  avec-0.4.1-darwin-arm64.tar.gz\n`;
    if (String(url).endsWith('.sig')) return new Response(sign('sha256', Buffer.from(sums), key.privateKey).toString('base64'));
    return new Response(String(url).endsWith('.sha256') ? sums : body);
  }) as unknown as Fetch;
  const trusted = { publicKey: key.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
  await assert.rejects(downloadRelease(signedRelease, dir, signedServe('0'.repeat(64)), undefined, trusted), /does not match its checksum/);
  assert.deepEqual(readdirSync(dir), []);
  assert.ok(await downloadRelease(signedRelease, temp(), signedServe(good), undefined, trusted));
  const path = await downloadRelease(found, dir, serve(good), undefined, noKey);
  assert.deepEqual(readFileSync(path), body);
  assert.equal(readFileSync(`${path}.sha256`, 'utf8'), `${good}  avec-0.4.1-darwin-arm64.tar.gz\n`);
});

test('the answer is kept for an hour, across restarts, and asks with a generic user agent', async () => {
  const dir = temp();
  let now = 1_000_000;
  const { fetcher, calls } = github(release());
  const first = new UpdateChecker({ dir, install: installed, fetch: fetcher, now: () => now, env: {}, arch: 'arm64' });
  const status = await first.check();
  assert.deepEqual(status, { current: '0.4.0', latest: '0.4.1', available: true, notes: 'https://github.com/ocho-git/avec/releases/tag/v0.4.1', checkedAt: 1_000_000, kind: 'release' });
  assert.equal(calls[0]!.url, 'https://api.github.com/repos/ocho-git/avec/releases/latest');
  assert.equal(calls[0]!.agent, 'avec-update-check');
  // A restart half an hour later reads the saved answer.
  now += 1_800_000;
  const again = new UpdateChecker({ dir, install: installed, fetch: fetcher, now: () => now, env: {}, arch: 'arm64' });
  assert.equal((await again.check())?.latest, '0.4.1');
  assert.equal(calls.length, 1);
  // An hour after the last ask, it asks again: other Macs notice a new release within the hour.
  now += 1_800_000;
  await again.check();
  assert.equal(calls.length, 2);
  // An error is quiet: logged once, the last answer kept.
  const lines: string[] = [];
  const failing = new UpdateChecker({ dir: temp(), install: installed, fetch: github({}, 500).fetcher, env: {}, log: (line) => lines.push(line) });
  assert.equal(await failing.check(), undefined);
  await failing.check();
  assert.equal(lines.length, 1);
});

test('a failed ask an hour on keeps the answer from before', async () => {
  const dir = temp();
  let now = 1_000_000;
  let up = true;
  const { fetcher } = github(release());
  const flaky = (async (url: string, init?: RequestInit) => (up ? fetcher(url, init) : Promise.reject(new Error('offline')))) as unknown as Fetch;
  const checker = new UpdateChecker({ dir, install: installed, fetch: flaky, now: () => now, env: {}, arch: 'arm64', log: () => undefined });
  assert.equal((await checker.check())?.latest, '0.4.1');
  up = false;
  now += 3_600_000;
  const status = await checker.check();
  assert.equal(status?.latest, '0.4.1');
  assert.equal(status?.available, true);
  assert.equal(status?.checkedAt, 1_000_000, 'still the answer it had');
});

test('an Intel Mac told of a version with no download for it yet says so plainly, once in the log', async () => {
  const armOnly = release('v0.5.1', { assets: [asset('avec-0.5.1-darwin-arm64.tar.gz'), asset('avec-0.5.1-darwin-arm64.tar.gz.sha256')] });
  const lines: string[] = [];
  const checker = new UpdateChecker({ dir: temp(), install: installed, fetch: github(armOnly).fetcher, env: {}, arch: 'x64', log: (line) => lines.push(line) });
  const status = await checker.check();
  assert.equal(status?.available, false);
  assert.equal(status?.notHere, true);
  assert.equal(status?.arch, 'x64');
  await checker.check();
  assert.equal(lines.filter((l) => l.includes('0.5.1 is out, but not yet for Intel Macs')).length, 1);
  assert.equal(notHereLine('0.5.1', 'x64'), 'Avec 0.5.1 is out, but not yet for Intel Macs.');
  assert.equal(releaseLine(readRelease(armOnly, 'x64'), installed, 'x64'), 'Avec 0.5.1 is out, but not yet for Intel Macs.');
  assert.equal(releaseLine(readRelease(armOnly, 'arm64'), installed, 'arm64'), 'Avec 0.5.1 is available: run `avec update`.');
  // A git checkout updates by pulling: it is told either way.
  assert.equal(releaseLine(readRelease(armOnly, 'x64'), { version: '0.4.0', kind: 'source' }, 'x64'), 'Avec 0.5.1 is available: run `avec update`.');
  // The same version on an Apple silicon Mac is simply available.
  const arm = new UpdateChecker({ dir: temp(), install: installed, fetch: github(armOnly).fetcher, env: {}, arch: 'arm64' });
  assert.equal((await arm.check())?.notHere, undefined);
});

test('status and doctor ask GitHub afresh, and fall back to the daemon’s answer offline or when turned off', async () => {
  const { fetcher, calls } = github(release('v0.5.1'));
  assert.equal(await freshUpdateLine(undefined, { install: installed, fetch: fetcher, arch: 'arm64', env: {} }), 'Avec 0.5.1 is available: run `avec update`.');
  assert.equal(calls.length, 1, 'asked afresh, not the cached answer');
  assert.equal(await freshUpdateLine('Avec 0.4.1 is available: run `avec update`.', { install: { version: '0.5.1', kind: 'release' }, fetch: fetcher, arch: 'arm64', env: {} }), undefined, 'up to date now, whatever the daemon last heard');
  const offline = (async () => { throw new Error('offline'); }) as unknown as Fetch;
  assert.equal(await freshUpdateLine('cached line', { install: installed, fetch: offline, env: {} }), 'cached line');
  // Slow: the short timeout gives up and the cached answer is said.
  const slow = (async (_url: string, init?: RequestInit) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout'))))) as unknown as Fetch;
  const started = Date.now();
  assert.equal(await freshUpdateLine('cached line', { install: installed, fetch: slow, env: {}, timeoutMs: 50 }), 'cached line');
  assert.ok(Date.now() - started < 2000);
  assert.equal(await freshUpdateLine('cached line', { install: installed, fetch: fetcher, env: { AVEC_NO_UPDATE_CHECK: '1' } }), 'cached line');
});

test('AVEC_NO_UPDATE_CHECK=1 turns the check off', async () => {
  const { fetcher, calls } = github(release());
  const checker = new UpdateChecker({ dir: temp(), install: installed, fetch: fetcher, env: { AVEC_NO_UPDATE_CHECK: '1' } });
  checker.start();
  assert.equal(await checker.check(), undefined);
  assert.equal(calls.length, 0);
  checker.stop();
});

test('a release install and a git checkout are told apart', () => {
  const prefix = temp();
  const release = join(prefix, 'releases', 'avec-0.4.0-darwin-arm64-abcdef123456');
  mkdirSync(join(release, 'packages/plugin/.claude-plugin'), { recursive: true });
  writeFileSync(join(release, 'packages/plugin/.claude-plugin/plugin.json'), JSON.stringify({ version: '0.4.0' }));
  symlinkSync(release, join(prefix, 'current'));
  const found = thisInstall(join(prefix, 'current'));
  assert.equal(found.kind, 'release');
  assert.equal(found.version, '0.4.0');
  assert.equal(found.prefix, thisInstall(release).prefix);
  assert.equal(thisInstall().kind, 'source');
});

test('/update needs the owner key; /health says only whether there is a newer version', async () => {
  const dir = temp();
  const update = new UpdateChecker({ dir, install: installed, fetch: github(release()).fetcher, env: {}, arch: 'arm64' });
  await update.check();
  const daemon = await startDaemon({ port: 0, home: dir, tidyStills: false, update });
  try {
    const base = `http://127.0.0.1:${daemon.port}`;
    assert.equal((await fetch(`${base}/update`)).status, 403);
    const owned = await (await fetch(`${base}/update`, { headers: { 'x-avec-owner': daemon.ownerKey } })).json();
    assert.equal(owned.latest, '0.4.1');
    assert.equal(owned.kind, 'release');
    const health = await (await fetch(`${base}/health`)).json();
    assert.deepEqual(health.update, { available: true, latest: '0.4.1' });
  } finally { await daemon.close(); }
});

test('avec update in a source checkout says what to do and changes nothing', async () => {
  const cli = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
  const home = temp();
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'update'], { env: { ...process.env, AVEC_HOME: home, AVEC_PORT: '1' } });
  assert.match(stdout, /^This Avec runs from its source: run `git pull` and `npm install` in .+, then `avec stop` and `avec start`\.\n$/);
  assert.deepEqual(readdirSync(home), []);
});
