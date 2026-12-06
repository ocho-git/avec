// The Claude plugin's own tools, as they call the daemon: a thread on another Mac's lane is refused over the wire.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Comment } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

test('the plugin’s read and reply, called as it calls them, are refused for a thread on another Mac’s lane', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-ptools-'));
  dirs.push(home);
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  try {
    const friend = { kind: 'person' as const, id: 'p_friend', name: 'Friend' };
    own.store.copyDown({ seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: { id: 'lane_theirs0005', title: 'x', platform: 'ios', repoRoot: '/elsewhere', branch: 'main', owner: 'p_friend', host: 'host_theirs', createdAt: 0 } } });
    const c: Comment = { id: 'c_theirs0005', threadId: 't_theirs0005', author: friend, text: 'hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 1 };
    own.store.copyDown({ seq: 2, at: 1, actor: friend, op: { type: 'thread.opened', thread: { id: 't_theirs0005', anchor: { laneId: 'lane_theirs0005' }, status: 'open', createdAt: 1 }, comment: c } });
    const headers = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
    const read = await fetch(`${at}/tools/context?thread=t_theirs0005&agent=claude&session=chat-aaaaaa`, { headers });
    assert.ok(read.status >= 400);
    assert.match(((await read.json()) as { error: string }).error, /another Mac/);
    const reply = await fetch(`${at}/tools/reply`, { method: 'POST', headers, body: JSON.stringify({ thread: 't_theirs0005', text: 'Done.', status: 'done', agent: 'claude', session: 'chat-aaaaaa' }) });
    assert.ok(reply.status >= 400);
  } finally { await own.close(); }
});

test('every reply answers a read: without a receipt, none is posted, however many are sent', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'avec-ptools-'));
  const repo = mkdtempSync(join(tmpdir(), 'avec-ptools-repo-'));
  dirs.push(home, repo);
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as { id: string };
    own.store.append(own.me, { type: 'thread.opened', thread: { id: 'th_noread01', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_noread01', threadId: 'th_noread01', author: own.me, text: '@claude look', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's_noread1', cwd: root }) });
    for (const text of ['one', 'two', 'three']) {
      const res = await fetch(`${at}/tools/reply`, { method: 'POST', headers: agent, body: JSON.stringify({ thread: 'th_noread01', text, status: 'done', agent: 'claude', session: 's_noread1' }) });
      assert.equal(res.status, 400, text);
      assert.match(((await res.json()) as { error: string }).error, /Read the thread first/);
    }
    assert.equal(Object.values(own.store.state.comments).filter((c) => c.author.kind === 'agent').length, 0, 'nothing was posted');
  } finally { await own.close(); }
});
