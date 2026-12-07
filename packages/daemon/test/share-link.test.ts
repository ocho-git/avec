import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import sharp from 'sharp';
import { startDaemon } from '../src/server.ts';
import { ShareLink } from '../src/share-link.ts';
import type { LogEntry } from '@avec/protocol';

const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 160; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); }
  assert.fail('Sharing did not reach the expected state');
};

test('button linking activates without restart and sends only the chosen project, including images', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-project-share-'));
  const forwarded: LogEntry[] = [], uploads: string[] = [];
  let approved = false, starts = 0, roomBase = '';
  let releaseUpload!: () => void; const uploadGate = new Promise<void>(resolve => { releaseUpload = resolve; });
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/api/link/start') { starts++; return void reply(200, { device: 'private-device', url: roomBase + '/link?code=abcd-1234', expires: Date.now() + 60000 }); }
    if (req.url === '/api/link/collect') return void reply(approved ? 200 : 202, approved ? { host: 'host_test', token: 'private-host', canvas: 'c_test' } : {});
    if (req.method === 'HEAD') return void res.writeHead(404).end();
    if (req.method === 'PUT') { await uploadGate; for await (const _ of req) {} uploads.push(req.url!); return void res.writeHead(200).end(); }
    res.writeHead(404).end();
  });
  const ws = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.endsWith('/host') || req.url.includes('/stream/')) return void socket.destroy();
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
    await post('/projects/chosen/share/stop');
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
