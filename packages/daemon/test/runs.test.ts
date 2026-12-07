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

test('words of someone below level 3: the preview stops, the version waits, and the person cannot say yes themselves', async () => {
  const { store, lane, runs, calls } = setup();
  deliver(store, lane, anna, 'anna0001', 's1');
  assert.equal(calls.stopped, 1, 'the web dev server stops before anything is edited');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 2\n');
  version(store, lane, 'v_000001', 's1');
  assert.equal(store.state.runs?.[lane.id]?.by.name, 'Anna');
  assert.equal(runs.mayRun(lane)?.kind, 'held');
  store.append(anna, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000001' });
  await runs.answered();
  assert.deepEqual(calls.runs, [], 'Anna cannot say yes herself');
  store.append(bo, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000001' });
  await runs.answered();
  assert.deepEqual(calls.runs, [], 'nor Bo, who may start processes here: only the Mac’s owner answers');
  // (Someone at level 3 answers through the room, signed: permissions.test.ts and devices.test.ts.)
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000001' });
  await runs.answered();
  assert.deepEqual(calls.runs, [{ lane: lane.id, preview: true }], 'built, with its preview started again');
  assert.equal(runs.mayRun(lane), undefined);
});

test('the owner’s and level 3 people’s words build as usual', async () => {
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

test('a turn handed someone’s words whose tool calls Avec never saw counts as having written: held, one card, and a yes serves it again', async () => {
  const { store, lane, runs, calls } = setup();
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' };
  store.append(agent, { type: 'turn.started', turnId: 'turn_anna0009', laneId: lane.id, sessionId: 's1' });
  store.append(agent, { type: 'comment.delivered', commentId: comment(store, lane, anna, 'anna0009'), sessionId: 's1' });
  assert.equal(runs.mayRun(lane)?.kind, 'working', 'while the turn runs, nothing builds');
  store.append(agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: 'Answered the question.' });
  assert.equal(runs.mayRun(lane)?.kind, 'held', 'no hook of it reached Avec, so it may have changed files git does not show');
  assert.equal(runs.mayRun(lane, true)?.kind, 'held', 'nothing serves it live either');
  assert.equal(store.state.runs?.[lane.id]?.by.name, 'Anna', 'one card');
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  await runs.answered();
  assert.equal(runs.mayRun(lane, true), undefined);
  assert.deepEqual(calls.runs.at(-1), { lane: lane.id, preview: true }, 'the preview it stopped starts again');
});

test('after a no, only the Mac’s owner builds it after all', async () => {
  const { store, lane, runs, calls } = setup();
  deliver(store, lane, anna, 'anna0010', 's1');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 10\n');
  version(store, lane, 'v_000010', 's1');
  store.append(me, { type: 'run.declined', laneId: lane.id, versionId: 'v_000010' });
  await runs.answered();
  const replies = Object.values(store.state.comments).filter((c) => c.threadId === 'th_anna0010' && c.reply);
  assert.deepEqual(replies.map((c) => c.text), ['Me said no to building this change, so it stays unbuilt.']);
  store.append(bo, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000010' });
  await runs.answered();
  assert.deepEqual(calls.runs, [], 'Bo, at level 3, cannot change the owner’s no');
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000010' });
  await runs.answered();
  assert.deepEqual((calls.runs as { lane: string }[]).map((r) => r.lane), [lane.id]);
  assert.equal(Object.values(store.state.comments).filter((c) => c.threadId === 'th_anna0010' && c.reply).at(-1)?.text, 'Me said yes after all, so this change is being built.');
});

test('a hold kept by the Avec from 6c32fcb is read back, preview and all, and its key stays readable until a yes', async () => {
  const { store, lanes, lane, calls } = setup();
  const kept = JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, preview: true, sessions: ['s_old'], since: 1 });
  store.setMeta(`run-hold:${lane.id}`, kept);
  const runs = new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  assert.deepEqual(runs.mayRun(lane), { kind: 'held', people: [{ id: 'p_anna', name: 'Anna' }], answer: 'waiting' });
  const back = JSON.parse(store.meta(`run-hold:${lane.id}`)!);
  assert.deepEqual({ by: back.by, preview: back.preview, since: back.since }, { by: { id: 'p_anna', name: 'Anna' }, preview: true, since: 1 }, 'going back to the older Avec still finds it');
  assert.ok(back.mark?.wrote, 'what the chat did under the older Avec is not known: held as if it wrote, never weaker');
  new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  assert.deepEqual(runs.mayRun(lane)?.people, [{ id: 'p_anna', name: 'Anna' }], 'read once: a restart changes nothing');
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  await runs.answered();
  assert.deepEqual(calls.runs.at(-1), { lane: lane.id, preview: true }, 'the preview it stopped starts again');
  assert.equal(store.meta(`run-hold:${lane.id}`), 'null', 'answered: the old key too');
});

test('a hold kept by the Avec from c637ada is read back, its no and all, and its own key is gone', async () => {
  const { store, lanes, lane } = setup();
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 40\n');
  version(store, lane, 'v_000040', 's_old');
  store.setMeta('held-source:s_old', JSON.stringify({ people: [{ id: 'p_anna', name: 'Anna' }], since: 1 }));
  store.setMeta(`hold:${lane.id}`, JSON.stringify({ sources: { s_old: { people: [{ id: 'p_anna', name: 'Anna' }], since: 1 } }, held: { people: [{ id: 'p_anna', name: 'Anna' }], answer: 'no', by: 'p_me' }, upTo: 'v_000040' }));
  const runs = new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  assert.deepEqual(runs.mayRun(lane), { kind: 'held', people: [{ id: 'p_anna', name: 'Anna' }], answer: 'no' });
  assert.equal(store.meta(`hold:${lane.id}`), undefined);
  assert.equal(JSON.parse(store.meta(`run-hold:${lane.id}`)!).by.name, 'Anna', 'the 6c32fcb key is written for it');
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  await runs.answered();
  // Built after all: the build starts (asking the gate as it does), which spends the yes.
  assert.equal(runs.mayRun(lane, false, true), undefined, 'built after all');
  runs.see('s_old', lane);
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 41\n');
  version(store, lane, 'v_000041', 's_old');
  assert.equal(runs.mayRun(lane), undefined, 'the same chat seen again after the yes asks nothing further');
});

test('a yes given under the Avec from 6c32fcb, after this one wrote its hold, is a yes here too', async () => {
  const { store, lanes, lane, runs } = setup();
  deliver(store, lane, anna, 'anna0042', 's1');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 42\n');
  version(store, lane, 'v_000042', 's1');
  assert.equal(runs.mayRun(lane)?.kind, 'held');
  store.setMeta(`run-hold:${lane.id}`, 'null'); // The older Avec, run in between: its owner said yes.
  const after = new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  assert.equal(after.mayRun(lane), undefined);
  after.close();
});

test('a take picked by someone at level 3 among takes someone below asked for comes in held in the asker’s name', async () => {
  const { store, lane, runs } = setup();
  store.append(anna, { type: 'iteration.asked', iteration: { id: 'it_000050', laneId: lane.id, anchor: { screenId: 'Home' }, prompt: 'bolder', count: 2 } });
  store.append({ kind: 'system' }, { type: 'iteration.planned', iterationId: 'it_000050', fromVersionId: store.state.laneVersions[lane.id]!.at(-1)!, takes: [{ id: 'tk_000050', letter: 'A', direction: 'a' }] });
  // The request for takes is answered on its own card first (a preview start refused shows it): what holds the pick
  // is the pick itself.
  assert.equal(runs.mayRun(lane, true)?.kind, 'held');
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  await runs.answered();
  assert.equal(runs.mayRun(lane, true), undefined);
  runs.picking(lane, 'p_bo', 'tk_000050');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 50\n');
  version(store, lane, 'v_000050');
  assert.deepEqual(runs.mayRun(lane)?.people?.map((p) => p.name), ['Anna']);
});

test('a take picked by someone below level 3 comes in held in their name, unless the owner said yes to its card', async () => {
  const { store, lane, runs } = setup();
  runs.picking(lane, 'p_anna', 'tk_000001');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 20\n');
  version(store, lane, 'v_000020');
  assert.deepEqual(runs.mayRun(lane), { kind: 'held', people: [{ id: 'p_anna', name: 'Someone' }], answer: 'waiting' });
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: 'v_000020' });
  await runs.answered();
  assert.equal(runs.mayRun(lane, false, true), undefined, 'the yes’s build starts, on the version it read');
  // Bo may start processes: his pick needs no card.
  runs.picking(lane, 'p_bo', 'tk_000002');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 21\n');
  version(store, lane, 'v_000021');
  assert.equal(runs.mayRun(lane), undefined);
});

