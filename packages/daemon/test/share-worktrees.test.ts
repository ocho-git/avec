// A shared project's worktree lanes go to its canvas with it, as lanes of it (share.ts `sharesWorktrees`): new ones as
// they come, a retired one as it leaves, ones from before once. Never another project's, another Mac's, or a clone's.
// With the setting off, only through a link of their own. A paused share sends nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { WebSocketServer } from 'ws';
import type { Lane, LogEntry } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-sharewt-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function repo(name: string): string {
  const dir = join(temp('repo'), name);
  mkdirSync(dir);
  sh(dir, 'git', 'init', '-q', '-b', 'main'); sh(dir, 'git', 'config', 'user.email', 't@l'); sh(dir, 'git', 'config', 'user.name', 'T');
  writeFileSync(join(dir, 'index.html'), '<h1>Hi</h1>');
  sh(dir, 'git', 'add', '-A'); sh(dir, 'git', 'commit', '-q', '-m', 'First');
  return dir;
}
const wait = async (what: string, check: () => boolean) => { for (let i = 0; i < 300; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 25)); } assert.fail(`never: ${what}`); };

/** A room that welcomes the Mac and keeps what it forwards, skipping numbers it holds as the real room does. */
async function fakeRoom() {
  const got: LogEntry[] = [];
  const dialled: string[] = [];
  let upTo = 0;
  const server = createServer((req, res) => { res.writeHead(404).end(); });
  const ws = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.endsWith('/host')) return void socket.destroy();
    dialled.push(String(req.headers.authorization ?? ''));
    ws.handleUpgrade(req, socket, head, (client) => client.on('message', (raw) => {
      const message = JSON.parse(String(raw));
      if (message.t === 'host') client.send(JSON.stringify({ t: 'welcome', canvasId: 'c_p', head: 0, yours: upTo, logId: 'room', workStatus: true }));
      if (message.t === 'forward') for (const e of message.entries as LogEntry[]) if (e.seq > upTo) { upTo = e.seq; got.push(e); }
    }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { got, dialled, url, close: () => { ws.close(); server.close(); }, lanes: () => got.flatMap((e) => (e.op.type === 'lane.registered' ? [e.op.lane] : [])) };
}

type Daemon = Awaited<ReturnType<typeof startDaemon>>;
const lanesAt = async (d: Daemon, cwd: string) => (await (await fetch(`http://127.0.0.1:${d.port}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey }, body: JSON.stringify({ cwd }) })).json()) as Lane;
const shareFile = (home: string, laneId: string, url: string, extra: object = {}) => writeFileSync(join(home, `share-${laneId}.json`), JSON.stringify({ laneId, url, canvasId: 'c_p', host: 'h_me', token: 'tok', ...extra }), { mode: 0o600 });

test('a shared project carries its worktree lanes: new ones, retired ones, and only its own', async () => {
  const room = await fakeRoom();
  const main = repo('AutoIQ'), other = repo('Coin'), home = temp('home');
  const clone = join(temp('clone'), 'AutoIQ');
  sh(temp('x'), 'git', 'clone', '-q', main, clone);
  const wt = (from: string, name: string) => { const dir = join(temp('wts'), name); sh(from, 'git', 'worktree', 'add', '-q', '-b', name, dir); return dir; };
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane, before: Lane, coinWt: Lane, cloned: Lane;
  try {
    project = await lanesAt(d, main);
    before = await lanesAt(d, wt(main, 'before'));
    await lanesAt(d, other);
    coinWt = await lanesAt(d, wt(other, 'coin-wt'));
    cloned = await lanesAt(d, clone);
    shareFile(home, project.id, room.url);
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await wait('the project and its worktree', () => room.lanes().some((l) => l.id === before.id));
    const up = room.lanes();
    assert.equal(up.find((l) => l.id === project.id)?.project, undefined);
    assert.equal(up.find((l) => l.id === before.id)?.project, project.id, 'as a lane of the project');
    assert.ok(room.got.some((e) => e.op.type === 'version.created' && e.op.version.laneId === before.id), 'with its versions');
    for (const l of up) assert.ok(!l.repoRoot.includes('/'), 'no local path leaves the Mac');
    // A new worktree joins as it appears.
    const later = await lanesAt(d, wt(main, 'later'));
    await wait('the new worktree', () => room.lanes().some((l) => l.id === later.id));
    // A retired one leaves.
    sh(main, 'git', 'worktree', 'remove', '--force', later.repoRoot);
    d.lanes.retireGone();
    await wait('its leaving', () => room.lanes().some((l) => l.id === later.id && !!l.retiredAt));
    // Never another project's lane, its worktree, or a second clone.
    await new Promise((r) => setTimeout(r, 300));
    const ids = new Set(room.got.flatMap((e) => ('laneId' in e.op ? [e.op.laneId] : e.op.type === 'lane.registered' ? [e.op.lane.id] : e.op.type === 'version.created' ? [e.op.version.laneId] : [])));
    for (const id of [coinWt.id, coinWt.project!, cloned.id]) assert.equal(ids.has(id), false, `${id} stays off this canvas`);
  } finally { await d.close(); room.close(); }
});

test('with the setting off only the project goes up; turned on, worktrees from before catch up once; paused, nothing', async () => {
  const room = await fakeRoom();
  const main = repo('AutoIQ'), home = temp('home');
  const wtDir = join(temp('wts'), 'feature');
  sh(main, 'git', 'worktree', 'add', '-q', '-b', 'feature', wtDir);
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane, lane: Lane;
  try {
    project = await lanesAt(d, main);
    lane = await lanesAt(d, wtDir);
    shareFile(home, project.id, room.url, { shareWorktrees: false });
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await wait('the project', () => room.lanes().some((l) => l.id === project.id));
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(room.lanes().some((l) => l.id === lane.id), false, 'opt-in: the worktree stays off');
    const pane = (await (await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/share`, { headers: { 'x-avec-owner': d.ownerKey } })).json()) as { of?: { carried?: true } };
    assert.equal(pane.of?.carried, undefined, 'and its pane offers its own link');
  } finally { await d.close(); }
  // Turned on: the worktree's past goes up once, under new numbers, and is not sent twice.
  shareFile(home, project.id, room.url);
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await wait('the worktree caught up', () => room.lanes().some((l) => l.id === lane.id && l.project === project.id));
    assert.ok(room.got.some((e) => e.op.type === 'version.created' && e.op.version.laneId === lane.id));
    const pane = (await (await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/share`, { headers: { 'x-avec-owner': d.ownerKey } })).json()) as { of?: { carried?: true } };
    assert.equal(pane.of?.carried, true, 'its pane says it is on the project’s canvas');
    const stop = await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/share/stop`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey }, body: '{}' });
    assert.equal(stop.status, 409, 'nothing of its own to stop');
  } finally { await d.close(); }
  const count = room.got.length;
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try { await new Promise((r) => setTimeout(r, 500)); assert.equal(room.got.length, count, 'a restart sends nothing again'); } finally { await d.close(); }
  // Paused: nothing of the project or its worktrees, even a new one.
  shareFile(home, project.id, room.url, { paused: true });
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await lanesAt(d, (() => { const dir = join(temp('wts'), 'paused'); sh(main, 'git', 'worktree', 'add', '-q', '-b', 'paused', dir); return dir; })());
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(room.got.length, count);
  } finally { await d.close(); room.close(); }
});

