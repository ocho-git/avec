import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ping } from '@avec/protocol';
import { needRows, needsYou, type ThreadRow } from '../src/model/inbox.ts';

const ping = (kind: Ping['kind'], threadId: string, at: number): Ping => ({ kind, threadId, at, commentId: `c_${threadId}${at}`, from: { kind: 'agent', agent: 'claude', laneId: 'l' } as Ping['from'], text: '' });
const row = (threadId: string): ThreadRow => ({ threadId, author: '', first: '', where: '', what: '', state: 'note', stateText: '', at: 0, isNew: false, count: 1 });

test('a tag or a reply needs you until you have opened the thread; a request until it is answered', () => {
  const needs = needsYou([
    { ping: ping('answered', 't1', 10), seen: true },
    { ping: ping('answered', 't2', 20), seen: false },
    { ping: ping('asked', 't3', 5), seen: true },
    { ping: ping('tagged', 't4', 30), seen: false },
  ]);
  assert.deepEqual([...needs.keys()].sort(), ['t2', 't3', 't4']);
});

test('one per thread: a request beats a reply, else the newest', () => {
  const needs = needsYou([
    { ping: ping('answered', 't1', 50), seen: false },
    { ping: ping('asked', 't1', 10), seen: false },
    { ping: ping('answered', 't2', 10), seen: false },
    { ping: ping('tagged', 't2', 40), seen: false },
  ]);
  assert.equal(needs.get('t1')!.kind, 'asked');
  assert.equal(needs.get('t2')!.at, 40);
});

test('requests first, then the rest newest first', () => {
  const needs = needsYou([
    { ping: ping('answered', 'a', 30), seen: false },
    { ping: ping('asked', 'b', 1), seen: false },
    { ping: ping('tagged', 'c', 60), seen: false },
  ]);
  assert.deepEqual(needRows([row('a'), row('b'), row('c'), row('d')], needs).map((r) => r.threadId), ['b', 'c', 'a']);
});
