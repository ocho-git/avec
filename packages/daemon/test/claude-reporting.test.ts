// "Claude is not reporting": a Claude chat writes its transcript in a project but never reaches Avec. Only the owner's
// own pages hear it; Fix (owner only) installs the plugin, then the notice asks for a restart until the chat reports.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { newestTranscript, newestTranscriptAsync, transcriptDir } from '../src/chat.ts';
import { startDaemon } from '../src/server.ts';

test('a transcript gone while it is looked at is skipped, not thrown', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'avec-transcripts-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'alive.jsonl'), '{}\n');
  symlinkSync(join(dir, 'deleted-meanwhile'), join(dir, 'gone.jsonl')); // Listed, but stat finds nothing.
  assert.equal(newestTranscript(dir), join(dir, 'alive.jsonl'));
  assert.equal((await newestTranscriptAsync(dir))?.path, join(dir, 'alive.jsonl'));
  assert.equal(newestTranscript(join(dir, 'nowhere')), undefined);
  assert.equal(await newestTranscriptAsync(join(dir, 'nowhere')), undefined);
});

test('a chat that never reports is told to the owner, fixed, and asked to restart until it reports', async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-reporting-')));
  const root = join(scratch, 'project');
  mkdirSync(root);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  const claudeHome = join(scratch, 'claude-home');
  let fixes = 0;
  const own = await startDaemon({ port: 0, home: join(scratch, 'home'), tidyStills: false, claudeHome, fixClaude: async () => { fixes++; return undefined; } });
  t.after(async () => { await own.close(); rmSync(scratch, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${own.port}`;
  const lane = own.lanes.register(root, own.me.id);
  // A chat at work in the project, which Avec never heard from.
  const session = '11111111-2222-3333-4444-555555555555';
  mkdirSync(transcriptDir(root, claudeHome), { recursive: true });
  writeFileSync(join(transcriptDir(root, claudeHome), `${session}.jsonl`), '{"type":"user"}\n');

  const open = async (headers: Record<string, string>) => {
    const ws = new WebSocket(`ws://127.0.0.1:${own.port}/sync`, { headers });
    const got: { laneId: string; state: string | null }[] = [];
    ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t === 'reporting') got.push({ laneId: m.laneId, state: m.state }); });
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    t.after(() => ws.close());
    return got;
  };
  const wait = () => new Promise((r) => setTimeout(r, 80));
  const owner = await open({ 'x-avec-owner': own.ownerKey });
  await wait();
  assert.deepEqual(owner, [{ laneId: lane.id, state: 'silent' }]);

  // The viewer beside a chat hears nothing and cannot press Fix.
  const code = ((await (await fetch(`${at}/open/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ role: 'viewer' }) })).json()) as { code: string }).code;
  const cookie = ((await fetch(`${at}/open?code=${code}`, { redirect: 'manual' })).headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const viewer = await open({ cookie });
  await wait();
  assert.deepEqual(viewer, []);
  assert.equal((await fetch(`${at}/claude/fix`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ laneId: lane.id }) })).status, 403);
  assert.equal((await fetch(`${at}/claude/fix`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ laneId: lane.id }) })).status, 403, 'not an agent either');
  assert.equal(fixes, 0);

  // The owner's Fix: the plugin is installed, and the chat has to be restarted.
  const fixed = await fetch(`${at}/claude/fix`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ laneId: lane.id }) });
  assert.equal(fixed.status, 200, await fixed.clone().text());
  assert.equal(fixes, 1);
  await wait();
  assert.deepEqual(owner.at(-1), { laneId: lane.id, state: 'restart' });

  // The restarted chat reports: the notice goes.
  await fetch(`${at}/hooks?tools=1`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: root, permission_mode: 'default', prompt: 'hi' }) });
  await open({ 'x-avec-owner': own.ownerKey });
  await wait();
  assert.deepEqual(owner.at(-1), { laneId: lane.id, state: null });
  assert.deepEqual(viewer, []);
});

test('Try again on an unreadable card is the owner’s, reads again, and never builds', async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-recheck-')));
  const root = join(scratch, 'project');
  mkdirSync(root);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  const own = await startDaemon({ port: 0, home: join(scratch, 'home'), tidyStills: false });
  t.after(async () => { await own.close(); rmSync(scratch, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${own.port}`;
  const lane = own.lanes.register(root, own.me.id);
  const post = (headers: Record<string, string>) => fetch(`${at}/runs/recheck`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ laneId: lane.id }) });
  assert.equal((await post({ 'x-avec-agent': own.agentKey })).status, 403, 'not an agent');
  const code = ((await (await fetch(`${at}/open/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ role: 'viewer' }) })).json()) as { code: string }).code;
  const cookie = ((await fetch(`${at}/open?code=${code}`, { redirect: 'manual' })).headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  assert.equal((await post({ cookie })).status, 403, 'not the viewer');
  const allowedBefore = Object.values(own.store.state.runs ?? {}).filter((r) => r.allowedAt !== undefined).length;
  const ok = await post({ 'x-avec-owner': own.ownerKey });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(Object.values(own.store.state.runs ?? {}).filter((r) => r.allowedAt !== undefined).length, allowedBefore, 'no yes');
});

test('restarting a project’s simulator is the owner’s alone, and only when one waits', async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-sim-restart-')));
  const root = join(scratch, 'project');
  mkdirSync(root);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  const own = await startDaemon({ port: 0, home: join(scratch, 'home'), tidyStills: false, claudeHome: join(scratch, 'claude-home') });
  t.after(async () => { await own.close(); rmSync(scratch, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${own.port}`;
  const lane = own.lanes.register(root, own.me.id);
  const ask = (headers: Record<string, string>) => fetch(`${at}/simulators/restart`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ laneId: lane.id }) });
  assert.equal((await ask({ 'x-avec-agent': own.agentKey })).status, 403, 'not an agent');
  const none = await ask({ 'x-avec-owner': own.ownerKey });
  assert.equal(none.status, 404, 'nothing waits: no simulator is touched');
  assert.match(((await none.json()) as { error: string }).error, /No simulator is waiting/);
});
