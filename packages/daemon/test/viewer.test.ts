// The canvas in a pane Claude can drive: it reads and comments, and answers nothing for the owner.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
import { OWNER_ONLY } from '../src/open-codes.ts';
import { startDaemon } from '../src/server.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

test('a viewer link signs a pane in as a viewer, who may read and comment but not answer, grant, share or drive', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-viewer-'));
  dirs.push(home);
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  try {
    const code = async (role?: string) => ((await (await fetch(`${at}/open/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify(role ? { role } : {}) })).json()) as { code: string }).code;
    const opened = await fetch(`${at}/open?code=${await code('viewer')}`, { redirect: 'manual' });
    const cookies = opened.headers.getSetCookie();
    assert.ok(cookies.some((c) => c.startsWith('avec_view=')), 'a viewer cookie');
    assert.ok(cookies.some((c) => /^avec_owner=;.*Max-Age=0/.test(c)), 'and any owner cookie in that browser taken away');
    assert.ok(!cookies.some((c) => c.includes(own.ownerKey)), 'the owner key is nowhere in it');
    const view = cookies.find((c) => c.startsWith('avec_view='))!.split(';')[0]!;
    const as = (path: string, init: RequestInit = {}) => fetch(`${at}${path}`, { ...init, headers: { cookie: view, 'content-type': 'application/json', ...(init.headers ?? {}) } });
    assert.equal((await as('/health')).status, 200);
    assert.notEqual((await as('/devices')).status, 403, 'reading is fine');
    for (const path of ['/sim', '/sim/stream.mjpeg', '/projects/lane_x/sim', '/projects/lane_x/sim/stream.mjpeg']) assert.equal((await as(path)).status, 403, `GET ${path}: reading the simulator wakes it`);
    for (const [method, path] of [['POST', '/open/code'], ['POST', '/native/ping'], ['POST', '/projects/lane_x/share/start'], ['POST', '/devices/d_1/trust'], ['POST', '/stop'], ['POST', '/lanes'], ['POST', '/capture']] as const) {
      const res = await as(path, { method, body: '{}' });
      assert.equal(res.status, 403, `${method} ${path}`);
    }
    assert.equal(((await (await as('/projects/lane_x/share/start', { method: 'POST', body: '{}' })).json()) as { error: string }).error, OWNER_ONLY);
    // Its socket: comments go through, an approval or a grant is refused with the same words.
    const ws = new WebSocket(`ws://127.0.0.1:${own.port}/sync`, { headers: { cookie: view } });
    const said: { t: string; reason?: string; id?: string }[] = [];
    ws.on('message', (raw) => said.push(JSON.parse(String(raw))));
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    ws.send(JSON.stringify({ t: 'propose', id: 'p1', op: { type: 'grant.changed', host: 'h', person: 'p_x', level: 4 } }));
    ws.send(JSON.stringify({ t: 'propose', id: 'p2', op: { type: 'approval.answered', id: 'ap_1', answer: 'allow' } }));
    for (let i = 0; i < 50 && said.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(said.filter((m) => m.t === 'reject').map((m) => [m.id, m.reason]), [['p1', OWNER_ONLY], ['p2', OWNER_ONLY]]);
    ws.close();
    // It does not drive the simulator.
    const sim = new WebSocket(`ws://127.0.0.1:${own.port}/sim/input`, { headers: { cookie: view } });
    await assert.rejects(new Promise((r, j) => { sim.once('open', r); sim.once('error', j); }));
    // An owner link still makes an owner.
    const owner = await fetch(`${at}/open?code=${await code()}`, { redirect: 'manual' });
    assert.ok(owner.headers.getSetCookie().some((c) => c.startsWith(`avec_owner=${own.ownerKey}`)));
  } finally { await own.close(); }
});

test('the viewer beside a chat hears neither a chat\'s status, which carries its approval requests, nor its words', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-viewer-'));
  dirs.push(home);
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  try {
    const code = ((await (await fetch(`${at}/open/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ role: 'viewer' }) })).json()) as { code: string }).code;
    const view = (await fetch(`${at}/open?code=${code}`, { redirect: 'manual' })).headers.getSetCookie().find((c) => c.startsWith('avec_view='))!.split(';')[0]!;
    const listen = async (cookie: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${own.port}/sync`, { headers: { cookie } });
      const heard: string[] = [];
      ws.on('message', (raw) => heard.push(JSON.parse(String(raw)).t));
      await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
      ws.send(JSON.stringify({ t: 'conversations', targets: [{ laneId: 'lane_x', agent: 'claude' }] }));
      ws.send(JSON.stringify({ t: 'chat', laneId: 'lane_x' }));
      return { ws, heard };
    };
    const owner = await listen(`avec_owner=${own.ownerKey}`);
    const viewer = await listen(view);
    for (let i = 0; i < 100 && !(owner.heard.includes('conversation') && owner.heard.includes('chat')); i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(owner.heard.includes('conversation') && owner.heard.includes('chat'), 'the owner\'s own page hears both');
    assert.ok(!viewer.heard.includes('conversation'), 'the viewer hears no chat status');
    assert.ok(!viewer.heard.includes('chat'), 'nor a chat\'s words');
    owner.ws.close(); viewer.ws.close();
  } finally { await own.close(); }
});
