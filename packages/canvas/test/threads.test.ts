import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay, type Actor, type Comment, type Op, type Thread } from '@avec/protocol';
import { gridLayout } from '../src/layout/grid.ts';
import {
  agentState, agentStateLine, anchorFor, answersReplies, framesWithOpenThreads, matchFrame, newId, placePins, textParts, threadAgent, threadsOf,
} from '../src/model/threads.ts';
import { frame, log, map, region } from './helpers.ts';

const me: Actor = { kind: 'person', id: 'p1', name: 'Jip' };
const claude: Actor = { kind: 'agent', agent: 'claude', laneId: 'lane' };
const lane = { id: 'lane', title: 'Test', platform: 'ios' as const, repoRoot: '/tmp/x', branch: 'main', owner: 'local', agent: 'claude' as const, createdAt: 0 };

const listFrame = frame('list', { screenId: 'List', stateId: 'default' }, {
  regions: [region('Button', 20, 600, 100, 40, { identifier: 'List.row.1', label: 'Row' }), region('Button', 300, 60, 40, 40, { identifier: 'List.add' })],
});
const emptyFrame = frame('empty', { screenId: 'List', stateId: 'empty' }, { regions: [region('Button', 300, 60, 40, 40, { identifier: 'List.add' })] });
const stepFrame = frame('step', { screenId: 'List', flowId: 'open', stepIndex: 0 }, { regions: [region('Button', 20, 640, 100, 40, { identifier: 'List.row.1' })] });

const thread = (id: string, anchor: Thread['anchor'], status: Thread['status'] = 'open'): Thread => ({ id, anchor, status, createdAt: Number(id.replace(/\D/g, '')) || 0 });
const comment = (id: string, threadId: string, author: Actor, text: string, more: Partial<Comment> = {}): Comment => ({
  id, threadId, author, text, mentions: text.includes('@claude') ? [{ kind: 'agent', agent: 'claude' }] : [], createdAt: 0, ...more,
});

test('ids are what the daemon accepts', () => {
  for (let i = 0; i < 50; i++) assert.match(newId('th'), /^[a-z]{1,8}_[A-Za-z0-9]{6,40}$/);
  assert.equal(newId('cm', (n) => new Uint8Array(n)), 'cm_AAAAAAAAAAAAAAAA');
});

test('an anchor names the screen, the state and the element, never a position', () => {
  assert.deepEqual(anchorFor(listFrame, 'List.row.1'), { laneId: 'lane', screenId: 'List', stateId: 'default', element: 'List.row.1', size: 'iPhone 18 Pro' });
  assert.deepEqual(anchorFor(stepFrame), { laneId: 'lane', screenId: 'List', size: 'iPhone 18 Pro' });
});

test('frames match an anchor exactly, loosely (one side has no state), or not at all', () => {
  const a = { laneId: 'lane', screenId: 'List', stateId: 'default' };
  assert.equal(matchFrame(a, listFrame), 'exact');
  assert.equal(matchFrame(a, emptyFrame), null);
  assert.equal(matchFrame(a, stepFrame), 'loose');
  assert.equal(matchFrame({ laneId: 'lane', screenId: 'Detail' }, listFrame), null);
  assert.equal(matchFrame({ laneId: 'lane', place: { view: 'grid', x: 0, y: 0 } }, listFrame), null);
  assert.equal(matchFrame({ laneId: 'other', screenId: 'List', stateId: 'default' }, listFrame), null);
});

test('pins sit on the element in each frame that shows it, from that frame\'s own regions', () => {
  const layout = gridLayout({ frames: [listFrame, emptyFrame, stepFrame], map });
  const t = thread('t1', { laneId: 'lane', screenId: 'List', stateId: 'default', element: 'List.row.1', size: 'iPhone 18 Pro' });
  const pins = placePins([t], layout.frames);
  const on = (id: string) => pins.filter((p) => p.frameId === id);
  const list = layout.frames.find((p) => p.frame.id === 'list')!;
  const step = layout.frames.find((p) => p.frame.id === 'step')!;
  assert.deepEqual(on('list').map((p) => [p.x - list.x, p.y - list.y, p.detached]), [[120, 600, false]]);
  // The flow step shows the same row 40 pt lower, so its pin is lower too.
  assert.deepEqual(on('step').map((p) => [p.x - step.x, p.y - step.y, p.detached]), [[120, 640, false]]);
  assert.deepEqual(on('empty'), []);
  assert.deepEqual(on('list')[0]?.box, { x: list.x + 20, y: list.y + 600, width: 100, height: 40 });
});

