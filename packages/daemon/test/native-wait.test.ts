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
    assert.deepEqual(hello.status, { waiting: 1, held: false, updating: false });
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
