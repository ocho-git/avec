// The daemon's sharing against the room's rules, over real sockets. The room here is a stand-in for the Durable
// Object shell: the same core, with Node's server around it.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { WebSocketServer, type WebSocket } from 'ws';
import { Lanes, Share, Store, forLog, type ShareConfig } from '@avec/daemon';
import { parseClientMessage, type Frame, type Lane, type LogEntry, type Op } from '@avec/protocol';
import { Room, type Person, type RoomStorage } from '../src/core.ts';

const jip: Person = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Person = { kind: 'person', id: 'p_anna', name: 'Anna' };
const secret = 'test-secret';

const kept: LogEntry[] = [];
const storage: RoomStorage = { load: () => kept, append: (entry) => void kept.push(entry), logId: () => 'log-1' };
const room = new Room('c1', storage);
const pictures = new Map<string, number>();
const builds = new Map<string, Buffer>();
const hosts = new Set<WebSocket>();
let http: Server, config: ShareConfig, home: string, store: Store, lanes: Lanes;

const until = async (what: () => boolean, message: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(what(), message);
};
/** A person does something in the room, as the Durable Object would handle it. */
const person = (op: Op, who: Person = anna) => {
  const { reply, entry } = room.propose(who, 'p', op, () => false);
  assert.equal(reply.t, 'ack', JSON.stringify(reply));
  for (const ws of hosts) ws.send(JSON.stringify(room.deliver({ kind: 'host', host: 'host_mac', owner: jip }, [entry!])));
};
const comment = (id: string, text: string): Op => ({
  type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: 'lane_zwaailicht', screenId: 'Menu' }, status: 'open', createdAt: 0 },
  comment: { id: `c_${id}`, threadId: `th_${id}`, author: { kind: 'system' }, text, mentions: [], createdAt: 0 },
});

/** Pictures the stand-in refuses to store, by hash. */
const failing = new Set<string>();
/** Whether the stand-in keeps details of stills, as a newer Worker does; off, it answers 404 as an older one. */
let detailsKept = false;
const details = new Set<string>();
/** Details the stand-in refuses as a Worker refuses bad ones (400), and how often each was offered. */
let detailsRefused = false;
const detailPuts = new Map<string, number>();
/** Sent once, ahead of the next welcome. */
let stray: object | undefined;
/** Who `/api/host/owner` says the Mac is linked for; 'revoked' answers 401. And how often a Mac tried to join. */
let linkedFor: { id: string; name: string; email?: string } | 'revoked' = { id: 'p_jip', name: 'Jip' };
let joins = 0;
/** What `/api/host/owner` says of the asking project's repository, and the claim and name it was sent. */
let repoAnswer: string | undefined;
/** How often a Mac asked `/api/host/owner`; down: the stand-in answers it 503, as a slow or broken room might. */
let ownerAsks = 0;
let ownerDown = false;
/** How long the stand-in takes to answer `/api/host/owner`. */
let ownerDelay = 0;
/** Whether the stand-in says the project is related all the same (with 'other'), and the all-refs claim it was sent. */
let relatedAnswer = false;
let repoAllSent: string | undefined;
/** Whether the stand-in lets a linked Mac (a token, no dev headers) in, as the real room does. Off: it drops them. */
let acceptLinked = false;
let repoSent: { repo?: string; project?: string } = {};
/** Whom the stand-in's welcome names as the Mac's owner. */
let welcomeAs: Person = jip;

