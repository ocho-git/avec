import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BAR_MAX, BAR_STEPS, barParts, nextBarLevel } from '../src/model/bar.ts';
import { BELOW_BARS, THREAD_CARD_W, threadHome } from '../src/ui/anchor-place.ts';
import { describeAnchor } from '../src/model/inbox.ts';
import type { ScreenMap } from '@avec/protocol';

test('the bar gives things up in order: the huddle label, then the stacks, then Sharing, then the simulator', () => {
  assert.deepEqual(BAR_STEPS, ['huddleIcon', 'stacks', 'sharingInMore', 'simulatorInMore']);
  assert.deepEqual(barParts(0), { huddleLabel: true, stacked: false, inMore: [] });
  assert.deepEqual(barParts(1), { huddleLabel: false, stacked: false, inMore: [] });
  assert.deepEqual(barParts(2), { huddleLabel: false, stacked: true, inMore: [] });
  assert.deepEqual(barParts(3), { huddleLabel: false, stacked: true, inMore: ['sharing'] });
  assert.deepEqual(barParts(4), { huddleLabel: false, stacked: true, inMore: ['sharing', 'simulator'] });
});

test('the bar steps only while it does not fit, and never past the last step', () => {
  assert.equal(nextBarLevel(0, false), 0);
  assert.equal(nextBarLevel(0, true), 1);
  assert.equal(nextBarLevel(BAR_MAX, true), BAR_MAX);
  let level = 0;
  for (let i = 0; i < 10; i++) level = nextBarLevel(level, true);
  assert.equal(level, BAR_MAX);
});

test('a thread with no place on the canvas opens in the comments panel, at any width', () => {
  for (const page of [320, 700, 1280]) for (const narrow of [true, false]) {
    assert.equal(threadHome({ pinned: false, narrow, page, dock: narrow ? 0 : 404 }), 'panel');
  }
});

test('a pinned thread sits beside its still, unless the page beside an open panel is too narrow for the card', () => {
  assert.equal(threadHome({ pinned: true, narrow: false, page: 1280, dock: 404 }), 'beside');
  assert.equal(threadHome({ pinned: true, narrow: false, page: 1280, dock: 0 }), 'beside');
  assert.equal(threadHome({ pinned: true, narrow: false, page: 700, dock: 0 }), 'beside');
  assert.equal(threadHome({ pinned: true, narrow: false, page: 700, dock: 366 }), 'panel');
  assert.equal(threadHome({ pinned: true, narrow: false, page: 404 + THREAD_CARD_W + 32, dock: 404 }), 'beside');
  assert.equal(threadHome({ pinned: true, narrow: false, page: 404 + THREAD_CARD_W + 31, dock: 404 }), 'panel');
  // A phone keeps its sheet.
  assert.equal(threadHome({ pinned: true, narrow: true, page: 390, dock: 0 }), 'beside');
});

test('a floating card stays below the bars', () => {
  assert.ok(BELOW_BARS >= 12 + 52);
});

const map: ScreenMap = { version: 1, app: { name: 'T' }, transitions: [], flows: [], screens: [{ id: 'List', title: 'Nearby list', states: [{ id: 'full', title: 'Live' }] }] };

test('a thread from the bar says it is about the project, not a whole screen', () => {
  assert.deepEqual(describeAnchor({ laneId: 'l' }, map), { where: 'This project', what: 'Not on a screen' });
});

test('a thread on a screen that is gone says so plainly', () => {
  assert.deepEqual(describeAnchor({ laneId: 'l', screenId: 'OldOnboarding', stateId: 'default' }, map), { where: 'OldOnboarding', what: 'Screen no longer on the canvas' });
  assert.deepEqual(describeAnchor({ laneId: 'l', screenId: 'List', stateId: 'full' }, map), { where: 'Nearby list', what: 'Whole screen' });
});
