import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import sharp from 'sharp';
import { startDaemon } from '../src/server.ts';
import { ShareLink, flushUnlinks } from '../src/share-link.ts';
import type { LogEntry } from '@avec/protocol';

const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 160; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); }
  assert.fail('Sharing did not reach the expected state');
};

test('button linking activates without restart and sends only the chosen project, including images', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-project-share-'));
  const forwarded: LogEntry[] = [], uploads: string[] = [];
  let approved = false, starts = 0, roomBase = '';
  const unlinks: string[] = [];
  let ownerAnswered = false;
  const streamDials: boolean[] = [];
  let releaseUpload!: () => void; const uploadGate = new Promise<void>(resolve => { releaseUpload = resolve; });
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    // An older room, slow to say it does not know this route: the share dials anyway, the stream only once welcomed.
    if (req.url === '/api/host/owner') { await new Promise((r) => setTimeout(r, 300)); ownerAnswered = true; return void res.writeHead(404).end(); }
    if (req.url === '/api/host/unlink') { unlinks.push(req.headers.authorization ?? ''); return void reply(200, {}); }
    if (req.url === '/api/link/start') { starts++; return void reply(200, { device: 'private-device', url: roomBase + '/link?code=abcd-1234', expires: Date.now() + 60000 }); }
    if (req.url === '/api/link/collect') return void reply(approved ? 200 : 202, approved ? { host: 'host_test', token: 'private-host', canvas: 'c_test' } : {});
    if (req.method === 'HEAD') return void res.writeHead(404).end();
    if (req.method === 'PUT') { await uploadGate; for await (const _ of req) {} uploads.push(req.url!); return void res.writeHead(200).end(); }
    res.writeHead(404).end();
  });
  const ws = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (req.url?.includes('/stream/')) { streamDials.push(ownerAnswered); return void socket.destroy(); }
    if (!req.url?.endsWith('/host')) return void socket.destroy();
    ws.handleUpgrade(req, socket, head, client => client.on('message', raw => {
      const message = JSON.parse(String(raw));
      if (message.t === 'host') client.send(JSON.stringify({ t: 'welcome', canvasId: 'c_test', head: 0, yours: 0, logId: 'test-room', workStatus: true }));
      if (message.t === 'forward') forwarded.push(...message.entries);
    }));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  roomBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const daemon = await startDaemon({ port: 0, home, rooms: roomBase, tidyStills: false });
  const base = `http://127.0.0.1:${daemon.port}`;
  const post = (path: string, origin?: string) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': daemon.ownerKey, ...(origin ? { origin } : {}) }, body: '{}' });
  const status = async (id = 'chosen') => (await fetch(`${base}/projects/${id}/share`, { headers: { 'x-avec-owner': daemon.ownerKey } })).json() as Promise<any>;
  try {
    const hashes: string[] = [];
    for (const [i, id] of ['chosen', 'private'].entries()) {
      daemon.store.append({ kind: 'system' }, { type: 'lane.registered', lane: { id, title: id, owner: daemon.me.id, repoRoot: '/missing/' + id, platform: 'web', branch: 'main', createdAt: 0 } });
      const image = await daemon.store.putStill(await sharp({ create: { width: 50, height: 50, channels: 3, background: i ? '#ff0000' : '#0000ff' } }).png().toBuffer());
      hashes.push(image.hash);
      daemon.store.append({ kind: 'system' }, { type: 'frame.captured', frame: { id: 'f_' + id, laneId: id, versionId: 'v_' + id, subject: { screenId: 'Home' }, source: 'web', title: id, image: { ...image, scale: 1 }, regions: [], capturedAt: 0 } });
    }
    assert.equal((await post('/projects/chosen/share/start', 'https://evil.example')).status, 403);
    assert.equal((await post('/projects/missing/share/start')).status, 404);
    assert.equal((await post('/projects/chosen/share/start')).status, 200);
    await post('/projects/chosen/share/start');
    await until(async () => (await status()).phase === 'waiting');
    assert.equal(starts, 1, 'double clicks reuse the pending link');
    assert.ok(!JSON.stringify(await status()).includes('private-device'));
    assert.equal((await post('/projects/private/share/start')).status, 409);
    approved = true;
    await until(() => forwarded.length === 1);
    // The simulator's stream dials only once the room has welcomed the share, never while the room is still asked.
    await until(() => streamDials.length > 0);
    assert.ok(streamDials.every((answered) => answered), 'no stream before the room answered');
    assert.equal(forwarded[0]!.op.type, 'lane.registered', 'project details arrive while the first picture is still uploading');
    releaseUpload();
    // The project, its picture, and the project again, now naming the repository's canvas.
    await until(async () => (await status()).connected === true && forwarded.length === 3);
    assert.equal((await status('private')).phase, 'idle', 'another project may be shared beside it, by a link of its own');
    assert.ok(!JSON.stringify(await status()).includes('private-host'));
    assert.deepEqual(forwarded.map(e => e.op.type).sort(), ['frame.captured', 'lane.registered', 'lane.registered']);
    assert.equal(forwarded.filter(e => e.op.type === 'lane.registered').map(e => (e.op as { lane: { repo?: string } }).lane.repo).at(-1), 'c_test', 'the project names its repository’s canvas');
    assert.ok(uploads.some(path => path.includes(hashes[0]!)));
    assert.ok(!uploads.some(path => path.includes(hashes[1]!)), 'private screenshots never upload');
    assert.equal(JSON.parse(readFileSync(join(home, 'share.json'), 'utf8')).laneId, 'chosen');
    assert.equal(statSync(join(home, 'share.json')).mode & 0o777, 0o600);
    assert.ok((await fetch(base + '/health')).ok, 'same daemon remains available');
    await post('/projects/chosen/share/stop');
    assert.equal((await status()).phase, 'idle');
    assert.equal(daemon.share, undefined);
    assert.equal(JSON.parse(readFileSync(join(home, 'share.json'), 'utf8')).paused, true);
    await post('/projects/chosen/share/start');
    await until(async () => (await status()).connected === true);
    assert.equal(starts, 1, 'resume keeps the original room identity');
    // To a canvas of its own: the old link is closed in the room with its own secret, forgotten here, and a new one
    // is asked for a new canvas.
    approved = false;
    await fetch(base + '/projects/chosen/share/start', { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': daemon.ownerKey }, body: JSON.stringify({ own: true }) });
    await until(async () => (await status()).phase === 'waiting');
    assert.equal(new URL((await status()).url).searchParams.get('new'), '1');
    assert.deepEqual(unlinks, ['Bearer private-host']);
    assert.equal(existsSync(join(home, 'share-chosen.json')), false);
    assert.equal(existsSync(join(home, 'unlink-pending.json')), false);
    await post('/projects/chosen/share/cancel');
  } finally {
    releaseUpload(); await daemon.close(); for (const client of ws.clients) client.terminate(); ws.close(); server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r())); rmSync(home, { recursive: true, force: true });
  }
});

