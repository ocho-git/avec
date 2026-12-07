// The Claude plugin's held line: a `work` line at once and whenever a comment may be waiting, a beat in between,
// and every stream ended when the daemon stops.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Lane, LogEntry } from '@avec/protocol';
import { NativeStreams } from '../src/native.ts';
import { startDaemon } from '../src/server.ts';

const dirs: string[] = [];
const temp = (name: string) => { const dir = mkdtempSync(join(tmpdir(), `avec-wait-${name}-`)); dirs.push(dir); return dir; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('a stream is told about work once things settle, beats in between, and ends with the daemon', async () => {
  let listener: (entry: LogEntry) => void = () => {};
  const streams = new NativeStreams({ subscribe: (l) => { listener = l; return () => {}; } }, { beatMs: 30, settleMs: 10 });
  const lines: string[] = [];
  let beats = 0, ended = false;
  const close = streams.add({ write: (t) => lines.push(t), end: () => { ended = true; } }, () => beats++);
  assert.deepEqual(lines, ['{"t":"work"}\n'], 'anything from before is asked for at once');
  const op = (type: string) => listener({ seq: 1, at: 0, actor: { kind: 'system' }, op: { type } as never });
  op('comment.added'); op('work.updated'); op('lane.registered');
  await sleep(20);
  assert.deepEqual(lines.filter((l) => l !== '\n'), ['{"t":"work"}\n', '{"t":"work"}\n'], 'a burst is one nudge; other entries none');
  await sleep(45);
  assert.ok(beats >= 1 && lines.includes('\n'));
  streams.close();
  assert.equal(ended, true);
  assert.equal(streams.size, 0);
  close();
});

test('GET /native/wait needs the agent key and a lane, and nudges on a new comment', async () => {
  const own = await startDaemon({ port: 0, home: temp('home'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    const query = `cwd=${encodeURIComponent(root)}&session=chat-aaaaaa`;
    assert.equal((await fetch(`${at}/native/wait?${query}`)).status, 403, 'not without the agent key');
    assert.equal((await fetch(`${at}/native/wait?cwd=%2Ftmp&session=chat-aaaaaa`, { headers: { 'x-avec-agent': own.agentKey } })).status, 404);
    const res = await fetch(`${at}/native/wait?${query}`, { headers: { 'x-avec-agent': own.agentKey } });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    const next = async () => new TextDecoder().decode((await reader.read()).value);
    assert.equal(await next(), '{"t":"work"}\n');
    const t0 = Date.now();
    own.store.append(own.me, { type: 'thread.opened', thread: { id: 't_aaaaaaaa', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_aaaaaaaa', threadId: 't_aaaaaaaa', author: own.me, text: '@claude hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
    assert.equal(await next(), '{"t":"work"}\n');
    const waited = Date.now() - t0;
    assert.ok(waited >= 550 && waited < 2000, `nudged once the comment can be offered (${waited} ms)`);
    // Every answer carries what the chat's status line shows.
    const hello = await (await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-aaaaaa', action: 'hello' }) })).json() as { connected: boolean; status: { waiting: number; held: boolean; updating: boolean } };
    assert.deepEqual(hello.status, { branch: 'main', waiting: 1, held: false, updating: false, firstBuildWaits: true });
    // The chat's permission mode, as the plugin last saw it, is kept where the hooks keep theirs; anything else is not.
    const say = (mode: string) => fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-aaaaaa', action: 'hello', mode }) });
    await say('auto');
    assert.equal(own.store.meta('permission-mode:chat-aaaaaa'), 'auto');
    await say('anything');
    assert.equal(own.store.meta('permission-mode:chat-aaaaaa'), 'auto');
    // The daemon stopping ends the stream rather than holding the shutdown.
    const done = reader.read();
    await own.close();
    assert.equal((await done).done, true);
  } finally { await own.close(); }
});

test('a held request ends at the first nudge, or with a beat after its time', async () => {
  let listener: (entry: LogEntry) => void = () => {};
  const streams = new NativeStreams({ subscribe: (l) => { listener = l; return () => {}; } }, { settleMs: 5 });
  const got: string[] = [];
  let ends = 0;
  streams.addOnce({ write: (t) => got.push(t), end: () => ends++ }, 1_000);
  assert.equal(got.length, 0, 'nothing at once');
  listener({ seq: 1, at: 0, actor: { kind: 'system' }, op: { type: 'comment.added' } as never });
  await sleep(15);
  assert.deepEqual(got, ['{"t":"work"}\n']);
  assert.equal(ends, 1);
  streams.addOnce({ write: (t) => got.push(t), end: () => ends++ }, 10);
  await sleep(25);
  assert.deepEqual(got.at(-1), '{"t":"beat"}\n');
  assert.equal(ends, 2);
  assert.equal(streams.size, 0);
});

test('real curl, as the plugin runs it, holds the stream against a real daemon and hears a comment', async () => {
  const own = await startDaemon({ port: 0, home: temp('home-curl'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo-curl');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const { spawn } = await import('node:child_process');
  const curl = (url: string, key: string) => {
    // The plugin's own arguments: the key on standard input, the HTTP code last.
    const child = spawn('/usr/bin/curl', ['-sSN', '-H', '@-', '-w', '\n%{http_code}\n', url], { stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.end(`x-avec-agent: ${key}\n`);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    return { child, out: () => out, done: new Promise<number>((r) => child.on('close', (code) => r(code ?? -1))) };
  };
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    const url = `${at}/native/wait?cwd=${encodeURIComponent(root)}&session=chat-curl01`;
    const refused = curl(url, 'x'.repeat(43));
    await refused.done;
    assert.match(refused.out(), /agent key[\s\S]*\n403\n$/, 'a wrong key is a 403 that says so');
    const live = curl(url, own.agentKey);
    for (let i = 0; i < 50 && !live.out().includes('{"t":"work"}'); i++) await sleep(20);
    assert.equal(live.out(), '{"t":"work"}\n');
    own.store.append(own.me, { type: 'thread.opened', thread: { id: 't_curl0001', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_curl0001', threadId: 't_curl0001', author: own.me, text: '@claude hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
    for (let i = 0; i < 100 && live.out().split('{"t":"work"}').length < 3; i++) await sleep(20);
    assert.equal(live.out(), '{"t":"work"}\n{"t":"work"}\n', 'the comment reached curl');
    await own.close();
    assert.equal(await live.done, 0);
    assert.match(live.out(), /\n200\n$/, 'and the stream ended cleanly with the daemon');
  } finally { await own.close(); }
});

test('the chat a person last typed in becomes the lane’s chat, unless a delivery to the other is on its way', async () => {
  const own = await startDaemon({ port: 0, home: temp('home-typed'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo-typed');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const native = async (session: string, action: string) => (await (await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session, action }) })).json()) as { connected: boolean };
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    assert.equal((await native('chat-first1', 'hello')).connected, true, 'the first chat links by itself');
    assert.equal((await native('chat-second', 'hello')).connected, false, 'a second chat does not, just by opening');
    assert.equal((await native('chat-second', 'start')).connected, true, 'typing in it takes the lane');
    assert.equal((await native('chat-first1', 'poll')).connected, false, 'and the first hears it has lost it');
    // A delivery on its way to the second chat stays there, whoever types.
    own.store.append(own.me, { type: 'thread.opened', thread: { id: 't_typed001', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() - 1000 }, comment: { id: 'c_typed001', threadId: 't_typed001', author: own.me, text: '@claude hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() - 1000 } });
    const sent = await (await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-second', action: 'poll' }) })).json() as { batch?: string };
    assert.ok(sent.batch);
    assert.equal((await native('chat-first1', 'start')).connected, false, 'not while a delivery is on its way');
  } finally { await own.close(); }
});

test('avec doctor’s ping goes down the chat’s stream and comes back with its pong', async () => {
  const own = await startDaemon({ port: 0, home: temp('home-ping'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo-ping');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  try {
    await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: root }) });
    assert.equal((await fetch(`${at}/native/ping`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root }) })).status, 403, 'only the owner asks');
    await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-ping01', action: 'hello' }) });
    const res = await fetch(`${at}/native/wait?cwd=${encodeURIComponent(root)}&session=chat-ping01`, { headers: { 'x-avec-agent': own.agentKey } });
    const reader = res.body!.getReader();
    await reader.read(); // the first work line
    const asked = fetch(`${at}/native/ping`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: root }) }).then((r) => r.json()) as Promise<{ answered: boolean; session?: string }>;
    const line = new TextDecoder().decode((await reader.read()).value);
    const id = /"id":"([0-9a-f-]{36})"/.exec(line)![1];
    await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-ping01', action: 'pong', id }) });
    const answer = await asked;
    assert.equal(answer.answered, true);
    assert.equal(answer.session, 'chat-ping01');
  } finally { await own.close(); }
});

test('a ping nobody answers ends unanswered', async () => {
  const streams = new NativeStreams({ subscribe: () => () => {} });
  assert.equal(await streams.ping('lane_x', 20), undefined);
});

test('a native poll hands over the line for the person, the note for Claude, and the count', async () => {
  const own = await startDaemon({ port: 0, home: temp('home-shape'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo-shape');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const native = async (action: string) => (await (await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-shape1', action }) })).json()) as { batch?: string; count?: number; line?: string; note?: string; text?: string };
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    await native('hello');
    own.store.append(own.me, { type: 'thread.opened', thread: { id: 't_shape001', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() - 1000 }, comment: { id: 'c_shape001', threadId: 't_shape001', author: own.me, text: '@claude make it bigger', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() - 1000 } });
    const work = await native('poll');
    assert.ok(work.batch);
    assert.equal(work.count, 1);
    assert.match(work.line ?? '', /make it bigger/, 'the person sees who said what');
    assert.ok(work.note && work.note.length > 0);
    assert.equal(work.text, work.note, 'an older plugin still gets the note');
    assert.ok(!work.note!.split('\n')[0]!.includes('make it bigger'), 'the note opens with our own words, not theirs');
  } finally { await own.close(); }
});

test('a linked chat leaves no binding behind: none is written, an old one is cleared, and bye frees the lane', async () => {
  const own = await startDaemon({ port: 0, home: temp('home-bind'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo-bind');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const native = async (session: string, action: string) => (await (await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session, action }) })).json()) as { connected: boolean };
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    own.store.setMeta(`binding:${lane.id}:claude`, 'chat-first1'); // as an earlier version left it
    assert.equal((await native('chat-first1', 'hello')).connected, true);
    assert.ok(!own.store.meta(`binding:${lane.id}:claude`), 'the old binding is cleared and no new one written');
    assert.equal((await native('chat-second', 'hello')).connected, false, 'the first chat still has the lane');
    await native('chat-first1', 'bye');
    assert.equal((await native('chat-second', 'hello')).connected, true, 'once it says bye, the next chat links at once');
    assert.ok(!own.store.meta(`binding:${lane.id}:claude`));
  } finally { await own.close(); }
});

test('a batch the chat could not take in is let go at once, to be offered again', async () => {
  const own = await startDaemon({ port: 0, home: temp('home-release'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo-release');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const native = async (action: string, extra: object = {}) => (await (await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-rel001', action, ...extra }) })).json()) as { batch?: string };
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    await native('hello');
    own.store.append(own.me, { type: 'thread.opened', thread: { id: 't_rel00001', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() - 1000 }, comment: { id: 'c_rel00001', threadId: 't_rel00001', author: own.me, text: '@claude hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() - 1000 } });
    const first = await native('poll');
    assert.ok(first.batch);
    assert.equal((await native('poll')).batch, undefined, 'on its way: not offered twice');
    await native('release', { batch: first.batch });
    assert.ok((await native('poll')).batch, 'let go: offered again at once');
  } finally { await own.close(); }
});

test('a turn that says it is alive is not swept as stalled; once it stops saying so, it is', async () => {
  const own = await startDaemon({ port: 0, home: temp('home-alive'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo-alive');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const native = (action: string) => fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-alive1', action }) });
  try {
    await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) });
    await native('hello');
    await native('start');
    assert.ok(own.store.state.running['chat-alive1'], 'a turn runs');
    await sleep(80);
    await native('alive');
    assert.equal(own.lanes.endStaleTurns(60), 0, 'alive a moment ago: kept');
    await sleep(80);
    assert.equal(own.lanes.endStaleTurns(60), 1, 'quiet since: swept');
  } finally { await own.close(); }
});

test('the owner’s page hears a linked chat’s status in the status line’s own words, and when it changes', async () => {
  const own = await startDaemon({ port: 0, home: temp('home'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const { WebSocket } = await import('ws');
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    const ws = new WebSocket(`ws://127.0.0.1:${own.port}/sync`, { headers: { 'x-avec-owner': own.ownerKey } });
    const heard: (string[] | null)[] = [];
    ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t === 'chatStatus' && m.laneId === lane.id) heard.push(m.words); });
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-aaaaaa', action: 'hello' }) });
    own.store.append(own.me, { type: 'thread.opened', thread: { id: 't_bbbbbbbb', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_bbbbbbbb', threadId: 't_bbbbbbbb', author: own.me, text: '@claude hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
    await sleep(400);
    assert.deepEqual(heard.at(-1), ['linked', '1 comment waiting', 'first build waits for your yes on the canvas']);
    await fetch(`${at}/native`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, session: 'chat-aaaaaa', action: 'bye' }) });
    own.store.append(own.me, { type: 'thread.resolved', threadId: 't_bbbbbbbb' } as never);
    await sleep(400);
    assert.equal(heard.at(-1), null, 'a chat that ended is linked no more');
    ws.close();
  } finally {
    await own.close();
  }
});
