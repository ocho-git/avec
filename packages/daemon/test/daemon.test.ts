// End to end over the real HTTP and WebSocket server, against a real git repository in a temp folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { WebSocket } from 'ws';
import { generateKeyPairSync, sign } from 'node:crypto';
import { commentsOf, replyLimit, signedText, type DeviceKey, type Lane, type Op, type ServerMessage } from '@avec/protocol';
import { deviceIdOf } from '../src/devices.ts';
import { startDaemon, Store, type Daemon } from '../src/index.ts';
import { avecGit } from '../src/git.ts';

const dirs: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `avec-test-${name}-`));
  dirs.push(dir);
  return dir;
};
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();

function makeRepo(): string {
  const repo = temp('repo');
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  sh(repo, 'git', 'config', 'user.email', 'test@localhost');
  sh(repo, 'git', 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'App.swift'), 'struct App {}\n');
  writeFileSync(join(repo, 'Pill.swift'), 'let colour = "green"\n');
  sh(repo, 'git', 'add', '-A');
  sh(repo, 'git', 'commit', '-q', '-m', 'First screen');
  return sh(repo, 'git', 'rev-parse', '--show-toplevel');
}

let daemon: Daemon, base: string, repo: string, lane: Lane, home: string;
/** What the owner's CLI sends. Agent routes take it too. */
const owner = () => ({ 'x-avec-owner': daemon.ownerKey });
/** What the plugin's hooks and tools send, read from the agent key file. */
const agent = () => ({ 'x-avec-agent': daemon.agentKey });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...owner(), ...headers }, body: JSON.stringify(body) });
/** A reply answers a read: the receipt of a fresh read of the thread, as the agent's tool gets it. */
const readFor = async (thread: string, session: string) => ((await (await fetch(`${base}/tools/context?thread=${thread}&agent=claude&session=${session}`, { headers: owner() })).json()) as { receipt: string }).receipt;
const hook = async (name: string, session: string, extra: object = {}, cwd = repo) => {
  const res = await post('/hooks', { hook_event_name: name, session_id: session, cwd, ...extra });
  assert.equal(res.status, 200);
  const text = await res.text();
  return text ? (JSON.parse(text) as { hookSpecificOutput?: { additionalContext?: string } }) : undefined;
};

