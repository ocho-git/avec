// Runs against an isolated `wrangler dev --local` with DEV=1 and DEV_HOST_SECRET=avec-test.
// Usage: node packages/cloud/test/manual-conversations.ts [http://127.0.0.1:8797]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from '@avec/protocol';
const base = process.argv[2] ?? 'http://127.0.0.1:8797';
const canvas = `test${randomUUID().replaceAll('-', '')}`;
const owner = { id: 'p_owner', name: 'Owner' }, editor = { id: 'p_editor', name: 'Editor' };
async function connection(kind: 'host' | 'sync', person: typeof owner) {
  const headers = kind === 'host' ? { authorization: 'Bearer avec-test', 'x-avec-host': 'host_test', 'x-avec-owner': encodeURIComponent(JSON.stringify(person)) } : { origin: base, cookie: `avec_dev=${encodeURIComponent(JSON.stringify(person))}` };
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/c/${canvas}/${kind}`, { headers });
  const messages: ServerMessage[] = [];
  ws.on('message', (raw) => messages.push(JSON.parse(String(raw))));
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const send = (m: ClientMessage) => ws.send(JSON.stringify(m));
  const wait = async (fn: (m: ServerMessage) => boolean) => {
    for (let i = 0; i < 200; i++) { const found = messages.find(fn); if (found) return found; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`No expected ${kind} message: ${JSON.stringify(messages.map((m) => m.t))}`);
  };
  send(kind === 'host' ? { t: 'host', canvasId: canvas, have: 0 } : { t: 'hello', canvasId: canvas, since: 0 });
  await wait((m) => m.t === 'welcome');
  return { ws, messages, send, wait };
}
const host = await connection('host', owner);
const a = await connection('sync', owner), b = await connection('sync', editor);
try {
  const laneId = 'lane_test';
  host.send({ t: 'forward', entries: [{ seq: 1, at: Date.now(), actor: { kind: 'system' }, op: { type: 'lane.registered', lane: { id: laneId, title: 'Test', repoRoot: '', platform: 'web', branch: 'main', owner: owner.id, createdAt: Date.now() } } }] });
  await a.wait((m) => m.t === 'entries' && m.entries.some((e) => e.op.type === 'lane.registered'));
  a.send({ t: 'propose', id: 'grant', op: { type: 'grant.changed', host: 'host_test', person: editor.id, level: 2 } });
  await a.wait((m) => m.t === 'ack' && m.id === 'grant');
  a.send({ t: 'propose', id: 'share', op: { type: 'lane.chatShared', laneId, shared: true } });
  await a.wait((m) => m.t === 'ack' && m.id === 'share');
  const target = { laneId, agent: 'codex' as const };
  b.send({ t: 'conversations', targets: [target] });
  const watch = await host.wait((m) => m.t === 'conversationWatch' && m.watchers.some((w) => w.person.id === editor.id));
  assert.equal(watch.t, 'conversationWatch');
  if (watch.t !== 'conversationWatch') throw new Error('No watcher');
  const to = watch.watchers.find((w) => w.person.id === editor.id)!.to;
  host.send({ t: 'conversationItems', to, update: { target, items: [{ id: 'reply', at: 1, kind: 'agent', text: 'private reply' }], reset: true } });
  await b.wait((m) => m.t === 'conversation' && m.update.items[0]?.text === 'private reply');
  b.send({ t: 'conversationCommand', command: { id: 'prompt', target, action: 'send', text: 'private prompt' } });
  const routed = await host.wait((m) => m.t === 'conversationCommand' && m.command.id === 'prompt');
  assert.ok(routed.t === 'conversationCommand' && routed.person.id === editor.id && routed.to === to);
  host.send({ t: 'conversationResult', to, result: { id: 'prompt', ok: true } });
  await b.wait((m) => m.t === 'conversationResult' && m.result.id === 'prompt' && m.result.ok);
  assert.ok(!JSON.stringify(a.messages.filter((m) => m.t === 'entries')).includes('private prompt'));
  a.send({ t: 'propose', id: 'revoke', op: { type: 'lane.chatShared', laneId, shared: false } });
  await a.wait((m) => m.t === 'ack' && m.id === 'revoke');
  await b.wait((m) => m.t === 'conversation' && !!m.update.closed && m.update.reset === true);
  const received = b.messages.length;
  host.send({ t: 'conversationItems', to, update: { target, items: [{ id: 'secret', at: 2, kind: 'agent', text: 'must not arrive' }] } });
  b.send({ t: 'conversationCommand', command: { id: 'forbidden', target, action: 'send', text: 'should be rejected' } });
  await b.wait((m) => m.t === 'conversationResult' && m.result.id === 'forbidden' && !m.result.ok);
  assert.ok(!JSON.stringify(b.messages.slice(received)).includes('must not arrive'));
  console.log('PASS: actual Durable Object routes private chat, authenticates the sender, acknowledges commands, and revokes subscriptions.');
} finally { host.ws.terminate(); a.ws.terminate(); b.ws.terminate(); }
