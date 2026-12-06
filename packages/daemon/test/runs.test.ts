// The hold's own rules, one at a time; the chains the reviews found are in hold-chains.test.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { admit, type Actor, type Lane, type Version } from '@avec/protocol';
import { snapshot } from '../src/git.ts';
import { Lanes } from '../src/lanes.ts';
import { Runs } from '../src/runs.ts';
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

/** A version of the working copy made by a session's turn, as lanes.ts makes one at its end. */
function version(store: Store, lane: Lane, id: string, sessionId?: string): Version {
  const v: Version = { id, laneId: lane.id, n: (store.state.laneVersions[lane.id]?.length ?? 0) + 1, kind: 'turn', tree: snapshot(lane.repoRoot), files: [], summary: 'x', createdAt: Date.now() + 1, ...(sessionId ? { sessionId } : {}) };
  store.append({ kind: 'system' }, { type: 'version.created', version: v });
  return v;
}
const deliver = (store: Store, lane: Lane, who: Actor, id: string, sessionId: string) => store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId }, { type: 'comment.delivered', commentId: comment(store, lane, who, id), sessionId });

test('words of someone below level 3: the preview stops, the version waits, and the person cannot say yes themselves', () => {
  const { store, lane, runs, calls } = setup();
  deliver(store, lane, anna, 'anna0001', 's1');
  assert.equal(calls.stopped, 1, 'the web dev server stops before anything is edited');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 2\n');
  version(store, lane, 'v_000001', 's1');
  assert.equal(store.state.runs?.[lane.id]?.by.name, 'Anna');
  assert.equal(runs.mayRun(lane)?.kind, 'held');
  store.append(anna, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000001' });
  assert.deepEqual(calls.runs, [], 'Anna cannot say yes herself');
  // (Someone at level 3 answers through the room, signed: permissions.test.ts and devices.test.ts.)
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000001' });
  assert.deepEqual(calls.runs, [{ lane: lane.id, preview: true }], 'built, with its preview started again');
  assert.equal(runs.mayRun(lane), undefined);
});

test('the owner’s and level 3 people’s words build as usual', () => {
  const { store, lane, runs } = setup();
  deliver(store, lane, bo, 'bo000001', 's1');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 3\n');
  version(store, lane, 'v_000001', 's1');
  assert.equal(runs.mayRun(lane), undefined);
  assert.equal('ownerRan' in runs, false, 'there is no other way to say yes');
});

test('a woken turn for someone below level 3 is held before it runs', async () => {
  const { store, lanes, lane, runs, calls } = setup();
  let heldWhenRunning = false;
  new Wakes(store, lanes, { run: async () => { writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 4\n'); heldWhenRunning = runs.mayRun(lane) !== undefined; }, hold: (laneId, by, sessionId) => runs.hold(laneId, by, sessionId), idleMs: 60_000 });
  comment(store, lane, anna, 'anna0003');
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(heldWhenRunning, true);
  assert.equal(calls.stopped, 1);
});

test('a turn handed someone’s words that changes nothing makes no version: nothing to answer, nothing held', () => {
  const { store, lane, runs } = setup();
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' };
  store.append(agent, { type: 'turn.started', turnId: 'turn_anna0009', laneId: lane.id, sessionId: 's1' });
  store.append(agent, { type: 'comment.delivered', commentId: comment(store, lane, anna, 'anna0009'), sessionId: 's1' });
  assert.equal(runs.mayRun(lane)?.kind, 'working', 'while the turn runs, nothing builds');
  store.append(agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: 'Answered the question.' });
  assert.equal(runs.mayRun(lane), undefined, 'nothing to say yes to');
  assert.equal(store.state.runs?.[lane.id]?.by.id, 'new-checkout', 'and no card for Anna');
});

test('after a no, only the Mac’s owner builds it after all', () => {
  const { store, lane, runs, calls } = setup();
  deliver(store, lane, anna, 'anna0010', 's1');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 10\n');
  version(store, lane, 'v_000010', 's1');
  store.append(me, { type: 'run.declined', laneId: lane.id, versionId: 'v_000010' });
  const replies = Object.values(store.state.comments).filter((c) => c.threadId === 'th_anna0010' && c.reply);
  assert.deepEqual(replies.map((c) => c.text), ['Me said no to building this change, so it stays unbuilt.']);
  store.append(bo, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000010' });
  assert.deepEqual(calls.runs, [], 'Bo, at level 3, cannot change the owner’s no');
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000010' });
  assert.deepEqual((calls.runs as { lane: string }[]).map((r) => r.lane), [lane.id]);
  assert.equal(Object.values(store.state.comments).filter((c) => c.threadId === 'th_anna0010' && c.reply).at(-1)?.text, 'Me said yes after all, so this change is being built.');
});

test('a hold kept by the Avec before this one is read back: its newest version waits for a yes', () => {
  const { store, lanes, lane } = setup();
  store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: false, sessions: ['s_old'], since: 1 }));
  const runs = new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  assert.deepEqual(runs.mayRun(lane), { kind: 'held', people: [{ id: 'p_anna', name: 'Anna' }], answer: 'waiting' });
  assert.equal(store.meta(`run-hold:${lane.id}`), 'null');
});

test('a new worktree whose build differs from its project’s is a card on the canvas, answered by its owner alone', async () => {
  const { store, lanes, lane, runs, calls } = setup();
  const tree = `${temp('worktrees')}/card-tree`;
  sh(lane.repoRoot, 'git', 'worktree', 'add', '-q', '-b', 'card', tree);
  writeFileSync(`${tree}/package.json`, '{"scripts":{"build":"make"}}\n');
  const wt = lanes.laneAt(tree, true)!;
  assert.ok(lanes.newCheckout(wt.id));
  runs.askCheckout(wt);
  const waiting = store.state.runs?.[wt.id];
  assert.equal(waiting?.by.id, 'new-checkout', 'the canvas asks');
  store.append(anna, { type: 'run.allowed', laneId: wt.id, versionId: waiting!.versionId });
  assert.ok(lanes.newCheckout(wt.id), 'not from someone below level 3');
  store.append(bo, { type: 'run.allowed', laneId: wt.id, versionId: waiting!.versionId });
  assert.ok(lanes.newCheckout(wt.id), 'not even from someone at level 3');
  store.append(me, { type: 'run.allowed', laneId: wt.id, versionId: store.state.runs![wt.id]!.versionId });
  assert.equal(lanes.newCheckout(wt.id), undefined, 'the owner’s yes');
  assert.deepEqual(calls.runs.at(-1), { lane: wt.id, preview: false }, 'and it builds');
});