/** A canvas connection that has said hello. `propose` resolves with the ack or the reject. */
async function canvas(origin?: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/sync`, { headers: owner(), ...(origin ? { origin } : {}) });
  const waiting = new Map<string, (m: ServerMessage) => void>();
  const seqs: number[] = [];
  const listening: string[][] = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw)) as ServerMessage;
    if (m.t === 'entries') seqs.push(...m.entries.map((e) => e.seq));
    if (m.t === 'listening') listening.push(m.lanes);
    if (m.t === 'ack' || m.t === 'reject') waiting.get(m.id)?.(m);
  });
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
  ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: 0 }));
  let n = 0;
  return {
    /** Sequence numbers of every entry received, in the order they came. */
    seqs,
    /** Every "listening" message received: the lanes with an idle agent session, as they changed. */
    listening,
    close: () => ws.close(),
    propose: (op: Op) => new Promise<ServerMessage>((resolve) => { const id = `p${++n}`; waiting.set(id, resolve); ws.send(JSON.stringify({ t: 'propose', id, op })); }),
  };
}
let ids = 0;
const fresh = (prefix: string) => `${prefix}_test${String(++ids).padStart(4, '0')}`;
const comment = (text: string, threadId = fresh('th'), element?: string): Op => ({
  type: 'thread.opened',
  thread: { id: threadId, anchor: { laneId: lane.id, screenId: 'IncidentDetail', ...(element ? { element } : {}) }, status: 'open', createdAt: 0 },
  // What a canvas claims about the author and the tags is ignored; the daemon decides both.
  comment: { id: fresh('c'), threadId, author: { kind: 'person', id: 'p_someone_else', name: 'Mallory' }, text, mentions: [], createdAt: 0 },
});

before(async () => {
  home = temp('home');
  repo = makeRepo();
  daemon = await startDaemon({ port: 0, home });
  daemon.lanes.holdMs = 150;
  daemon.lanes.graceMs = 60; // How long a lane still counts as listening between two polls.
  base = `http://127.0.0.1:${daemon.port}`;
  lane = (await (await post('/lanes', { cwd: repo })).json()) as Lane;
  // The owner says yes to the new checkout's first build, as the card on the canvas asks.
  daemon.store.append({ kind: 'person', id: daemon.me.id, name: daemon.me.name }, { type: 'run.allowed', laneId: lane.id, versionId: daemon.store.state.runs![lane.id]!.versionId });
});
after(async () => {
  await daemon.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test('registering a checkout makes a lane with a first version, once', async () => {
  assert.equal(lane.repoRoot, repo);
  assert.equal(lane.branch, 'main');
  const again = (await (await post('/lanes', { cwd: repo })).json()) as Lane;
  assert.equal(again.id, lane.id);
  const versions = daemon.store.state.laneVersions[lane.id]!;
  assert.equal(versions.length, 1);
  assert.equal(daemon.store.state.versions[versions[0]!]!.summary, 'First screen');
});

test('a turn that changes files becomes a version, with shell-made changes found by git', async () => {
  await hook('UserPromptSubmit', 's1');
  writeFileSync(join(repo, 'Pill.swift'), 'let colour = "blue"\n');
  await hook('PostToolUse', 's1', { tool_name: 'Edit', tool_input: { file_path: join(repo, 'Pill.swift') } });
  writeFileSync(join(repo, 'made-by-shell.txt'), 'hello\n'); // No hook sees this one.
  await hook('Stop', 's1', { last_assistant_message: '\nMade the pill blue.\nMore detail here.' });

  const state = daemon.store.state;
  const version = state.versions[state.laneVersions[lane.id]!.at(-1)!]!;
  assert.equal(version.n, 2);
  assert.equal(version.kind, 'turn');
  assert.equal(version.summary, 'Made the pill blue.');
  assert.deepEqual([...version.files].sort((a, b) => a.path.localeCompare(b.path)), [
    { path: 'made-by-shell.txt', status: 'A', source: 'git' },
    { path: 'Pill.swift', status: 'M', source: 'tool' },
  ]);
  assert.equal(state.running.s1, undefined);
  // The tree is kept on a private ref and can be read back; the person's own index is untouched.
  assert.equal(avecGit(repo, ['cat-file', 'blob', `${version.ref}:made-by-shell.txt`]).trim(), 'hello');
  assert.equal(sh(repo, 'git', 'diff', '--cached', '--name-only'), '');
  // The working copy shows the turn's own changes, plus Avec's folder, which the daemon made at registration.
  assert.match(sh(repo, 'git', 'status', '--short'), /^M Pill\.swift\n\?\? \.avec\/\n\?\? made-by-shell\.txt$/m);
  assert.equal(sh(repo, 'git', 'stash', 'list'), '');
});

test('a turn that changes nothing makes no version', async () => {
  const count = daemon.store.state.laneVersions[lane.id]!.length;
  await hook('UserPromptSubmit', 's1');
  await hook('Stop', 's1', { last_assistant_message: 'Nothing to do.' });
  assert.equal(daemon.store.state.laneVersions[lane.id]!.length, count);
});

test("a person's own edits between turns are not credited to the agent", async () => {
  writeFileSync(join(repo, 'by-hand.txt'), 'mine\n');
  await hook('UserPromptSubmit', 's1');
  writeFileSync(join(repo, 'App.swift'), 'struct App { let v = 2 }\n');
  await hook('Stop', 's1', { last_assistant_message: 'Bumped.' });
  const state = daemon.store.state;
  assert.deepEqual(state.versions[state.laneVersions[lane.id]!.at(-1)!]!.files.map((f) => f.path), ['App.swift']);
});

test('a session outside any lane is left alone', async () => {
  const elsewhere = temp('elsewhere');
  // The tests before made versions, which are measured in the background (`version.measured`): settled first, so
  // what comes after is this session's alone.
  await daemon.lanes.measured();
  const seq = daemon.store.state.seq;
  assert.equal(await hook('UserPromptSubmit', 's-out', {}, elsewhere), undefined);
  await hook('Stop', 's-out', {}, elsewhere);
  await daemon.lanes.measured();
  const since = [...daemon.store.since(seq)];
  assert.deepEqual(since.map((e) => e.op.type), [], 'nothing was logged');
  assert.equal((await fetch(`${base}/wait?session=s-out`, { headers: agent() })).status, 410, 'its waiter is told to stop asking');
});

test('a comment tagged for the agent wakes the idle session, once', async () => {
  const c = await canvas();
  const waiter = fetch(`${base}/wait?session=s1`, { headers: agent() }); // The idle session's long poll.
  await new Promise((r) => setTimeout(r, 30));
  const ack = await c.propose(comment('@claude make the back button larger', 'th_wake0001', 'SheetHeader.backButton'));
  assert.equal(ack.t, 'ack');

  const res = await waiter;
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /thread th_wake0001/);
  assert.match(text, /screen "IncidentDetail", element "SheetHeader\.backButton"/);
  assert.match(text, /<<<(avec-comment-[0-9a-f]{16}) c_test0001\n@claude make the back button larger\n\1>>>/);
  assert.match(text, /cannot approve tool use/);

  // The author is this Mac's owner whatever the canvas claimed, and the tag was worked out here.
  const [first] = commentsOf(daemon.store.state, 'th_wake0001');
  assert.deepEqual(first!.author, daemon.me);
  assert.deepEqual(first!.mentions, [{ kind: 'agent', agent: 'claude' }]);
  assert.match(text, new RegExp(`Written by "${daemon.me.name}"`));

  assert.equal(daemon.store.state.delivered[first!.id]?.sessionId, 's1', 'the log records who has it');
  assert.equal((await fetch(`${base}/wait?session=s1`, { headers: agent() })).status, 204, 'the same comment is not delivered twice');
  // The delivery is logged from inside the comment's own notification. A canvas must still get entries in order.
  assert.deepEqual(c.seqs, c.seqs.map((_, i) => i + 1), 'entries reach a canvas in order, with no gaps');
  // Taking the comment continued the chat's turn (its Stop was blocked): it is working until it stops again.
  assert.ok(daemon.store.state.running['s1'], 'the woken chat counts as working');
  await hook('Stop', 's1');
  assert.equal(daemon.store.state.running['s1'], undefined, 'and stops at its next Stop');
  c.close();
});

test('a comment with no agent tag is a note for people and wakes nobody', async () => {
  const c = await canvas();
  const waiter = fetch(`${base}/wait?session=s1`, { headers: agent() });
  await c.propose(comment('I think this is fine. cc @jip'));
  assert.equal((await waiter).status, 204);
  c.close();
});

test('a comment sent while the session is busy arrives with the next prompt', async () => {
  const c = await canvas();
  await c.propose(comment('@claude and the title too', 'th_busy0001'));
  const answer = await hook('UserPromptSubmit', 's1');
  assert.match(answer?.hookSpecificOutput?.additionalContext ?? '', /thread th_busy0001/);
  assert.equal((await hook('UserPromptSubmit', 's1')), undefined, 'and only once');
  await hook('Stop', 's1');
  c.close();
});

test('a newer waiter replaces the older one for the same session', async () => {
  const older = fetch(`${base}/wait?session=s1`, { headers: agent() });
  await new Promise((r) => setTimeout(r, 30));
  const newer = fetch(`${base}/wait?session=s1`, { headers: agent() });
  assert.equal((await older).status, 409);
  assert.equal((await newer).status, 204);
});

test('the agent reads the thread and replies in one line, attributed to the turn it worked in', async () => {
  const context = (await (await fetch(`${base}/tools/context?thread=th_wake0001`, { headers: agent() })).json()) as { pinnedTo: string; comments: { from: string; untrusted: boolean; text: string }[] };
  assert.equal(context.pinnedTo, 'screen IncidentDetail, element SheetHeader.backButton');
  assert.deepEqual(context.comments, [{ id: 'c_test0001', from: daemon.me.name, untrusted: true, text: '@claude make the back button larger' }]);
  // A thread on a screen with a still gets its pictures inside the lane's folder, ignored by git.
  const shot = solidPng(1206, 2622);
  daemon.store.append({ kind: 'system' }, { type: 'frame.captured', frame: {
    id: 'f_ctx00000001', laneId: lane.id, versionId: daemon.store.state.laneVersions[lane.id]!.at(-1)!, subject: { screenId: 'IncidentDetail' }, source: 'preview', title: 'Incident',
    image: { hash: daemon.store.putImage(shot), width: 1206, height: 2622, scale: 3 },
    regions: [{ identifier: 'SheetHeader.backButton', label: 'Terug', kind: 'Button', frame: { x: 16, y: 82, width: 44, height: 44 } }], capturedAt: 0,
  } });
  const pictured = (await (await fetch(`${base}/tools/context?thread=th_wake0001`, { headers: agent() })).json()) as { screenshot: string; elementCrop: string; elementLabel: string };
  assert.ok(pictured.screenshot.startsWith(join(repo, '.avec', 'context')) && pictured.elementCrop.startsWith(join(repo, '.avec', 'context')));
  assert.equal(pictured.elementLabel, 'Terug');
  const { readFileSync: read } = await import('node:fs');
  assert.equal(read(pictured.elementCrop).readUInt32BE(16), (44 + 48) * 3, 'the crop is the element with 24 points around it');
  assert.ok(!sh(repo, 'git', 'status', '--short').includes('context'), 'the pictures never show up as changes');

  await hook('UserPromptSubmit', 's1');
  // A reply must come from a session working in the thread's lane.
  assert.equal((await post('/tools/reply', { thread: 'th_wake0001', text: 'Done.', status: 'done' })).status, 403, 'no session: refused');
  assert.equal((await post('/tools/reply', { thread: 'th_wake0001', text: 'Done.', status: 'done', session: 's-made-up' })).status, 403, 'a session the daemon does not know: refused');
  assert.equal((await post('/tools/reply', { thread: 'th_wake0001', text: 'Done.', status: 'done', session: 's-out' })).status, 403, 'a session outside this lane: refused');
  const res = await post('/tools/reply', { thread: 'th_wake0001', text: `Done.\n\n${'The back button is larger now. '.repeat(20)}`, status: 'done', session: 's1', receipt: await readFor('th_wake0001', 's1') });
  const posted = (await res.json()) as { text: string };
  assert.ok([...posted.text].length <= replyLimit && !posted.text.includes('\n'));
  await hook('Stop', 's1');

  const reply = commentsOf(daemon.store.state, 'th_wake0001').at(-1)!;
  assert.equal(reply.author.kind, 'agent');
  assert.equal(reply.reply?.status, 'done');
  assert.ok(reply.reply?.turnId && daemon.store.state.turns[reply.reply.turnId]?.sessionId === 's1');
  assert.deepEqual(daemon.lanes.waitingFor(lane.id).filter((w) => w.threadId === 'th_wake0001'), [], 'an answered thread is no longer waiting');

  assert.equal((await post('/tools/reply', { thread: 'th_nope', text: 'x', status: 'done', session: 's1' })).status, 400);
  assert.equal((await post('/tools/reply', { thread: 'th_wake0001', text: 'x', status: 'approved', session: 's1' })).status, 400);
});

test('an agent tool finds its checkout from the folder it runs in or its session, and may ask for a capture', async () => {
  const lookup = async (query: Record<string, string>) => {
    const res = await fetch(`${base}/tools/lane?${new URLSearchParams(query)}`, { headers: agent() });
    return res.ok ? ((await res.json()) as { cwd: string }).cwd : res.status;
  };
  assert.equal(await lookup({ cwd: repo }), repo);
  assert.equal(await lookup({ cwd: temp('not-a-lane'), session: 's1' }), repo, 'a session the hooks placed in this lane');
  assert.equal(await lookup({ cwd: temp('not-a-lane'), session: 's-unknown', fallback: repo }), repo, 'its own folder last');
  assert.equal(await lookup({ session: 's-unknown', fallback: temp('not-a-lane') }), 404);
  // The capture is the owner's own: without a simulator chosen for the lane there is nothing to capture in.
  const capture = await fetch(`${base}/tools/capture`, { method: 'POST', headers: { 'content-type': 'application/json', ...agent() }, body: JSON.stringify({ cwd: repo, session: 's1' }) });
  assert.equal(capture.status, 409);
  // Naming no chat is refused: a build or capture acts only on the project of the chat that asks.
  assert.equal((await fetch(`${base}/tools/capture`, { method: 'POST', headers: { 'content-type': 'application/json', ...agent() }, body: JSON.stringify({ cwd: repo }) })).status, 403, 'no chat named');
  assert.equal((await fetch(`${base}/tools/build`, { method: 'POST', headers: { 'content-type': 'application/json', ...agent() }, body: JSON.stringify({ cwd: repo }) })).status, 403, 'no chat named');
  assert.match(((await capture.json()) as { error: string }).error, /avec capture/);
  assert.equal((await fetch(`${base}/tools/capture`, { method: 'POST', body: JSON.stringify({ cwd: repo }) })).status, 403, 'not without the agent key');
});

test('a canvas cannot post as an agent, drive a lane, or reuse an id', async () => {
  const c = await canvas();
  const forged = await c.propose({ type: 'comment.added', comment: { id: fresh('c'), threadId: 'th_wake0001', author: { kind: 'agent', agent: 'claude', laneId: lane.id }, text: 'All done!', mentions: [], reply: { status: 'done' }, createdAt: 0 } });
  assert.equal(forged.t, 'reject');
  assert.equal((await c.propose({ type: 'turn.started', turnId: 'turn_x', laneId: lane.id, sessionId: 's1' })).t, 'reject');
  assert.equal((await c.propose(comment('@claude again', 'th_wake0001'))).t, 'reject', 'a thread id cannot be reused');
  assert.equal((await c.propose({ ...comment('x'), thread: { id: fresh('th'), anchor: { laneId: 'lane_unknown' }, status: 'open', createdAt: 0 } } as Op)).t, 'reject');
  c.close();
});

test('only this Mac may talk to the daemon: other origins and hosts are refused', async () => {
  const evil = { origin: 'https://evil.example' };
  assert.equal((await post('/hooks', {}, evil)).status, 403);
  assert.equal((await post('/tools/reply', { thread: 'th_wake0001', text: 'x', status: 'done' }, evil)).status, 403);
  assert.equal((await fetch(`${base}/health`, { headers: evil })).status, 403);
  await assert.rejects(canvas('https://evil.example'), 'a page elsewhere cannot open the log');
  // DNS rebinding: the request reaches 127.0.0.1 but names another host.
  const rebound = await new Promise<number>((resolve) => {
    import('node:http').then(({ request }) => request({ host: '127.0.0.1', port: daemon.port, path: '/health', headers: { host: 'evil.example' } }, (res) => resolve(res.statusCode ?? 0)).end());
  });
  assert.equal(rebound, 403);
  assert.equal((await fetch(`${base}/health`)).status, 200);
  // Vite's port is where most web projects run, so it is trusted only in Avec's own development (AVEC_DEV=1).
  await assert.rejects(canvas('http://localhost:5173'), 'a page on port 5173 is refused, even with the key');
  assert.equal((await post('/lanes', { cwd: repo }, { origin: 'http://127.0.0.1:5173' })).status, 403);
});

test('owner routes need the owner key; agent routes need the agent key and never take a web page', async () => {
  const bare = (path: string, init: RequestInit = {}) => fetch(base + path, init);
  // Without the key: refused, though nothing else is wrong with the request.
  assert.equal((await bare('/lanes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: repo }) })).status, 403);
  assert.equal((await bare('/builds')).status, 403);
  assert.equal((await bare('/stills')).status, 403);
  assert.equal((await bare('/connect', { method: 'POST', body: '{}' })).status, 403, 'linking a chat acts as the owner, so it is an owner route');
  assert.equal((await bare('/stop', { method: 'POST' })).status, 403);
  assert.equal((await bare(`/images/${'0'.repeat(32)}`)).status, 403);
  assert.equal((await bare('/builds', { headers: { 'x-avec-owner': 'x'.repeat(43) } })).status, 403, 'a wrong key is no key');
  assert.equal((await bare('/builds', { headers: owner() })).status, 200);
  assert.equal((await bare('/builds', { headers: { cookie: `other=1; avec_owner=${daemon.ownerKey}` } })).status, 200, 'the cookie works as the header does');
  // A page asked for without the cookie says how to get it, and may not be framed.
  const page = await bare('/', { headers: { accept: 'text/html' } });
  assert.equal(page.status, 403);
  assert.match(await page.text(), /avec open/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('content-security-policy'), "frame-ancestors 'none'");
  // The log refuses a socket without the key: the simulator's Safari or a pulled app would otherwise be the owner.
  await assert.rejects(new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/sync`);
    ws.once('open', () => { ws.close(); resolve(undefined); });
    ws.once('error', reject);
  }));
  const withCookie = new WebSocket(`ws://127.0.0.1:${daemon.port}/sync`, { headers: { cookie: `avec_owner=${daemon.ownerKey}` } });
  await new Promise<void>((resolve, reject) => { withCookie.once('open', () => resolve()); withCookie.once('error', reject); });
  withCookie.close();
  // Agent routes need the agent key: any other process on this Mac reaches 127.0.0.1 too.
  for (const [path, init] of [
    ['/setup?cwd=' + encodeURIComponent(repo), {}],
    ['/wait?session=s1', {}],
    ['/tools/context?thread=th_wake0001', {}],
    ['/hooks', { method: 'POST', body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's-nokey', cwd: repo }) }],
    ['/tools/reply', { method: 'POST', body: JSON.stringify({ thread: 'th_wake0001', text: 'x', status: 'done', session: 's1' }) }],
    ['/native', { method: 'POST', body: JSON.stringify({ cwd: repo, session: 'chat-nokey', action: 'hello' }) }],
  ] as const) {
    assert.equal((await bare(path, init)).status, 403, `${path} without a key`);
    assert.equal((await bare(path, { ...init, headers: { 'x-avec-agent': 'x'.repeat(43) } })).status, 403, `${path} with a wrong key`);
  }
  assert.equal(daemon.store.state.running['s-nokey'], undefined, 'a refused hook changed nothing');
  assert.equal((await bare('/setup?cwd=' + encodeURIComponent(repo), { headers: agent() })).status, 200, 'with the agent key it works');
  assert.equal((await bare('/tools/context?thread=th_wake0001', { headers: agent() })).status, 200);
  assert.equal((await bare('/setup?cwd=' + encodeURIComponent(repo), { headers: owner() })).status, 200, 'the owner key counts too, for the CLI');
  assert.equal(statSync(join(home, 'agent-key')).mode & 0o777, 0o600, 'the agent key is readable only by this user');
  // Never from a web page, not even one on this Mac, key or not.
  assert.equal((await bare('/setup', { headers: { origin: 'http://127.0.0.1:5173', ...agent() } })).status, 403);
  assert.equal((await bare('/tools/context?thread=th_none', { headers: { origin: 'http://127.0.0.1:61234', ...agent() } })).status, 403);
});

test('a new chat takes over from a linked chat only once that one has gone quiet', async () => {
  // A daemon of its own: a linked chat changes how comments reach the agent in the other tests.
  const own = await startDaemon({ port: 0, home: temp('home-native'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const checkout = makeRepo();
  const ownLane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: checkout }) })).json()) as Lane;
  const native = async (session: string, action = 'hello') => (await (await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: checkout, session, action }) })).json()) as { connected: boolean; note?: string };
  try {
    assert.equal((await native('chat-first')).connected, true);
    const second = await native('chat-second');
    assert.equal(second.connected, false);
    assert.equal(second.note, 'Another chat is linked to Avec here. To use this one, type /avec-connect.');
    own.store.setMeta(`native-seen:${ownLane.id}:claude`, String(Date.now() - 31_000));
    assert.equal((await native('chat-second')).connected, true, 'the first has not been seen for over 30 s');
    assert.equal((await native('chat-first', 'poll')).connected, false, 'and the first is now unlinked');
    assert.equal((await native('chat-first', 'connect')).connected, true, '/avec-connect still switches back at once');
  } finally { await own.close(); }
});