test('cancelling or expiring a link never persists credentials or activates sharing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-share-cancel-'));
  let activated = false, release!: (r: Response) => void;
  const request = (() => new Promise<Response>(resolve => { release = resolve; })) as typeof fetch;
  const link = new ShareLink(home, 'https://avec.dev', () => { activated = true; }, request, 1);
  try {
    link.start('chosen'); link.cancel();
    release(Response.json({ device: 'secret', url: 'https://avec.dev/link?code=abcd-1234', expires: Date.now() + 60000 }));
    await new Promise(r => setTimeout(r, 10));
    assert.equal(link.state.phase, 'idle'); assert.equal(activated, false);
    assert.equal(existsSync(join(home, 'share.json')), false);
    const expired = new ShareLink(home, 'https://avec.dev', () => { activated = true; }, (async () => Response.json({ device: 'secret', url: 'https://avec.dev/link', expires: 0 })) as typeof fetch, 1);
    expired.start('chosen'); await until(() => expired.state.phase === 'error');
    assert.equal(activated, false); expired.cancel();
  } finally { link.cancel(); rmSync(home, { recursive: true, force: true }); }
});

test('a link says which repository its project is, and one to a canvas of its own asks for a new canvas', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const repo = mkdtempSync(join(tmpdir(), 'avec-link-repo-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env });
  writeFileSync(join(repo, 'a'), 'a');
  execFileSync('git', ['add', '-A'], { cwd: repo, env });
  execFileSync('git', ['commit', '-qm', 'one'], { cwd: repo, env });
  const bodies: Record<string, unknown>[] = [];
  const request = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/api/link/start')) {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ device: 'd', url: 'http://127.0.0.1:9/link?code=abcd-1234', expires: Date.now() + 60_000 }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 202 });
  }) as typeof fetch;
  const link = new ShareLink(repo, 'http://127.0.0.1:9', () => undefined, request, 20);
  try {
    link.start('lane_a', 'c_named', repo);
    await until(() => link.state.phase === 'waiting');
    assert.match(JSON.stringify(bodies[0]?.repo), /^\{"roots":\["[0-9a-f]{64}"\]\}$/);
    assert.equal(new URL((link.state as { url: string }).url).searchParams.get('canvas'), 'c_named');
    link.cancel();
    link.start('lane_a', 'c_named', repo, true);
    await until(() => link.state.phase === 'waiting');
    const url = new URL((link.state as { url: string }).url);
    assert.equal(url.searchParams.get('new'), '1');
    assert.equal(url.searchParams.get('canvas'), null, 'not the canvas it was on');
  } finally {
    link.cancel();
    rmSync(repo, { recursive: true, force: true });
  }
});