before(async () => {
  const allowed = (headers: Record<string, unknown>) => headers.authorization === `Bearer ${secret}`;
  http = createServer(async (req, res) => {
    if (req.url === '/api/host/owner') {
      ownerAsks++;
      if (ownerDelay) await new Promise((r) => setTimeout(r, ownerDelay));
      if (ownerDown) return void res.writeHead(503).end();
      if (!allowed(req.headers) || linkedFor === 'revoked') return void res.writeHead(401).end();
      repoSent = { repo: req.headers['x-avec-repo'] as string | undefined, project: req.headers['x-avec-project'] as string | undefined };
      repoAllSent = req.headers['x-avec-repo-all'] as string | undefined;
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ canvas: 'c1', owner: linkedFor, ...(repoAnswer ? { repo: repoAnswer } : {}), ...(relatedAnswer && repoAnswer === 'other' ? { related: true } : {}) }));
    }
    const build = /^\/c\/c1\/builds\/(v_[A-Za-z0-9]+)(?:\?host=[A-Za-z0-9_]+)?$/.exec(req.url ?? '')?.[1];
    if (build) {
      if (!allowed(req.headers)) return void res.writeHead(401).end();
      if (req.method === 'PUT') {
        const parts: Buffer[] = [];
        for await (const chunk of req) parts.push(chunk as Buffer);
        builds.set(build, Buffer.concat(parts));
        return void res.writeHead(200).end();
      }
      const zip = builds.get(build);
      return void (zip ? res.writeHead(200, { 'content-type': 'application/zip' }).end(zip) : res.writeHead(404).end());
    }
    const detail = /^\/c\/c1\/details\/([0-9a-f]{32})$/.exec(req.url ?? '')?.[1];
    if (detail && detailsKept && allowed(req.headers)) {
      if (req.method === 'HEAD') return void res.writeHead(details.has(detail) ? 200 : 404).end();
      for await (const _ of req) { /* drained */ }
      detailPuts.set(detail, (detailPuts.get(detail) ?? 0) + 1);
      if (detailsRefused) return void res.writeHead(400).end();
      details.add(detail);
      return void res.writeHead(200).end();
    }
    const key = /^\/c\/c1\/images\/([0-9a-f]{32}(?:@\d+)?)$/.exec(req.url ?? '')?.[1];
    if (!key || !allowed(req.headers)) return void res.writeHead(key ? 401 : 404).end();
    if (req.method === 'PUT' && failing.has(key.slice(0, 32))) return void res.writeHead(500).end();
    if (req.method === 'HEAD') return void res.writeHead(pictures.has(key) ? 200 : 404).end();
    let size = 0;
    for await (const chunk of req) size += (chunk as Buffer).length;
    pictures.set(key, size);
    res.writeHead(200).end();
  });
  const sockets = new WebSocketServer({ noServer: true });
  http.on('upgrade', (req, socket, head) => {
    joins++;
    if (req.url !== '/c/c1/host' || !allowed(req.headers) || (req.headers['x-avec-host'] !== 'host_mac' && !acceptLinked)) return void socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => {
      hosts.add(ws);
      ws.on('close', () => hosts.delete(ws));
      ws.on('message', (raw) => {
        if (String(raw) === 'ping') return void ws.send('pong');
        const message = parseClientMessage(String(raw));
        if (message?.t === 'host') {
          // A broadcast that overtakes the welcome, as a busy room can send one.
          if (stray) { ws.send(JSON.stringify(stray)); stray = undefined; }
          for (const answer of room.hostHello('host_mac', message.have, welcomeAs)) ws.send(JSON.stringify(answer));
        }
        else if (message?.t === 'forward') ws.send(JSON.stringify(room.forward('host_mac', jip, message.entries).reply));
        else if (message?.t === 'listening') room.setListening('host_mac', message.lanes);
      });
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', () => resolve()));
  const port = (http.address() as { port: number }).port;
  config = { url: `http://127.0.0.1:${port}`, canvasId: 'c1', host: 'host_mac', dev: { secret, owner: { id: 'p_jip', name: 'Jip' } } };
  home = mkdtempSync(join(tmpdir(), 'avec-share-'));
  store = new Store(home);
  store.setMeta('macOwner', 'p_jip'); // Its owner said so on its own page.
  lanes = new Lanes(store);
});

after(async () => {
  store.close();
  http.closeAllConnections();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  rmSync(home, { recursive: true, force: true });
});

test('the Mac\'s log goes up with its pictures first, and a comment made in the room comes down', async () => {
  const lane: Lane = { id: 'lane_zwaailicht', title: 'zwaailicht', platform: 'ios', repoRoot: '/Users/jip/Developer/zwaailicht', branch: 'main', owner: 'p_local', createdAt: 0 };
  store.append({ kind: 'system' }, { type: 'lane.registered', lane });
  store.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_first1', laneId: 'lane_zwaailicht', n: 1, kind: 'commit', tree: 't', files: [], summary: 'First', createdAt: 0 } });
  const png = await sharp({ create: { width: 900, height: 1800, channels: 3, background: '#bf423c' } }).png().toBuffer();
  const still = await store.putStill(png);
  const frame: Frame = { id: 'f_000001', laneId: 'lane_zwaailicht', versionId: 'v_first1', subject: { screenId: 'Menu', stateId: 'default' }, source: 'preview', title: 'Menu', image: { ...still, scale: 3 }, regions: [], capturedAt: 0 };
  store.append({ kind: 'system' }, { type: 'frame.captured', frame });

  const share = new Share(store, lanes, config);
  share.start();
  try {
  await until(() => room.head === 3, 'the three entries reach the room');
  assert.deepEqual([...pictures.keys()].sort(), [still.hash, `${still.hash}@160`, `${still.hash}@320`, `${still.hash}@640`].sort(), 'full size and the narrower copies');
  assert.equal(room.state.lanes['lane_zwaailicht']!.repoRoot, 'zwaailicht', 'no path leaves the Mac');
  assert.equal(room.state.lanes['lane_zwaailicht']!.owner, 'p_jip');
  assert.ok(share.status.connected);

  person(comment('anna001', '@claude the title is cramped'));
  await until(() => store.state.comments['c_anna001'] !== undefined, 'the comment comes down');
  assert.deepEqual(store.state.comments['c_anna001']!.author, anna);
  assert.equal(store.roomHeadOf('c1'), 4);
  assert.equal(room.head, 4, 'it is not sent back up');
  // Anna may not prompt this Mac's agents, so her comment is held. The owner's own, made in the room, is not:
  // the room told this Mac who its owner is there.
  assert.deepEqual(lanes.here.host, 'host_mac');
  assert.equal(lanes.waitingFor('lane_zwaailicht').length, 0, 'held for the owner');
  person(comment('jipp001', '@claude tidy the footer'), jip);
  await until(() => store.state.comments['c_jipp001'] !== undefined, 'the owner\'s comment comes down');
  assert.deepEqual(lanes.waitingFor('lane_zwaailicht').map((c) => c.id), ['c_jipp001'], 'and waits for the agent, like one made on the Mac');
  } finally {
    share.stop();
  }
});

test('after time apart both sides catch up, and nothing arrives twice', async () => {
  // The Mac was closed. Meanwhile: a turn on the Mac, and another comment in the room.
  store.append({ kind: 'agent', agent: 'claude', laneId: 'lane_zwaailicht', sessionId: 's1' }, { type: 'turn.started', turnId: 'turn_000001', laneId: 'lane_zwaailicht', sessionId: 's1' });
  store.append({ kind: 'agent', agent: 'claude', laneId: 'lane_zwaailicht', sessionId: 's1' }, { type: 'turn.ended', laneId: 'lane_zwaailicht', sessionId: 's1', summary: 'Gave the title room.' });
  const { entry } = room.propose(anna, 'p', comment('anna002', 'and the icon is off centre'), () => false);
  assert.ok(entry);
  const before = pictures.size, local = store.state.seq;

  const share = new Share(new Store(home), lanes, config); // A fresh daemon over the same folder.
  share.start();
  try {
    await until(() => room.head === 8 && share.status.have === 6, 'both sides have everything');
  } finally {
    share.stop();
  }
  assert.equal(pictures.size, before, 'no picture is sent again');
  assert.deepEqual(kept.map((e) => e.op.type), ['lane.registered', 'version.created', 'frame.captured', 'thread.opened', 'thread.opened', 'thread.opened', 'turn.started', 'turn.ended']);
  assert.deepEqual(kept.filter((e) => e.origin).map((e) => e.origin!.seq), [1, 2, 3, 4, 5], 'the Mac\'s own entries, by this room\'s count for it: its log\'s 4 and 5 were comments from the room, and leave no gap');
  assert.ok(local < 8);
});

test('a Mac that moves to another room starts from nothing there', async () => {
  const fresh = new Store(home);
  assert.equal(fresh.roomHeadOf('c1'), 6, 'what it had of the first room');
  assert.equal(fresh.enterRoom('log-1', 'c1'), false, 'the same room: carry on');
  assert.equal(fresh.enterRoom('log-2', 'c1'), true);
  assert.equal(fresh.roomHeadOf('c1'), 0);
  assert.equal(new Store(home).roomHeadOf('c1'), 0, 'and that is remembered');
  assert.ok(fresh.copyDown({ seq: 1, at: 1, actor: anna, op: { type: 'thread.resolved', threadId: 'th_anna001' } }, 'c1'), 'the new room\'s first entry is taken');
});

test('a build is published once and comes back whole on another Mac', async () => {
  // A stand-in for a built app: a folder with a file in it.
  const app = join(home, 'Zwaailicht.app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'Info.plist'), '<plist>zwaailicht</plist>');
  const mine = new Store(home);
  const share = new Share(mine, lanes, config);
  share.start();
  try {
    await until(() => share.status.connected, 'connected');
    await share.publishBuild('lane_zwaailicht', 'v_first1', app, 'com.ocho.zwaailicht');
    assert.equal(builds.size, 1);
    assert.equal(mine.state.builds['lane_zwaailicht']!.bundleId, 'com.ocho.zwaailicht');
    await until(() => room.state.builds['lane_zwaailicht'] !== undefined, 'the room hears there is a build');
    await share.publishBuild('lane_zwaailicht', 'v_first1', app, 'com.ocho.zwaailicht');
    assert.equal([...mine.since(0)].filter((e) => e.op.type === 'build.published').length, 1, 'the same build is not sent twice');

    const pulled = await share.fetchBuild('lane_zwaailicht');
    try {
      assert.equal(pulled.bundleId, 'com.ocho.zwaailicht');
      assert.ok(existsSync(join(pulled.app, 'Info.plist')));
      assert.equal(readFileSync(join(pulled.app, 'Info.plist'), 'utf8'), '<plist>zwaailicht</plist>');
    } finally {
      rmSync(pulled.dir, { recursive: true, force: true });
    }
    await assert.rejects(share.fetchBuild('lane_nonexist'), /no build to pull/);
    // The room's copy changed after it was published: refused, nothing unpacked.
    assert.match(mine.state.builds['lane_zwaailicht']!.sha256 ?? '', /^[0-9a-f]{64}$/);
    const kept = builds.get('v_first1')!;
    builds.set('v_first1', Buffer.concat([kept, Buffer.from('tampered')]));
    await assert.rejects(share.fetchBuild('lane_zwaailicht'), /not the one its Mac published/);
    builds.set('v_first1', kept);
  } finally {
    share.stop();
  }
});

test('a Mac is told when the room refuses one of its entries, and says why in its log', async () => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.join(' '));
  const mine = new Store(home); // As the daemon would open the folder now.
  const share = new Share(mine, new Lanes(mine), config);
  share.start();
  try {
    await until(() => share.status.connected && !share.status.syncing, 'caught up');
    const bad = mine.append({ kind: 'agent', agent: 'claude', laneId: 'lane_zwaailicht', sessionId: 's9' }, { type: 'turn.started', turnId: 'turn 9', laneId: 'lane_zwaailicht', sessionId: 's9' });
    await until(() => share.status.refused?.seq === bad.seq, 'the refusal reaches the Mac');
    assert.match(share.status.refused!.reason, /turn\.started with a missing or wrong field/);
    assert.ok(errors.some((e) => e.includes(`the room refused entry ${bad.seq} of this Mac's log`)), 'and is in its log');
  } finally {
    share.stop();
    console.error = original;
  }
});