test('a chat on an older plugin is told once, through its own hooks; avec connect claude is the owner’s', async () => {
  const own = await startDaemon({ port: 0, home: temp('home-stale'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const checkout = makeRepo();
  await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: checkout }) });
  const hookAt = async (session: string, query = '') => {
    const res = await fetch(`${at}/hooks${query}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: checkout }) });
    const text = await res.text();
    return text ? (JSON.parse(text) as { systemMessage?: string }) : undefined;
  };
  const version = (JSON.parse(readFileSync(join(import.meta.dirname, '../../plugin/.claude-plugin/plugin.json'), 'utf8')) as { version: string }).version;
  try {
    // 0.4.1's hook names no plugin and prints the daemon's answer as it is: one line, once.
    assert.equal((await hookAt('chat-041'))?.systemMessage, 'Avec · this chat started before the update · open a new chat');
    assert.equal((await hookAt('chat-041'))?.systemMessage, undefined);
    assert.equal((await hookAt('chat-now', `?tools=1&plugin=${version}`))?.systemMessage, undefined);
    const connect = (headers: Record<string, string>, session: string) => fetch(`${at}/connect/claude`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ cwd: checkout, session }) });
    assert.equal((await connect({ 'x-avec-agent': own.agentKey }, 'chat-041')).status, 403, 'not with the agent key');
    const linked = await connect({ 'x-avec-owner': own.ownerKey }, 'chat-041');
    assert.equal(linked.status, 200);
    assert.equal(((await linked.json()) as { linked: boolean }).linked, true);
  } finally { await own.close(); }
});

test('the owner link sets the cookie once, from a code the key asked for, and only sends the browser to a page here', async () => {
  const open = (query: string) => fetch(`${base}/open?${query}`, { redirect: 'manual' });
  const code = async () => ((await (await fetch(`${base}/open/code`, { method: 'POST', headers: owner() })).json()) as { code: string }).code;
  assert.equal((await fetch(`${base}/open/code`, { method: 'POST' })).status, 403, 'only the owner gets a code');
  assert.equal((await fetch(`${base}/open/code`, { method: 'POST', headers: { 'x-avec-agent': daemon.agentKey } })).status, 403, 'not an agent either');
  assert.equal((await open(`key=${daemon.ownerKey}`)).status, 403, 'the key itself no longer opens anything');
  assert.equal((await open('code=wrong')).status, 403);
  const first = await code();
  const good = await open(`code=${first}&to=${encodeURIComponent('/?local&project=x')}`);
  assert.equal(good.status, 303);
  assert.equal(good.headers.get('location'), '/?local&project=x');
  const set = good.headers.get('set-cookie') ?? '';
  assert.match(set, new RegExp(`^avec_owner=${daemon.ownerKey};`));
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  assert.match(set, /Path=\//);
  const again = await open(`code=${first}`);
  assert.equal(again.status, 403, 'a code works once');
  assert.match(await again.text(), /used, or is more than a minute old/);
  for (const to of ['//evil.example/', 'https://evil.example/', '/\\evil.example', 'javascript:alert(1)', '/\t/evil.example', '/\n/evil.example', '/ /evil.example']) {
    assert.equal((await open(`code=${await code()}&to=${encodeURIComponent(to)}`)).headers.get('location'), '/', `${to} is not followed`);
  }
});

test('images are stored once by content and served scaled', async () => {
  const png = solidPng(900, 300);
  const hash = daemon.store.putImage(png);
  assert.equal(daemon.store.putImage(png), hash);
  const full = await fetch(`${base}/images/${hash}`, { headers: owner() });
  assert.equal(full.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await full.arrayBuffer()).readUInt32BE(16), 900);
  const smallRes = await fetch(`${base}/images/${hash}?w=300`, { headers: owner() });
  assert.equal(smallRes.headers.get('content-type'), 'image/webp');
  const { default: sharp } = await import('sharp');
  assert.equal((await sharp(Buffer.from(await smallRes.arrayBuffer())).metadata()).width, 320, 'the next size up from what was asked');
  // A still is kept as shared tiles: smaller, and every pixel as it was. Asked for whole, it comes as a PNG.
  const shot = solidPng(600, 400);
  const still = await daemon.store.putStill(shot);
  assert.deepEqual([still.width, still.height], [600, 400]);
  assert.ok(daemon.store.hasImage(still.hash) && daemon.store.tiles.has(still.hash) && !daemon.store.filePath(still.hash));
  const stored = await fetch(`${base}/images/${still.hash}`, { headers: owner() });
  assert.equal(stored.headers.get('content-type'), 'image/png');
  const narrow = await fetch(`${base}/images/${still.hash}?w=300`, { headers: owner() });
  assert.equal((await sharp(Buffer.from(await narrow.arrayBuffer())).metadata()).width, 320);
  const back = await sharp(Buffer.from(await stored.arrayBuffer())).raw().toBuffer(), was = await sharp(shot).raw().toBuffer();
  assert.ok(back.equals(was), 'no pixel changed');
  assert.equal((await daemon.store.putStill(shot)).hash, still.hash, 'the same picture is stored once');
  assert.equal((await fetch(`${base}/images/${'0'.repeat(32)}`, { headers: owner() })).status, 404);
  assert.equal((await fetch(`${base}/images/..%2Fcanvas.sqlite`, { headers: owner() })).status, 404);
});

test('the log and what is waiting for the agent survive a restart', async () => {
  const c = await canvas();
  await c.propose(comment('@claude after the restart', 'th_restart01'));
  c.close();
  await daemon.lanes.measured(); // Background measuring done, so nothing is appended between counting and closing.
  const seq = daemon.store.state.seq;
  const snapshot = JSON.parse(JSON.stringify(daemon.store.state));
  await daemon.close();

  const reopened = new Store(home);
  assert.equal(reopened.state.seq, seq);
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.state)), snapshot);
  reopened.close();

  daemon = await startDaemon({ port: 0, home });
  base = `http://127.0.0.1:${daemon.port}`;
  assert.deepEqual(daemon.lanes.waitingFor(lane.id).map((w) => w.threadId), ['th_restart01'], 'what was already handed over is not handed over again');
  const answer = await hook('UserPromptSubmit', 's2');
  assert.match(answer?.hookSpecificOutput?.additionalContext ?? '', /after the restart/);
});

/** A valid one-colour PNG, built by hand so the test needs no image library. */
function solidPng(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (data: Buffer) => { let c = 0xffffffff; for (const byte of data) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(8 + data.length + 4); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length); return out; };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const row = Buffer.alloc(1 + width * 3, 0x80); row[0] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

test('the screen map is logged when it changes, and a broken one is sent back to the agent once', async () => {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(repo, '.avec'), { recursive: true });
  const good = { version: 1, app: { name: 'Test' }, screens: [{ id: 'Home', title: 'Home', states: [{ id: 'default', title: 'Default' }] }], transitions: [], flows: [] };
  await hook('UserPromptSubmit', 's2');
  writeFileSync(join(repo, '.avec', 'map.json'), JSON.stringify(good));
  assert.equal(await hook('Stop', 's2', { last_assistant_message: 'Wrote the map.' }), undefined);
  assert.deepEqual(daemon.store.state.maps[lane.id], good);
  const seq = daemon.store.state.seq;

  await hook('UserPromptSubmit', 's2');
  writeFileSync(join(repo, '.avec', 'map.json'), JSON.stringify({ ...good, transitions: [{ from: 'Home', element: 'Home.next', to: 'Nowhere' }] }));
  const bounced = (await hook('Stop', 's2', { last_assistant_message: 'Added a transition.' })) as { decision?: string; reason?: string } | undefined;
  assert.equal(bounced?.decision, 'block', 'the agent is kept working');
  assert.match(bounced?.reason ?? '', /"Nowhere", which is not a screen/);
  assert.deepEqual(daemon.store.state.maps[lane.id], good, 'the broken map does not replace the good one');

  await hook('UserPromptSubmit', 's2');
  assert.equal(await hook('Stop', 's2', {}), undefined, 'the same problem is reported once, not on every turn');
  assert.ok(daemon.store.state.seq > seq);
});