test('a project sent to a canvas of its own forgets its old link, so it is never resumed there; other projects keep theirs', async () => {
  const { forgetShareConfig, projectShare, saveShareConfig, savedShares } = await import('../src/share-link.ts');
  const home = mkdtempSync(join(tmpdir(), 'avec-forget-'));
  try {
    saveShareConfig(home, { laneId: 'lane_b', url: 'http://x', canvasId: 'c1', host: 'host_b', token: 'tb' });
    saveShareConfig(home, { laneId: 'lane_a', url: 'http://x', canvasId: 'c1', host: 'host_a', token: 'ta' });
    forgetShareConfig(home, 'lane_a');
    assert.equal(projectShare(home, 'lane_a'), undefined);
    assert.equal(existsSync(join(home, 'share.json')), false, 'nor the old single file, which named it last');
    assert.deepEqual(savedShares(home).map((c) => c.laneId), ['lane_b']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('to its own canvas: a waiting ask is asked anew with new=1, and the old link is closed in the background, kept to close later, for a month at most', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'avec-own-canvas-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let starts = 0, roomCloses = false, release: (() => void) | undefined;
  const unlinked: string[] = [];
  const request = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const reply = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (path === '/api/link/start') { starts++; return reply(200, { device: 'd', url: `https://room.test/link?code=c${starts}`, expires: Date.now() + 60_000 }); }
    if (path === '/api/link/collect') return reply(202);
    if (path === '/api/host/unlink') {
      // The room is slow to answer: the share does not wait for it.
      await new Promise<void>((r) => { release = r; });
      // A room that cannot close it answers non-2xx (502, or 401 from one before this route).
      if (!roomCloses) return reply(502);
      unlinked.push(new Headers(init?.headers).get('authorization')!);
      return reply(200);
    }
    return reply(404);
  }) as typeof fetch;
  const link = new ShareLink(home, 'https://room.test', () => undefined, request, 60_000);
  const url = () => (link.state.phase === 'waiting' ? new URL(link.state.url) : undefined);
  link.start('app', 'c_old');
  await until(() => link.state.phase === 'waiting');
  assert.equal(url()!.searchParams.get('new'), null);
  // Asked for its own canvas while the first ask still waits: asked anew, for a new canvas, naming none.
  const old = { laneId: 'app', url: 'https://room.test', canvasId: 'c_old', host: 'host_old', token: 'old-secret' };
  link.start('app', 'c_old', undefined, true, old);
  await until(() => starts === 2 && link.state.phase === 'waiting');
  assert.ok(release, 'the old link is being closed');
  assert.equal(url()!.searchParams.get('new'), '1', 'the new ask did not wait for the room to close the old link');
  assert.equal(url()!.searchParams.get('canvas'), null);
  // The room could not close it: kept, private to this Mac, dated, and said.
  release!();
  await link.closingOld;
  assert.equal(link.state.phase === 'waiting' && link.state.oldLinkOpen, true);
  const kept = join(home, 'unlink-pending.json');
  assert.equal(statSync(kept).mode & 0o777, 0o600);
  const entries = JSON.parse(readFileSync(kept, 'utf8')) as { url: string; token: string; since: number }[];
  assert.deepEqual(entries.map(({ url, token }) => ({ url, token })), [{ url: 'https://room.test', token: 'old-secret' }]);
  assert.ok(Math.abs(entries[0]!.since - Date.now()) < 60_000);
  // Asked the same way again: it goes on, no third ask.
  link.start('app', undefined, undefined, true);
  assert.equal(starts, 2);
  // Each start tries the kept links again, in the background.
  await until(() => !!release);
  release!();
  await link.closingOld;
  // Next time it shares and the room answers: closed with its own secret, and forgotten.
  roomCloses = true;
  link.cancel();
  release = undefined;
  link.start('app', undefined, undefined, true);
  await until(() => !!release);
  release!();
  await link.closingOld;
  await until(() => starts === 3 && link.state.phase === 'waiting');
  assert.deepEqual(unlinked, ['Bearer old-secret']);
  assert.equal(existsSync(kept), false);
  assert.equal(link.state.phase === 'waiting' && link.state.oldLinkOpen, undefined);
  link.cancel();
  // A link kept over a month is let go untried; several are tried at once, not one after another.
  writeFileSync(kept, JSON.stringify([{ url: 'https://room.test', token: 'stale', since: Date.now() - 31 * 86_400_000 }, { url: 'https://room.test', token: 'a', since: Date.now() }, { url: 'https://room.test', token: 'b', since: Date.now() }, { url: 'https://room.test', token: 'move', host: 'host_m', move: true, since: Date.now() - 90 * 86_400_000 }]));
  const asked: string[] = [], said: string[] = [];
  const log = console.log;
  console.log = (line: string) => said.push(line);
  const together = flushUnlinks(home, (async (_: unknown, init?: RequestInit) => { asked.push(new Headers(init?.headers).get('authorization')!); await new Promise((r) => setTimeout(r, 50)); return new Response('{}', { status: 502 }); }) as typeof fetch);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(asked.sort(), ['Bearer a', 'Bearer b', 'Bearer move'], 'all asked before any answered; the stale one not at all, a lane’s move however old');
  console.log = log;
  assert.equal(await together, 3);
  assert.equal(said.filter((l) => /never closed by room\.test; no longer tried/.test(l)).length, 1, 'the dropped one is said, once');
  assert.deepEqual((JSON.parse(readFileSync(kept, 'utf8')) as { token: string }[]).map((u) => u.token), ['a', 'b', 'move']);
});

test('links given up before a restart are closed as the daemon starts, with no share asked for', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'avec-unlink-boot-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'unlink-pending.json'), JSON.stringify([{ url: 'https://room.test', token: 'kept', since: Date.now() }]));
  const asked: string[] = [];
  const request = (async (input: string | URL | Request, init?: RequestInit) => { asked.push(`${new URL(String(input)).pathname} ${new Headers(init?.headers).get('authorization')}`); return new Response('{}', { status: 200 }); }) as typeof fetch;
  const link = new ShareLink(home, 'https://room.test', () => undefined, request);
  await link.closingOld;
  assert.deepEqual(asked, ['/api/host/unlink Bearer kept']);
  assert.equal(existsSync(join(home, 'unlink-pending.json')), false);
  assert.equal(link.state.phase, 'idle');
});
