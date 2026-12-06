// A change made for someone below level 3 on this Mac waits for a yes before anything builds or serves it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { admit, type Actor, type Lane, type Version } from '@avec/protocol';
import { snapshot } from '../src/git.ts';
import { Lanes } from '../src/lanes.ts';
import { heldNames, Runs } from '../src/runs.ts';
import { Store } from '../src/store.ts';
import { Wakes } from '../src/wake.ts';

const dirs: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `avec-runs-${name}-`));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();
const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
const anna: Actor = { kind: 'person', id: 'p_anna', name: 'Anna' };
const bo: Actor = { kind: 'person', id: 'p_bo', name: 'Bo' };

function setup() {
  const repo = temp('repo');
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  sh(repo, 'git', 'config', 'user.email', 'test@localhost');
  sh(repo, 'git', 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  sh(repo, 'git', 'add', '-A');
  sh(repo, 'git', 'commit', '-q', '-m', 'First');
  const store = new Store(temp('home'));
  const lanes = new Lanes(store);
  lanes.here = { owners: new Set(['p_me']) };
  const lane = lanes.register(sh(repo, 'git', 'rev-parse', '--show-toplevel'), 'p_me');
  const calls = { stopped: 0, runs: [] as { lane: string; preview: boolean }[], previewRunning: true };
  const runs = new Runs(store, lanes, {
    stopPreview: () => { const was = calls.previewRunning; calls.previewRunning = false; if (was) calls.stopped++; return was; },
    run: (l, preview) => void calls.runs.push({ lane: l.id, preview }),
  });
  // Anna may prompt (2); Bo may start processes (3).
  store.append(me, { type: 'grant.changed', host: 'here', person: 'p_anna', level: 2 });
  store.append(me, { type: 'grant.changed', host: 'here', person: 'p_bo', level: 3 });
  lanes.here = { host: 'here', owners: new Set(['p_me']) };
  // The owner said yes to the checkout's first build on the canvas, as anyone using it has.
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  calls.runs.length = 0;
  return { store, lanes, lane, runs, calls };
}

function comment(store: Store, lane: Lane, who: Actor, id: string) {
  store.append(who, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: lane.id }, status: 'open', createdAt: 1 }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: who, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 1 } });
  return `c_${id}`;
}

function version(store: Store, lane: Lane, id: string, sessionId: string): Version {
  const v: Version = { id, laneId: lane.id, n: (store.state.laneVersions[lane.id]?.length ?? 0) + 1, kind: 'turn', tree: snapshot(lane.repoRoot), files: [], summary: 'x', createdAt: Date.now() + 1, sessionId };
  store.append({ kind: 'system' }, { type: 'version.created', version: v });
  return v;
}

test('words of someone below level 3 reach the agent: the preview stops and the next version waits', () => {
  const { store, lane, runs, calls } = setup();
  const id = comment(store, lane, anna, 'anna0001');
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' }, { type: 'comment.delivered', commentId: id, sessionId: 's1' });
  assert.equal(calls.stopped, 1, 'the web dev server stops before anything is edited');
  assert.equal(runs.held(lane.id)?.by.name, 'Anna');
  const v = version(store, lane, 'v_000001', 's1');
  assert.equal(runs.afterVersion(lane, v), true, 'nothing is built');
  assert.deepEqual(store.state.runs?.[lane.id], { laneId: lane.id, versionId: 'v_000001', by: { id: 'p_anna', name: 'Anna' }, at: store.state.runs?.[lane.id]?.at });
  assert.deepEqual(calls.runs, []);

  // Anna cannot say yes herself; Bo (level 3) can.
  store.append(anna, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000001' });
  assert.deepEqual(calls.runs, []);
  store.append(bo, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000001' });
  assert.deepEqual(calls.runs, [{ lane: lane.id, preview: true }], 'built, with its preview started again');
  assert.equal(runs.held(lane.id), undefined);
});

test('the owner’s and level 3 people’s words build as usual; a held change waits for the owner’s answer', () => {
  const { store, lane, runs, calls } = setup();
  const id = comment(store, lane, bo, 'bo000001');
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' }, { type: 'comment.delivered', commentId: id, sessionId: 's1' });
  assert.equal(runs.afterVersion(lane, version(store, lane, 'v_000001', 's1')), false);
  assert.equal(calls.stopped, 0);
  // A held lane: nothing on the command line ends the hold; only the owner's answer on the card does.
  runs.hold(lane.id, { id: 'p_anna', name: 'Anna' });
  runs.afterVersion(lane, version(store, lane, 'v_000002', 's2'));
  assert.equal(runs.held(lane.id)?.by.name, 'Anna');
  assert.equal('ownerRan' in runs, false, 'there is no other way to say yes');
});

test('a version made from words handed over after it is still held', () => {
  const { store, lane, runs } = setup();
  const id = comment(store, lane, anna, 'anna0002');
  const v = version(store, lane, 'v_000001', 's9');
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's9' }, { type: 'comment.delivered', commentId: id, sessionId: 's9' });
  assert.equal(runs.afterVersion(lane, v), true);
});

