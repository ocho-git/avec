import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay, type Actor, type Comment, type Op, type ScreenMap, type Thread } from '@avec/protocol';
import { filterRows, threadRows } from '../src/model/inbox.ts';
import { filterOutline, outline } from '../src/model/outline.ts';
import { parsePlace } from '../src/model/place.ts';
import { frame, log } from './helpers.ts';

const me: Actor = { kind: 'person', id: 'p1', name: 'Jip' };
const claude: Actor = { kind: 'agent', agent: 'claude', laneId: 'lane' };
const lane = { id: 'lane', title: 'Test', platform: 'ios' as const, repoRoot: '/tmp/x', branch: 'main', owner: 'local', agent: 'claude' as const, createdAt: 0 };

const map: ScreenMap = {
  version: 1,
  app: { name: 'T' },
  transitions: [],
  screens: [
    { id: 'List', title: 'Nearby list', states: [{ id: 'full', title: 'Live incidents' }, { id: 'empty', title: 'No incidents' }] },
    { id: 'Menu', title: 'Menu', states: [{ id: 'default', title: 'All services' }] },
  ],
  flows: [{ id: 'open', title: 'Open one', steps: [{ screen: 'List', state: 'full' }, { screen: 'Menu', tap: 'List.menu' }, { screen: 'List', tap: 'Menu.back' }] }],
};

const listFull = frame('lf', { screenId: 'List', stateId: 'full' }, { change: { fromFrameId: 'x', boxes: [], ratio: 0.1 }, regions: [{ kind: 'Button', identifier: 'List.row', frame: { x: 10, y: 10, width: 50, height: 20 } }] });
const menu = frame('mn', { screenId: 'Menu', stateId: 'default' });
const step0 = frame('s0', { screenId: 'List', stateId: 'full', flowId: 'open', stepIndex: 0 }, { source: 'flow', change: { fromFrameId: 'y', boxes: [], ratio: 0.01 } });
const step1 = frame('s1', { screenId: 'Menu', flowId: 'open', stepIndex: 1 }, { source: 'flow' });
const frames = [listFull, menu, step0, step1];

const thread = (id: string, anchor: Thread['anchor'], createdAt = 0, status: Thread['status'] = 'open'): Thread => ({ id, anchor, status, createdAt });
const comment = (id: string, threadId: string, author: Actor, text: string, createdAt: number, more: Partial<Comment> = {}): Comment => ({
  id, threadId, author, text, mentions: text.includes('@claude') ? [{ kind: 'agent', agent: 'claude' }] : [], createdAt, ...more,
});

const ops: Op[] = [
  { type: 'lane.registered', lane },
  { type: 'map.updated', laneId: 'lane', map },
  { type: 'thread.opened', thread: thread('t1', { laneId: 'lane', screenId: 'List', stateId: 'full', element: 'List.row' }, 10), comment: comment('c1', 't1', me, '@claude bigger rows\nplease', 10) },
  { type: 'thread.opened', thread: thread('t2', { laneId: 'lane', screenId: 'Menu', stateId: 'default' }, 20), comment: comment('c2', 't2', me, 'tight spacing', 20) },
  { type: 'comment.added', comment: comment('c3', 't1', claude, 'Made them bigger.', 30, { reply: { status: 'done' } }) },
  { type: 'thread.opened', thread: thread('t3', { laneId: 'lane', screenId: 'Menu', stateId: 'default' }, 5), comment: comment('c4', 't3', me, 'old one', 5) },
  { type: 'thread.resolved', threadId: 't3' },
  { type: 'thread.opened', thread: { ...thread('t4', { laneId: 'lane', screenId: 'List', stateId: 'empty' }, 40), strokes: [] }, comment: comment('c5', 't4', me, '@claude this', 40) },
];
const state = replay(log(ops));
const threads = Object.values(state.threads);

test('the outline lists screens with their states in map order, then flows with their steps', () => {
  const o = outline(state, map, frames, threads);
  assert.deepEqual(o.screens.map((r) => `${r.kind}:${r.title}`), ['screen:Nearby list', 'state:Live incidents', 'state:No incidents', 'screen:Menu', 'state:All services']);
  assert.deepEqual(o.flows.map((r) => `${r.kind}:${r.title}${r.sub ? ` (${r.sub})` : ''}`), ['flow:Open one', 'step:1  Nearby list (Live incidents)', 'step:2  Menu', 'step:3  Nearby list']);
});

