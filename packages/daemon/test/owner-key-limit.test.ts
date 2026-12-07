// The limit OPEN.md states, checked as it is: the owner key, over the local socket, can say yes on a held change's
// card. If this ever stops being true, the line in OPEN.md must go.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
import type { Lane } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-limit-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok(), what); };

test('the owner key over the local socket releases a hold, as OPEN.md says', async () => {
  const repo = temp('repo');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const own = await startDaemon({ port: 0, home: temp('home'), tidyStills: false });
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  try {
    const lane = (await (await fetch(`http://127.0.0.1:${own.port}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: repo }) })).json()) as Lane;
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
    await until(() => own.lanes.newCheckout(lane.id) === undefined, 'first build allowed');
    // Anna's words, with no chat that has yet to run them: the change is hers.
    own.runs.hold(lane.id, { id: 'p_anna', name: 'Anna' });
    writeFileSync(join(repo, 'A.swift'), 'let a = 2 // for Anna\n');
    await fetch(`http://127.0.0.1:${own.port}/capture`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: repo }) });
    const card = own.store.state.runs![lane.id]!;
    assert.equal(card.allowedAt, undefined);
    const ws = new WebSocket(`ws://127.0.0.1:${own.port}/sync`, { headers: { 'x-avec-owner': own.ownerKey } });
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    ws.send(JSON.stringify({ t: 'propose', id: 'p1', op: { type: 'run.allowed', laneId: lane.id, versionId: card.versionId } }));
    await until(() => own.runs.mayRun(own.store.state.lanes[lane.id]!) === undefined, 'released by whoever holds the owner key');
    ws.close();
    assert.match(readFileSync(new URL('../../../docs/OPEN.md', import.meta.url), 'utf8'), /owner key still releases a held change over the local socket/);
  } finally { await own.close(); }
});

test('OPEN.md says the other accepted limits plainly', () => {
  const open = readFileSync(new URL('../../../docs/OPEN.md', import.meta.url), 'utf8');
  assert.match(open, /A held chat is known by the session id the caller sends/);
  assert.match(open, /a second no changes nothing/);
  assert.match(open, /A take keeps its build in memory/);
  assert.match(open, /first `avec update` by hand from 0\.4\.1 does not start the previews again/);
  assert.match(open, /A Mac still on 0\.4\.1 ignores a no/);
  assert.match(open, /A no pressed while the room still ran the older rules never reached the room/);
  assert.match(open, /A held turn that shows no sign of life for three minutes counts as ended/);
  assert.match(open, /Back to normal pressed while a held turn still runs clears the repository anyway/);
  assert.match(open, /someone at level 3 answered under the older rules reads open again on the shared canvas/);
  assert.match(open, /is paused on any tool but a short list that only reads/);
  assert.match(open, /Avec vouches for a turn only when it saw every tool call before it ran/);
  assert.match(open, /the page says so and asks to update Avec on that Mac/);
  assert.match(open, /sets every setting that runs a program to none/);
  assert.match(open, /start nothing unless the daemon's folder has a `watching` file/);
  assert.match(open, /keeps reloading paused edits/);
  assert.match(open, /marks a project only when Avec hands it to an agent/);
  assert.match(open, /answers now say which card they were given on/);
});
