// The hold follows the session: a chat handed words from someone below level 3 carries the hold into any project it
// builds or captures in, until the owner answers there.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Lane } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-holdsess-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok(), what); };
const repo = (n: string) => {
  const r = temp(n);
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: r, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(r, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  return r;
};

test('a chat handed Anna’s words in one project carries her hold to another project it builds or captures in', async () => {
  const own = await startDaemon({ port: 0, home: temp('home'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  const a = repo('a'), b = repo('b');
  try {
    const add = async (cwd: string) => {
      const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd }) })).json()) as Lane;
      own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
      await until(() => own.lanes.newCheckout(lane.id) === undefined, 'first build allowed');
      return lane;
    };
    const laneA = await add(a), laneB = await add(b);
    own.store.setMeta(`run-hold:${laneA.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, sessions: ['s_anna1'], since: Date.now() }));
    // The same chat, now working in project B: Avec knows it there by its hooks.
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's_anna1', cwd: b, permission_mode: 'default' }) });
    await until(() => own.lanes.knowsSession('s_anna1', laneB.id), 'the chat is known in B');
    // It changed B: B is no longer what the owner said yes to.
    writeFileSync(join(b, 'A.swift'), 'let a = 3\n');
    const built = (await (await fetch(`${at}/tools/build`, { method: 'POST', headers: agent, body: JSON.stringify({ cwd: b, session: 's_anna1' }) })).json()) as { ok: boolean; errors?: string };
    assert.equal(built.ok, false);
    assert.match(built.errors ?? '', /asked for by Anna/);
    const card = own.store.state.runs![laneB.id]!;
    assert.equal(card.by.id, 'p_anna', 'B has a card for the owner to answer');
    assert.equal(card.allowedAt, undefined);
    // A turn of the chat ending with no change does not lift the carried hold: only the owner's yes does.
    const captured = (await (await fetch(`${at}/tools/capture`, { method: 'POST', headers: agent, body: JSON.stringify({ cwd: b, session: 's_anna1' }) })).json()) as { errors?: string };
    assert.match(captured.errors ?? '', /asked for by Anna/);
    // A yes while the turn still runs builds nothing it has not shown: the card stays open, and nothing is let go.
    own.store.append(own.me, { type: 'run.allowed', laneId: laneB.id, versionId: card.versionId });
    await until(() => own.store.state.runs![laneB.id]!.allowedAt === undefined, 'the card is open again');
    assert.ok(own.store.meta(`run-hold:${laneB.id}`)?.includes('Anna'), 'still held');
    // The turn ends: its change is a version, and the card the owner answers is for it.
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'Stop', session_id: 's_anna1', cwd: b, permission_mode: 'default' }) });
    await until(() => own.store.state.runs![laneB.id]!.versionId !== card.versionId, 'the card is for the turn’s version');
    own.store.append(own.me, { type: 'run.allowed', laneId: laneB.id, versionId: own.store.state.runs![laneB.id]!.versionId });
    await until(() => own.store.meta(`run-hold:${laneB.id}`) === 'null', 'the owner’s yes releases B');
    assert.ok(own.store.meta(`run-hold:${laneA.id}`)?.includes('Anna'), 'A still waits for its own answer');
  } finally { await own.close(); }
});

test('a chat no one else handed words to builds in another project without a hold', async () => {
  const own = await startDaemon({ port: 0, home: temp('home2'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  const a = repo('a2'), b = repo('b2');
  try {
    const laneA = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: a }) })).json()) as Lane;
    const laneB = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: b }) })).json()) as Lane;
    own.store.append(own.me, { type: 'run.allowed', laneId: laneB.id, versionId: own.store.state.runs![laneB.id]!.versionId });
    await until(() => own.lanes.newCheckout(laneB.id) === undefined, 'first build allowed');
    own.store.setMeta(`run-hold:${laneA.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, sessions: ['s_anna1'], since: Date.now() }));
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's_mine1', cwd: b, permission_mode: 'default' }) });
    await until(() => own.lanes.knowsSession('s_mine1', laneB.id), 'known in B');
    await fetch(`${at}/tools/build`, { method: 'POST', headers: agent, body: JSON.stringify({ cwd: b, session: 's_mine1' }) });
    assert.equal(own.store.meta(`run-hold:${laneB.id}`) ?? 'null', 'null');
  } finally { await own.close(); }
});

