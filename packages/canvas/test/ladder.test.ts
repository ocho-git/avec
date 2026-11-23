import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LADDER, ladderStep, startLadder, type Ladder, type LadderEvent } from '../src/model/ladder.ts';

const run = (l: Ladder, events: [number, LadderEvent][]) => events.reduce((x, [t, e]) => ladderStep(x, e, t), l);

test('it starts at what the panel can show, or what was chosen', () => {
  assert.equal(startLadder('3x', null, 0).rung, '3x');
  assert.equal(startLadder('3x', '1x', 0).rung, '1x');
});

test('two skips within a few seconds: one size down; one skip alone: nothing', () => {
  const l = startLadder('3x', null, 0);
  assert.equal(run(l, [[1000, { kind: 'skip' }]]).rung, '3x');
  assert.equal(run(l, [[1000, { kind: 'skip' }], [9000, { kind: 'skip' }]]).rung, '3x', 'too far apart');
  const d = run(l, [[1000, { kind: 'skip' }], [3000, { kind: 'skip' }]]);
  assert.equal(d.rung, '2x');
  assert.equal(d.why, 'fell behind');
});

test('two slow round trips in a row: one size down; slow then fast: nothing', () => {
  const l = startLadder('2x', null, 0);
  assert.equal(run(l, [[1000, { kind: 'ping', ms: 700 }], [2000, { kind: 'ping', ms: 40 }], [3000, { kind: 'ping', ms: 700 }]]).rung, '2x');
  assert.equal(run(l, [[1000, { kind: 'ping', ms: 700 }], [2000, { kind: 'ping', ms: 800 }]]).rung, '1x');
});

test('never below 1x', () => {
  const l = startLadder('1x', null, 0);
  assert.equal(run(l, [[1000, { kind: 'skip' }], [2000, { kind: 'skip' }]]).rung, '1x');
});

test('up again after a calm spell, not before the hold, never past the panel', () => {
  let l = run(startLadder('3x', null, 0), [[1000, { kind: 'skip' }], [2000, { kind: 'skip' }]]);
  assert.equal(l.rung, '2x');
  const calm = (from: number, to: number) => {
    for (let t = from; t <= to; t += 1000) l = run(l, [[t, { kind: 'ping', ms: 30 }], [t, { kind: 'tick' }]]);
  };
  calm(3000, 20_000);
  assert.equal(l.rung, '2x', 'still holding');
  calm(21_000, 2000 + LADDER.holdAfterDownMs + 1000);
  assert.equal(l.rung, '3x');
  calm(30_000, 120_000);
  assert.equal(l.rung, '3x', 'not past the panel');
});

test('a round trip that is not fast keeps it from stepping up', () => {
  let l = run(startLadder('3x', null, 0), [[1000, { kind: 'skip' }], [2000, { kind: 'skip' }]]);
  for (let t = 3000; t <= 90_000; t += 1000) l = run(l, [[t, { kind: 'ping', ms: 220 }], [t, { kind: 'tick' }]]);
  assert.equal(l.rung, '2x');
});

test('a step up undone within 10 s: a minute before the next try', () => {
  let l = run(startLadder('3x', null, 0), [[1000, { kind: 'skip' }], [2000, { kind: 'skip' }]]);
  for (let t = 3000; t <= 30_000; t += 1000) l = run(l, [[t, { kind: 'ping', ms: 20 }], [t, { kind: 'tick' }]]);
  assert.equal(l.rung, '3x');
  const up = l.lastUp;
  l = run(l, [[up + 2000, { kind: 'skip' }], [up + 3000, { kind: 'skip' }]]);
  assert.equal(l.rung, '2x');
  assert.ok(l.noUpUntil - (up + 3000) >= LADDER.holdAfterBounceMs);
});

test('a size chosen by hand stays, whatever happens; Automatic starts over', () => {
  let l = ladderStep(startLadder('3x', null, 0), { kind: 'pin', rung: '3x' }, 0);
  l = run(l, [[1000, { kind: 'skip' }], [2000, { kind: 'skip' }], [3000, { kind: 'ping', ms: 900 }], [4000, { kind: 'ping', ms: 900 }]]);
  assert.equal(l.rung, '3x');
  l = ladderStep(l, { kind: 'pin', rung: null }, 5000);
  assert.equal(l.pinned, null);
  assert.equal(l.rung, '3x');
});

test('the panel made smaller: down to it at once; larger: up to it unless holding', () => {
  let l = startLadder('3x', null, 0);
  l = ladderStep(l, { kind: 'cap', cap: '1x' }, 1000);
  assert.equal(l.rung, '1x');
  l = ladderStep(l, { kind: 'cap', cap: '3x' }, 2000);
  assert.equal(l.rung, '3x');
  l = run(l, [[3000, { kind: 'skip' }], [4000, { kind: 'skip' }], [5000, { kind: 'cap', cap: '1x' }], [6000, { kind: 'cap', cap: '3x' }]]);
  assert.equal(l.rung, '1x', 'holding after stepping down: the larger panel waits');
});