test('each row goes to its still; a state with no still, or a step not reached, is missing', () => {
  const o = outline(state, map, frames, threads);
  const by = (key: string) => [...o.screens, ...o.flows].find((r) => r.key === key)!;
  assert.equal(by('screen:List').frameId, 'lf', 'a screen goes to its first still');
  assert.equal(by('state:List/empty').missing, true);
  assert.equal(by('step:open#2').missing, true);
  assert.equal(by('flow:open').frameId, 's0');
});

test('rows carry what moved: changed, re-captured, open comments, waiting on the agent', () => {
  const o = outline(state, map, frames, threads);
  const by = (key: string) => [...o.screens, ...o.flows].find((r) => r.key === key)!;
  assert.equal(by('state:List/full').changed, true);
  assert.equal(by('state:List/full').comments, 1);
  assert.equal(by('state:List/full').waiting, false, 'answered');
  assert.equal(by('state:Menu/default').comments, 1, 'the resolved thread does not count');
  assert.equal(by('step:open#0').recaptured, true);
  assert.equal(by('step:open#0').comments, 1, 'its element is on the step too');
  assert.equal(by('screen:List').changed, true);
});

test('filtering the outline keeps a matching row\'s screen or flow, and every row of a matching screen', () => {
  const o = outline(state, map, frames, threads);
  assert.deepEqual(filterOutline(o.screens, 'incid').map((r) => r.title), ['Nearby list', 'Live incidents', 'No incidents']);
  assert.deepEqual(filterOutline(o.screens, 'menu').map((r) => r.title), ['Menu', 'All services']);
  assert.deepEqual(filterOutline(o.flows, 'menu').map((r) => r.title), ['Open one', '2  Menu']);
  assert.deepEqual(filterOutline(o.screens, ''), o.screens);
  assert.deepEqual(filterOutline(o.screens, 'zzz'), []);
  assert.deepEqual(filterOutline(o.screens, 'Nearby list'), o.screens, 'a section search includes its screens and states');
});

test('the comments list: every thread, newest activity first, with who, what, where and its state', () => {
  const rows = threadRows(state, 'lane', { has: () => false });
  assert.deepEqual(rows.map((r) => r.threadId), ['t4', 't1', 't2', 't3']);
  const t1 = rows.find((r) => r.threadId === 't1')!;
  assert.equal(t1.author, 'Jip');
  assert.equal(t1.first, '@claude bigger rows', 'the first line only');
  assert.equal(t1.where, 'Nearby list · Live incidents');
  assert.equal(t1.what, 'List.row');
  assert.equal(t1.state, 'done');
  assert.equal(t1.agent, 'Claude');
  assert.equal(t1.at, 30);
  assert.equal(rows.find((r) => r.threadId === 't3')!.state, 'resolved');
  assert.equal(rows.find((r) => r.threadId === 't2')!.state, 'note');
  assert.equal(rows.find((r) => r.threadId === 't4')!.stateText, 'Waiting for Claude');
});

test('new is what this viewer has not seen; the filters pick all, the agent\'s and new, and resolved ones show only when asked for', () => {
  const seen = new Set(['c1', 'c2', 'c4', 'c5']);
  const rows = threadRows(state, 'lane', seen);
  assert.deepEqual(filterRows(rows, 'new').map((r) => r.threadId), ['t1'], 'the reply is new');
  assert.deepEqual(filterRows(rows, 'all').map((r) => r.threadId), ['t4', 't1', 't2'], 'resolved ones are left out');
  assert.deepEqual(filterRows(rows, 'agent').map((r) => r.threadId), ['t4', 't1']);
  assert.equal(filterRows(rows, 'all', true).length, 4, 'and come back when asked for');
  assert.deepEqual(filterRows(rows, 'all', true).filter((r) => r.state === 'resolved').map((r) => r.threadId), ['t3']);
});

test('which panels are open is remembered, and nothing else sneaks in', () => {
  assert.equal(parsePlace(null, ['grid']).panels, undefined, 'all closed on a first visit');
  assert.deepEqual(parsePlace(JSON.stringify({ panels: { navigator: true, comments: 'yes', simulator: true } }), ['grid']).panels, { navigator: true, comments: false, versions: false });
});