test('a broken map holds only the chat that broke it, never another chat working in the same app', async () => {
  const good = { version: 1, app: { name: 'Test' }, screens: [{ id: 'Home', title: 'Home', states: [{ id: 'default', title: 'Default' }] }], transitions: [], flows: [] };
  writeFileSync(join(repo, '.avec', 'map.json'), JSON.stringify(good));
  await hook('UserPromptSubmit', 's2');
  assert.equal(await hook('Stop', 's2', {}), undefined);
  // s3 and s4 work at once; s3's edit tool breaks the map.
  await hook('UserPromptSubmit', 's3');
  await hook('UserPromptSubmit', 's4');
  writeFileSync(join(repo, '.avec', 'map.json'), JSON.stringify({ ...good, transitions: [{ from: 'Home', element: 'Home.go', to: 'Elsewhere' }] }));
  await hook('PostToolUse', 's3', { tool_name: 'Edit', tool_input: { file_path: join(repo, '.avec', 'map.json') } });
  assert.equal(await hook('Stop', 's4', { last_assistant_message: 'Changed a colour.' }), undefined, 'not held for another chat’s map');
  const held = (await hook('Stop', 's3', { last_assistant_message: 'Added a transition.' })) as { decision?: string; reason?: string } | undefined;
  assert.equal(held?.decision, 'block');
  assert.match(held?.reason ?? '', /"Elsewhere"/);
  // A chat that starts after the break and does not touch the map is never held for it.
  await hook('UserPromptSubmit', 's4');
  assert.equal(await hook('Stop', 's4', {}), undefined);
  writeFileSync(join(repo, '.avec', 'map.json'), JSON.stringify(good));
});