test('a woken turn for someone below level 3 holds the lane before it runs', async () => {
  const { store, lanes, lane, runs, calls } = setup();
  let heldWhenRunning = false;
  new Wakes(store, lanes, { run: async () => void (heldWhenRunning = !!runs.held(lane.id)), hold: (laneId, by) => runs.hold(laneId, by), idleMs: 60_000 });
  comment(store, lane, anna, 'anna0003');
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(heldWhenRunning, true);
  assert.equal(calls.stopped, 1);
});

test('a take asked for by someone below level 3 waits for a yes before it is built', async () => {
  const { store, lanes, lane, runs } = setup();
  store.append(anna, { type: 'iteration.asked', iteration: { id: 'it_000001', laneId: lane.id, anchor: { screenId: 'Home' }, prompt: 'bolder', count: 2 } });
  store.append({ kind: 'system' }, { type: 'iteration.planned', iterationId: 'it_000001', fromVersionId: 'v_0', takes: [{ id: 'tk_000001', letter: 'A', direction: 'a' }, { id: 'tk_000002', letter: 'B', direction: 'b' }] });
  store.append({ kind: 'system' }, { type: 'take.updated', iterationId: 'it_000001', takeId: 'tk_000001', status: 'capturing', versionId: 'v_take01' });
  let built = 0;
  const take = store.state.iterations.it_000001!.takes[0]!;
  assert.equal(runs.holdTake(lane, take, async () => void built++), true);
  assert.equal(store.state.runs?.tk_000001?.versionId, 'v_take01');
  // A take is not said no to, where nobody would be told: it is left unpicked.
  store.append(me, { type: 'run.declined', laneId: 'tk_000001', versionId: 'v_take01' });
  assert.equal(store.state.runs?.tk_000001?.declinedAt, undefined);
  assert.match(String(admit({ type: 'run.declined', laneId: 'tk_000001', versionId: 'v_take01' }, store.state, me as Actor & { kind: 'person' }, () => false, 1, lanes.here)), /leave it unpicked/);
  store.append(me, { type: 'run.allowed', laneId: 'tk_000001', versionId: 'v_take01' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(built, 1);
});

test('a turn handed someone’s words that changes nothing leaves nothing held, and the owner’s next change is not blamed on them', () => {
  const { store, lane, runs, calls } = setup();
  const id = comment(store, lane, anna, 'anna0009');
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' };
  store.append(agent, { type: 'turn.started', turnId: 'turn_anna0009', laneId: lane.id, sessionId: 's1' });
  store.append(agent, { type: 'comment.delivered', commentId: id, sessionId: 's1' });
  assert.equal(runs.held(lane.id)?.by.name, 'Anna');
  store.append(agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: 'Answered the question.' });
  assert.equal(runs.held(lane.id), undefined, 'nothing to say yes to');
  assert.deepEqual(calls.runs, [{ lane: lane.id, preview: true }], 'the preview it stopped starts again');
  assert.equal(runs.afterVersion(lane, version(store, lane, 'v_000009', 's2')), false, 'the owner’s next change builds as usual');
});

test('a hold lets go only while the checkout is as it was, and only on this Mac’s own Stop', async () => {
  const { writeFileSync: write } = await import('node:fs');
  const { join: at } = await import('node:path');
  const { store, lane, runs } = setup();
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' };
  store.append(agent, { type: 'comment.delivered', commentId: comment(store, lane, anna, 'anna0010'), sessionId: 's1' });
  // (a) An edit sits in the working copy and the turn ends without a version (the sweeper, say): still held.
  write(at(lane.repoRoot, 'A.swift'), 'let a = 2\n');
  store.append({ kind: 'system' }, { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: '' });
  assert.ok(runs.held(lane.id), 'the sweeper’s end lets nothing go');
  store.append(agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: 'Done.' });
  assert.ok(runs.held(lane.id), 'the checkout changed: still held');
  // (b) An end copied down from the room, with the checkout as it was: still held.
  write(at(lane.repoRoot, 'A.swift'), 'let a = 1\n');
  store.copyDown({ seq: 1, at: Date.now(), actor: agent, op: { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: '' } });
  assert.ok(runs.held(lane.id), 'another Mac’s word lets nothing go');
  store.append(agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: 'Done.' });
  assert.equal(runs.held(lane.id), undefined, 'this Mac’s own agent, nothing changed: let go');
});

