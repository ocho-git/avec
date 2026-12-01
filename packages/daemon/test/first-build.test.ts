// A new project's first build waits for its owner's yes on the canvas. Every surface says so the same way and none
// clears it; the card is answered with the owner's own cookie, never with the pane's viewer cookie.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
import type { Lane } from '@avec/protocol';
import { OWNER_ONLY } from '../src/open-codes.ts';
import { FIRST_BUILD_WAITS, startDaemon } from '../src/server.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = mkdtempSync(join(tmpdir(), `avec-gate-${n}-`)); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const socket = async (port: number, headers: Record<string, string>) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/sync`, { headers });
  const said: { t: string; id?: string; reason?: string }[] = [];
  ws.on('message', (raw) => said.push(JSON.parse(String(raw))));
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const propose = async (id: string, op: object) => {
    ws.send(JSON.stringify({ t: 'propose', id, op }));
    for (let i = 0; i < 100 && !said.some((m) => m.id === id); i++) await new Promise((r) => setTimeout(r, 20));
    return said.find((m) => m.id === id);
  };
  return { ws, propose };
};

test('the first build waits everywhere, said in the same words, and only the owner’s own browser can say yes', async () => {
  const own = await startDaemon({ port: 0, home: temp('home'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const repo = temp('repo');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  try {
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: root }) })).json()) as Lane & { firstBuildWaits?: boolean };
    assert.equal(lane.firstBuildWaits, true, '/lanes says it, for the CLI and /avec');
    const hello = (await (await fetch(`${at}/native`, { method: 'POST', headers: agent, body: JSON.stringify({ cwd: root, session: 'chat-gate01', action: 'hello' }) })).json()) as { status: { firstBuildWaits?: boolean } };
    assert.equal(hello.status.firstBuildWaits, true, 'and the status line');
    for (const path of ['/tools/build', '/tools/capture']) {
      const answer = (await (await fetch(`${at}${path}`, { method: 'POST', headers: agent, body: JSON.stringify({ cwd: root }) })).json()) as { ok: boolean; waits?: boolean; errors?: string };
      assert.deepEqual([answer.ok, answer.waits], [false, true], path);
      assert.match(answer.errors ?? '', /first build waits for its owner’s yes on the canvas/);
    }
    const capture = await fetch(`${at}/capture`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: root }) });
    assert.equal(((await capture.json()) as { error: string }).error, FIRST_BUILD_WAITS, 'avec capture says it and does not clear it');
    const web = await fetch(`${at}/projects/${lane.id}/web/start`, { method: 'POST', headers: owner, body: '{}' });
    assert.equal(web.status, 409);
    assert.equal(own.lanes.newCheckout(lane.id) !== undefined, true, 'still waiting after all of them');
    // The card, answered from the pane: refused. From the owner's own browser: the gate opens.
    const versionId = own.store.state.runs![lane.id]!.versionId;
    const code = ((await (await fetch(`${at}/open/code`, { method: 'POST', headers: owner, body: JSON.stringify({ role: 'viewer' }) })).json()) as { code: string }).code;
    const view = (await fetch(`${at}/open?code=${code}`, { redirect: 'manual' })).headers.getSetCookie().find((c) => c.startsWith('avec_view='))!.split(';')[0]!;
    const pane = await socket(own.port, { cookie: view });
    const refused = await pane.propose('p1', { type: 'run.allowed', laneId: lane.id, versionId });
    assert.deepEqual([refused?.t, refused?.reason], ['reject', OWNER_ONLY]);
    assert.notEqual(own.lanes.newCheckout(lane.id), undefined, 'the pane did not open the gate');
    pane.ws.close();
    const mine = await socket(own.port, { 'x-avec-owner': own.ownerKey });
    assert.equal((await mine.propose('o1', { type: 'run.allowed', laneId: lane.id, versionId }))?.t, 'ack');
    for (let i = 0; i < 50 && own.lanes.newCheckout(lane.id) !== undefined; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(own.lanes.newCheckout(lane.id), undefined, 'the owner’s yes opens it');
    mine.ws.close();
  } finally { await own.close(); }
});