test('an entry that overtakes the welcome does not move the Mac past its catch-up', async () => {
  const mine = new Store(home);
  const have = mine.roomHeadOf('c1');
  // Two comments in the room while the Mac is away; the newer one is broadcast ahead of the welcome.
  const first = room.propose(anna, 'p', comment('anna0071', 'one'), () => false).entry!;
  const second = room.propose(anna, 'p', comment('anna0072', 'two'), () => false).entry!;
  stray = { t: 'entries', entries: [second] };
  const share = new Share(mine, new Lanes(mine), config);
  share.start();
  try {
    await until(() => mine.roomHeadOf('c1') === second.seq, 'caught up');
    assert.ok(have < first.seq);
    assert.ok(mine.state.comments['c_anna0071'], 'the older comment is not skipped');
    assert.ok(mine.state.comments['c_anna0072']);
  } finally {
    share.stop();
  }
});

test('a picture that keeps failing steps aside: its entry and the ones behind it go up, and the picture follows once it can', async () => {
  const mine = new Store(home);
  const share = new Share(mine, new Lanes(mine), config);
  share.pumpRetryMs = 20;
  share.pictureTries = 2;
  share.pictureRetryMs = 50;
  share.start();
  try {
    await until(() => share.status.connected && !share.status.syncing, 'caught up');
    const png = await sharp({ create: { width: 40, height: 80, channels: 3, background: '#123456' } }).png().toBuffer();
    const still = await mine.putStill(png);
    failing.add(still.hash);
    const before = room.head;
    mine.append({ kind: 'system' }, { type: 'frame.captured', frame: { id: 'f_aside00001', laneId: 'lane_zwaailicht', versionId: 'v_first1', subject: { screenId: 'Aside' }, source: 'preview', title: 'Aside', image: { ...still, scale: 2 }, regions: [], capturedAt: 0 } });
    mine.append({ kind: 'agent', agent: 'claude', laneId: 'lane_zwaailicht', sessionId: 's8' }, { type: 'agent.message', laneId: 'lane_zwaailicht', sessionId: 's8', text: 'behind it' });
    await until(() => room.head === before + 2, 'the still and the entry behind it go up');
    assert.ok(!pictures.has(still.hash), 'without the picture for now');
    failing.delete(still.hash);
    await until(() => pictures.has(still.hash), 'the picture follows');
  } finally {
    share.stop();
  }
});

