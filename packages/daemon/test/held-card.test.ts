// A change someone below level 3 asked for always gets a card the owner can answer, preview or not, simulator or
// not, and the owner's yes on it always releases the hold it names, across a restart too.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Lane } from '@avec/protocol';
import { startDaemon, type Daemon } from '../src/server.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-heldcard-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok(), what); };

/**
 * A lane whose first build is allowed, held for Anna as a delivered comment holds it (no card yet), and then a change
 * made in it by a chat. No preview runs and no simulator is known.
 */
async function heldChange(own: Daemon, repo: string): Promise<Lane> {
  const at = `http://127.0.0.1:${own.port}`;
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: repo }) })).json()) as Lane;
  own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
  await until(() => own.lanes.newCheckout(lane.id) === undefined, 'first build allowed');
  own.store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, sessions: ['s_anna1'], since: Date.now() }));
  const versions = own.store.state.laneVersions[lane.id]?.length ?? 0;
  const hook = (event: string) => fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: event, session_id: 's_anna1', cwd: repo, permission_mode: 'default' }) });
  await hook('UserPromptSubmit');
  writeFileSync(join(repo, 'A.swift'), 'let a = 2 // blue\n');
  await hook('Stop');
  await until(() => (own.store.state.laneVersions[lane.id]?.length ?? 0) > versions, 'the change became a version');
  return lane;
}

test('no preview, no simulator: the held change still gets its card, and the owner’s yes releases it', async () => {
  const repo = temp('repo'), home = temp('home');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const lane = await heldChange(own, repo);
    await until(() => own.store.state.runs?.[lane.id]?.by.id === 'p_anna' && own.store.state.runs[lane.id]!.allowedAt === undefined, 'the card for Anna’s change is on the canvas');
    assert.ok(own.store.meta(`run-hold:${lane.id}`)?.includes('Anna'));
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
    await until(() => own.store.meta(`run-hold:${lane.id}`) === 'null', 'the owner’s yes releases the hold');
    assert.ok(own.store.state.runs![lane.id]!.allowedAt);
  } finally { await own.close(); }
});

test('the same across a restart: the card is still there and the owner’s yes still releases the hold', async () => {
  const repo = temp('repo2'), home = temp('home2');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const first = await startDaemon({ port: 0, home, tidyStills: false });
  const lane = await heldChange(first, repo);
  await until(() => first.store.state.runs?.[lane.id]?.by.id === 'p_anna', 'card');
  await first.close();
  const second = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const waiting = second.store.state.runs![lane.id]!;
    assert.equal(waiting.by.id, 'p_anna');
    assert.equal(waiting.allowedAt, undefined);
    // Asking to capture now says it waits, and adds no second card.
    const before = Object.keys(second.store.state.runs!).length;
    const capture = await fetch(`http://127.0.0.1:${second.port}/capture`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': second.ownerKey }, body: JSON.stringify({ cwd: repo }) });
    assert.match(((await capture.json()) as { error: string }).error, /asked for by Anna/);
    assert.equal(Object.keys(second.store.state.runs!).length, before);
    second.store.append(second.me, { type: 'run.allowed', laneId: lane.id, versionId: waiting.versionId });
    await until(() => second.store.meta(`run-hold:${lane.id}`) === 'null', 'released after the restart');
  } finally { await second.close(); }
});

test('a hold met by a capture with no card open writes the card, so the owner is never locked out', async () => {
  const repo = temp('repo3'), home = temp('home3');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  try {
    const lane = (await (await fetch(`http://127.0.0.1:${own.port}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: repo }) })).json()) as Lane;
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
    await until(() => own.lanes.newCheckout(lane.id) === undefined, 'first build allowed');
    own.store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, since: Date.now() }));
    assert.ok(own.store.state.runs![lane.id]!.allowedAt, 'no card open yet');
    await fetch(`http://127.0.0.1:${own.port}/capture`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: repo }) });
    const card = own.store.state.runs![lane.id]!;
    assert.equal(card.by.id, 'p_anna');
    assert.equal(card.allowedAt, undefined);
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: card.versionId });
    await until(() => own.store.meta(`run-hold:${lane.id}`) === 'null', 'the yes releases it');
  } finally { await own.close(); }
});

test('a first-build card never hides a hold: the card says both, and a yes to a card that did not name the hold leaves it held', async () => {
  const repo = temp('repo4'), home = temp('home4');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  try {
    const lane = (await (await fetch(`http://127.0.0.1:${own.port}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: repo }) })).json()) as Lane;
    const firstOnly = own.store.state.runs![lane.id]!;
    assert.equal(firstOnly.by.id, 'new-checkout', 'the first-build card, before anyone else’s words');
    // Anna's words arrive before the owner answers. A yes to that card does not let go of her hold.
    own.store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, since: Date.now() }));
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: firstOnly.versionId });
    await until(() => own.store.state.runs![lane.id]!.by.id === 'p_anna', 'a new card names Anna');
    assert.ok(own.store.meta(`run-hold:${lane.id}`)?.includes('Anna'), 'still held');
    assert.equal(own.lanes.newCheckout(lane.id), undefined, 'the first build it showed is allowed');
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
    await until(() => own.store.meta(`run-hold:${lane.id}`) === 'null', 'her card’s yes releases her hold');
  } finally { await own.close(); }
});

test('a new project already holding a change shows one card that says both', async () => {
  const repo = temp('repo5'), home = temp('home5');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  try {
    const lane = (await (await fetch(`http://127.0.0.1:${own.port}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: repo }) })).json()) as Lane;
    own.store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, since: Date.now() }));
    await fetch(`http://127.0.0.1:${own.port}/capture`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: repo }) });
    const card = own.store.state.runs![lane.id]!;
    assert.equal(card.by.id, 'p_anna');
    assert.equal(card.firstBuild, true);
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: card.versionId });
    await until(() => own.store.meta(`run-hold:${lane.id}`) === 'null' && own.lanes.newCheckout(lane.id) === undefined, 'one yes covers both, as the card said');
  } finally { await own.close(); }
});

test('the yes is to the card’s version: a later edit gets its own card, and a change the same chat makes after the yes asks again', async () => {
  const repo = temp('repo6'), home = temp('home6');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  try {
    const lane = await heldChange(own, repo);
    await until(() => own.store.state.runs?.[lane.id]?.by.id === 'p_anna', 'card');
    const first = own.store.state.runs![lane.id]!;
    writeFileSync(join(repo, 'A.swift'), 'let a = 3 // more\n');
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: first.versionId });
    await until(() => own.store.state.runs![lane.id]!.versionId !== first.versionId, 'the later edit has a card of its own');
    const second = own.store.state.runs![lane.id]!;
    assert.equal(second.allowedAt, undefined);
    assert.ok(own.store.meta(`run-hold:${lane.id}`)?.includes('Anna'), 'nothing built: still held');
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: second.versionId });
    await until(() => own.store.meta(`run-hold:${lane.id}`) === 'null', 'its yes releases it');
    // The same chat changes it again: Anna's words are still in it, so this asks again.
    const hook = (event: string) => fetch(`http://127.0.0.1:${own.port}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: event, session_id: 's_anna1', cwd: repo, permission_mode: 'default' }) });
    await hook('UserPromptSubmit');
    writeFileSync(join(repo, 'A.swift'), 'let a = 4\n');
    await hook('Stop');
    await until(() => own.store.state.runs![lane.id]!.allowedAt === undefined && own.store.state.runs![lane.id]!.versionId !== second.versionId, 'a new card');
    assert.ok(own.store.meta(`run-hold:${lane.id}`)?.includes('Anna'));
  } finally { await own.close(); }
});
