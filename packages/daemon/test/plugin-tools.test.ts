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