test('a room from before the details of stills (no /details) does not hold up the queue: stills go up without them at once', async () => {
  const mine = new Store(home);
  const share = new Share(mine, new Lanes(mine), config);
  share.pumpRetryMs = 60_000; // A failed try would wait this long: the test would time out.
  share.start();
  try {
    await until(() => share.status.connected && !share.status.syncing, 'caught up');
    const png = await sharp({ create: { width: 40, height: 80, channels: 3, background: '#224466' } }).png().toBuffer();
    const still = await mine.putStill(png);
    const region = { kind: 'Button', label: 'Menu', frame: { x: 1, y: 2, width: 3, height: 4 } };
    const before = room.head;
    for (const n of [1, 2]) {
      const frame: Frame = { id: `f_nodetail${n}0`, laneId: 'lane_zwaailicht', versionId: 'v_first1', subject: { screenId: `NoDetails${n}` }, source: 'preview', title: 'D', image: { ...still, scale: 2 }, regions: [{ ...region, label: `Menu ${n}` }], capturedAt: 0 };
      mine.append({ kind: 'system' }, { type: 'frame.captured', frame: forLog(mine, frame) });
    }
    await until(() => room.head === before + 2, 'both stills go up');
    assert.match(room.state.frames['f_nodetail10']!.details!, /^[0-9a-f]{32}$/, 'named, for a newer reader');
  } finally {
    share.stop();
  }
});

test('details the room did not keep are sent once the room keeps them, after the window', async () => {
  const mine = new Store(home);
  const share = new Share(mine, new Lanes(mine), config);
  share.noDetailsMs = 300;
  share.start();
  try {
    await until(() => share.status.connected && !share.status.syncing, 'caught up');
    const png = await sharp({ create: { width: 40, height: 80, channels: 3, background: '#446622' } }).png().toBuffer();
    const still = await mine.putStill(png);
    const before = room.head;
    const frame: Frame = { id: 'f_laterdetail1', laneId: 'lane_zwaailicht', versionId: 'v_first1', subject: { screenId: 'LaterDetails' }, source: 'preview', title: 'L', image: { ...still, scale: 2 }, regions: [{ kind: 'Button', label: 'Later', frame: { x: 1, y: 2, width: 3, height: 4 } }], capturedAt: 0 };
    mine.append({ kind: 'system' }, { type: 'frame.captured', frame: forLog(mine, frame) });
    await until(() => room.head === before + 1, 'the still goes up without its details');
    const name = room.state.frames['f_laterdetail1']!.details!;
    assert.ok(!details.has(name), 'not kept yet');
    detailsKept = true;
    await until(() => details.has(name), 'the details follow once the window has passed');
  } finally {
    detailsKept = false;
    share.stop();
  }
});

test('details the room refuses (400) are not offered again: the still goes up without its regions', async () => {
  const mine = new Store(home);
  const share = new Share(mine, new Lanes(mine), config);
  share.pictureTries = 1;
  share.pictureRetryMs = 50;
  share.pumpRetryMs = 50;
  share.start();
  detailsKept = true;
  detailsRefused = true;
  try {
    await until(() => share.status.connected && !share.status.syncing, 'caught up');
    const png = await sharp({ create: { width: 40, height: 80, channels: 3, background: '#662244' } }).png().toBuffer();
    const still = await mine.putStill(png);
    const before = room.head;
    const frame: Frame = { id: 'f_refused1', laneId: 'lane_zwaailicht', versionId: 'v_first1', subject: { screenId: 'Refused' }, source: 'preview', title: 'R', image: { ...still, scale: 2 }, regions: [{ kind: 'Button', label: 'No', frame: { x: 1, y: 2, width: 3, height: 4 } }], capturedAt: 0 };
    mine.append({ kind: 'system' }, { type: 'frame.captured', frame: forLog(mine, frame) });
    await until(() => room.head === before + 1, 'the still goes up');
    const name = room.state.frames['f_refused1']!.details!;
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(detailPuts.get(name), 1, 'offered once');
  } finally {
    detailsKept = false;
    detailsRefused = false;
    share.stop();
  }
});

test('an older share that names no lane never sends a worktree lane up by itself', async () => {
  const mine = new Store(home);
  const before = room.head;
  const share = new Share(mine, new Lanes(mine), config); // `config` names no lane.
  share.start();
  try {
    await until(() => share.status.connected && !share.status.syncing, 'caught up');
    const worktree: Lane = { id: 'lane_worktree01', title: 'feature', platform: 'ios', repoRoot: '/x/.claude/worktrees/feature', branch: 'feature', owner: 'p_local', createdAt: 0, project: 'lane_zwaailicht' };
    mine.append({ kind: 'system' }, { type: 'lane.registered', lane: worktree });
    mine.append({ kind: 'agent', agent: 'claude', laneId: worktree.id, sessionId: 'w1' }, { type: 'agent.message', laneId: worktree.id, sessionId: 'w1', text: 'hello' });
    mine.append({ kind: 'agent', agent: 'claude', laneId: 'lane_zwaailicht', sessionId: 'w2' }, { type: 'agent.message', laneId: 'lane_zwaailicht', sessionId: 'w2', text: 'shared' });
    await until(() => room.head === before + 1, 'only the shared lane’s entry goes up');
    assert.equal(room.state.lanes['lane_worktree01'], undefined);
    assert.equal(share.includes('lane_worktree01'), false);
  } finally {
    share.stop();
  }
});

