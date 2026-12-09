// Two Macs on one Mac: two throwaway daemons (an owner's and a friend's, each with its own home, port and identity) and
// a local room under `wrangler dev --local`, with a real session scripted through the real sockets: the room's /host
// and /sync, and each daemon's own page socket. A stub stands in for Claude (it speaks the plugin's HTTP routes with
// the agent key, as the plugin's hooks and tools do) and a tiny web server for the app's build: no model is called and
// nothing leaves this machine. It asserts on what each side's page receives.
//
//   npm run e2e:two          (builds nothing itself: build the canvas first, npm run build -w @avec/canvas)
//
// Never the owner's own Avec: every daemon, room and folder here is made for the run and removed after it.
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { apply, emptyState } from '@avec/protocol';
import { heldChange, heldLine, requestLine, requestState } from '../../canvas/src/model/asks.ts';
import { firstProject, projectLabel, roomProjects, switcherProjects } from '../../canvas/src/model/projects.ts';
import { checkoutFrames, compareWithBase, distanceOf, foldOf, whoOf } from '../../canvas/src/model/together.ts';

const REPO = new URL('../../../', import.meta.url).pathname;
const CLI = join(REPO, 'packages/cli/src/main.ts');
const CLOUD = join(REPO, 'packages/cloud');
const started = Date.now();
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-two-')));
const children: ChildProcess[] = [];
const macs: Mac[] = [];
const webPorts: number[] = [];
const results: [string, boolean, string?][] = [];
const check = (what: string, ok: boolean, detail?: string) => { results.push([what, ok, detail]); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail && !ok ? `: ${detail}` : ''}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });
const rand = (n = 10) => randomUUID().replace(/-/g, '').slice(0, n);
async function until<T>(what: string, get: () => T | undefined | false | Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await get();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(100);
  }
}

// --- The room: the real Worker and Durable Object, local only, its D1, R2 and DO storage in a scratch folder.
const roomPort = await freePort();
const ROOM = `http://127.0.0.1:${roomPort}`;
const roomData = join(scratch, 'room');
const wranglerHome = join(scratch, 'wrangler-home');
mkdirSync(wranglerHome);
// A throwaway HOME for wrangler too, so it writes no logs or settings of the person's; nothing here is remote.
const wranglerEnv = { ...process.env, HOME: wranglerHome, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' };
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'avec', '--local', '--persist-to', roomData], { cwd: CLOUD, env: wranglerEnv, stdio: 'ignore' });
let room: ChildProcess | undefined;
async function startRoom(): Promise<void> {
  const log = join(scratch, 'wrangler.log');
  room = spawn('npx', ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(roomPort),
    // Its own address, not the deployed route's: links it makes must point back here.
    '--local-upstream', `127.0.0.1:${roomPort}`, '--inspector-port', '0', '--persist-to', roomData,
    '--var', 'DEV:1', '--var', `SESSION_SECRET:${rand(32)}`, '--var', `DEV_HOST_SECRET:${rand(32)}`, '--show-interactive-dev-session=false'],
  { cwd: CLOUD, env: wranglerEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  room.stdout!.on('data', (b) => { out += b; writeFileSync(log, out); });
  room.stderr!.on('data', (b) => { out += b; writeFileSync(log, out); });
  children.push(room);
  await until('the room starts', () => out.includes('Ready on') && fetch(ROOM).then((r) => r.ok, () => false), 60_000);
}
/** Stops the room and everything wrangler started under it (workerd), by its process group. */
async function stopRoom(): Promise<void> {
  if (!room?.pid) return;
  const gone = new Promise<void>((r) => room!.once('exit', () => r()));
  try { process.kill(-room.pid, 'SIGTERM'); } catch { /* Gone. */ }
  await Promise.race([gone, sleep(5000)]);
  try { process.kill(-room.pid, 'SIGKILL'); } catch { /* Gone. */ }
  await until('the room is down', () => fetch(ROOM).then(() => false, () => true), 10_000);
}

// --- People at the room, signed in the development way (a real directory person and a real session).
type Person = { name: string; cookie: string; id?: string };
async function signIn(name: string, invite?: string): Promise<Person> {
  const res = await fetch(`${ROOM}/dev/login?name=${encodeURIComponent(name)}${invite ? `&invite=${encodeURIComponent(invite)}` : ''}`, { redirect: 'manual' });
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  assert.ok(cookie.includes('avec_session='), `${name} has a session`);
  return { name, cookie };
}
async function api(who: Person, method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${ROOM}${path}`, { method, headers: { cookie: who.cookie, origin: ROOM, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

// --- A page: a canvas's socket, as the page holds it, keeping everything it receives.
type Message = { t: string; [k: string]: any };
class Page {
  readonly got: Message[] = [];
  readonly name: string;
  ws!: WebSocket;
  #url: string; #headers: Record<string, string>; #canvas: string;
  constructor(name: string, url: string, headers: Record<string, string>, canvas: string) { this.name = name; this.#url = url; this.#headers = headers; this.#canvas = canvas; }
  async open(since = 0): Promise<this> {
    this.ws = new WebSocket(this.#url, { headers: this.#headers });
    this.ws.on('message', (raw) => { const s = String(raw); if (s === 'pong') return void this.got.push({ t: 'pong' }); try { this.got.push(JSON.parse(s)); } catch { /* Not ours. */ } });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
      this.ws.once('unexpected-response', (_q, res) => reject(new Error(`${this.name}: refused ${res.statusCode}`)));
    });
    this.ws.send(JSON.stringify({ t: 'hello', canvasId: this.#canvas, since }));
    await until(`${this.name} is welcomed`, () => this.got.some((m) => m.t === 'welcome'));
    return this;
  }
  get open_(): boolean { return this.ws.readyState === WebSocket.OPEN; }
  entries(): any[] { return this.got.filter((m) => m.t === 'entries').flatMap((m) => m.entries); }
  ops(type: string): any[] { return this.entries().filter((e) => e.op.type === type); }
  find(what: string, test: (entry: any) => boolean, ms?: number): Promise<any> { return until(`${this.name} receives ${what}`, () => this.entries().find(test), ms); }
  async propose(op: object): Promise<Message> {
    const id = `p${rand(8)}`;
    this.ws.send(JSON.stringify({ t: 'propose', id, op }));
    return until(`${this.name}'s answer to ${(op as { type: string }).type}`, () => this.got.find((m) => (m.t === 'ack' || m.t === 'reject') && m.id === id));
  }
  close(): void { this.ws?.terminate(); }
}
const roomPage = (who: Person, canvas: string) => new Page(`${who.name}'s page at the room`, `${ROOM.replace('http', 'ws')}/c/${canvas}/sync`, { cookie: who.cookie, origin: ROOM }, canvas);