test('a hold on a lane holds every lane whose folder is inside it', () => {
  const { store, lane, runs } = setup();
  store.append(me, { type: 'lane.registered', lane: { ...lane, id: 'lane_inner0001', repoRoot: `${lane.repoRoot}/.claude/worktrees/x`, title: 'x' } });
  assert.equal(runs.held('lane_inner0001'), undefined);
  runs.hold(lane.id, { id: 'p_anna', name: 'Anna' });
  assert.equal(runs.held('lane_inner0001')?.by.name, 'Anna', 'its worktree is held too');
});

test('a turn that reported an edit keeps the hold even when git sees no change (an ignored file)', () => {
  const { store, lane, runs } = setup();
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's5' };
  store.append(agent, { type: 'turn.started', turnId: 'turn_ignored001', laneId: lane.id, sessionId: 's5' });
  store.append(agent, { type: 'comment.delivered', commentId: comment(store, lane, anna, 'anna0011'), sessionId: 's5' });
  store.append(agent, { type: 'file.changed', laneId: lane.id, sessionId: 's5', path: 'node_modules/x/index.js', tool: 'Edit' });
  store.append(agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's5', summary: 'Done.' });
  assert.ok(runs.held(lane.id), 'still held');
});

test('a hold stays when the held change was stashed or the checkout moved to another branch', async () => {
  const { writeFileSync: write } = await import('node:fs');
  const { join: at } = await import('node:path');
  const { store, lane, runs } = setup();
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's6' };
  store.append(agent, { type: 'comment.delivered', commentId: comment(store, lane, anna, 'anna0012'), sessionId: 's6' });
  write(at(lane.repoRoot, 'A.swift'), 'let a = 9\n');
  sh(lane.repoRoot, 'git', 'stash', '-q');
  store.append(agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's6', summary: 'Done.' });
  assert.ok(runs.held(lane.id), 'stashed: the change is out of sight, not gone');
});

test('a new worktree whose build differs from its project’s is a card on the canvas, answered like any run request', async () => {
  const { store, lanes, lane, runs, calls } = setup();
  const tree = `${temp('worktrees')}/card-tree`;
  sh(lane.repoRoot, 'git', 'worktree', 'add', '-q', '-b', 'card', tree);
  // A build input of its own (a package file the project does not have): what it would run is new here.
  (await import('node:fs')).writeFileSync(`${tree}/package.json`, '{"scripts":{"build":"make"}}\n');
  const wt = lanes.laneAt(tree, true)!;
  assert.ok(lanes.newCheckout(wt.id));
  runs.askCheckout(wt);
  const waiting = store.state.runs?.[wt.id];
  assert.equal(waiting?.by.id, 'new-checkout', 'the canvas asks');
  store.append(anna, { type: 'run.allowed', laneId: wt.id, versionId: waiting!.versionId });
  assert.ok(lanes.newCheckout(wt.id), 'not from someone below level 3');
  store.append(bo, { type: 'run.allowed', laneId: wt.id, versionId: waiting!.versionId });
  assert.ok(lanes.newCheckout(wt.id), 'not even from someone at level 3: a checkout’s build commands are its owner’s to allow');
  store.append(me, { type: 'run.allowed', laneId: wt.id, versionId: waiting!.versionId });
  assert.equal(lanes.newCheckout(wt.id), undefined, 'the owner’s yes');
  assert.deepEqual(calls.runs.at(-1), { lane: wt.id, preview: false }, 'and it builds');
});

test('two people’s words in one held change: the card names both, and so does what the agent is told', () => {
  const { store, lane, runs } = setup();
  store.append(me, { type: 'grant.changed', host: 'here', person: 'p_cy', level: 2 });
  const cy: Actor = { kind: 'person', id: 'p_cy', name: 'Cy' };
  for (const [who, id] of [[anna, 'anna0009'], [cy, 'cy000009']] as const) {
    store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' }, { type: 'comment.delivered', commentId: comment(store, lane, who, id), sessionId: 's1' });
  }
  assert.equal(runs.afterVersion(lane, version(store, lane, 'v_000009', 's1')), true);
  const card = store.state.runs![lane.id]!;
  assert.deepEqual([card.by.name, ...(card.others ?? []).map((o) => o.name)], ['Anna', 'Cy']);
  assert.equal(heldNames(runs.held(lane.id)!), 'Anna and Cy');
});