test('one yes settles a carried hold: the same chat building again does not hold it again, and the project the words came in shows its card at once', async () => {
  const own = await startDaemon({ port: 0, home: temp('home3'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  const a = repo('a3'), b = repo('b3');
  try {
    const add = async (cwd: string) => {
      const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd }) })).json()) as Lane;
      own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
      await until(() => own.lanes.newCheckout(lane.id) === undefined, 'first build allowed');
      return lane;
    };
    const laneA = await add(a), laneB = await add(b);
    const treeA = execFileSync('git', ['write-tree'], { cwd: a, encoding: 'utf8' }).trim();
    own.store.setMeta(`run-hold:${laneA.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, sessions: ['s_anna1'], tree: treeA, since: Date.now() }));
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's_anna1', cwd: b, permission_mode: 'default' }) });
    await until(() => own.lanes.knowsSession('s_anna1', laneB.id), 'known in B');
    // The chat changed A for Anna, then builds B.
    writeFileSync(join(a, 'A.swift'), 'let a = 2 // for Anna\n');
    writeFileSync(join(b, 'A.swift'), 'let b = 2\n');
    const build = () => fetch(`${at}/tools/build`, { method: 'POST', headers: agent, body: JSON.stringify({ cwd: b, session: 's_anna1' }) });
    await build();
    await until(() => own.store.state.runs?.[laneA.id]?.allowedAt === undefined && own.store.state.runs![laneA.id]!.by.id === 'p_anna', 'A shows its card at once');
    assert.equal(own.store.state.runs![laneB.id]!.allowedAt, undefined);
    const before = own.store.state.runs![laneB.id]!.versionId;
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'Stop', session_id: 's_anna1', cwd: b, permission_mode: 'default' }) });
    await until(() => own.store.state.runs![laneB.id]!.versionId !== before, 'the card is for the turn’s version');
    own.store.append(own.me, { type: 'run.allowed', laneId: laneB.id, versionId: own.store.state.runs![laneB.id]!.versionId });
    await until(() => own.store.meta(`run-hold:${laneB.id}`) === 'null', 'yes on B');
    await build();
    assert.equal(own.store.meta(`run-hold:${laneB.id}`), 'null', 'B as it was at the yes is not held again');
    assert.ok(own.store.state.runs![laneB.id]!.allowedAt, 'and no new card');
    // The same chat changes B again and only ends its turn: that change asks again, like any held one.
    const answered = own.store.state.runs![laneB.id]!.versionId;
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's_anna1', cwd: b, permission_mode: 'default' }) });
    writeFileSync(join(b, 'A.swift'), 'let b = 3 // again for Anna\n');
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'Stop', session_id: 's_anna1', cwd: b, permission_mode: 'default' }) });
    await until(() => own.store.state.runs![laneB.id]!.versionId !== answered, 'a new card for the new change');
    assert.equal(own.store.state.runs![laneB.id]!.by.id, 'p_anna');
    assert.equal(own.store.state.runs![laneB.id]!.allowedAt, undefined, 'not built without a yes');
  } finally { await own.close(); }
});

test('a no where the words came in does not lock a project the chat only builds in: only a change of its there is held', async () => {
  const own = await startDaemon({ port: 0, home: temp('home4'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  const a = repo('a4'), b = repo('b4');
  try {
    const add = async (cwd: string) => {
      const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd }) })).json()) as Lane;
      own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
      await until(() => own.lanes.newCheckout(lane.id) === undefined, 'first build allowed');
      return lane;
    };
    const laneA = await add(a), laneB = await add(b);
    const treeA = execFileSync('git', ['write-tree'], { cwd: a, encoding: 'utf8' }).trim();
    own.store.setMeta(`run-hold:${laneA.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, sessions: ['s_anna1'], tree: treeA, since: Date.now() }));
    // A changed for Anna; its card is said no to.
    writeFileSync(join(a, 'A.swift'), 'let a = 2 // for Anna\n');
    own.lanes.syncVersion(laneA);
    await until(() => own.store.state.runs?.[laneA.id]?.by.id === 'p_anna' && own.store.state.runs[laneA.id]!.allowedAt === undefined, 'A shows its card');
    own.store.append(own.me, { type: 'run.declined', laneId: laneA.id, versionId: own.store.state.runs![laneA.id]!.versionId });
    // The same chat works in B and builds it, exactly as it is.
    await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's_anna1', cwd: b, permission_mode: 'default' }) });
    await until(() => own.lanes.knowsSession('s_anna1', laneB.id), 'known in B');
    const build = async () => (await (await fetch(`${at}/tools/build`, { method: 'POST', headers: agent, body: JSON.stringify({ cwd: b, session: 's_anna1' }) })).json()) as { errors?: string };
    assert.doesNotMatch((await build()).errors ?? '', /asked for by Anna/);
    assert.equal(own.store.meta(`run-hold:${laneB.id}`) ?? 'null', 'null', 'B has nothing of Anna’s in it');
    // Once it changes B, that change is held.
    writeFileSync(join(b, 'A.swift'), 'let b = 2\n');
    assert.match((await build()).errors ?? '', /asked for by Anna/);
  } finally { await own.close(); }
});