// --- A Mac: a daemon process of its own, with its own HOME, data folder, port and git identity.
type Mac = { name: string; home: string; avec: string; port: number; base: string; proc: ChildProcess; ownerKey: string; agentKey: string; log: () => string };
async function startMac(name: string, again?: { mac: Mac; rooms: string }): Promise<Mac> {
  const home = again?.mac.home ?? join(scratch, `${name}-home`), avec = join(home, 'avec');
  if (!again) {
    mkdirSync(avec, { recursive: true });
    writeFileSync(join(home, '.gitconfig'), `[user]\n\tname = ${name}\n\temail = ${name.toLowerCase()}@example.invalid\n`);
  }
  const port = again?.mac.port ?? await freePort();
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, AVEC_HOME: avec, AVEC_PORT: String(port), AVEC_ROOMS: again?.rooms ?? ROOM, AVEC_NO_UPDATE_CHECK: '1', AVEC_TEST_GUARD: '1' };
  for (const k of ['AVEC_DAEMON', 'AVEC_LAUNCHCTL', 'XPC_SERVICE_NAME', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'AVEC_SESSION']) delete env[k];
  const proc = spawn(process.execPath, [CLI, 'daemon'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(proc);
  let out = '';
  proc.stdout!.on('data', (b) => (out += b)); proc.stderr!.on('data', (b) => (out += b));
  const base = `http://127.0.0.1:${port}`;
  await until(`${name}'s Mac starts`, () => fetch(`${base}/health`).then((r) => r.ok, () => false), 30_000);
  if (again) { Object.assign(again.mac, { proc, log: () => out }); return again.mac; }
  const mac = { name, home, avec, port, base, proc, ownerKey: readFileSync(join(avec, 'owner-key'), 'utf8').trim(), agentKey: readFileSync(join(avec, 'agent-key'), 'utf8').trim(), log: () => out };
  macs.push(mac);
  return mac;
}
/** Stops a Mac as asked and starts it again on the same folder and port, its links to rooms through `rooms`. */
async function restartMac(mac: Mac, rooms: string): Promise<Mac> {
  await fetch(`${mac.base}/stop`, { method: 'POST', headers: { 'x-avec-owner': mac.ownerKey, 'content-type': 'application/json' }, body: '{}' });
  await Promise.race([new Promise((r) => mac.proc.once('exit', r)), sleep(8000)]);
  await until(`${mac.name}'s Mac is down`, () => fetch(`${mac.base}/health`).then(() => false, () => true), 10_000);
  // Each saved link names the room it dials: from now on, the recorder in front of it.
  for (const f of readdirSync(mac.avec).filter((n) => /^share(-[A-Za-z0-9_-]+)?\.json$/.test(n))) {
    const file = join(mac.avec, f);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), url: rooms }, null, 2), { mode: 0o600 });
  }
  return startMac(mac.name, { mac, rooms });
}

