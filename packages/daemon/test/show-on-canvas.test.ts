// `show_on_canvas`: the chat points its owner's open canvas at a screen or a thread; only this Mac's pages move.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { startDaemon } from '../src/server.ts';

test('the chat shows a screen or a thread on the open canvas, and a wrong name says what there is', async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-show-')));
  const root = join(scratch, 'project');
  mkdirSync(join(root, '.avec'), { recursive: true });
  writeFileSync(join(root, '.avec', 'map.json'), JSON.stringify({ version: 1, app: { name: 'Demo', web: { origin: 'http://127.0.0.1:3999' } }, screens: ['Checkout', 'Home'].map((id) => ({ id, title: id, states: [{ id: 'desktop', title: 'Desktop', web: { path: `/${id.toLowerCase()}`, viewport: { width: 1280, height: 800 } } }] })), transitions: [], flows: [] }));
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  const own = await startDaemon({ port: 0, home: join(scratch, 'home'), tidyStills: false });
  t.after(async () => { await own.close(); rmSync(scratch, { recursive: true, force: true }); });
  const lane = own.lanes.register(root, own.me.id);
  own.lanes.syncMap(lane);
  const ws = new WebSocket(`ws://127.0.0.1:${own.port}/sync`, { headers: { 'x-avec-owner': own.ownerKey } });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const got: any[] = [];
  ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t === 'show') got.push(m); });
  t.after(() => ws.close());
  const show = (body: object) => fetch(`http://127.0.0.1:${own.port}/tools/show`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ cwd: root, ...body }) });
  const one = await show({ screen: 'checkout' });
  assert.equal(one.status, 200, await one.clone().text());
  assert.deepEqual(await one.json(), { ok: true, pages: 1, shown: 'Checkout' });
  const wrong = await show({ screen: 'Settings' });
  assert.equal(wrong.status, 404);
  assert.match((await wrong.json()).error, /No screen Settings.*Checkout, Home/);
  assert.equal((await show({ thread: 'th_nope' })).status, 404);
  assert.equal((await show({})).status, 400);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(got, [{ t: 'show', laneId: lane.id, screenId: 'Checkout' }]);
});

test('what the owner selected rides along with the chat’s next prompt, once per selection', async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-selected-')));
  const root = join(scratch, 'project');
  mkdirSync(root);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  const own = await startDaemon({ port: 0, home: join(scratch, 'home'), tidyStills: false });
  t.after(async () => { await own.close(); rmSync(scratch, { recursive: true, force: true }); });
  const lane = own.lanes.register(root, own.me.id);
  const ws = new WebSocket(`ws://127.0.0.1:${own.port}/sync`, { headers: { 'x-avec-owner': own.ownerKey } });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  t.after(() => ws.close());
  const prompt = async (sid: string) => {
    const r = await fetch(`http://127.0.0.1:${own.port}/hooks?tools=1`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: root, permission_mode: 'default', prompt: 'make this bigger' }) });
    const text = await r.text();
    await fetch(`http://127.0.0.1:${own.port}/hooks?tools=1`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, cwd: root, permission_mode: 'default' }) });
    return text ? (JSON.parse(text).hookSpecificOutput?.additionalContext as string) : '';
  };
  ws.send(JSON.stringify({ t: 'selected', laneId: lane.id, text: 'Checkout › Pay button (PayButton.swift) ' }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await prompt('s1'), 'Avec · selected on the canvas: "Checkout › Pay button (PayButton.swift)". When the person says "this" or "here", they likely mean it.');
  assert.equal(await prompt('s1'), '', 'once per selection');
  ws.send(JSON.stringify({ t: 'selected', laneId: lane.id, text: null }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await prompt('s2'), '', 'nothing selected, nothing said');
});