test('a worktree’s card releases that worktree only: the hold around it stays, with its own preview flag', () => {
  const { store, lane, runs, calls } = setup();
  const inner = `${lane.repoRoot}/.claude/worktrees/x`;
  sh(lane.repoRoot, 'git', 'worktree', 'add', '-q', '-b', 'x', inner);
  store.append(me, { type: 'lane.registered', lane: { ...lane, id: 'lane_inner0002', repoRoot: inner, title: 'x' } });
  const innerLane = store.state.lanes['lane_inner0002']!;
  store.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_inner01', laneId: innerLane.id, n: 1, kind: 'turn', tree: snapshot(inner), files: [], summary: 'x', createdAt: Date.now() } });
  runs.hold(lane.id, { id: 'p_anna', name: 'Anna' });
  assert.equal(calls.stopped, 1, 'the outer preview was stopped');
  runs.askHeld(innerLane);
  const card = store.state.runs![innerLane.id]!;
  assert.equal(card.by.name, 'Anna');
  store.append(me, { type: 'run.allowed', laneId: innerLane.id, versionId: card.versionId });
  assert.deepEqual(calls.runs, [{ lane: innerLane.id, preview: false }], 'the worktree builds, with no preview of the outer one');
  assert.ok(runs.held(lane.id), 'the checkout around it is still held');
  assert.equal(runs.held(innerLane.id), undefined, 'the worktree, as it was said yes to, is not');
  writeFileSync(join(inner, 'A.swift'), 'let a = 9\n');
  assert.equal(runs.held(innerLane.id)?.by.name, 'Anna', 'changed again, the hold around it covers it again');
});

test('the owner can say no: the change stays unbuilt, the person who asked is told in one line, and the same change is not asked again', () => {
  const { store, lane, runs, calls } = setup();
  const id = comment(store, lane, anna, 'anna0010');
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' }, { type: 'comment.delivered', commentId: id, sessionId: 's1' });
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 10 // pink\n');
  runs.afterVersion(lane, version(store, lane, 'v_000010', 's1'));
  // Anna cannot say no to her own change's card for the owner either.
  store.append(anna, { type: 'run.declined', laneId: lane.id, versionId: 'v_000010' });
  assert.equal(store.state.runs![lane.id]!.declinedAt, undefined);
  store.append(me, { type: 'run.declined', laneId: lane.id, versionId: 'v_000010' });
  assert.ok(store.state.runs![lane.id]!.declinedAt, 'the card is answered no');
  assert.deepEqual(calls.runs, [], 'nothing built');
  assert.equal(runs.held(lane.id)?.by.name, 'Anna', 'it stays held');
  const replies = Object.values(store.state.comments).filter((c) => c.threadId === 'th_anna0010' && c.reply);
  assert.equal(replies.length, 1);
  assert.equal(replies[0]!.text, 'Me said no to building this change, so it stays unbuilt.');
  assert.deepEqual(replies[0]!.reply?.commentIds, [], 'it answers none of her requests');
  const before = store.state.seq;
  runs.askHeld(lane);
  assert.equal(store.state.runs![lane.id]!.declinedAt !== undefined && store.state.seq === before, true, 'the same change is not asked about again');
  // The answer can change, by the owner alone: Bo, who may start processes here, cannot turn the no into a yes.
  store.append(bo, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000010' });
  assert.equal(store.state.runs![lane.id]!.allowedAt, undefined);
  assert.deepEqual(calls.runs, []);
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000010' });
  assert.ok(store.state.runs![lane.id]!.allowedAt, 'the owner built it after all');
  assert.deepEqual((calls.runs as { lane: string }[]).map((r) => r.lane), [lane.id]);
  assert.equal(runs.held(lane.id), undefined);
  const told = Object.values(store.state.comments).filter((c) => c.threadId === 'th_anna0010' && c.reply).map((c) => c.text);
  assert.equal(told.at(-1), 'Me said yes after all, so this change is being built.');
});

test('a change said no to and then undone lets go: a first build that waited behind it gets its own card', () => {
  const { store, lanes, lane, runs } = setup();
  const id = comment(store, lane, anna, 'anna0011');
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' }, { type: 'comment.delivered', commentId: id, sessionId: 's1' });
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 11 // pink\n');
  // The project's first build has not been said yes to here: one card says both.
  (lanes as unknown as { newCheckout: (id: string) => unknown }).newCheckout = (l: string) => (l === lane.id && !allowed ? {} : undefined);
  let allowed = false;
  (lanes as unknown as { checkoutAllowed: (id: string) => void }).checkoutAllowed = () => { allowed = true; };
  runs.afterVersion(lane, version(store, lane, 'v_000011', 's1'));
  assert.equal(store.state.runs![lane.id]!.firstBuild, true);
  store.append(me, { type: 'run.declined', laneId: lane.id, versionId: 'v_000011' });
  assert.equal(allowed, false, 'a no answers nothing about the first build');
  // The owner undoes Anna's change: nothing of hers is left, so the first build asks on its own.
  sh(lane.repoRoot, 'git', 'checkout', '--', 'A.swift');
  runs.askHeld(lane);
  assert.equal(runs.held(lane.id), undefined);
  const card = store.state.runs![lane.id]!;
  assert.equal(card.by.id, 'new-checkout', 'a card for the first build alone');
  assert.equal(card.declinedAt, undefined);
});