// --- A recorder in front of the room for one Mac: everything that Mac sends, by canvas, passed on unchanged. The
// room's answers name the room's address; the recorder names its own instead, as the room would if it stood there.
type Sent = { canvas: string; text: string };
async function recorder(): Promise<{ url: string; sent: Sent[]; stop: () => void }> {
  const port = await freePort(), url = `http://127.0.0.1:${port}`, sent: Sent[] = [];
  const canvasOf = (path = '') => /^\/c\/([^/?]+)/.exec(path)?.[1] ?? '';
  const drop = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'expect']);
  const server = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks), type = String(req.headers['content-type'] ?? '');
    sent.push({ canvas: canvasOf(req.url), text: `${req.method} ${req.url} ${/json|text/.test(type) ? body.toString() : ''}` });
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !drop.has(k))) as Record<string, string>;
    try {
      const up = await fetch(ROOM + req.url, { method: req.method, headers, ...(body.length ? { body } : {}), redirect: 'manual' });
      const answer = Buffer.from(await up.arrayBuffer());
      const textual = /json|text/.test(up.headers.get('content-type') ?? '');
      const out = textual ? Buffer.from(answer.toString().replaceAll(ROOM, url)) : answer;
      const back = Object.fromEntries([...up.headers].filter(([k]) => !['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)).map(([k, v]) => [k, k === 'location' ? v.replaceAll(ROOM, url) : v]));
      res.writeHead(up.status, back).end(out);
    } catch { res.writeHead(502).end(); }
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !drop.has(k) && !k.startsWith('sec-websocket'))) as Record<string, string>;
    const up = new WebSocket(ROOM.replace('http', 'ws') + req.url, { headers });
    const early: [Buffer, boolean][] = [];
    let down: WebSocket | undefined;
    up.on('message', (d: Buffer, binary) => (down ? down.readyState === WebSocket.OPEN && down.send(d, { binary }) : early.push([d, binary])));
    up.once('unexpected-response', (_q, r) => socket.end(`HTTP/1.1 ${r.statusCode} Refused\r\n\r\n`));
    up.once('error', () => { socket.destroy(); down?.terminate(); });
    up.once('close', () => down?.terminate());
    up.once('open', () => sockets.handleUpgrade(req, socket, head, (ws) => {
      down = ws;
      for (const [d, binary] of early.splice(0)) ws.send(d, { binary });
      ws.on('message', (d: Buffer, binary) => { sent.push({ canvas: canvasOf(req.url), text: d.toString() }); if (up.readyState === WebSocket.OPEN) up.send(d, { binary }); });
      ws.once('close', () => up.close());
      ws.once('error', () => up.terminate());
    }));
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return { url, sent, stop: () => { for (const c of sockets.clients) c.terminate(); server.closeAllConnections(); server.close(); } };
}
async function owner(mac: Mac, method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${mac.base}${path}`, { method, headers: { 'x-avec-owner': mac.ownerKey, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${mac.name} ${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}
const localPage = (mac: Mac) => new Page(`${mac.name}'s own page`, `ws://127.0.0.1:${mac.port}/sync`, { 'x-avec-owner': mac.ownerKey }, 'local');

/**
 * A web project whose build is a tiny server showing one button: the stand-in for a real build. `from`: a checkout of
 * the canvas's repository whose history it continues (a canvas holds one repository's projects).
 */
async function project(mac: Mac, title: string, button: string, from?: string): Promise<{ root: string; webPort: number }> {
  const root = join(scratch, title);
  mkdirSync(join(root, '.avec'), { recursive: true });
  const webPort = await freePort();
  webPorts.push(webPort);
  writeFileSync(join(root, 'Button.txt'), `${button}\n`);
  writeFileSync(join(root, 'server.mjs'), `import { createServer } from 'node:http';\nimport { readFileSync } from 'node:fs';\ncreateServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end('<!doctype html><title>${title}</title><main><button>' + readFileSync(new URL('./Button.txt', import.meta.url), 'utf8').trim() + '</button></main>'); }).listen(${webPort}, '127.0.0.1');\n`);
  writeFileSync(join(root, '.avec/map.json'), JSON.stringify({ version: 1, app: { name: title, web: { origin: `http://127.0.0.1:${webPort}`, command: [process.execPath, 'server.mjs'], build: ['/usr/bin/true'], discover: false } },
    screens: [{ id: 'Home', title: 'Home', source: 'server.mjs', states: [{ id: 'desktop', title: 'Desktop', web: { path: '/', viewport: { width: 480, height: 320 }, ready: 'main' } }] }], transitions: [], flows: [] }, null, 2));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: root, env: { ...process.env, HOME: mac.home }, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  if (from) { git('fetch', '-q', from, 'main'); git('reset', '-q', '--soft', 'FETCH_HEAD'); }
  git('add', '-A'); git('commit', '-qm', 'one');
  return { root, webPort };
}

/** The stand-in for a Claude chat in a project: the plugin's hook and tool requests, with the agent key. */
class StubClaude {
  readonly session = randomUUID();
  #mac: Mac; #cwd: string;
  constructor(mac: Mac, cwd: string) { this.#mac = mac; this.#cwd = cwd; }
  async hook(event: string, extra: Record<string, unknown> = {}): Promise<any> {
    const sent = Date.now();
    const res = await fetch(`${this.#mac.base}/hooks?tools=1&sent=${sent}&wait=4000`, { method: 'POST', headers: { 'x-avec-agent': this.#mac.agentKey, 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: this.session, cwd: this.#cwd, hook_event_name: event, permission_mode: 'default', transcript_path: join(scratch, `${this.session}.jsonl`), ...extra }) });
    const text = await res.text();
    return text.trim() ? JSON.parse(text) : undefined;
  }
  /** The Stop hook's long poll, as wait.mjs holds it while the chat is idle: resolves with what wakes it. */
  wait(): { woken: Promise<string>; stop: () => void } {
    const abort = new AbortController();
    const woken = (async () => {
      for (;;) {
        const res = await fetch(`${this.#mac.base}/wait?session=${this.session}&mode=default`, { headers: { 'x-avec-agent': this.#mac.agentKey }, signal: abort.signal });
        if (res.status === 200) return res.text();
        if (res.status !== 204) throw new Error(`wait answered ${res.status}`);
      }
    })();
    woken.catch(() => undefined);
    return { woken, stop: () => abort.abort() };
  }
  async tool(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetch(`${this.#mac.base}${path}`, { method, headers: { 'x-avec-agent': this.#mac.agentKey, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json();
  }
}

/** Makes a project's lane on a Mac, lets its first build through from the owner's page, and starts its preview. */
async function lane(mac: Mac, page: Page, root: string): Promise<any> {
  const made = await owner(mac, 'POST', '/lanes', { cwd: root, agent: 'claude' });
  const first = await page.find('the first build card', (e) => e.op.type === 'run.waiting' && e.op.laneId === made.id);
  const yes = await page.propose({ type: 'run.allowed', laneId: made.id, versionId: first.op.versionId });
  assert.equal(yes.t, 'ack', JSON.stringify(yes));
  await owner(mac, 'POST', `/projects/${made.id}/web/start`, {});
  await page.find('a still of its first version', (e) => e.op.type === 'frame.captured' && e.op.frame.laneId === made.id, 60_000);
  return made;
}
let lastLinkUrl = '';
/** The owner's click on the Mac's own page: ask, then the token back, both for the one person named. */
async function confirmOwner(mac: Mac, person: string): Promise<void> {
  const page = { origin: mac.base, cookie: `avec_owner=${mac.ownerKey}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
  const ask = await fetch(`${mac.base}/owner/make/ask`, { method: 'POST', headers: page, body: JSON.stringify({ person }) });
  const { token } = await ask.json() as { token: string };
  const made = await fetch(`${mac.base}/owner/make`, { method: 'POST', headers: page, body: JSON.stringify({ person, token }) });
  if (!made.ok) throw new Error(`${mac.name}: making ${person} the owner failed (${made.status})`);
}
/** Links a Mac's project to the canvas: the Mac asks, a signed-in person on the canvas approves its code. */
async function share(mac: Mac, laneId: string, by: Person, canvas: string): Promise<any> {
  await owner(mac, 'POST', `/projects/${laneId}/share/start`, {});
  let last: any;
  const waiting = await until(`${mac.name}'s link code`, async () => { const s = last = await owner(mac, 'GET', `/projects/${laneId}/share`); return s.phase === 'waiting' && s; }).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(last)}`); });
  lastLinkUrl = waiting.url;
  const code = new URL(waiting.url).searchParams.get('code')!;
  await api(by, 'POST', '/api/link/approve', { user: code, canvas });
  // A fresh Mac shares nothing until its owner says, on its own page, whom Avec treats as its owner.
  const asked = await until(`${mac.name} asks or shares`, async () => { const s = await owner(mac, 'GET', `/projects/${laneId}/share`); return (s.ownerConflict || (s.phase === 'shared' && s.connected)) && s; }, 20_000);
  if (asked.ownerConflict) {
    const c = asked.ownerConflict;
    check(`${mac.name}'s first share waits for a yes to the person who approved it, and to no one else`, !c.current && (by.id ? c.named.id === by.id : c.named.name === by.name) && !asked.connected, JSON.stringify(asked));
    await confirmOwner(mac, c.named.id);
  }
  await until(`${mac.name} shares`, async () => { const s = await owner(mac, 'GET', `/projects/${laneId}/share`); return s.phase === 'shared' && s.connected; }, 20_000);
  return JSON.parse(readFileSync(join(mac.avec, 'share.json'), 'utf8'));
}
const thread = (laneId: string, text: string) => {
  const id = rand(10);
  return { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId, screenId: 'Home', stateId: 'desktop' }, status: 'open', createdAt: 0 }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: { kind: 'system' }, text, mentions: [], createdAt: 0 } };
};

let failed: unknown;
try {
  await startRoom();
  console.log(`room on ${ROOM}`);
  const [jipMac, annaMac] = await Promise.all([startMac('Jip'), startMac('Anna')]);
  console.log(`Macs on ${jipMac.port} (owner) and ${annaMac.port} (friend)`);

  // 1. The owner's project, built once on his Mac, then shared to a new canvas.
  const jip = await signIn('Jip');
  const canvas = (await api(jip, 'POST', '/api/canvases', { name: 'Kitchen' })) as { id: string };
  check('the owner makes a canvas at the room', typeof canvas.id === 'string', JSON.stringify(canvas));
  const jipLocal = await localPage(jipMac).open();
  const kitchen = await project(jipMac, 'Kitchen', 'Order');
  const jipLane = await lane(jipMac, jipLocal, kitchen.root);
  const jipShare = await share(jipMac, jipLane.id, jip, canvas.id);
  check('the owner\'s Mac is linked with a secret of its own, never the dev header', typeof jipShare.token === 'string' && !jipShare.dev && /^host_/.test(jipShare.host));
  const jipRoom = await roomPage(jip, canvas.id).open();
  const roomLane = await jipRoom.find('the shared project', (e) => e.op.type === 'lane.registered' && e.op.lane.title === 'Kitchen');
  check('the shared project reaches the room, hosted by the owner\'s Mac', roomLane.op.lane.host === jipShare.host, JSON.stringify(roomLane.op.lane));
  const laneId = roomLane.op.lane.id as string;

  // 2. The friend is invited, signs in and joins: level 1 (comment) by default.
  const invite = await api(jip, 'POST', `/api/c/${canvas.id}/invites`, { email: 'anna@dev.invalid' });
  const anna = await signIn('Anna', new URL(invite.link).pathname.split('/').pop());
  const members = await api(jip, 'GET', `/api/c/${canvas.id}/members`);
  const annaMember = members.members.find((m: any) => m.name === 'Anna');
  check('the friend joins the canvas through the invite', !!annaMember, JSON.stringify(members));
  anna.id = annaMember?.id;
  const annaRoom = await roomPage(anna, canvas.id).open();
  const frame = await annaRoom.find('the owner\'s still', (e) => e.op.type === 'frame.captured' && e.op.frame.laneId === laneId, 20_000);
  const picture = await fetch(`${ROOM}/c/${canvas.id}/images/${frame.op.frame.image.hash}?host=${jipShare.host}`, { headers: { cookie: anna.cookie } });
  check('the friend\'s page gets the project and its still, and can load the picture', picture.ok && (picture.headers.get('content-type') ?? '').startsWith('image/'), `${picture.status}`);
  check('the friend\'s page is not told the owner\'s chat', !annaRoom.got.some((m) => m.t === 'chat' || m.t === 'chatStatus'));
  // A worktree of the shared project (a Claude chat's) reaches the canvas with it, as a lane of it, not as a project.
  const kitchenWt = join(scratch, 'kitchen-wt');
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'claude/order-now', kitchenWt], { cwd: kitchen.root, stdio: 'ignore' });
  const wtLane = await owner(jipMac, 'POST', '/lanes', { cwd: kitchenWt, agent: 'claude' });
  const wtAtRoom = await annaRoom.find('the project\'s worktree lane', (e) => e.op.type === 'lane.registered' && e.op.lane.id === wtLane.id, 20_000);
  const wtState = emptyState();
  for (const e of annaRoom.entries()) apply(wtState, e);
  check('a worktree of the shared project reaches the friend as a lane of it, never as a project or with its path', wtAtRoom.op.lane.project === laneId && !wtAtRoom.op.lane.repoRoot.includes('/') && !roomProjects(wtState.lanes).some((l: any) => l.id === wtLane.id) && switcherProjects(wtState.lanes, () => 'Jip').some((o) => o.value === wtLane.id && o.label.startsWith('Kitchen · ')), JSON.stringify(wtAtRoom.op.lane));

  // The owner's chat in the project, idle and listening for comments (the Stop hook's long poll).
  const claude = new StubClaude(jipMac, kitchen.root);
  await claude.hook('UserPromptSubmit', { prompt: 'Keep an eye on the canvas.' });
  await claude.hook('Stop', { stop_hook_active: false, last_assistant_message: 'Watching.' });
  let listening = claude.wait();
  await until('the owner\'s page says a chat listens', () => jipLocal.got.some((m) => m.t === 'listening' && (m.lanes as string[]).includes(jipLane.id)));
  check('the owner\'s page says a chat listens in the project', true);

  // 3. A comment at level 1: it reaches the owner's Mac as a comment for people; the chat is not woken.
  const hello = thread(laneId, 'The order button is hard to find.');
  const one = await annaRoom.propose(hello);
  check('the friend comments at level 1', one.t === 'ack', JSON.stringify(one));
  const seen = await jipLocal.find('the friend\'s comment', (e) => e.op.type === 'thread.opened' && e.op.comment.text === 'The order button is hard to find.');
  check('the owner\'s page gets it, by the friend', seen.actor.kind === 'person' && seen.op.comment.author.name === 'Anna', JSON.stringify(seen.actor));
  const early = await Promise.race([listening.woken.then(() => 'woken'), sleep(1500).then(() => 'quiet')]);
  check('a comment with no tag does not wake the chat', early === 'quiet');

  // 4. The owner raises her to level 2 (prompt agents) on his Mac, from his own page.
  const grant = await jipLocal.propose({ type: 'grant.changed', host: jipShare.host, person: anna.id, level: 2 });
  check('the owner raises the friend to level 2', grant.t === 'ack', JSON.stringify(grant));
  const raised = await annaRoom.find('her new level', (e) => e.op.type === 'grant.changed' && e.op.person === anna.id && e.op.level === 2);
  check('the friend\'s page is told her level, by the Mac\'s owner', raised.op.host === jipShare.host);

  // 5. She tags @claude: the chat is woken with her words fenced, changes the file, replies; the Mac holds the change.
  const ask = { type: 'comment.added', comment: { id: `c_${rand(10)}`, threadId: hello.thread.id, author: { kind: 'system' }, text: '@claude Make the button say Order now.', mentions: [], createdAt: 0 } };
  const tagged = await annaRoom.propose(ask);
  check('the friend tags @claude at level 2', tagged.t === 'ack', JSON.stringify(tagged));
  const wake = await Promise.race([listening.woken, sleep(20_000).then(() => '')]);
  check('the owner\'s idle chat is woken with her comment', wake.includes(hello.thread.id) || wake.includes('Make the button say Order now'), wake.slice(0, 300));
  check('her words reach the chat inside a fenced block, never as the prompt itself', !wake.startsWith('@claude') && /<<<(avec-comment-[0-9a-f]{16})[^\n]*\n[^]*Make the button say Order now\.[^]*?\n\1>>>/.test(wake), wake.slice(0, 600));
  const context = await claude.tool('GET', `/tools/context?thread=${hello.thread.id}&agent=claude&session=${claude.session}`);
  await claude.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_one', tool_input: { file_path: join(kitchen.root, 'Button.txt') } });
  writeFileSync(join(kitchen.root, 'Button.txt'), 'Order now\n');
  await claude.hook('PostToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_one', tool_input: { file_path: join(kitchen.root, 'Button.txt') }, tool_response: { ok: true } });
  // A second edit in the same turn: a second version of the same change, which must not make a second card.
  await sleep(1200);
  await claude.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_two', tool_input: { file_path: join(kitchen.root, 'Button.txt') } });
  writeFileSync(join(kitchen.root, 'Button.txt'), 'Order now!\n');
  await claude.hook('PostToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_two', tool_input: { file_path: join(kitchen.root, 'Button.txt') }, tool_response: { ok: true } });
  await sleep(1200);
  const reply = await claude.tool('POST', '/tools/reply', { thread: hello.thread.id, receipt: context.receipt, status: 'done', text: 'The button now says Order now.', agent: 'claude', session: claude.session });
  check('the stub chat reads the thread and replies', typeof context.receipt === 'string' && !reply.error, JSON.stringify(reply).slice(0, 300));
  await claude.hook('Stop', { stop_hook_active: false, last_assistant_message: 'Done.' });
  listening = claude.wait();
  await jipLocal.find('the hold card', (e) => e.op.type === 'run.waiting' && e.op.laneId === jipLane.id && e.op.by?.id !== 'new-checkout', 20_000);
  // The card is asked again as the turn's last version lands: the newest one is the one to answer.
  await sleep(1500);
  const card = jipLocal.ops('run.waiting').filter((e) => e.op.laneId === jipLane.id).at(-1);
  console.log(`  the owner's page got ${jipLocal.ops('run.waiting').filter((e) => e.op.laneId === jipLane.id && e.op.by?.id !== 'new-checkout').length} hold card(s) for the change`);
  check('the owner\'s Mac holds the change for his yes, naming her', card.op.by?.name === 'Anna' || (card.op.others ?? []).some((o: any) => o.name === 'Anna'), JSON.stringify(card.op));
  const annaReply = await annaRoom.find('the chat\'s reply', (e) => e.op.type === 'comment.added' && e.op.comment.threadId === hello.thread.id && e.op.comment.author.kind === 'agent');
  check('the friend sees the reply, one line', !annaReply.op.comment.text.includes('\n'), annaReply.op.comment.text);
  // One card for one change: asked at most once while the chat still works on it (with no yes to give), and once more,
  // in the same place, when it stops. Never once per version.
  const asked = jipLocal.ops('run.waiting').filter((e) => e.op.laneId === jipLane.id && e.op.by?.id !== 'new-checkout');
  check('one card for one change: at most once while the chat works, then once when it stops', asked.filter((e) => e.op.working).length <= 1 && asked.filter((e) => !e.op.working).length === 1 && !card.op.working, asked.map((e) => `${e.op.versionId}${e.op.working ? ' (working)' : ''}`).join(', '));
  // The friend: status only, from the room's log as her page has it.
  const herView = (upTo?: (e: any) => boolean) => {
    const state = emptyState();
    for (const e of annaRoom.entries()) { apply(state, e); if (upTo?.(e)) break; }
    const viewer = { me: anna.id ?? null, here: {}, online: null, names: new Map(members.members.map((m: any) => [m.id, m.name])) };
    const lane = state.lanes[laneId];
    const held = heldChange(state, lane, viewer);
    const r = requestState(state, hello.thread.id, viewer);
    return { lane: held && heldLine(held.owner, held.answer), thread: r && requestLine(r) };
  };
  await until('the friend\'s page has the card', () => annaRoom.ops('run.waiting').find((e) => e.op.versionId === card.op.versionId));
  const waitingForHim = herView();
  check('the friend sees "Waiting for Jip’s yes" on her request\'s thread and on the project, no card', waitingForHim.lane === 'Waiting for Jip’s yes' && waitingForHim.thread === 'Waiting for Jip’s yes', JSON.stringify(waitingForHim));

  // 6. Yes on the owner's page: exactly that version builds (the stub build) and its still reaches the friend.
  const yes = await jipLocal.propose({ type: 'run.allowed', laneId: jipLane.id, versionId: card.op.versionId });
  check('the owner says yes on his page', yes.t === 'ack', JSON.stringify(yes));
  await annaRoom.find('the owner\'s yes', (e) => e.op.type === 'run.allowed' && e.op.versionId === card.op.versionId);
  const saidYes = herView((e) => e.op.type === 'run.allowed' && e.op.versionId === card.op.versionId);
  check('then "Jip said yes · building"', saidYes.lane === 'Jip said yes · building' && saidYes.thread === 'Jip said yes · building', `${JSON.stringify(saidYes)} ${JSON.stringify(annaRoom.entries().filter((e) => e.op.type.startsWith('run.')).map((e) => ({ seq: e.seq, origin: e.origin, actor: e.actor.kind, ...e.op, signed: undefined })))}`);
  const built = await annaRoom.find('the new still', (e) => e.op.type === 'frame.captured' && e.op.frame.laneId === laneId && e.op.frame.versionId !== frame.op.frame.versionId, 60_000);
  check('the friend sees the result: a still of the version the yes let through', built.op.frame.versionId === card.op.versionId, `${built.op.frame.versionId} vs ${card.op.versionId}`);

  // 7. The friend's Mac hosts a project of hers on the same canvas, from the same repository (a canvas holds one
  // repository's projects); the owner comments there from the room.
  const annaLocal = await localPage(annaMac).open();
  const garden = await project(annaMac, 'Garden', 'Water', kitchen.root);
  const annaLane = await lane(annaMac, annaLocal, garden.root);
  const annaShare = await share(annaMac, annaLane.id, anna, canvas.id);
  check('the friend links her Mac as a member', /^host_/.test(annaShare.host) && annaShare.host !== jipShare.host);
  const gardenAtRoom = await jipRoom.find('her project', (e) => e.op.type === 'lane.registered' && e.op.lane.title === 'Garden');
  check('the owner\'s page at the room gets her project, hosted by her Mac', gardenAtRoom.op.lane.host === annaShare.host);
  // An unrelated repository of hers is not linked onto that canvas, whoever approves it: the room refuses it.
  const shed = await project(annaMac, 'Shed', 'Paint');
  const shedLane = await lane(annaMac, annaLocal, shed.root);
  await owner(annaMac, 'POST', `/projects/${shedLane.id}/share/start`, {});
  const shedWaits = await until('the unrelated project\'s link code', async () => { const s = await owner(annaMac, 'GET', `/projects/${shedLane.id}/share`); return s.phase === 'waiting' && s; });
  const shedCode = new URL(shedWaits.url).searchParams.get('code')!;
  const shedFit = await api(anna, 'GET', `/api/link/${shedCode}`);
  const shedRefused = await api(jip, 'POST', '/api/link/approve', { user: shedCode, canvas: canvas.id }).then(() => 'approved', (e: Error) => e.message);
  check('another repository is refused on the canvas by the room, and the approve page is told so', shedFit.fit?.[canvas.id] === 'other' && /409 .*another repository/.test(shedRefused), JSON.stringify({ fit: shedFit.fit, shedRefused }));
  await owner(annaMac, 'POST', `/projects/${shedLane.id}/share/cancel`, {});
  const onHers = thread(gardenAtRoom.op.lane.id, 'Lovely. Could the button be green?');
  const ownerComment = await jipRoom.propose(onHers);
  check('the owner comments on her project', ownerComment.t === 'ack', JSON.stringify(ownerComment));
  const atHerMac = await annaLocal.find('his comment', (e) => e.op.type === 'thread.opened' && e.op.comment.text === 'Lovely. Could the button be green?');
  check('her Mac\'s own page gets it, by the owner', atHerMac.op.comment.author.name === 'Jip');
  const atHisMac = await jipLocal.find('her project on his Mac', (e) => e.op.type === 'lane.registered' && e.op.lane.title === 'Garden', 10_000).catch(() => undefined);
  check('the owner\'s own Mac gets her project too', !!atHisMac);

  // 8. The room restarts (a deploy, an eviction): both Macs dial back in and nothing is lost or doubled.
  const before = annaRoom.entries().length;
  await stopRoom();
  await until('both Macs see the room go', async () => !(await owner(jipMac, 'GET', `/projects/${jipLane.id}/share`)).connected && !(await owner(annaMac, 'GET', `/projects/${annaLane.id}/share`)).connected, 15_000);
  await startRoom();
  await until('both Macs are back', async () => (await owner(jipMac, 'GET', `/projects/${jipLane.id}/share`)).connected && (await owner(annaMac, 'GET', `/projects/${annaLane.id}/share`)).connected, 40_000);
  check('both Macs reconnect after the room restarts', true);
  const again = await roomPage(anna, canvas.id).open(0);
  await until('the friend\'s new page catches up', () => again.entries().length >= before, 10_000);
  const seqs = again.entries().map((e) => e.seq);
  check('the room kept everything, in order, with no gaps', seqs.every((s, i) => s === i + 1) && seqs.length >= before, `${seqs.length} entries, ${before} before`);
  const after = await again.propose(thread(laneId, 'Back again.'));
  check('the friend comments after the restart', after.t === 'ack', JSON.stringify(after));
  await jipLocal.find('her comment after the restart', (e) => e.op.type === 'thread.opened' && e.op.comment.text === 'Back again.');
  check('the owner\'s Mac gets it', true);

  // 9. An old page: one from before a change the room now knows, or after one it does not know yet.
  const old = await roomPage(anna, canvas.id).open(seqs.length);
  const unknown = await old.propose({ type: 'sticker.added', sticker: { id: 'st_abcdef12' } });
  check('an op the room does not know is refused in words', unknown.t === 'reject' && typeof unknown.reason === 'string' && unknown.reason.length > 0, JSON.stringify(unknown));
  old.ws.send('ping');
  await until('the old page still answers', () => old.got.some((m) => m.t === 'pong'), 5000).then(() => check('the old page stays connected', old.open_), () => check('the old page stays connected', false));
  const shaped = await old.propose({ type: 'comment.added', comment: { id: 'c_old', threadId: hello.thread.id, text: 'From an old page.' } });
  check('an op in an older shape is refused, not taken half', shaped.t === 'reject', JSON.stringify(shaped));

  // 10. Two people, one repository (facts first, for the design): the friend clones the owner's project to her Mac and
  // shares it to the same canvas. What is checked is what holds today; what is only seen is printed as a fact.
  const fact = (what: string) => console.log(`  fact: ${what}`);
  // The room restarted in 8: his page there is a new one.
  const room10 = await roomPage(jip, canvas.id).open();
  await owner(annaMac, 'POST', `/projects/${annaLane.id}/share/stop`, {});
  // His first share wrote the repository's canvas into the project; he commits it, as he is asked to.
  const file = (() => { try { return JSON.parse(readFileSync(join(kitchen.root, '.avec/project.json'), 'utf8')); } catch { return undefined; } })();
  check('his first share wrote .avec/project.json naming the canvas', file?.canvas === canvas.id && file?.room === new URL(ROOM).origin, JSON.stringify(file));
  const toCommit = (await owner(jipMac, 'GET', `/projects/${laneId}/share`)).commit;
  check('his share asks him to commit the project file and Avec’s ignore file together', JSON.stringify(toCommit) === JSON.stringify(['.avec/project.json', '.avec/.gitignore']), JSON.stringify(toCommit));
  execFileSync('git', ['add', '.avec/project.json', '.avec/.gitignore'], { cwd: kitchen.root, stdio: 'ignore' });
  execFileSync('git', ['commit', '-qm', 'Avec project'], { cwd: kitchen.root, env: { ...process.env, HOME: jipMac.home }, stdio: 'ignore' });
  const herRoot = join(annaMac.home, 'Kitchen');
  execFileSync('git', ['clone', '-q', kitchen.root, herRoot], { env: { ...process.env, HOME: annaMac.home }, stdio: 'ignore' });
  // Both "Macs" run on this one machine, so the port the committed map names is taken: hers gets its own, as a hand
  // edit not committed. On two real Macs the same port is free on each.
  const herPort = await freePort();
  webPorts.push(herPort);
  for (const f of ['.avec/map.json', 'server.mjs']) writeFileSync(join(herRoot, f), readFileSync(join(herRoot, f), 'utf8').replaceAll(String(kitchen.webPort), String(herPort)));
  const herLane = await owner(annaMac, 'POST', '/lanes', { cwd: herRoot, agent: 'claude' });
  const herFirst = await annaLocal.find('her clone\'s first build card', (e) => e.op.type === 'run.waiting' && e.op.laneId === herLane.id);
  await annaLocal.propose({ type: 'run.allowed', laneId: herLane.id, versionId: herFirst.op.versionId });
  const herStart = await owner(annaMac, 'POST', `/projects/${herLane.id}/web/start`, {}).then(() => 'started', (e: Error) => e.message);
  const herStill = await annaLocal.find('a still of her clone', (e) => e.op.type === 'frame.captured' && e.op.frame.laneId === herLane.id, 30_000).catch(() => undefined);
  check('her clone builds and its preview gives a still on her Mac', herStart === 'started' && !!herStill, herStart);
  // Her browser session from before the room restarted is gone at the room's API: she signs in again.
  anna.cookie = (await signIn('Anna')).cookie;
  const herShare = await share(annaMac, herLane.id, anna, canvas.id);
  check('her Mac asks for the canvas the project names: the approve page has it chosen', new URL(lastLinkUrl).searchParams.get('canvas') === canvas.id, lastLinkUrl);
  check('the friend shares her clone of the same repository to the same canvas', herShare.canvasId === canvas.id, JSON.stringify({ canvas: herShare.canvasId, host: herShare.host }));
  fact(`her Mac is ${herShare.host === annaShare.host ? 'the same host as' : 'a new host, not'} the one that shared Garden: each link makes its own`);
  const kitchens = await until('both Kitchens in the room', () => { const l = [...new Map(room10.ops('lane.registered').filter((e) => e.op.lane.title === 'Kitchen').map((e) => [e.op.lane.id, e])).values()]; return l.length >= 2 && l; }, 40_000).catch(async (e) => { console.log(JSON.stringify({ lanes: room10.ops('lane.registered').map((x) => [x.op.lane.title, x.op.lane.host, x.origin]), herLane, status: await owner(annaMac, 'GET', `/projects/${herLane.id}/share`), log: annaMac.log().slice(-1500) })); throw e; });
  check('both Macs\' checkouts are in one room, as two projects with the same name', kitchens.length === 2 && kitchens[0].op.lane.host !== kitchens[1].op.lane.host && kitchens[0].op.lane.id !== kitchens[1].op.lane.id);
  fact(`lanes in the room: ${kitchens.map((e: any) => `${e.op.lane.id} "${e.op.lane.title}" ${e.op.lane.branch} on ${e.op.lane.host === jipShare.host ? 'his' : 'her'} Mac`).join('; ')}`);
  const latest = (id: string) => room10.ops('lane.registered').filter((e) => e.op.lane.id === id).at(-1)?.op.lane;
  await until('both name the repository', () => kitchens.every((e: any) => latest(e.op.lane.id)?.repo === canvas.id), 10_000).catch(() => undefined);
  check('both checkouts name the same repository in the room', kitchens.every((e: any) => latest(e.op.lane.id)?.repo === canvas.id), JSON.stringify(kitchens.map((e: any) => latest(e.op.lane.id)?.repo)));
  const versionsOf = (id: string) => room10.ops('version.created').filter((e) => e.op.version.laneId === id).map((e) => e.op.version);
  const his = versionsOf(laneId), hers = versionsOf(kitchens.find((e: any) => e.op.lane.host === herShare.host)!.op.lane.id);
  fact(`versions are per lane: his ${his.map((v: any) => `#${v.n}`).join(',')}, hers ${hers.map((v: any) => `#${v.n}`).join(',') || 'none'}; her first version is at ${hers[0]?.commit && his.some((v: any) => v.commit === hers[0].commit) ? 'a commit he has a version of too' : 'a commit none of his versions has'}; trees ${his.some((v: any) => v.tree === hers[0]?.tree) ? 'equal' : 'differ (her port edit)'}`);
  const herLaneInRoom = kitchens.find((e: any) => e.op.lane.host === herShare.host)!.op.lane.id;
  const herStillInRoom = await room10.find('her still in the room', (e) => e.op.type === 'frame.captured' && e.op.frame.laneId === herLaneInRoom, 20_000).then(() => true, () => false);
  fact(`her still taken before she shared ${herStillInRoom ? 'reaches' : 'does not reach'} the room within 20 s`);
  const frames = room10.ops('frame.captured').filter((e) => kitchens.some((k: any) => k.op.lane.id === e.op.frame.laneId));
  fact(`stills are per lane: ${frames.length} in the room for the two Kitchens, ${frames.filter((e) => e.op.frame.laneId === laneId).length} his`);
  // By screen (slice 3): her Mac compares her still with the base's, his checkout on main, through the room's copy of
  // his picture. Her clone's button still says what his said before his chat changed it, so hers is a variant.
  const comparedIn = (frameOf: (e: any) => boolean, what: string) => room10.find(what, (e) => e.op.type === 'frame.compared' && e.op.laneId === herLaneInRoom && frameOf(e), 40_000).catch(() => undefined);
  const firstCompared = await comparedIn(() => true, 'her Mac compares her still with his');
  const rowsNow = (filter: 'screens' | 'all') => { const st = emptyState(); for (const e of room10.entries()) apply(st, e); return checkoutFrames(st, st.lanes[herLaneInRoom], filter) ?? []; };
  check('her Mac compares her Kitchen with his through the room, and her changed screen is a variant beside his', !!firstCompared && firstCompared.op.ratio > 0 && rowsNow('screens').some((f) => f.laneId === herLaneInRoom), JSON.stringify(firstCompared?.op ?? annaMac.log().slice(-800)));
  // Compare (slice 5): her variant opens against his base still, named by whose each side is, with where they differ.
  const variantNow = (() => { const st = emptyState(); for (const e of room10.entries()) apply(st, e); const f = rowsNow('screens').find((x) => x.laneId === herLaneInRoom); return f ? compareWithBase(st, f, (id) => (id === st.lanes[herLaneInRoom]!.owner ? 'Anna' : 'Jip')) : null; })();
  check('her variant compares against his base still, Anna against Jip · main', !!variantNow && variantNow.before.laneId === laneId && variantNow.label === 'Jip · main' && variantNow.after.startsWith('Anna · '), JSON.stringify(variantNow && { before: variantNow.before.laneId, label: variantNow.label, after: variantNow.after, unknown: variantNow.unknown, boxes: variantNow.marks.boxes.length }));
  // She brings her button to what his says: her next still matches his, and adds nothing to the row.
  // What his still shows is what his preview serves (from the copy he approved), not his folder as it is now.
  const served = await fetch(`http://127.0.0.1:${kitchen.webPort}/`).then((r) => r.text(), () => '');
  const hisButton = /<button>([^<]*)<\/button>/.exec(served)?.[1] ?? readFileSync(join(kitchen.root, 'Button.txt'), 'utf8').trim();
  fact(`his preview's button says "${hisButton}", his folder's "${readFileSync(join(kitchen.root, 'Button.txt'), 'utf8').trim()}"`);
  writeFileSync(join(herRoot, 'Button.txt'), `${hisButton}\n`);
  // A capture asked while the edit is still settling is turned down until the next quiet version: asked again.
  await until('her capture after the edit', () => owner(annaMac, 'POST', '/capture', { cwd: herRoot }).then(() => true, () => sleep(500).then(() => false)), 30_000);
  // Stills taken while the edit settled are compared too: what counts is her newest one, once it is compared.
  const newest = () => room10.ops('frame.compared').filter((e) => e.op.laneId === herLaneInRoom && e.op.frameId !== firstCompared?.op.frameId).at(-1);
  const matched = await until('her newest still compared and matching', () => { const m = newest(); return m && m.op.ratio === 0 ? m : false; }, 40_000).catch(() => newest());
  const rows = rowsNow('screens');
  check('an unchanged screen is not a variant: only his still is in its row', !!matched && matched.op.ratio === 0 && matched.op.moved.length === 0 && rows.length > 0 && rows.every((f) => f.laneId !== herLaneInRoom), JSON.stringify({ matched: matched?.op, rows: rows.map((f) => f.laneId) }));
  check('every checkout\'s stills are one choice away (All checkouts)', rowsNow('all').some((f) => f.laneId === herLaneInRoom));
  // Who and how far (slice 4): her versions carry how far her checkout is from her own main, and the page names her
  // variants by it; his, the base, name nobody.
  // Measured after each version is made (`version.measured`), against his base's commit when her Mac has it.
  const measuredBase = () => { const s = emptyState(); for (const e of room10.entries()) apply(s, e); return distanceOf(s, herLaneInRoom); };
  const herBase = await until('her version measured', () => measuredBase() ?? false, 20_000).catch(() => undefined);
  fact(`her newest version says ${JSON.stringify(herBase)}`);
  check('her versions say how far her checkout is from the base', herBase?.branch === 'main' && Number.isInteger(herBase.ahead) && Number.isInteger(herBase.behind) && Number.isInteger(herBase.files), JSON.stringify(herBase));
  const st = emptyState(); for (const e of room10.entries()) apply(st, e);
  const all = checkoutFrames(st, st.lanes[herLaneInRoom], 'all') ?? [];
  const whose = all.map((f) => whoOf(st, f, (id) => (id === st.lanes[herLaneInRoom]!.owner ? 'Anna' : 'Jip')));
  check('the page names her variants with her face and distance, and his base with none', all.some((f, i) => f.laneId === herLaneInRoom && whose[i]?.name === 'Anna' && whose[i]!.line.startsWith('main · ')) && all.every((f, i) => f.laneId !== laneId || !whose[i]), JSON.stringify(whose.filter(Boolean)));
  // What the page opens on with no ?project=, and what its switcher calls each Kitchen: the page's own rules
  // (canvas/src/model/projects.ts), on the room's log as it is now, for each of them as the room knows them.
  const roomState = (() => { const st = emptyState(); for (const e of room10.entries()) apply(st, e); return st; })();
  // His browser session from before the room restarted is gone too.
  jip.cookie = (await signIn('Jip')).cookie;
  const [jipId, annaId] = await Promise.all([jip, anna].map((p) => api(p, 'GET', '/api/me').then((m) => m.person.id as string)));
  // Her Garden was shared to this canvas earlier on, so it counts as hers here too: she opens on a project of her own.
  const opens = (id: string) => firstProject(roomState.lanes, id, canvas.id);
  check('a room page with no project named opens on the viewer’s own project: his Kitchen for him, one of hers for her', opens(jipId)?.id === laneId && opens(annaId)?.owner === annaId && opens(annaId)?.host !== jipShare.host, JSON.stringify({ his: opens(jipId)?.title, hers: opens(annaId)?.title }));
  const names = new Map([[jipId, 'Jip'], [annaId, 'Anna']]);
  const labels = kitchens.map((e: any) => projectLabel(roomState.lanes[e.op.lane.id]!, roomState.lanes, (id) => names.get(id) ?? 'Someone'));
  check('the switcher names the two Kitchens by their owners', labels.includes('Kitchen · Jip') && labels.includes('Kitchen · Anna'), JSON.stringify(labels));
  const onHerKitchen = await room10.propose(thread(kitchens.find((e: any) => e.op.lane.host === herShare.host)!.op.lane.id, 'Which one is this?'));
  const reachedHer = await annaLocal.find('his comment on her Kitchen', (e) => e.op.type === 'thread.opened' && e.op.comment.text === 'Which one is this?', 10_000).then(() => true, () => false);
  check('a comment on her Kitchen goes to her Mac', onHerKitchen.t === 'ack' && reachedHer);
  const reachedHim = jipLocal.entries().some((e) => e.op.type === 'thread.opened' && e.op.comment.text === 'Which one is this?');
  fact(`his own Mac ${reachedHim ? 'also gets' : 'does not get'} that comment`);

  // 11. Fold on merge (slice 7), across the two Macs: she works on a branch of her shared checkout, he merges it into
  // his main, and her variants leave By screen once his checkout, the base, has stills of the merged commit.
  const roomNow = () => { const s = emptyState(); for (const e of room10.entries()) apply(s, e); return s; };
  const gitAs = (mac: Mac, cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, HOME: mac.home }, encoding: 'utf8' }).trim();
  // He commits what his folder has, so his checkout is clean on main: the base measured 0 ahead with nothing uncommitted.
  gitAs(jipMac, kitchen.root, 'commit', '-qam', 'His button', '--allow-empty');
  const hisHead = gitAs(jipMac, kitchen.root, 'rev-parse', 'HEAD');
  const baseClean = await until('his base measured clean at his head', () => { const d = distanceOf(roomNow(), laneId); return d && d.commit === hisHead && d.head === hisHead && d.ahead === 0 && d.files === 0 ? d : false; }, 40_000).catch(() => distanceOf(roomNow(), laneId));
  check('his checkout, the base, is measured clean at his newest commit', baseClean?.head === hisHead && baseClean?.ahead === 0 && baseClean?.files === 0, JSON.stringify(baseClean));
  // She takes his main and starts a branch from it. Her port edit goes: committed work only, so the merge is clean. The
  // preview she already runs keeps the port it was started on.
  gitAs(annaMac, herRoot, 'fetch', '-q', 'origin');
  gitAs(annaMac, herRoot, 'checkout', '-q', '--', '.');
  gitAs(annaMac, herRoot, 'checkout', '-q', '-b', 'anna/today', 'origin/main');
  writeFileSync(join(herRoot, 'Button.txt'), 'Order today\n');
  gitAs(annaMac, herRoot, 'commit', '-qam', 'Order today');
  const herHead = gitAs(annaMac, herRoot, 'rev-parse', 'HEAD');
  const onBranch = await until('her branch in the room, worked on', () => { const s = roomNow(); const d = distanceOf(s, herLaneInRoom); return s.lanes[herLaneInRoom]?.branch === 'anna/today' && d?.head === herHead && d.ahead >= 1 && s.workedOn?.[herLaneInRoom] ? s : false; }, 60_000).catch(() => undefined);
  const herNow = onBranch ?? roomNow();
  check('her checkout on a branch, ahead of his base, is a variant and not folded', !!onBranch && foldOf(herNow, herNow.lanes[herLaneInRoom]!) === null, JSON.stringify({ branch: herNow.lanes[herLaneInRoom]?.branch, base: distanceOf(herNow, herLaneInRoom), workedOn: herNow.workedOn?.[herLaneInRoom] }));
  // He merges her branch into his main: a fast-forward to her commit, as a pull from her would be.
  gitAs(jipMac, kitchen.root, 'fetch', '-q', herRoot, 'anna/today');
  gitAs(jipMac, kitchen.root, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
  // Her Mac measures her branch again against his new head: in the base, which is still updating until it has stills.
  const merged = await until('her branch measured as merged', () => { const s = roomNow(); const d = distanceOf(s, herLaneInRoom); return d?.commit === herHead && d.ahead === 0 && d.files === 0 ? s : false; }, 60_000).catch(() => undefined);
  const mergedNow = merged ?? roomNow();
  const firstFold = foldOf(mergedNow, mergedNow.lanes[herLaneInRoom]!);
  fact(`right after the merge her row says ${firstFold}`);
  check('once he merges, her Mac measures her branch in his base and her row folds', !!merged && firstFold !== null, JSON.stringify({ base: distanceOf(mergedNow, herLaneInRoom), his: distanceOf(mergedNow, laneId), fold: firstFold }));
  // His checkout builds the merged commit: a guarded project asks him first, on his page, as before.
  const hisCard = await room10.find('a card for the merged commit, if his project asks', (e) => e.op.type === 'run.waiting' && e.op.laneId === laneId && !e.op.working && roomNow().versions[e.op.versionId]?.base?.head === herHead, 20_000).catch(() => undefined);
  fact(`his project ${hisCard ? 'asked for his yes on the merged commit' : 'built the merged commit without asking'}`);
  if (hisCard) await jipLocal.propose({ type: 'run.allowed', laneId, versionId: hisCard.op.versionId });
  const inBase = await until('her row in the base', () => { const s = roomNow(); return foldOf(s, s.lanes[herLaneInRoom]!) === 'in-base' ? s : false; }, 90_000).catch(() => undefined);
  const foldedNow = inBase ?? roomNow();
  const foldedRows = checkoutFrames(foldedNow, foldedNow.lanes[herLaneInRoom], 'screens') ?? [];
  check('with stills of the merged commit on his checkout, her variants leave By screen', !!inBase && foldedRows.length > 0 && foldedRows.every((f) => f.laneId !== herLaneInRoom), JSON.stringify({ fold: foldOf(foldedNow, foldedNow.lanes[herLaneInRoom]!), rows: foldedRows.map((f) => f.laneId), his: distanceOf(foldedNow, laneId) }));
  check('and All checkouts still shows them', (checkoutFrames(foldedNow, foldedNow.lanes[herLaneInRoom], 'all') ?? []).some((f) => f.laneId === herLaneInRoom));

  // 12. One Mac, two shared projects: her Kitchen stays shared to his canvas while she shares a new project of hers to
  // a canvas of her own. Her Mac now dials the room through a recorder, so what each room is SENT is checked, not only
  // what each room's pages show: neither room may learn the other project exists.
  const tap = await recorder();
  annaLocal.close();
  await restartMac(annaMac, tap.url);
  const sharedNow = async (id: string) => { const s = await owner(annaMac, 'GET', `/projects/${id}/share`); return s.phase === 'shared' && s.connected; };
  await until('her Kitchen back through the recorder', () => sharedNow(herLane.id), 40_000);
  let herPage = await localPage(annaMac).open();
  const allotment = (await api(anna, 'POST', '/api/canvases', { name: 'Allotment' })) as { id: string };
  const orchard = await project(annaMac, 'Orchard', 'Pick');
  const orchardLane = await lane(annaMac, herPage, orchard.root);
  const orchardShare = await share(annaMac, orchardLane.id, anna, allotment.id);
  const listed = await owner(annaMac, 'GET', '/projects/shared');
  const bothOn = (listed.projects ?? []).filter((x: any) => x.connected);
  check('her Mac keeps two projects shared at once, each to its own canvas, both connected', bothOn.length === 2 && bothOn.some((x: any) => x.project === herLane.id && x.id === canvas.id) && bothOn.some((x: any) => x.project === orchardLane.id && x.id === allotment.id), JSON.stringify(listed));
  const health = JSON.stringify(await fetch(`${annaMac.base}/health`).then((r) => r.json()));
  check('her Mac’s open health check names no project or canvas', [herLane.id, orchardLane.id, canvas.id, allotment.id].every((x) => !health.includes(x)), health);
  check('each room knows her Mac by a name of its own', orchardShare.host !== herShare.host && orchardShare.host !== annaShare.host, JSON.stringify([orchardShare.host, herShare.host, annaShare.host]));
  const hisA = await roomPage(jip, canvas.id).open(), hersB = await roomPage(anna, allotment.id).open();
  const orchardInB = await hersB.find('her Orchard', (e) => e.op.type === 'lane.registered' && e.op.lane.title === 'Orchard', 20_000);
  check('her Orchard reaches her canvas, hosted under that room\'s name for her Mac', orchardInB.op.lane.host === orchardShare.host);
  // A comment in each room reaches her Mac.
  const comment = async (page: Page, laneOf: string, text: string) => {
    const said = await page.propose(thread(laneOf, text));
    const got = await herPage.find(`"${text}" on her Mac`, (e) => e.op.type === 'thread.opened' && e.op.comment.text === text, 15_000).then(() => true, () => false);
    return said.t === 'ack' && got;
  };
  check('a comment in his canvas on her Kitchen reaches her Mac', await comment(hisA, herLaneInRoom, 'Still here?'));
  check('a comment in her canvas on her Orchard reaches her Mac', await comment(hersB, orchardLane.id, 'Pick the apples.'));
  // Her Mac restarts: both shares come back on their own.
  herPage.close();
  await restartMac(annaMac, tap.url);
  const backBoth = await until('both her shares back after a restart', async () => (await sharedNow(herLane.id)) && (await sharedNow(orchardLane.id)), 40_000).then(() => true, () => false);
  check('after her Mac restarts, both shares come back', backBoth);
  herPage = await localPage(annaMac).open();
  check('a comment in each room after the restart reaches her Mac', await comment(hisA, herLaneInRoom, 'And now?') && await comment(hersB, orchardLane.id, 'And the pears.'));
  // Stopping one share leaves the other connected.
  await owner(annaMac, 'POST', `/projects/${orchardLane.id}/share/stop`, {});
  await until('her Orchard stops', async () => !(await sharedNow(orchardLane.id)), 10_000).catch(() => undefined);
  check('stopping her Orchard\'s share stops that one only', !(await sharedNow(orchardLane.id)) && await sharedNow(herLane.id));
  check('and his canvas still reaches her Mac', await comment(hisA, herLaneInRoom, 'Only the orchard stopped?'));
  // What each room was sent: nothing that names the other room's project, canvas, people or name for her Mac.
  const toA = tap.sent.filter((x) => x.canvas === canvas.id), toB = tap.sent.filter((x) => x.canvas === allotment.id);
  const strayed = tap.sent.filter((x) => x.canvas !== canvas.id && x.canvas !== allotment.id && x.canvas !== '' );
  const leaks = (to: Sent[], marks: Record<string, string>) => Object.entries(marks).flatMap(([what, mark]) => to.filter((x) => x.text.includes(mark)).map((x) => `${what}: ${x.text.slice(0, 300)}`));
  const intoA = leaks(toA, { 'her Orchard\'s lane': orchardLane.id, 'her canvas': allotment.id, 'her Mac\'s name there': orchardShare.host, 'the Orchard\'s title': 'Orchard', 'the Orchard\'s folder': orchard.root });
  const intoB = leaks(toB, { 'her Kitchen\'s lane': herLane.id, 'her Kitchen in his room': herLaneInRoom, 'her Garden\'s lane': annaLane.id, 'his canvas': canvas.id, 'her Mac\'s names there': herShare.host, 'her Mac\'s first name there': annaShare.host, 'his project': laneId, 'his Mac': jipShare.host, 'him': jipId, 'the Kitchen\'s title': 'Kitchen', 'the Garden\'s title': 'Garden' });
  check('the recorder saw her Mac send each room its own project', toA.some((x) => x.text.includes(herLaneInRoom)) && toB.some((x) => x.text.includes(orchardLane.id)) && strayed.length === 0, JSON.stringify({ a: toA.length, b: toB.length, strayed: strayed.map((x) => x.text.slice(0, 120)) }));
  check('his canvas is sent nothing of her Orchard: no lane, canvas, title, folder or name for her Mac there', intoA.length === 0, intoA.slice(0, 5).join(' | '));
  check('her canvas is sent nothing of his canvas: no lane, canvas, title, person or name for her Mac there', intoB.length === 0, intoB.slice(0, 5).join(' | '));
  // Numbered for each room alone: what her Mac wrote to his canvas has no gaps where the Orchard's entries went.
  const fresh = await roomPage(jip, canvas.id).open(0);
  await sleep(1000);
  const herSeqs = fresh.entries().filter((e) => e.origin?.host === herShare.host).map((e) => e.origin.seq as number);
  check('her entries in his canvas are numbered with no gaps', herSeqs.length > 0 && herSeqs.every((n, i) => n === herSeqs[0]! + i), JSON.stringify(herSeqs.slice(-20)));
  for (const p of [hisA, hersB, herPage, fresh]) p.close();
  tap.stop();
  for (const p of [jipLocal, jipRoom, annaRoom, again, old, room10]) p.close();
  listening.stop();
} catch (error) {
  failed = error;
  console.error(error instanceof Error ? error.message : error);
} finally {
  // Each Mac stops as asked, which stops the previews it started (they run in their own process groups).
  await Promise.all(macs.map((mac) => fetch(`${mac.base}/stop`, { method: 'POST', headers: { 'x-avec-owner': mac.ownerKey, 'content-type': 'application/json' }, body: '{}' })
    .then(() => Promise.race([new Promise((r) => mac.proc.once('exit', r)), sleep(8000)]), () => undefined)));
  // Whatever still listens on a stand-in build's port was started here: stop it too.
  for (const port of webPorts) {
    try { for (const pid of execFileSync('/usr/sbin/lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).split('\n').filter(Boolean)) process.kill(Number(pid), 'SIGKILL'); } catch { /* Nothing there. */ }
  }
  for (const c of children) { try { if (c === room && c.pid) process.kill(-c.pid, 'SIGKILL'); else c.kill('SIGKILL'); } catch { /* Gone. */ } }
  await sleep(300);
  rmSync(scratch, { recursive: true, force: true });
}
const bad = results.filter(([, ok]) => !ok);
console.log(`${results.length - bad.length}/${results.length} passed in ${Math.round((Date.now() - started) / 1000)} s${failed ? ', and the run stopped early' : ''}.`);
process.exit(bad.length || failed ? 1 : 0);
