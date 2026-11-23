import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, emptyState, type Actor, type Op, type Ping } from '@avec/protocol';
import { freshPings, insertMention, mentionAt, mentionOptions, needsSeen, pingWords } from '../src/model/pings.ts';

const jip: Actor = { kind: 'person', id: 'p_jip', name: 'Jip van der Velde' };
const anna: Actor = { kind: 'person', id: 'p_anna', name: 'Anna' };

test('a thread open in front of me needs a seen once, for its newest comment', () => {
  const state = emptyState();
  let at = 1000;
  const add = (actor: Actor, op: Op) => apply(state, { seq: state.seq + 1, at: ++at, actor, op });
  add(anna, { type: 'thread.opened', thread: { id: 'th_1', anchor: { laneId: 'l' }, status: 'open', createdAt: 1001 }, comment: { id: 'c_1', threadId: 'th_1', author: anna, text: '@jip look', mentions: [{ kind: 'person', handle: 'jip' }], createdAt: 1001 } });
  assert.equal(needsSeen(state, 'p_jip', 'th_1'), 1001);
  add(jip, { type: 'thread.seen', threadId: 'th_1' });
  assert.equal(needsSeen(state, 'p_jip', 'th_1'), null, 'seen: nothing to send');
  add(anna, { type: 'comment.added', comment: { id: 'c_2', threadId: 'th_1', author: anna, text: 'and this', mentions: [], createdAt: 2000 } });
  assert.equal(needsSeen(state, 'p_jip', 'th_1'), 2000, 'something newer');
  assert.equal(needsSeen(state, 'p_jip', 'th_none'), null);
});

test('the browser is told of each ping once, never of what was there before', () => {
  const ping = (id: string): Ping => ({ kind: 'answered', commentId: id, threadId: 't', at: 1, from: anna, text: 'Done' });
  const met = new Set<string>();
  freshPings([ping('a')], met);
  assert.deepEqual(freshPings([ping('a'), ping('b')], met).map((p) => p.commentId), ['b']);
  assert.deepEqual(freshPings([ping('a'), ping('b')], met), []);
  assert.equal(pingWords('asked'), 'is waiting for you to allow this');
});

test('typing @ offers the agent and the people on the canvas, and writes the first handle', () => {
  assert.deepEqual(mentionAt('hi @ji', 6), { start: 3, query: 'ji' });
  assert.deepEqual(mentionAt('@', 1), { start: 0, query: '' });
  assert.equal(mentionAt('mail me@jip', 11), null, 'not inside a word');
  const people = [{ id: 'p_jip', name: 'Jip van der Velde' }, { id: 'p_anna', name: 'Anna' }];
  assert.deepEqual(mentionOptions('', people, 'p_anna').map((o) => o.handle), ['claude', 'jip']);
  assert.deepEqual(mentionOptions('jipv', people, null).map((o) => o.handle), ['jip'], 'found by any handle, written as the first');
  assert.deepEqual(mentionOptions('cl', people, null).map((o) => o.label), ['Claude']);
  assert.equal(mentionOptions('an', [...people, { id: 'p_anna2', name: 'Anna' }], null).length, 1, 'one row per handle');
  assert.deepEqual(insertMention('hi @ji there', { start: 3, query: 'ji' }, 'jip'), { text: 'hi @jip there', caret: 8 });
  assert.deepEqual(insertMention('@', { start: 0, query: '' }, 'claude'), { text: '@claude ', caret: 8 });
});