test('a picture that stepped aside is still sent after the Mac restarts', async () => {
  const png = await sharp({ create: { width: 30, height: 60, channels: 3, background: '#654321' } }).png().toBuffer();
  const first = new Store(home);
  const still = await first.putStill(png);
  failing.add(still.hash);
  const share = new Share(first, new Lanes(first), config);
  share.pumpRetryMs = 20; share.pictureTries = 1; share.pictureRetryMs = 60_000;
  share.start();
  try {
    await until(() => share.status.connected && !share.status.syncing, 'caught up');
    first.append({ kind: 'system' }, { type: 'frame.captured', frame: { id: 'f_restart001', laneId: 'lane_zwaailicht', versionId: 'v_first1', subject: { screenId: 'Restart' }, source: 'preview', title: 'R', image: { ...still, scale: 2 }, regions: [], capturedAt: 0 } });
    await until(() => !share.status.syncing && !!room.state.frames['f_restart001'], 'the still went up without its picture');
  } finally {
    share.stop();
  }
  failing.delete(still.hash);
  const again = new Store(home);
  const restarted = new Share(again, new Lanes(again), config);
  restarted.pictureRetryMs = 30;
  restarted.start();
  try {
    await until(() => pictures.has(still.hash), 'sent after the restart');
  } finally {
    restarted.stop();
  }
});