test('with the setting off, a worktree is added through the project’s one link, and taken off without touching the project', async () => {
  const room = await fakeRoom();
  const main = repo('AutoIQ'), home = temp('home');
  const wtDir = join(temp('wts'), 'feature');
  sh(main, 'git', 'worktree', 'add', '-q', '-b', 'feature', wtDir);
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane, lane: Lane;
  try {
    project = await lanesAt(d, main);
    lane = await lanesAt(d, wtDir);
    shareFile(home, project.id, room.url, { shareWorktrees: false });
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const at = `http://127.0.0.1:${d.port}`, headers = { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey };
    const pane = async () => ((await (await fetch(`${at}/projects/${lane.id}/share`, { headers })).json()) as { of?: { carried?: true; auto?: true } }).of;
    await wait('the project', () => room.lanes().some((l) => l.id === project.id));
    assert.deepEqual([(await pane())?.carried, (await pane())?.auto], [undefined, undefined]);
    assert.equal((await fetch(`${at}/projects/${lane.id}/share/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403, 'its owner’s only');
    assert.equal((await fetch(`${at}/projects/${lane.id}/share/start`, { method: 'POST', headers, body: '{}' })).status, 200);
    await wait('the added worktree', () => room.lanes().some((l) => l.id === lane.id && l.project === project.id));
    const config = () => JSON.parse(readFileSync(join(home, `share-${project.id}.json`), 'utf8')) as { worktrees?: string[]; paused?: boolean; token: string };
    assert.deepEqual(config().worktrees, [lane.id]);
    assert.equal((await pane())?.carried, true);
    assert.equal(existsSync(join(home, `share-${lane.id}.json`)), false, 'no link of its own');
    assert.ok(room.dialled.every((auth) => auth === 'Bearer tok'), 'one link, one name for this Mac there');
    // Taken off: the project goes on sharing, unpaused, with the same link.
    assert.equal((await fetch(`${at}/projects/${lane.id}/share/stop`, { method: 'POST', headers, body: '{}' })).status, 200);
    assert.equal(config().worktrees, undefined);
    assert.equal(config().paused, undefined);
    assert.equal(config().token, 'tok');
    assert.equal((await pane())?.carried, undefined);
    const count = room.got.length;
    const later = await lanesAt(d, (() => { const dir = join(temp('wts'), 'later'); sh(main, 'git', 'worktree', 'add', '-q', '-b', 'later', dir); return dir; })());
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(room.got.slice(count).some((e) => e.op.type === 'lane.registered' && (e.op.lane.id === later.id || e.op.lane.id === lane.id)), false, 'nothing of worktrees not added');
  } finally { await d.close(); room.close(); }
});
