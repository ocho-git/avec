import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BAR_MAX, BAR_STEPS, barChip, barParts, chipPlace, nextBarLevel } from '../src/model/bar.ts';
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

test('the status takes no width in the bar: it is one chip, under the icon it is about, a failure first', () => {
  // Nothing the bar gives up is the status: it is never in the row.
  assert.ok(!BAR_STEPS.some((s) => /note|status/i.test(s)));
  assert.equal(barChip({ connection: 'ok' }), null);
  assert.deepEqual(barChip({ connection: 'ok', screens: { phase: 'updating' } }), { text: 'Updating screens', anchor: 'device', tone: 'working' });
  assert.deepEqual(barChip({ connection: 'ok', screens: { phase: 'failed', note: 'xcodebuild failed' } }), { text: 'Screen refresh failed · older screens shown', anchor: 'device', tone: 'failure', title: 'xcodebuild failed' });
  assert.equal(barChip({ connection: 'ok', screens: { phase: 'ready' } }), null);
  // A failure beats something working, which beats quiet words.
  const held = { line: 'Waiting for Jip’s yes', answer: 'waiting' as const };
  assert.equal(barChip({ connection: 'ok', held, screens: { phase: 'updating' } })?.text, 'Updating screens');
  assert.equal(barChip({ connection: 'reconnecting', screens: { phase: 'failed' } })?.anchor, 'device');
  assert.equal(barChip({ connection: 'failed', screens: { phase: 'updating' } })?.text, 'Not connected');
  assert.deepEqual(barChip({ connection: 'ok', held }), { text: 'Waiting for Jip’s yes', anchor: 'claude', tone: 'idle' });
  // A chat's own words hang under its dot; a chat that is just linked says nothing.
  assert.equal(barChip({ connection: 'ok', chats: { claude: ['linked'] } }), null);
  assert.deepEqual(barChip({ connection: 'ok', chats: { claude: ['linked', 'paused', '2 comments waiting'] } }), { text: 'Paused · 2 comments waiting', anchor: 'claude', tone: 'idle' });
  assert.equal(barChip({ connection: 'ok', held, chats: { claude: ['started before the update', 'open a new chat'] } })?.tone, 'failure');
  assert.equal(barChip({ connection: 'ok', sample: true, screens: { phase: 'updating' } })?.text, 'Updating screens');
});

test('the chip stays inside the page at 320 px, moved sideways, its pointer still under its icon', () => {
  // Centred under an icon in the middle of a wide page.
  assert.deepEqual(chipPlace({ left: 900, right: 936 }, 200, 1280), { left: 818, width: 200, pointer: 100 });
  // Near the right edge of a phone: moved left, the pointer follows the icon.
  const p = chipPlace({ left: 270, right: 306 }, 260, 320);
  assert.equal(p.left + p.width, 312);
  assert.equal(p.left + p.pointer, 288);
  // Wider than the page: as wide as it can be, never past either edge, the pointer kept off the rounded ends.
  const wide = chipPlace({ left: 300, right: 318 }, 500, 320);
  assert.deepEqual([wide.left, wide.width], [8, 304]);
  assert.equal(wide.pointer, 294);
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