test('a picture that stepped aside waits for the room’s welcome: a room naming someone else as owner gets none of it', async () => {
  const png = await sharp({ create: { width: 30, height: 60, channels: 3, background: '#123456' } }).png().toBuffer();
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-aside-owner-'));
  const mine = new Store(dir);
  const still = await mine.putStill(png);
  mine.setMeta(`share-aside:${config.canvasId}`, JSON.stringify([still.hash]));
  // This Mac is Bea's; the room links it for Jip.
  mine.setMeta('macOwner', 'p_bea');
  const share = new Share(mine, new Lanes(mine), config);
  share.pictureRetryMs = 1;
  share.start();
  try {
    await until(() => share.stopped, 'refused: the room names someone else');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(pictures.has(still.hash), false, 'nothing went up before the welcome');
  } finally {
    share.stop();
    mine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a share that waits for its owner says so on any page, and once nothing waits it is stale, to be asked again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-waits-'));
  const mine = new Store(dir);
  mine.setMeta(`ownerConflict:${config.canvasId}`, JSON.stringify({ named: { id: 'p_bram', name: 'Bram' }, at: 1 }));
  const share = new Share(mine, new Lanes(mine), config);
  share.start();
  try {
    assert.ok(share.stopped);
    assert.equal(share.status.ownerWaiting, true);
    assert.equal(share.status.ownerConflict?.named.id, 'p_bram');
    assert.equal(share.ownerStale, false, 'the choice still waits');
    // The choice was made or dropped elsewhere: nothing waits, and the share is started again by the daemon.
    mine.deleteMeta(`ownerConflict:${config.canvasId}`);
    assert.equal(share.ownerStale, true);
    assert.equal(share.status.ownerWaiting, true, 'until it is started again');
  } finally {
    share.stop();
    mine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a share welcomed under the owner before stops the moment its owner names someone else, and waits for their choice after a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-owner-'));
  const mine = new Store(dir);
  mine.setMeta('macOwner', 'p_jip');
  const lanes = new Lanes(mine);
  lanes.sharing = () => ['c1'];
  const share = new Share(mine, lanes, config);
  share.start();
  try {
    await until(() => share.status.connected, 'welcomed under Jip');
    // Another canvas's room named Bea, and the owner made her the owner on this Mac's page.
    mine.setMeta('ownerConflict:c_other', JSON.stringify({ current: { id: 'p_jip', name: 'Jip' }, named: { id: 'p_bea', name: 'Bea', email: 'bea@example.com' }, at: 1 }));
    const { stopped } = lanes.makeOwner('p_bea', 'p_local');
    assert.deepEqual(stopped, ['c1']);
    share.holdForOwner();
    assert.ok(share.stopped && !share.status.connected);
    assert.equal(share.status.ownerConflict?.named.id, 'p_jip', 'the new owner chooses for this share');
    assert.equal(share.status.ownerConflict?.current?.email, 'bea@example.com');
    // A restart: it does not dial.
    const again = new Share(mine, new Lanes(mine), config);
    again.start();
    assert.ok(again.stopped && again.status.ownerConflict);
  } finally {
    share.stop();
    mine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('while it asks whom the Mac is linked for it says so; a revoked link stops it, with no dialing and no retries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-revoked-'));
  const mine = new Store(dir);
  mine.setMeta('macOwner', 'p_jip');
  const linked: ShareConfig = { url: config.url, canvasId: 'c1', host: 'host_mac', token: secret };
  const before = joins;
  linkedFor = 'revoked';
  const share = new Share(mine, new Lanes(mine), linked);
  share.start();
  try {
    assert.equal(share.status.checking, true, 'asking, not connecting');
    await until(() => share.stopped, 'stopped');
    assert.equal(share.status.checking, undefined);
    assert.match(share.status.problem ?? '', /revoked/);
    assert.equal(share.ownerStale, false, 'not asked again by itself');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(joins, before, 'it never dialed the room');
  } finally {
    share.stop();
    linkedFor = { id: 'p_jip', name: 'Jip' };
    mine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a project of another repository than its canvas holds, at its first start, never joins: told plainly, nothing goes up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-repo-'));
  const repo = mkdtempSync(join(tmpdir(), 'avec-share-repo-git-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' } }).trim();
  git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a'), 'a'); git('add', '-A'); git('commit', '-qm', 'one');
  const mine = new Store(dir);
  mine.setMeta('macOwner', 'p_jip');
  const lanes = new Lanes(mine);
  const live = counted(mine);
  mine.append({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'lane_repo00001', title: 'Kitchen app', platform: 'web', repoRoot: repo, branch: 'main', owner: 'p_local', createdAt: 0 } });
  const linked: ShareConfig = { url: config.url, canvasId: 'c1', host: 'host_mac', token: secret, laneId: 'lane_repo00001' };
  const before = { joins, head: room.head };
  repoAnswer = 'other';
  const share = new Share(mine, lanes, linked);
  share.start();
  try {
    await until(() => share.stopped && !!share.status.repoOther, 'refused');
    assert.match(share.status.problem ?? '', /another repository/);
    assert.equal(live.n, 0, 'it let go of everything it ran');
    // It said which repository it is: its root commit, hashed, and the project's name.
    const root = git('rev-list', '--max-parents=0', 'HEAD');
    assert.equal(repoSent.repo, createHash('sha256').update(`avec-repo-root:${root}`).digest('hex'));
    assert.equal(decodeURIComponent(repoSent.project ?? ''), 'Kitchen app');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(joins, before.joins, 'it never opened the room’s socket');
    assert.equal(room.head, before.head, 'nothing went up');
  } finally {
    share.stop();
    repoAnswer = undefined;
    mine.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

/** Counts a store's live subscriptions, to see a stopped share let go of every one. */
const counted = (store: Store) => {
  const live = { n: 0 };
  const subscribe = store.subscribe.bind(store);
  store.subscribe = (listener) => { live.n++; const off = subscribe(listener); let on = true; return () => { if (on) { on = false; live.n--; } off(); }; };
  return live;
};

/** A checkout of a project, a lane of it, and a link to the canvas for it, on a Mac of its own. */
const linkedProject = (host = 'host_mac') => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-held-'));
  const repo = mkdtempSync(join(tmpdir(), 'avec-share-held-git-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' } }).trim();
  git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a'), 'a'); git('add', '-A'); git('commit', '-qm', 'one');
  const mine = new Store(dir);
  mine.setMeta('macOwner', 'p_jip');
  const lanes = new Lanes(mine);
  mine.append({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'lane_held00001', title: 'Kitchen app', platform: 'ios', repoRoot: repo, branch: 'main', owner: 'p_local', createdAt: 0 } });
  const linked: ShareConfig = { url: config.url, canvasId: 'c1', host, token: secret, laneId: 'lane_held00001' };
  const app = join(dir, 'Kitchen.app');
  mkdirSync(app); writeFileSync(join(app, 'Info.plist'), '<plist>kitchen</plist>');
  let n = 0;
  /** A build of the lane, published if the share may: whether one reached the room. */
  const publish = async (share: Share) => { const before = builds.size; await share.publishBuild('lane_held00001', `v_held${++n}${host.replace(/[^a-z0-9]/gi, '')}`, app, 'com.test.kitchen'); return builds.size > before; };
  const make = () => {
    const share = new Share(mine, lanes, linked);
    share.headPollMs = 50;
    const live: boolean[] = [], refused: string[] = [];
    share.onLive = (on) => live.push(on);
    share.onRefused = (why) => refused.push(why);
    return { share, live, refused };
  };
  const cleanup = () => { mine.close(); rmSync(dir, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); };
  return { git, repo, mine, linked, publish, make, cleanup };
};
const drop = () => { for (const ws of hosts) ws.terminate(); };
const soon = async (what: () => boolean, message: string, ms = 12_000) => {
  for (const end = Date.now() + ms; Date.now() < end && !what();) await new Promise((r) => setTimeout(r, 25));
  assert.ok(what(), message);
};
const resetRoom = () => { repoAnswer = undefined; ownerDown = false; ownerDelay = 0; relatedAnswer = false; acceptLinked = false; linkedFor = { id: 'p_jip', name: 'Jip' }; };

test('a project whose checkout moves to a branch of another history is held at once: nothing forwards, streams or uploads, it asks again, and carries on once back', async () => {
  const p = linkedProject();
  acceptLinked = true;
  repoAnswer = 'same';
  let { share, live, refused } = p.make();
  share.start();
  try {
    await soon(() => share.status.connected, 'welcomed');
    assert.deepEqual(live, [true], 'the stream starts with the welcome');
    // Both claims go with every ask: HEAD's, and every branch's and tag's.
    const root = createHash('sha256').update(`avec-repo-root:${p.git('rev-list', '--max-parents=0', 'HEAD')}`).digest('hex');
    assert.equal(repoSent.repo, root);
    assert.equal(repoAllSent, root);
    assert.equal(await p.publish(share), true, 'a build goes up while welcomed');
    // The lane goes to an orphan branch (gh-pages) while connected: asked at once, not at the next dropped line. The
    // room says another history, related through the project's other branches: held, the line closed.
    const dialed = joins;
    repoAnswer = 'other';
    relatedAnswer = true;
    p.git('checkout', '-q', '--orphan', 'pages'); p.git('commit', '-qm', 'pages');
    await soon(() => !!share.status.repoHeld, 'held while connected');
    await soon(() => hosts.size === 0, 'the line closed');
    assert.deepEqual(live, [true, false], 'the stream stops');
    assert.ok(repoAllSent!.split(',').includes(root), 'main’s root went with the orphan branch’s ask');
    assert.equal(share.stopped, false);
    assert.equal(share.status.repoOther, undefined, 'not offered a canvas of its own');
    assert.deepEqual(refused, []);
    assert.equal(await p.publish(share), false, 'no build goes up while held');
    // HEAD unchanged: asked again once the wait has passed, and still held. Nothing dialed.
    let asked = ownerAsks;
    await soon(() => ownerAsks > asked, 'asked again with HEAD unchanged');
    assert.ok(share.status.repoHeld);
    // A room that cannot answer, or a history git cannot prove ('unproven'): still held, not dialed. Only 'same' lets go.
    ownerDown = true;
    asked = ownerAsks;
    await soon(() => ownerAsks > asked, 'asked while the room is down');
    ownerDown = false;
    repoAnswer = 'unproven';
    asked = ownerAsks;
    await soon(() => ownerAsks > asked, 'asked and told unproven');
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(share.status.repoHeld, 'unproven keeps it held');
    repoAnswer = 'open';
    asked = ownerAsks;
    await soon(() => ownerAsks > asked, 'asked and told open');
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(share.status.repoHeld, 'open keeps it held too: only same lets go');
    assert.equal(joins, dialed, 'nothing dialed while held');
    // Back on main: HEAD moved, so it asks at once, dials, and streams again.
    repoAnswer = 'same';
    relatedAnswer = false;
    p.git('checkout', '-q', 'main');
    await soon(() => share.status.connected, 'welcomed again');
    assert.equal(share.status.repoHeld, undefined);
    assert.deepEqual(live, [true, false, true]);
    share.stop();
    // The daemon restarts while the lane sits on the orphan branch (an upgrade from 0.5.3 too): held at its first
    // start, since the project is related, not stopped.
    p.git('checkout', '-q', 'pages');
    repoAnswer = 'other';
    relatedAnswer = true;
    ({ share, live, refused } = p.make());
    share.start();
    await soon(() => !!share.status.repoHeld, 'held at first start');
    assert.deepEqual(live, []);
    assert.deepEqual(refused, []);
    // Held, then its link is revoked: it stops for good.
    linkedFor = 'revoked';
    await soon(() => share.stopped, 'stopped once revoked');
    assert.match(share.status.problem ?? '', /revoked/);
    assert.equal(share.status.repoHeld, undefined);
    assert.equal(await p.publish(share), false, 'no build goes up once stopped');
  } finally {
    share.stop();
    resetRoom();
    p.cleanup();
  }
});

test('the canvas is not this project’s (no branch of it is related): it stops and offers a canvas of its own, whenever it is told', async () => {
  // Joined while the room could not be asked; told another, unrelated repository at the next dial.
  const a = linkedProject('host_failopen');
  acceptLinked = true;
  ownerDown = true;
  const first = a.make();
  first.share.start();
  try {
    await soon(() => first.share.status.connected, 'joined, failing open');
    ownerDown = false;
    repoAnswer = 'other';
    drop();
    await soon(() => first.share.stopped, 'stopped');
    assert.equal(first.share.status.repoOther, true);
    assert.equal(first.share.status.repoHeld, undefined);
  } finally { first.share.stop(); resetRoom(); a.cleanup(); }
  // Welcomed, then its checkout moves to an unrelated history while connected: stopped at once.
  const b = linkedProject('host_moved');
  acceptLinked = true;
  repoAnswer = 'same';
  const second = b.make();
  second.share.start();
  try {
    await soon(() => second.share.status.connected, 'welcomed');
    repoAnswer = 'other';
    b.git('checkout', '-q', '--orphan', 'elsewhere'); b.git('commit', '-qm', 'elsewhere');
    await soon(() => second.share.stopped, 'stopped');
    assert.equal(second.share.status.repoOther, true);
    assert.deepEqual(second.live, [true, false]);
  } finally { second.share.stop(); resetRoom(); b.cleanup(); }
});

test('a checkout of another history whose branches git could not read in time is held, not stopped', async () => {
  const p = linkedProject('host_unread');
  acceptLinked = true;
  repoAnswer = 'same';
  const { share, live, refused } = p.make();
  share.start();
  try {
    await soon(() => share.status.connected, 'welcomed');
    // A tag git cannot read: the walk of the branches fails, HEAD's does not. The room cannot say related.
    p.git('checkout', '-q', '--orphan', 'pages'); p.git('commit', '-qm', 'pages');
    writeFileSync(join(p.repo, '.git', 'refs', 'tags', 'broken'), '1'.repeat(40) + '\n');
    repoAnswer = 'other';
    await soon(() => !!share.status.repoHeld, 'held');
    assert.equal(repoAllSent, 'unknown');
    assert.equal(share.stopped, false);
    assert.deepEqual(refused, []);
    assert.deepEqual(live, [true, false]);
  } finally { share.stop(); resetRoom(); p.cleanup(); }
});

test('welcome flaps leave one HEAD watch, and gates that let it dial leave one socket', async () => {
  const p = linkedProject('host_flaps');
  acceptLinked = true;
  repoAnswer = 'same';
  const { share, live } = p.make();
  share.headPollMs = 400;
  share.start();
  try {
    await soon(() => share.status.connected, 'welcomed');
    // Welcomed again and again on one line, well inside one HEAD poll (a room that says hello again).
    for (let i = 0; i < 5; i++) for (const ws of hosts) ws.send(JSON.stringify(room.hostHello('host_mac', room.head, jip)[0]));
    await soon(() => hosts.size === 1, 'one line open');
    // HEAD moves once: one watch asks once.
    await new Promise((r) => setTimeout(r, 500));
    const asked = ownerAsks;
    p.git('commit', '-q', '--allow-empty', '-m', 'two');
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(ownerAsks - asked, 1, 'one ask for one HEAD move');
    assert.equal(hosts.size, 1, 'one socket');
    // Held and let go again: still one socket, and none once stopped.
    repoAnswer = 'other'; relatedAnswer = true;
    p.git('checkout', '-q', '--orphan', 'pages'); p.git('commit', '-qm', 'pages');
    await soon(() => !!share.status.repoHeld, 'held');
    repoAnswer = 'same'; relatedAnswer = false;
    p.git('checkout', '-q', 'main');
    await soon(() => share.status.connected, 'welcomed again');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(hosts.size, 1, 'one socket after the hold');
    share.stop();
    await soon(() => hosts.size === 0, 'no socket left once stopped');
  } finally { share.stop(); resetRoom(); p.cleanup(); }
});

test('two gates that both let it dial open one socket, and stop leaves none', async () => {
  const p = linkedProject('host_twice');
  acceptLinked = true;
  repoAnswer = 'same';
  ownerDelay = 100;
  const { share } = p.make();
  // Two asks in flight at once, both answered 'same'.
  const asked = ownerAsks;
  share.start(); share.start();
  try {
    await soon(() => ownerAsks >= asked + 2 && share.status.connected, 'both asked, welcomed');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(hosts.size, 1, 'one socket');
    share.stop();
    await soon(() => hosts.size === 0, 'none once stopped');
  } finally { share.stop(); resetRoom(); p.cleanup(); }
});

test('a build stopped while it is zipped never goes up', async () => {
  const p = linkedProject('host_zip');
  acceptLinked = true;
  repoAnswer = 'same';
  const { share } = p.make();
  share.start();
  try {
    await soon(() => share.status.connected, 'welcomed');
    const before = builds.size;
    const publishing = p.publish(share);
    share.stop();
    assert.equal(await publishing, false);
    assert.equal(builds.size, before);
  } finally { share.stop(); resetRoom(); p.cleanup(); }
});

test('a history git cannot prove does not stop a share at its first start: it dials', async () => {
  const p = linkedProject('host_unproven');
  acceptLinked = true;
  repoAnswer = 'unproven';
  const { share } = p.make();
  share.start();
  try {
    await soon(() => share.status.connected, 'welcomed');
  } finally { share.stop(); resetRoom(); p.cleanup(); }
});

test('a share says it is live with each welcome and not with each lost line, dev shares too, and not once stopped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-live-'));
  const mine = new Store(dir);
  mine.setMeta('macOwner', 'p_jip');
  const share = new Share(mine, new Lanes(mine), config);
  const live: boolean[] = [];
  share.onLive = (on) => live.push(on);
  share.start();
  try {
    await soon(() => share.status.connected, 'welcomed');
    for (let i = 0; i < 2; i++) {
      drop();
      await soon(() => !share.status.connected, 'line lost');
      await soon(() => share.status.connected, 'welcomed again');
    }
    assert.deepEqual(live, [true, false, true, false, true]);
    share.stop();
    assert.deepEqual(live, [true, false, true, false, true, false], 'stopping while welcomed says it is no longer live');
    assert.equal(share.status.connected, false);
  } finally {
    share.stop();
    mine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('while it first asks the room, nothing streams and no build goes up', async () => {
  const p = linkedProject('host_asking');
  acceptLinked = true;
  ownerDelay = 400;
  repoAnswer = 'same';
  const { share, live } = p.make();
  share.start();
  try {
    assert.equal(await p.publish(share), false);
    assert.deepEqual(live, []);
    await soon(() => share.status.connected, 'welcomed');
    assert.deepEqual(live, [true]);
  } finally { share.stop(); resetRoom(); p.cleanup(); }
});

test('stopped by its gate, a share lets go of everything it ran; stopped while its gate asks, it says and dials nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-teardown-'));
  const mine = new Store(dir);
  mine.setMeta('macOwner', 'p_jip');
  const lanes = new Lanes(mine);
  const live = counted(mine);
  const linked: ShareConfig = { url: config.url, canvasId: 'c1', host: 'host_mac', token: secret };
  try {
    linkedFor = 'revoked';
    const revoked = new Share(mine, lanes, linked);
    revoked.start();
    assert.ok(live.n > 0);
    await until(() => revoked.stopped, 'stopped');
    assert.equal(live.n, 0, 'no subscription left behind');
    linkedFor = { id: 'p_jip', name: 'Jip' };
    // Stopped while its gate is still asking, with the room about to say another repository.
    ownerDelay = 300;
    repoAnswer = 'other';
    const before = joins;
    const racing = new Share(mine, lanes, linked);
    const refused: string[] = [];
    racing.onRefused = (why) => refused.push(why);
    racing.start();
    racing.stop();
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(joins, before, 'it never dialed');
    assert.deepEqual(refused, [], 'it said nothing for a share already stopped');
    assert.equal(racing.status.problem, undefined);
    assert.equal(live.n, 0);
  } finally {
    linkedFor = { id: 'p_jip', name: 'Jip' };
    ownerDelay = 0;
    repoAnswer = undefined;
    mine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a Mac with no owner yet never joins the room before its owner says yes: nothing comes down, nothing goes up, nobody sees it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-share-first-'));
  const mine = new Store(dir);
  const lanes = new Lanes(mine);
  const linked: ShareConfig = { url: config.url, canvasId: 'c1', host: 'host_mac', token: secret };
  const before = { joins, head: room.head };
  linkedFor = { id: 'p_bea', name: 'Bea', email: 'bea@example.com' };
  mine.append({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'lane_first0001', title: 'first', platform: 'web', repoRoot: '/x/first', branch: 'main', owner: 'p_local', createdAt: 0 } });
  const share = new Share(mine, lanes, linked);
  share.start();
  try {
    await until(() => !!share.status.ownerConflict, 'it asks its owner');
    assert.deepEqual(share.status.ownerConflict?.named, { id: 'p_bea', name: 'Bea', email: 'bea@example.com' });
    assert.equal(share.status.ownerConflict?.current, undefined);
    assert.ok(share.stopped && !share.status.connected);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(joins, before.joins, 'it never opened the room’s socket');
    assert.equal(room.head, before.head, 'nothing went up');
    assert.equal(Object.keys(mine.state.comments).length, 0, 'nothing came down');
    assert.equal(lanes.macOwner(), undefined);
    // The link is revoked before the yes: the Mac learns it when it asks again.
    linkedFor = 'revoked';
    assert.equal(await share.askOwner(), 'revoked');
    // Its owner says yes to Bea (the link stands again): now it joins.
    linkedFor = { id: 'p_bea', name: 'Bea', email: 'bea@example.com' };
    lanes.makeOwner('p_bea', 'p_local');
    const again = new Share(mine, lanes, linked);
    again.start();
    await until(() => joins > before.joins, 'it joins after the yes');
    again.stop();
  } finally {
    share.stop();
    linkedFor = { id: 'p_jip', name: 'Jip' };
    mine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a share refused at its welcome takes nothing of the catch-up that follows in the same breath', async () => {
  const mine = new Store(home);
  const lanes = new Lanes(mine);
  person(comment('caught01', 'in the catch-up'));
  const was = Object.keys(mine.state.comments).length;
  welcomeAs = anna;
  const share = new Share(mine, lanes, { ...config });
  share.start();
  try {
    await until(() => !!share.status.ownerConflict, 'refused at the welcome');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(mine.state.comments['c_caught01'], undefined, 'nothing copied down');
    assert.equal(Object.keys(mine.state.comments).length, was);
  } finally {
    share.stop();
    welcomeAs = jip;
    lanes.keepOwner('c1');
  }
});
