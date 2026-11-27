import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { Store } from '../src/store.ts';
import { startDaemon } from '../src/server.ts';
import { Simulator } from '../src/capture/simulator.ts';
import { WorkQueue } from '../src/work.ts';

class FakeSimulator extends Simulator {
  calls: string[] = [];
  override async ready() { this.calls.push('ready'); }
  override async home() { this.calls.push('home'); }
  override screen = { width: 402, height: 874 };
}

test('three local canvases route simulator HTTP and WebSocket input only to their own device', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'avec-projects-'));
  const store = new Store(home);
  for (const id of ['a', 'b', 'c']) store.append({ kind: 'system' }, { type: 'lane.registered', lane: { id, title: id, platform: 'ios', repoRoot: join(home, id), branch: 'main', owner: 'p_local', agent: 'claude', createdAt: 1 } });
  store.close();
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ devices: { a: 'device-a', b: 'device-b', c: 'device-c' } }));
  const sims = new Map<string, FakeSimulator>();
  const daemon = await startDaemon({ port: 0, home, tidyStills: false, simulator: (id) => { const sim = new FakeSimulator(id); sims.set(id, sim); return sim; } });
  t.after(async () => { await daemon.close(); rmSync(home, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${daemon.port}`;
  const owner = { 'x-avec-owner': daemon.ownerKey };
  const fetch = (url: string) => globalThis.fetch(url, { headers: owner });
  assert.equal((await fetch(`${base}/sim`)).status, 404, 'ambiguous legacy requests never choose the first project');
  assert.equal((await fetch(`${base}/projects/missing/sim`)).status, 404);
  assert.equal(sims.size, 0);
  for (const id of ['a', 'b', 'c']) {
    assert.equal((await (await fetch(`${base}/projects/${id}/sim`)).json() as any).lane, id);
    const ws = new WebSocket(`${base.replace('http', 'ws')}/projects/${id}/sim/input`, { headers: owner });
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ type: 'button', button: 'home' }));
    await new Promise<void>((resolve) => ws.ping(() => resolve()));
    // Pong is processed after the message on the same connection.
    await new Promise<void>((resolve) => { ws.once('pong', () => resolve()); ws.ping(); });
    ws.close();
  }
  for (const id of ['a', 'b', 'c']) assert.deepEqual(sims.get(`device-${id}`)?.calls, ['ready', 'home']);
  const queue = new WorkQueue(daemon.store);
  for (const id of ['a', 'b', 'c']) {
    const comment = { id: `comment-${id}`, threadId: `thread-${id}`, text: '@claude check', mentions: [], author: { kind: 'person' as const, id: 'p_local', name: 'Owner' }, createdAt: 1 };
    assert.ok(queue.reserve(id, 'claude', `chat-${id}`, [comment]), 'other project work does not block this project');
  }
  queue.pause('b', 'claude');
  assert.equal(queue.get('a', 'claude')?.phase, 'sending');
  assert.equal(queue.get('b', 'claude')?.phase, 'paused');
  assert.equal(queue.get('c', 'claude')?.phase, 'sending');
});

test('two projects assigned one simulator cannot stream or control each other’s live app', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'avec-shared-device-'));
  const store = new Store(home);
  for (const id of ['a', 'b']) store.append({ kind: 'system' }, { type: 'lane.registered', lane: { id, title: id, platform: 'ios', repoRoot: join(home, id), branch: 'main', owner: 'p_local', createdAt: 1 } });
  store.close();
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ devices: { a: 'same-device', b: 'same-device' } }));
  const daemon = await startDaemon({ port: 0, home, tidyStills: false, simulator: () => { throw new Error('No device should be opened'); } });
  t.after(async () => { await daemon.close(); rmSync(home, { recursive: true, force: true }); });
  for (const id of ['a', 'b']) {
    const response = await fetch(`http://127.0.0.1:${daemon.port}/projects/${id}/sim/stream.mjpeg`, { headers: { 'x-avec-owner': daemon.ownerKey } });
    assert.equal(response.status, 404);
    assert.match((await response.json() as any).error, /different simulators/);
  }
});