test('an element that is gone leaves its pin detached at the frame\'s edge, not gone', () => {
  const layout = gridLayout({ frames: [listFrame, stepFrame], map });
  const t = thread('t1', { laneId: 'lane', screenId: 'List', stateId: 'default', element: 'List.removed' });
  const pins = placePins([t], layout.frames);
  const list = layout.frames.find((p) => p.frame.id === 'list')!;
  assert.equal(pins.length, 1, 'only the frame that shows that very state keeps a detached pin');
  assert.equal(pins[0]?.detached, true);
  assert.ok(pins[0]!.x >= list.x + list.width);
});

test('a comment on the whole screen pins beside the frame\'s top right corner', () => {
  const layout = gridLayout({ frames: [listFrame, emptyFrame], map });
  const pins = placePins([thread('t1', { laneId: 'lane', screenId: 'List', stateId: 'empty' })], layout.frames);
  const empty = layout.frames.find((p) => p.frame.id === 'empty')!;
  assert.equal(pins.length, 1);
  assert.equal(pins[0]?.frameId, 'empty');
  assert.ok(pins[0]!.x > empty.x + empty.width && pins[0]!.y > empty.y);
});

test('frames with open threads', () => {
  const threads = [
    thread('t1', { laneId: 'lane', screenId: 'List', stateId: 'empty' }),
    thread('t2', { laneId: 'lane', screenId: 'List', element: 'List.row.1' }),
    thread('t3', { laneId: 'lane', screenId: 'List', stateId: 'default' }, 'resolved'),
  ];
  assert.deepEqual([...framesWithOpenThreads(threads, [listFrame, emptyFrame, stepFrame])].sort(), ['empty', 'list', 'step']);
  assert.deepEqual([...framesWithOpenThreads(threads.slice(2), [listFrame])], []);
});

function stateWith(ops: Op[]) {
  return replay(log([{ type: 'lane.registered', lane }, ...ops]));
}
const open = (text: string): Op => ({ type: 'thread.opened', thread: thread('t1', { laneId: 'lane', screenId: 'List' }), comment: comment('c1', 't1', me, text) });

test('a thread without an agent tag is a note', () => {
  const s = stateWith([open('Looks tight here')]);
  assert.deepEqual(agentState(s, 't1'), { kind: 'note' });
  assert.equal(agentStateLine(agentState(s, 't1')), 'Note');
});

test('a tagged comment waits, then the agent has it, then it is answered', () => {
  const s1 = stateWith([open('@claude make it blue')]);
  assert.equal(agentState(s1, 't1').kind, 'waiting');
  assert.equal(agentStateLine(agentState(s1, 't1')), 'Waiting for Claude');
  const s2 = stateWith([open('@claude make it blue'), { type: 'comment.delivered', commentId: 'c1', sessionId: 's' }]);
  assert.equal(agentState(s2, 't1').kind, 'working');
  assert.equal(agentStateLine(agentState(s2, 't1')), 'Claude has it');
  const s3 = stateWith([
    open('@claude make it blue'),
    { type: 'comment.delivered', commentId: 'c1', sessionId: 's' },
    { type: 'comment.added', comment: comment('c2', 't1', claude, 'Made it blue.', { reply: { status: 'partly', turnId: 'turn_1' } }) },
  ]);
  const replied = agentState(s3, 't1');
  assert.equal(replied.kind, 'replied');
  assert.equal(agentStateLine(replied), 'Partly done');
});

test('a new tagged comment after a reply waits again', () => {
  const s = stateWith([
    open('@claude make it blue'),
    { type: 'comment.added', comment: comment('c2', 't1', claude, 'Done.', { reply: { status: 'done' } }) },
    { type: 'comment.added', comment: comment('c3', 't1', me, '@claude a little darker') },
  ]);
  assert.deepEqual(agentState(s, 't1'), { kind: 'waiting', agent: 'claude', commentId: 'c3' });
});

test('once the agent is tagged the thread is its: an untagged answer to its question goes to it too', () => {
  const s = stateWith([
    open('@claude make it blue'),
    { type: 'comment.added', comment: comment('c2', 't1', claude, 'Which blue?', { reply: { status: 'question' } }) },
    { type: 'comment.added', comment: comment('c3', 't1', me, 'the darker one') },
  ]);
  assert.deepEqual(agentState(s, 't1'), { kind: 'waiting', agent: 'claude', commentId: 'c3' });
  assert.equal(threadAgent(s, 't1'), 'claude');
});

test('a thread nobody tagged the agent in stays between people', () => {
  const s = stateWith([open('looks tight'), { type: 'comment.added', comment: comment('c2', 't1', me, 'agreed') }]);
  assert.equal(threadAgent(s, 't1'), undefined);
  assert.equal(agentState(s, 't1').kind, 'note');
});

test('a tag later in a thread makes it the agent\'s from there on', () => {
  const s = stateWith([
    open('looks tight'),
    { type: 'comment.added', comment: comment('c2', 't1', me, '@claude can you fix it') },
    { type: 'comment.delivered', commentId: 'c2', sessionId: 's' },
    { type: 'comment.added', comment: comment('c3', 't1', me, 'and the title too') },
  ]);
  assert.equal(agentState(s, 't1').kind, 'waiting', 'the newest comment is not with the agent yet');
});