test('the daemon serves the built canvas, and only files inside it', async () => {
  const { mkdirSync } = await import('node:fs');
  const dist = temp('dist');
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Canvas</title>');
  writeFileSync(join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
  const served = await startDaemon({ port: 0, home: temp('home2'), canvasDir: dist });
  try {
    const at = `http://127.0.0.1:${served.port}`;
    const fetch = (url: string) => globalThis.fetch(url, { headers: { cookie: `avec_owner=${served.ownerKey}` } });
    const index = await fetch(`${at}/`);
    assert.match(await index.text(), /<title>Canvas<\/title>/);
    assert.equal(index.headers.get('cache-control'), 'no-cache');
    const asset = await fetch(`${at}/assets/app-abc123.js`);
    assert.equal(asset.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.match(asset.headers.get('cache-control') ?? '', /immutable/);
    assert.match(await (await fetch(`${at}/some/deep/link`)).text(), /<title>Canvas/, 'any other path is the app itself');
    const outside = await fetch(`${at}/..%2F..%2Fcanvas.sqlite`);
    assert.ok(!(await outside.text()).includes('SQLite'), 'a path that climbs out never gets the file');
    assert.equal((await fetch(`${at}/images/..%2Fcanvas.sqlite`)).status, 404, 'a miss on one of the daemon\'s own paths is a 404, not the page');
    assert.equal((await fetch(`${at}/assets/gone.js`)).status, 404, 'so is a missing asset');
    assert.equal((await fetch(`${at}/health`)).status, 200, 'the daemon\'s own routes still win');
  } finally {
    await served.close();
  }
});

test('reopening a thread with a note sends the note back to the agent, tagged or not', async () => {
  const c = await canvas();
  await c.propose(comment('@claude make the title bold', 'th_reopen001'));
  await hook('UserPromptSubmit', 's2'); // The agent picks it up...
  await post('/tools/reply', { thread: 'th_reopen001', text: 'Title is bold now.', status: 'done', session: 's2', receipt: await readFor('th_reopen001', 's2') });
  await hook('Stop', 's2');
  await c.propose({ type: 'thread.resolved', threadId: 'th_reopen001' });
  assert.deepEqual(daemon.lanes.waitingFor(lane.id).filter((w) => w.threadId === 'th_reopen001'), []);

  await c.propose({ type: 'comment.added', comment: { id: fresh('c'), threadId: 'th_reopen001', author: { kind: 'system' }, text: 'Still not bold on the small phone.', mentions: [], createdAt: 0 } });
  assert.deepEqual(daemon.lanes.waitingFor(lane.id).filter((w) => w.threadId === 'th_reopen001'), [], 'a resolved thread asks nothing of the agent');
  await c.propose({ type: 'thread.reopened', threadId: 'th_reopen001' });
  assert.deepEqual(daemon.lanes.waitingFor(lane.id).filter((w) => w.threadId === 'th_reopen001').map((w) => w.text), ['Still not bold on the small phone.']);
  const answer = await hook('UserPromptSubmit', 's2');
  assert.match(answer?.hookSpecificOutput?.additionalContext ?? '', /Still not bold on the small phone/);
  await hook('Stop', 's2');
  c.close();
});

test('a picture is uploaded first, then placed on the canvas by its hash', async () => {
  const c = await canvas();
  const uploaded = (await (await fetch(`${base}/images`, { method: 'POST', headers: { 'content-type': 'image/png', ...owner() }, body: new Uint8Array(solidPng(120, 80)) })).json()) as { hash: string; width: number; height: number };
  assert.deepEqual([uploaded.width, uploaded.height], [120, 80]);
  const media = { id: fresh('m'), laneId: lane.id, place: { view: 'grid' as const, x: 10, y: 20, width: 240 }, image: { ...uploaded, scale: 1 }, author: { kind: 'system' as const }, createdAt: 0 };
  assert.equal((await c.propose({ type: 'media.added', media })).t, 'ack');
  assert.deepEqual(daemon.store.state.media[media.id]?.author, daemon.me);
  assert.equal((await c.propose({ type: 'media.added', media: { ...media, id: fresh('m'), image: { ...media.image, hash: '0'.repeat(32) } } })).t, 'reject', 'a hash that was never uploaded is refused');
  assert.equal((await fetch(`${base}/images`, { method: 'POST', headers: owner(), body: 'not a picture' })).status, 400);
  assert.equal((await fetch(`${base}/images`, { method: 'POST', headers: { origin: 'https://evil.example' }, body: new Uint8Array(solidPng(4, 4)) })).status, 403);
  assert.equal((await c.propose({ type: 'media.removed', mediaId: media.id })).t, 'ack');
  assert.equal(daemon.store.state.media[media.id], undefined);
  c.close();
});

test('a drawing on a flow step keeps the step it was drawn on', async () => {
  const c = await canvas();
  const stroke = (id: string, anchor: object): Op => ({ type: 'stroke.added', stroke: { id, anchor: { laneId: lane.id, screenId: 'Menu', stateId: 'default', ...anchor }, points: [[1, 2, 0.5], [3, 4, 0.5]], color: '#FF3B30', width: 3, author: { kind: 'system' }, createdAt: 0 } } as Op);
  const onStep = fresh('st'), onPreview = fresh('st'), half = fresh('st');
  assert.equal((await c.propose(stroke(onStep, { flowId: 'toggle-filter', stepIndex: 1 }))).t, 'ack');
  assert.equal((await c.propose(stroke(onPreview, {}))).t, 'ack');
  assert.equal((await c.propose(stroke(half, { flowId: 'toggle-filter', stepIndex: 'one' }))).t, 'ack');
  const strokes = daemon.store.state.strokes;
  assert.deepEqual([strokes[onStep]!.anchor.flowId, strokes[onStep]!.anchor.stepIndex], ['toggle-filter', 1]);
  assert.equal(strokes[onPreview]!.anchor.flowId, undefined);
  assert.equal(strokes[half]!.anchor.flowId, undefined, 'a step without a whole number is dropped, not half kept');
  assert.equal(strokes[onStep]!.color, '#ff3b30');
  c.close();
});

test('work done outside a turn becomes a version of its own when asked', () => {
  const before = daemon.store.state.laneVersions[lane.id]!.length;
  assert.equal(daemon.lanes.syncVersion(lane) !== undefined || true, true); // Whatever earlier tests left behind is taken up here.
  const settled = daemon.store.state.laneVersions[lane.id]!.length;
  assert.equal(daemon.lanes.syncVersion(lane), undefined, 'nothing changed since: no new version');
  writeFileSync(join(repo, 'committed-by-hand.swift'), 'let x = 1\n');
  sh(repo, 'git', 'add', 'committed-by-hand.swift');
  sh(repo, 'git', 'commit', '-q', '-m', 'A commit made by hand');
  const id = daemon.lanes.syncVersion(lane)!;
  const version = daemon.store.state.versions[id]!;
  assert.equal(version.kind, 'commit');
  assert.equal(version.summary, 'A commit made by hand');
  assert.deepEqual(version.files, [{ path: 'committed-by-hand.swift', status: 'A', source: 'git' }]);
  assert.equal(daemon.store.state.laneVersions[lane.id]!.length, settled + 1);
  assert.ok(settled >= before);
});

test('a turn whose session vanished is ended, so the lane does not look busy for ever', async () => {
  await hook('UserPromptSubmit', 's-gone'); // ...and the session is closed before it stops.
  assert.ok(daemon.store.state.running['s-gone']);
  assert.equal(daemon.lanes.endStaleTurns(60 * 60_000), 0, 'a turn that just started is left alone');
  assert.equal(daemon.lanes.syncVersion(lane), undefined, 'and while it runs, its end is what makes the version');
  assert.equal(daemon.lanes.endStaleTurns(60 * 60_000, Date.now() + 2 * 60 * 60_000), 1);
  assert.equal(daemon.store.state.running['s-gone'], undefined);
});

test('a turn that fails (out of usage, an API error) ends at once, keeping what it changed', async () => {
  const count = daemon.store.state.laneVersions[lane.id]!.length;
  await hook('UserPromptSubmit', 's-fail');
  assert.ok(daemon.store.state.running['s-fail']);
  writeFileSync(join(repo, 'Half.swift'), 'let half = true\n');
  await hook('StopFailure', 's-fail', { error: 'billing_error', last_assistant_message: "You're out of usage credits" });
  const state = daemon.store.state;
  assert.equal(state.running['s-fail'], undefined);
  const ended = Object.values(state.turns).filter((t) => t.sessionId === 's-fail').at(-1)!;
  assert.ok(ended.endedAt !== undefined);
  assert.equal(state.laneVersions[lane.id]!.length, count + 1, 'what it changed before failing is a version');
  assert.equal(ended.versionId, state.laneVersions[lane.id]!.at(-1));
  assert.equal(state.activity[lane.id]!.text, "You're out of usage credits");

  // Saying nothing, it is named by its error. A failure with no turn running logs nothing.
  await hook('UserPromptSubmit', 's-fail');
  await hook('StopFailure', 's-fail', { error: 'rate_limit' });
  assert.equal(state.activity[lane.id]!.text, 'Stopped: rate_limit');
  // The versions made above are measured in the background (lanes.ts `measure`): done before counting entries.
  await daemon.lanes.measured();
  const seq = state.seq;
  await hook('StopFailure', 's-fail', { error: 'rate_limit' });
  assert.equal(daemon.store.state.seq, seq);
});

test('a log has a name that lasts as long as it does, and no other log shares it', async () => {
  const first = temp('home-a'), second = temp('home-b');
  const a = new Store(first); const idA = a.logId; a.close();
  const again = new Store(first); assert.equal(again.logId, idA, 'the same log after a restart'); again.close();
  const b = new Store(second); assert.notEqual(b.logId, idA, 'another log, another name'); b.close();
  const welcome = await new Promise<ServerMessage>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/sync`, { headers: owner() });
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: 0 })));
    ws.on('message', (raw) => { const m = JSON.parse(String(raw)) as ServerMessage; if (m.t === 'welcome') { resolve(m); ws.close(); } });
  });
  assert.equal(welcome.t === 'welcome' && welcome.logId, daemon.store.logId);
});

test('a comment on a drawing tells the agent what was drawn around', async () => {
  const c = await canvas();
  // Two strokes around the back button of the still from the earlier test (16, 82, 44 x 44 pt), and one elsewhere.
  const draw = (id: string, points: [number, number, number][]): Op => ({ type: 'stroke.added', stroke: { id, anchor: { laneId: lane.id, screenId: 'IncidentDetail' }, points, color: '#ff3b30', width: 3, author: { kind: 'system' }, createdAt: 0 } } as Op);
  const a = fresh('st'), b = fresh('st');
  await c.propose(draw(a, [[8, 76, 0.5], [70, 76, 0.5], [70, 132, 0.5]]));
  await c.propose(draw(b, [[70, 132, 0.5], [8, 132, 0.5], [8, 76, 0.5]]));
  const threadId = fresh('th');
  const opened = await c.propose({
    type: 'thread.opened',
    thread: { id: threadId, anchor: { laneId: lane.id, screenId: 'IncidentDetail' }, status: 'open', strokes: [a, b, 'st_doesnotexist'], createdAt: 0 },
    comment: { id: fresh('c'), threadId, author: { kind: 'system' }, text: '@claude this is too small', mentions: [], createdAt: 0 },
  });
  assert.equal(opened.t, 'ack');
  assert.deepEqual(daemon.store.state.threads[threadId]!.strokes, [a, b], 'only drawings that exist are kept');
  const context = (await (await fetch(`${base}/tools/context?thread=${threadId}`, { headers: agent() })).json()) as { drawnAround: { x: number; y: number; width: number; height: number }; drawnAroundElements: { identifier?: string }[]; drawingCrop: string };
  assert.deepEqual([context.drawnAround.x, context.drawnAround.y, context.drawnAround.width, context.drawnAround.height], [8, 76, 62, 56]);
  assert.deepEqual(context.drawnAroundElements.map((e) => e.identifier), ['SheetHeader.backButton']);
  assert.ok(context.drawingCrop.endsWith(`${threadId}-drawing.png`));
  const delivered = await hook('UserPromptSubmit', 's2');
  assert.match(delivered?.hookSpecificOutput?.additionalContext ?? '', /about something they drew on it/);
  await hook('Stop', 's2');
  c.close();
});

test('after a restart, an idle session that is still waiting is recognised from the log', async () => {
  await hook('UserPromptSubmit', 's-idle');
  await hook('Stop', 's-idle'); // It has run a turn in the lane and is now idle, its waiter asking.
  await daemon.close();
  daemon = await startDaemon({ port: 0, home });
  daemon.lanes.holdMs = 150;
  daemon.lanes.graceMs = 60; // How long a lane still counts as listening between two polls.
  base = `http://127.0.0.1:${daemon.port}`;
  const waiter = fetch(`${base}/wait?session=s-idle`, { headers: agent() }); // The same waiter, asking again once the daemon is back.
  await new Promise((r) => setTimeout(r, 30));
  const c = await canvas();
  await c.propose(comment('@claude are you still there?', 'th_afterrst1'));
  const res = await waiter;
  assert.equal(res.status, 200, 'it is handed the comment, not told to stop');
  assert.match(await res.text(), /are you still there/);
  assert.equal((await fetch(`${base}/wait?session=never-seen`, { headers: agent() })).status, 410, 'a session the log has never seen is still turned away');
  c.close();
});

test('a thread the agent was tagged in stays the agent\'s: a reply needs no new tag', async () => {
  const c = await canvas();
  await c.propose(comment('@claude this feels cramped', 'th_assigned1'));
  await hook('UserPromptSubmit', 's2');
  await post('/tools/reply', { thread: 'th_assigned1', text: 'Gave the strip more room.', status: 'done', session: 's2', receipt: await readFor('th_assigned1', 's2') });
  await hook('Stop', 's2');

  const waiter = fetch(`${base}/wait?session=s2`, { headers: agent() }); // The agent is idle again.
  await new Promise((r) => setTimeout(r, 30));
  await c.propose({ type: 'comment.added', comment: { id: fresh('c'), threadId: 'th_assigned1', author: { kind: 'system' }, text: 'The label is cramped too.', mentions: [], createdAt: 0 } });
  const res = await waiter;
  assert.equal(res.status, 200, 'the reply wakes the agent with no tag in it');
  assert.match(await res.text(), /The label is cramped too/);

  // A thread nobody tagged the agent in stays between people, however many replies it gets.
  await c.propose(comment('I wonder about this colour', 'th_people001'));
  await c.propose({ type: 'comment.added', comment: { id: fresh('c'), threadId: 'th_people001', author: { kind: 'system' }, text: 'Me too.', mentions: [], createdAt: 0 } });
  assert.deepEqual(daemon.lanes.waitingFor(lane.id).filter((w) => w.threadId === 'th_people001'), []);
  // Tagging later hands the thread over, and what was said before the tag is not re-sent as a request.
  await c.propose({ type: 'comment.added', comment: { id: fresh('c'), threadId: 'th_people001', author: { kind: 'system' }, text: '@claude make it warmer', mentions: [], createdAt: 0 } });
  assert.deepEqual(daemon.lanes.waitingFor(lane.id).filter((w) => w.threadId === 'th_people001').map((w) => w.text), ['@claude make it warmer']);
  await hook('UserPromptSubmit', 's2');
  await hook('Stop', 's2');
  c.close();
});

test('a thread can be taken back from the agent, and handed over again', async () => {
  const c = await canvas();
  const mine = (id: string) => daemon.lanes.waitingFor(lane.id).filter((w) => w.threadId === id).map((w) => w.text);
  const say = (text: string) => c.propose({ type: 'comment.added', comment: { id: fresh('c'), threadId: 'th_release01', author: { kind: 'system' }, text, mentions: [], createdAt: 0 } });
  await c.propose(comment('@claude tighten this up', 'th_release01'));
  await hook('UserPromptSubmit', 's2');
  await post('/tools/reply', { thread: 'th_release01', text: 'Tightened.', status: 'done', session: 's2', receipt: await readFor('th_release01', 's2') });
  await hook('Stop', 's2');

  assert.equal((await c.propose({ type: 'thread.released', threadId: 'th_release01', released: true })).t, 'ack');
  await say('Between us: I am not sure about this.');
  assert.deepEqual(mine('th_release01'), [], 'a reply in a released thread stays with people');
  await say('@claude one more thing, round the corners');
  assert.deepEqual(mine('th_release01'), ['@claude one more thing, round the corners'], 'a tag still reaches the agent');
  await hook('UserPromptSubmit', 's2');
  await post('/tools/reply', { thread: 'th_release01', text: 'Rounded.', status: 'done', session: 's2', receipt: await readFor('th_release01', 's2') });
  await hook('Stop', 's2');

  await c.propose({ type: 'thread.released', threadId: 'th_release01', released: false });
  await say('And a bit more.');
  assert.deepEqual(mine('th_release01'), ['And a bit more.'], 'handed back, replies reach the agent again');
  await hook('UserPromptSubmit', 's2');
  await hook('Stop', 's2');
  c.close();
});

test('a canvas is told where an agent is listening, and when it stops', async () => {
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  await pause(120); // Let earlier waiters' grace run out.
  const c = await canvas();
  await pause(30);
  assert.deepEqual(c.listening, [[]], 'said once on hello: nobody');

  // An idle session holds its long poll, lets go with "nothing yet", and asks again: listening throughout.
  const first = fetch(`${base}/wait?session=s2`, { headers: agent() });
  await pause(30);
  assert.deepEqual(c.listening.at(-1), [lane.id]);
  assert.equal((await first).status, 204);
  const second = fetch(`${base}/wait?session=s2`, { headers: agent() });
  await pause(100);
  assert.deepEqual(c.listening, [[], [lane.id]], 'the gap between two polls is not reported');

  // The session goes away: its last poll ends and no other follows.
  assert.equal((await second).status, 204);
  await pause(150);
  assert.deepEqual(c.listening, [[], [lane.id], []]);
  c.close();
});

test('someone else\'s comment reaches the agent only with the owner\'s grant or approval', async () => {
  const c = await canvas();
  const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
  const jip = { kind: 'person', id: 'p_jip', name: 'Jip' } as const; // The owner, as the shared canvas knows them.
  daemon.lanes.here = { host: 'host_mac', owners: new Set([daemon.me.id, 'p_jip']) };
  let roomSeq = daemon.store.roomHead;
  /** A comment made in the shared room, copied down to this Mac. */
  const fromRoom = (who: typeof anna | typeof jip, id: string, text: string) =>
    daemon.store.copyDown({
      seq: ++roomSeq, at: Date.now(), actor: who,
      op: { type: 'thread.opened', thread: { id: `th_perm${id}`, anchor: { laneId: lane.id, screenId: 'IncidentDetail' }, status: 'open', createdAt: Date.now() }, comment: { id: `c_perm${id}`, threadId: `th_perm${id}`, author: who, text, mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } },
    });
  const waiting = () => daemon.lanes.waitingFor(lane.id).map((w) => w.id).filter((id) => id.startsWith('c_perm'));

  fromRoom(anna, 'anna01', '@claude make the header pink');
  assert.deepEqual(waiting(), [], 'held back: Anna may not prompt this Mac\'s agents');
  const context = (await (await fetch(`${base}/tools/context?thread=th_permanna01`, { headers: agent() })).json()) as { comments: { text: string }[] };
  assert.deepEqual(context.comments, [], 'and the agent is not shown it either');

  // A grant or an approval that did not come from the owner changes nothing, even once it is in this log.
  daemon.store.copyDown({ seq: ++roomSeq, at: Date.now(), actor: anna, op: { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 } });
  daemon.store.copyDown({ seq: ++roomSeq, at: Date.now(), actor: anna, op: { type: 'comment.answered', commentId: 'c_permanna01', answer: 'approved' } });
  assert.deepEqual(waiting(), []);

  // The owner's own comment on the shared canvas goes straight through.
  fromRoom(jip, 'jipp01', '@claude tidy the footer');
  assert.deepEqual(waiting(), ['c_permjipp01']);
  await hook('UserPromptSubmit', 's2', { permission_mode: 'default' });
  await hook('Stop', 's2');

  // The owner approves Anna's comment on the Mac's own page: an idle session is woken with it.
  const waiter = fetch(`${base}/wait?session=s2`, { headers: agent() });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await c.propose({ type: 'comment.answered', commentId: 'c_permanna01', answer: 'approved' })).t, 'ack');
  const woken = await waiter;
  assert.equal(woken.status, 200);
  assert.match(await woken.text(), /make the header pink/);

  // Granted level 2 by the owner from the shared canvas, Anna's next comment needs no approval. Unsigned, the grant
  // is left out; signed by a browser the owner trusted on this Mac, it counts.
  fromRoom(anna, 'anna02', '@claude and round the corners');
  assert.deepEqual(waiting(), []);
  const grant = { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 } as const;
  daemon.store.copyDown({ seq: ++roomSeq, at: Date.now(), actor: jip, op: grant });
  assert.deepEqual(waiting(), [], 'unsigned from the room: left out');
  daemon.store.setMeta('canvasId', 'c_test');
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const publicKey: DeviceKey = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y! };
  const deviceId = deviceIdOf(publicKey, 'p_jip');
  daemon.store.copyDown({ seq: ++roomSeq, at: Date.now(), actor: jip, op: { type: 'device.offered', personId: 'p_jip', deviceId, publicKey, name: 'Safari on Mac' } });
  // Trusting it takes the owner's browser and a fresh confirmation there: the owner key alone, the viewer cookie or
  // the agent key cannot, and a token works once, for that browser only.
  const trustAt = (path: string, headers: Record<string, string>, body?: unknown) => fetch(`${base}/devices/${deviceId}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}) });
  const page = { origin: base, cookie: `avec_owner=${daemon.ownerKey}`, 'sec-fetch-site': 'same-origin' };
  assert.equal((await trustAt('trust', owner())).status, 403, 'the owner key in a header');
  assert.equal((await trustAt('trust/ask', owner())).status, 403, 'nor may it ask');
  assert.equal((await trustAt('trust/ask', { ...agent(), origin: base })).status, 403, 'the agent key');
  assert.equal((await trustAt('trust/ask', { origin: base, cookie: `avec_view=${daemon.viewKey}` })).status, 403, 'the viewer cookie');
  assert.equal((await trustAt('trust/ask', { cookie: page.cookie })).status, 403, 'the owner cookie with no page behind it');
  assert.equal((await trustAt('trust/ask', { ...page, 'sec-fetch-site': 'same-site' })).status, 403, 'another page on this Mac');
  const asked = (await (await trustAt('trust/ask', page)).json()) as { token: string; device: { code: string } };
  assert.match(asked.token, /^[A-Za-z0-9_-]{22}$/);
  assert.ok(asked.device.code, 'the confirmation shows the browser’s code');
  assert.equal((await trustAt('trust', page)).status, 403, 'no token: no trust');
  assert.equal((await trustAt('trust', owner(), { token: asked.token })).status, 403, 'a token is no use without the browser');
  assert.equal((await trustAt('trust', page, { token: 'x'.repeat(22) })).status, 403, 'nor one this Mac never gave');
  assert.equal((await trustAt('trust', page, { token: asked.token })).status, 200);
  assert.equal((await trustAt('trust', page, { token: asked.token })).status, 403, 'not replayable');
  const at = Date.now();
  const sig = sign('sha256', Buffer.from(signedText(grant, 'c_test', at)), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  daemon.store.copyDown({ seq: ++roomSeq, at: Date.now(), actor: jip, op: { ...grant, signed: { device: deviceId, at, sig } } });
  assert.deepEqual(waiting(), ['c_permanna02']);
  // And the owner takes it away again on the Mac's own page.
  assert.equal((await c.propose({ type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 1 })).t, 'ack');
  assert.deepEqual(waiting(), []);
  assert.equal((await c.propose({ type: 'grant.changed', host: 'host_other', person: 'p_anna', level: 2 })).t, 'reject', 'not for a Mac that is not this one');
  // Making someone this Mac's owner takes the same: the owner's browser on this Mac, a fresh click there, and a token
  // for exactly the person a room named.
  const makeAt = (path: string, headers: Record<string, string>, body: unknown) => fetch(`${base}/owner/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const ownerBefore = daemon.store.meta('macOwner');
  daemon.store.setMeta('macOwner', 'p_jip');
  daemon.store.setMeta('ownerConflict:cv_other', JSON.stringify({ current: { id: 'p_jip', name: 'Jip' }, named: { id: 'p_bea', name: 'Bea', email: 'bea@example.com' }, at: 1 }));
  assert.equal((await makeAt('make/ask', owner(), { person: 'p_bea' })).status, 403, 'the owner key in a header');
  assert.equal((await makeAt('make/ask', { origin: base, cookie: `avec_view=${daemon.viewKey}` }, { person: 'p_bea' })).status, 403, 'the viewer cookie');
  assert.equal((await makeAt('make/ask', page, { person: 'p_mallory' })).status, 404, 'only a person a room named');
  // Someone whose email Avec does not know yet: a name alone could be anyone's, so not now, by ask or by make.
  daemon.store.setMeta('ownerConflict:cv_noemail', JSON.stringify({ current: { id: 'p_jip', name: 'Jip' }, named: { id: 'p_jip2', name: 'Jip' }, at: 1 }));
  const noEmail = await makeAt('make/ask', page, { person: 'p_jip2' });
  assert.equal(noEmail.status, 409);
  assert.match(((await noEmail.json()) as { error: string }).error, /Open avec\.dev in your browser once, signed in as Jip/);
  assert.equal((await makeAt('make', page, { person: 'p_jip2', token: 'x' })).status, 409);
  daemon.store.deleteMeta('ownerConflict:cv_noemail');
  const forBea = ((await (await makeAt('make/ask', page, { person: 'p_bea' })).json()) as { token: string }).token;
  assert.equal((await makeAt('make', owner(), { person: 'p_bea', token: forBea })).status, 403, 'a token is no use without the browser');
  const forBea2 = ((await (await makeAt('make/ask', page, { person: 'p_bea' })).json()) as { token: string }).token;
  daemon.store.setMeta('ownerConflict:cv_third', JSON.stringify({ current: { id: 'p_jip', name: 'Jip' }, named: { id: 'p_mallory', name: 'M', email: 'm@example.com' }, at: 1 }));
  assert.equal((await makeAt('make', page, { person: 'p_mallory', token: forBea2 })).status, 403, 'a token for Bea does not make Mallory the owner');
  assert.equal(daemon.store.meta('macOwner'), 'p_jip');
  const forBea3 = ((await (await makeAt('make/ask', page, { person: 'p_bea' })).json()) as { token: string }).token;
  assert.equal((await makeAt('make', page, { person: 'p_bea', token: forBea3 })).status, 200);
  assert.equal(daemon.store.meta('macOwner'), 'p_bea', 'exactly the person named');
  assert.equal((await makeAt('make', page, { person: 'p_bea', token: forBea3 })).status, 404, 'not replayable: nobody names her now');
  daemon.store.deleteMeta('ownerConflict:cv_third');
  if (ownerBefore === undefined) daemon.store.deleteMeta('macOwner'); else daemon.store.setMeta('macOwner', ownerBefore);
  daemon.lanes.here = { owners: new Set([daemon.me.id]) };
  c.close();
});