test('a take’s build asks the same gate: a held turn running keeps it waiting after the owner’s yes, until that turn ends', async () => {
  const { store, lane, runs } = setup();
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' };
  deliver(store, lane, anna, 'anna0030', 's1');
  store.append(agent, { type: 'turn.started', turnId: 'turn_anna0030', laneId: lane.id, sessionId: 's1' });
  store.append(me, { type: 'iteration.asked', iteration: { id: 'it_000030', laneId: lane.id, anchor: { screenId: 'Home' }, prompt: 'bolder', count: 2 } });
  store.append({ kind: 'system' }, { type: 'iteration.planned', iterationId: 'it_000030', fromVersionId: store.state.laneVersions[lane.id]!.at(-1)!, takes: [{ id: 'tk_000030', letter: 'A', direction: 'a' }] });
  store.append({ kind: 'system' }, { type: 'take.updated', iterationId: 'it_000030', takeId: 'tk_000030', status: 'capturing', versionId: 'v_take30' });
  let built = 0;
  assert.equal(runs.holdTake(lane, store.state.iterations.it_000030!.takes[0]!, async () => void built++), true, 'the owner’s own takes wait while Anna’s turn runs');
  assert.deepEqual([store.state.runs!.tk_000030!.by.name], ['Anna']);
  store.append(me, { type: 'run.allowed', laneId: 'tk_000030', versionId: 'v_take30' });
  await runs.answered();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(built, 0, 'not while the turn runs');
  assert.equal(store.state.runs!.tk_000030!.queuedTurn, 'turn_anna0030');
  store.append(agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: 'Nothing.' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(built, 1, 'built once it ended');
});

test('a chat’s last sign of life is kept: after a restart, its turn is not ended under it as quiet', (t) => {
  const { store, lanes, lane } = setup();
  const start = Date.now();
  let clock = start;
  t.mock.method(Date, 'now', () => clock);
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' }, { type: 'turn.started', turnId: 'turn_s1', laneId: lane.id, sessionId: 's1' });
  clock = start + 50 * 60_000;
  lanes.touch('s1');
  const after = new Lanes(store);
  after.here = lanes.here;
  assert.equal(after.endStaleTurns(60 * 60_000, start + 70 * 60_000), 0, 'touched twenty minutes ago');
  assert.equal(after.endStaleTurns(60 * 60_000, start + 111 * 60_000), 1);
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
  await runs.answered();
  assert.ok(lanes.newCheckout(wt.id), 'not from someone below level 3');
  store.append(bo, { type: 'run.allowed', laneId: wt.id, versionId: waiting!.versionId });
  await runs.answered();
  assert.ok(lanes.newCheckout(wt.id), 'not even from someone at level 3');
  store.append(me, { type: 'run.allowed', laneId: wt.id, versionId: store.state.runs![wt.id]!.versionId });
  await runs.answered();
  assert.equal(lanes.newCheckout(wt.id), undefined, 'the owner’s yes');
  assert.deepEqual(calls.runs.at(-1), { lane: wt.id, preview: false }, 'and it builds');
});
