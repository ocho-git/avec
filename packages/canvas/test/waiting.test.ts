// What waits on a Mac's owner across projects: held changes and first builds in the hold card's own words, a chat's
// approvals, a chat not reporting; asking ones first, nothing for retired projects or for someone else's Mac.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay, type Actor, type LogEntry, type Op } from '@avec/protocol';
import { waitingOnOwner, type WaitingInput } from '../src/model/waiting.ts';

const mac: Actor = { kind: 'system' };
const lane = (id: string, title: string, extra: object = {}) => ({ id, title, platform: 'ios' as const, repoRoot: `/tmp/${id}`, branch: 'main', owner: 'p_jip', agent: 'claude' as const, host: 'host_mine', createdAt: 0, ...extra });
const entries = (ops: Op[]): LogEntry[] => ops.map((op, i) => ({ seq: i + 1, at: 1000 + i, actor: mac, op }));

const base: Op[] = [
  { type: 'lane.registered', lane: lane('lane_a', 'Zwaailicht') },
  { type: 'lane.registered', lane: lane('lane_b', 'Sudoku') },
  { type: 'lane.registered', lane: lane('lane_old', 'Old', { retiredAt: 5 }) },
  { type: 'lane.registered', lane: lane('lane_bo', 'Bo’s app', { owner: 'p_bo', host: 'host_bo' }) },
];
const input = (ops: Op[], extra: Partial<WaitingInput> = {}): WaitingInput => ({
  state: replay(entries([...base, ...ops])),
  viewer: { me: 'p_local', here: { host: 'host_mine', owners: new Set(['p_local', 'p_jip']) }, names: new Map([['p_jip', 'Jip']]) },
  now: 10_000,
  answered: new Set(),
  requests: new Map(),
  reporting: {},
  ...extra,
});

test('nothing waits: the list is empty, so the page shows nothing', () => {
  assert.deepEqual(waitingOnOwner(input([])), []);
});

test('a held change and a first build, in the hold card\'s words, with their answers', () => {
  const items = waitingOnOwner(input([
    { type: 'run.waiting', laneId: 'lane_a', versionId: 'v1', by: { id: 'p_anna', name: 'Anna' } },
    { type: 'run.waiting', laneId: 'lane_b', versionId: 'v2', by: { id: 'new-checkout', name: 'Sudoku' } },
  ]));
  assert.deepEqual(items.map((i) => [i.kind, i.project]), [['hold', 'Zwaailicht'], ['hold', 'Sudoku']]);
  const [anna, fresh] = items as Extract<(typeof items)[number], { kind: 'hold' }>[];
  assert.equal(anna!.view.title, 'Anna’s change is ready', 'the project’s name is the heading above it');
  assert.deepEqual(anna!.view.actions, ['decline', 'build']);
  assert.equal(fresh!.view.title, 'Sudoku is new to Avec');
  assert.deepEqual(fresh!.view.actions, ['build']);
});

test('an approval and a chat not reporting; a chat asking to restart is not waiting on anyone', () => {
  const items = waitingOnOwner(input([], {
    requests: new Map([['lane_b:codex', [{ id: 'r1', kind: 'approval', title: 'Run npm install?' }, { id: 'q1', kind: 'question', title: 'Which one?' }]]]),
    reporting: { lane_a: 'silent', lane_b: 'restart' },
  }));
  assert.deepEqual(items.map((i) => [i.kind, i.project]), [['approval', 'Sudoku'], ['silent', 'Zwaailicht']]);
  assert.equal(items[0]!.kind === 'approval' && items[0]!.request.title, 'Run npm install?');
});

test('asking cards first, quiet ones after; retired projects and other people\'s Macs are left out', () => {
  const items = waitingOnOwner(input([
    { type: 'run.waiting', laneId: 'lane_a', versionId: 'v1', by: { id: 'p_anna', name: 'Anna' }, declined: 'p_local' },
    { type: 'run.waiting', laneId: 'lane_b', versionId: 'v2', by: { id: 'p_bo', name: 'Bo' } },
    { type: 'run.waiting', laneId: 'lane_old', versionId: 'v3', by: { id: 'p_bo', name: 'Bo' } },
    { type: 'run.waiting', laneId: 'lane_bo', versionId: 'v4', by: { id: 'p_anna', name: 'Anna' } },
  ], { requests: new Map([['lane_old:codex', [{ id: 'r1', kind: 'approval', title: 'Old' }]]]), reporting: { lane_bo: 'silent' } }));
  assert.deepEqual(items.map((i) => i.project), ['Sudoku', 'Zwaailicht']);
  assert.equal(items[1]!.kind === 'hold' && items[1]!.view.quiet, true, 'said no to: quiet, after');
});