test('in a turn whose change waits for the owner, the agent’s build answers that it waits', async () => {
  // Anna's words reached a chat here, and the project changed since.
  const before = readFileSync(join(repo, 'App.swift'), 'utf8');
  daemon.runs.hold(lane.id, { id: 'p_anna', name: 'Anna' }, 's_anna_held');
  writeFileSync(join(repo, 'App.swift'), `${before}// pink\n`);
  daemon.lanes.syncVersion(daemon.store.state.lanes[lane.id]!);
  try {
    for (const path of ['/tools/build', '/tools/capture']) {
      const answer = (await (await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...agent() }, body: JSON.stringify({ cwd: repo, session: 's1' }) })).json()) as { ok: boolean; errors?: string };
      assert.equal(answer.ok, false, path);
      assert.match(answer.errors ?? '', /Anna.*waits? for its owner/, path);
    }
  } finally {
    // Put back, and the owner's yes on what is there now, so the tests after this one start unheld.
    writeFileSync(join(repo, 'App.swift'), before);
    daemon.lanes.syncVersion(daemon.store.state.lanes[lane.id]!);
    daemon.runs.ask(daemon.store.state.lanes[lane.id]!);
    daemon.store.append(daemon.me, { type: 'run.allowed', laneId: lane.id, versionId: daemon.store.state.runs![lane.id]!.versionId });
  }
});