test('threads of a lane come oldest first', () => {
  const s = stateWith([
    { type: 'thread.opened', thread: thread('t9', { laneId: 'lane', screenId: 'A' }), comment: comment('c9', 't9', me, 'b') },
    { type: 'thread.opened', thread: thread('t2', { laneId: 'lane', screenId: 'A' }), comment: comment('c2', 't2', me, 'a') },
  ]);
  assert.deepEqual(threadsOf(s, 'lane').map((t) => t.id), ['t2', 't9']);
});

test('comment text splits into plain runs, code and tags, by the protocol\'s rule', () => {
  assert.deepEqual(textParts('@claude make `@codex` bigger, ask @jip (or @Codex). mail a@b.nl'), [
    { kind: 'tag', text: '@claude', agent: true },
    { kind: 'text', text: ' make ' },
    { kind: 'code', text: '@codex' },
    { kind: 'text', text: ' bigger, ask ' },
    { kind: 'tag', text: '@jip', agent: false },
    { kind: 'text', text: ' (or ' },
    { kind: 'tag', text: '@Codex', agent: true },
    { kind: 'text', text: '). mail a@b.nl' },
  ]);
  assert.deepEqual(textParts(''), []);
});

test('a note that reopens a thread the agent answered goes back to the agent, tagged or not', () => {
  const s = stateWith([
    open('@claude make it blue'),
    { type: 'comment.added', comment: comment('c2', 't1', claude, 'Done.', { reply: { status: 'done' }, createdAt: 10 }) },
    { type: 'thread.resolved', threadId: 't1' },
    { type: 'comment.added', comment: comment('c3', 't1', me, 'Not quite, darker', { createdAt: 20 }) },
    { type: 'thread.reopened', threadId: 't1' },
  ]);
  // The log sets reopenedAt from the entry's time, which in these tests counts up from 1000.
  assert.equal(agentState(s, 't1').kind, 'waiting');
  assert.equal(agentStateLine(agentState(s, 't1')), 'Waiting for Claude');
});

test('a thread about a drawing on a flow step matches that step only, and pins at the drawing', () => {
  const t = { ...thread('t1', { laneId: 'lane', screenId: 'List', stateId: 'default', flowId: 'open', stepIndex: 0 }), strokes: ['s1'] };
  const preview = frame('pv', { screenId: 'List', stateId: 'default' });
  const stepped = frame('fs', { screenId: 'List', stateId: 'default', flowId: 'open', stepIndex: 0 });
  assert.equal(matchFrame(t.anchor, preview), null);
  assert.equal(matchFrame(t.anchor, stepped), 'exact');
  const layout = gridLayout({ frames: [preview, stepped], map });
  const s1 = { id: 's1', anchor: t.anchor, points: [[40, 100, 0.5], [120, 60, 0.5]] as [number, number, number][], color: '#f2423a', width: 3, author: me, createdAt: 0 };
  const pins = placePins([t], layout.frames, undefined, { s1 });
  const placed = layout.frames.find((p) => p.frame.id === 'fs')!;
  assert.deepEqual(pins.map((p) => [p.frameId, p.x - placed.x, p.y - placed.y]), [['fs', 120, 60]]);
  assert.equal(pins[0]?.box, undefined, 'the drawing marks itself; no outline box');
});

test('a thread taken back from the agent: replies stay between people, a tag still reaches it, handing it back restores it', () => {
  const base: Op[] = [
    open('@claude make it blue'),
    { type: 'comment.added', comment: comment('c2', 't1', claude, 'Done.', { reply: { status: 'done' } }) },
  ];
  const released = stateWith([...base, { type: 'thread.released', threadId: 't1', released: true }, { type: 'comment.added', comment: comment('c3', 't1', me, 'thanks') }]);
  assert.equal(answersReplies(released, 't1'), undefined);
  assert.equal(threadAgent(released, 't1'), 'claude', 'still the thread the agent was tagged in');
  assert.equal(agentState(released, 't1').kind, 'replied', 'an untagged reply is not for the agent');
  const tagged = stateWith([...base, { type: 'thread.released', threadId: 't1', released: true }, { type: 'comment.added', comment: comment('c3', 't1', me, '@claude one more thing') }]);
  assert.equal(agentState(tagged, 't1').kind, 'waiting');
  const back = stateWith([...base, { type: 'thread.released', threadId: 't1', released: true }, { type: 'thread.released', threadId: 't1', released: false }, { type: 'comment.added', comment: comment('c3', 't1', me, 'and darker') }]);
  assert.equal(answersReplies(back, 't1'), 'claude');
  assert.equal(agentState(back, 't1').kind, 'waiting');
});