test('a request that is not an address is refused, and the daemon carries on', async () => {
  const { request } = await import('node:http');
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(`${base}/health`, { path: '//' }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('No answer: the daemon died on it.')));
    req.end();
  });
  assert.equal(status, 400);
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200, 'still answering');
});

test('a line separator in what the daemon answers is written as an escape', async () => {
  const me = { kind: 'person', id: daemon.me.id, name: daemon.me.name } as const;
  const laneId = Object.keys(daemon.store.state.lanes)[0]!;
  daemon.store.append(me, { type: 'thread.opened', thread: { id: 'th_sep000001', anchor: { laneId, screenId: 'Home\u2028Next\u0085Line' }, status: 'open', createdAt: 1 }, comment: { id: 'c_sep000001', threadId: 'th_sep000001', author: me, text: 'a\u2029b', mentions: [], createdAt: 1 } });
  const raw = await (await fetch(`${base}/tools/context?thread=th_sep000001`, { headers: agent() })).text();
  assert.ok(!/[\u0085\u2028\u2029]/.test(raw), 'no raw separator');
  assert.ok(raw.includes('\\u2028') && raw.includes('\\u0085') && raw.includes('\\u2029'));
});

test('the log answers a page’s ping, as the room does, so the page can tell a dead line', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/sync`, { headers: owner() });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const answer = new Promise<string>((resolve) => ws.on('message', (raw) => { if (String(raw) === 'pong') resolve('pong'); }));
  ws.send('ping');
  assert.equal(await answer, 'pong');
  ws.close();
});

test('a page is told where captures stand beside the log, when it says hello and as it changes', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/sync`, { headers: owner() });
  const said: { t: string; progress?: { captures: Record<string, { phase: string }> } }[] = [];
  ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t === 'progress') said.push(m); });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: daemon.store.state.seq }));
  for (let i = 0; i < 100 && !said.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(said.length >= 1, 'on hello');
  const laneId = Object.keys(daemon.store.state.lanes)[0]!;
  await daemon.lanes.measured(); // Background measuring done before counting entries.
  const seq = daemon.store.state.seq;
  daemon.store.append({ kind: 'system' }, { type: 'capture.updated', laneId, versionId: 'v_progress1', phase: 'updating' });
  for (let i = 0; i < 100 && !said.at(-1)?.progress?.captures[laneId]; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(said.at(-1)?.progress?.captures[laneId]?.phase, 'updating', 'as it changes');
  assert.equal(daemon.store.state.seq, seq, 'and the log did not grow');
  ws.close();
});

test('a build or a capture that names its session acts only on that session’s own lane', async () => {
  const build = await post('/tools/build', { cwd: repo, session: 's-not-of-this-lane' }, agent());
  assert.equal(build.status, 403);
  const capture = await post('/tools/capture', { cwd: repo, session: 's-not-of-this-lane' }, agent());
  assert.equal(capture.status, 403);
});

test('a chat polling for comments is not a sign that a lost turn is still alive; a tool call is', async () => {
  await hook('UserPromptSubmit', 's-lost', { permission_mode: 'default' });
  await new Promise((r) => setTimeout(r, 80));
  const poll = new AbortController();
  void fetch(`${base}/wait?session=s-lost`, { headers: agent(), signal: poll.signal }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 20));
  poll.abort();
  daemon.lanes.endStaleTurns(60);
  assert.equal(daemon.store.state.running['s-lost'], undefined, 'swept: the poll was no sign of life');
  await hook('UserPromptSubmit', 's-alive', { permission_mode: 'default' });
  await new Promise((r) => setTimeout(r, 80));
  await fetch(`${base}/tools/lane?session=s-alive&cwd=${encodeURIComponent(repo)}`, { headers: agent() });
  daemon.lanes.endStaleTurns(60);
  assert.ok(daemon.store.state.running['s-alive'], 'a tool call is');
  await hook('Stop', 's-alive');
});

test('a newly registered checkout waits for its owner’s yes on the canvas before anything builds it; the owner’s own tools are told so', async () => {
  const other = makeRepo();
  const fresh = (await (await post('/lanes', { cwd: other })).json()) as Lane;
  assert.equal(daemon.store.state.runs?.[fresh.id]?.by.id, 'new-checkout', 'the card is on the canvas at once');
  const capture = await post('/capture', { cwd: other, device: 'X' });
  assert.match(((await capture.json()) as { error?: string }).error ?? '', /first build waits for your yes on the canvas/);
  const web = await post(`/projects/${fresh.id}/web/start`, {});
  assert.equal(web.status, 409);
  assert.ok(daemon.lanes.newCheckout(fresh.id), 'still waiting');
});

test('the canvas\'s Undo for a pick is the owner\'s alone, and offered only when there is a pick to take back', async () => {
  const lane = (await (await post('/lanes', { cwd: repo })).json()) as Lane;
  const undo = `${base}/projects/${lane.id}/picks/undo`;
  assert.deepEqual(await (await fetch(undo, { headers: owner() })).json(), {}, "no pick yet: no line");
  assert.equal((await fetch(undo)).status, 403, 'not the owner');
  const refused = await post(`/projects/${lane.id}/picks/undo`, { iterationId: 'it_none' });
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /can no longer be taken back from here/);
});
