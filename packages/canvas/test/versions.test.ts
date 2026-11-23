import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay, type Frame, type Op, type Version } from '@avec/protocol';
import { changeLabel, filesLabel, framesAsOf, framesOfVersion, percent, sourceLabel, versionForReply, versionsOf } from '../src/model/versions.ts';
import { changedSinceLook, createSeenStore } from '../src/model/seen.ts';
import { timeAgo } from '../src/model/time.ts';
import { frame, log, map } from './helpers.ts';

const lane = { id: 'lane', title: 'Test', platform: 'ios' as const, repoRoot: '/tmp/x', branch: 'main', owner: 'local', createdAt: 0 };
const version = (n: number, more: Partial<Version> = {}): Version => ({ id: `v${n}`, laneId: 'lane', n, kind: 'turn', tree: 't', files: [], summary: `turn ${n}`, createdAt: n * 1000, ...more });
const at = (id: string, v: number, subject: Frame['subject'], more: Partial<Frame> = {}) => frame(id, subject, { versionId: `v${v}`, ...more });

const list = { screenId: 'List', stateId: 'default' };
const detail = { screenId: 'Detail', stateId: 'default' };
const step = { screenId: 'List', flowId: 'open', stepIndex: 0 };

const ops: Op[] = [
  { type: 'lane.registered', lane },
  { type: 'map.updated', laneId: 'lane', map },
  { type: 'version.created', version: version(1) },
  { type: 'frame.captured', frame: at('list1', 1, list) },
  { type: 'frame.captured', frame: at('step1', 1, step, { source: 'flow' }) },
  { type: 'version.created', version: version(2, { turnId: 'turn_a', files: [{ path: 'A.swift', status: 'M', source: 'tool' }] }) },
  { type: 'frame.captured', frame: at('list2', 2, list, { change: { fromFrameId: 'list1', boxes: [{ x: 1, y: 2, width: 3, height: 4 }], ratio: 0.01 } }) },
  { type: 'frame.captured', frame: at('step2', 2, step, { source: 'flow', change: { fromFrameId: 'step1', boxes: [], ratio: 0.004 } }) },
  { type: 'version.created', version: version(3) },
  { type: 'frame.captured', frame: at('detail3', 3, detail) },
];
const state = replay(log(ops));

test('versions come newest first', () => {
  assert.deepEqual(versionsOf(state, 'lane').map((v) => v.n), [3, 2, 1]);
  assert.deepEqual(versionsOf(state, 'other'), []);
});

test('the canvas as of a version: per subject, the newest frame at or below it', () => {
  const ids = (n?: number) => framesAsOf(state, 'lane', n).map((f) => f.id).sort();
  assert.deepEqual(ids(), ['detail3', 'list2', 'step2']);
  assert.deepEqual(ids(3), ['detail3', 'list2', 'step2']);
  assert.deepEqual(ids(2), ['list2', 'step2']);
  assert.deepEqual(ids(1), ['list1', 'step1']);
  assert.deepEqual(ids(0), []);
});

test('within one version, the later capture wins', () => {
  const again = replay(log([...ops, { type: 'frame.captured', frame: at('detail3b', 3, detail) }]));
  assert.ok(framesAsOf(again, 'lane').some((f) => f.id === 'detail3b'));
  assert.ok(!framesAsOf(again, 'lane').some((f) => f.id === 'detail3'));
});

test('a reply finds its version by turn, or by its own version id', () => {
  assert.equal(versionForReply(state, 'lane', { turnId: 'turn_a' })?.n, 2);
  assert.equal(versionForReply(state, 'lane', { versionId: 'v3' })?.n, 3);
  assert.equal(versionForReply(state, 'lane', { turnId: 'turn_later' }), undefined);
  assert.equal(versionForReply(state, 'lane', {}), undefined);
});

test('frames of a version, for one screen', () => {
  assert.deepEqual(framesOfVersion(state, 'v2').map((f) => f.id).sort(), ['list2', 'step2']);
  assert.deepEqual(framesOfVersion(state, 'v2', 'Detail'), []);
});

test('a preview that changed says so; a flow still only says it was re-captured, with how much', () => {
  assert.deepEqual(changeLabel(state.frames.list2!), { kind: 'changed', text: 'Changed' });
  assert.deepEqual(changeLabel(state.frames.step2!), { kind: 'recaptured', text: 'Re-captured · 0.4%' });
  assert.equal(changeLabel(state.frames.list1!), null);
});

test('shares read as plain percentages', () => {
  assert.equal(percent(0), '0%');
  assert.equal(percent(0.00003), '<0.01%');
  assert.equal(percent(0.0004), '0.04%');
  assert.equal(percent(0.0003), '0.03%');
  assert.equal(percent(0.014), '1.4%');
  assert.equal(percent(0.05), '5%');
  assert.equal(percent(0.37), '37%');
});

test('files read in words', () => {
  assert.equal(sourceLabel('tool'), 'Edited by the agent');
  assert.equal(sourceLabel('git'), 'Found by git');
  assert.equal(filesLabel(1), '1 file');
  assert.equal(filesLabel(3), '3 files');
});

test('changed since the last look: changed stills and new screens not seen; noisy flow stills left out', () => {
  const none = { has: () => false };
  const ids = (seen: { has(id: string): boolean }) => changedSinceLook(state, framesAsOf(state, 'lane'), seen).map((f) => f.id).sort();
  assert.deepEqual(ids(none), ['detail3', 'list2']);
  assert.deepEqual(ids({ has: (id) => id === 'list2' }), ['detail3']);
  // A flow still that changed a lot counts.
  const loud = replay(log([...ops, { type: 'frame.captured', frame: at('step3', 3, step, { source: 'flow', change: { fromFrameId: 'step2', boxes: [], ratio: 0.2 } }) }]));
  assert.ok(changedSinceLook(loud, framesAsOf(loud, 'lane'), none).some((f) => f.id === 'step3'));
});

test('what was seen is kept in storage, and the page works without it', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  const first = createSeenStore(storage);
  let heard = 0;
  first.subscribe(() => heard++);
  assert.equal(first.add(['a', 'b']), true);
  assert.equal(first.add(['a']), false);
  assert.equal(heard, 1);
  assert.ok(first.has('a') && !first.atOpen.has('a'));
  await new Promise((r) => setTimeout(r, 350));
  const second = createSeenStore(storage);
  assert.ok(second.has('b') && second.atOpen.has('b'));

  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  const off = createSeenStore(blocked);
  off.add(['x']);
  assert.ok(off.has('x'));
  const none = createSeenStore(null);
  none.add(['y']);
  assert.ok(none.has('y'));
});

test('times read in words', () => {
  const now = new Date(2026, 10, 22, 15, 0).getTime();
  assert.equal(timeAgo(now - 10_000, now), 'Just now');
  assert.equal(timeAgo(now - 4 * 60_000, now), '4 min ago');
  assert.equal(timeAgo(now - 3 * 3600_000, now), '3 h ago');
  assert.match(timeAgo(new Date(2026, 10, 21, 14, 3).getTime(), now, 'en-GB'), /^Yesterday 14:03$/);
  assert.match(timeAgo(new Date(2026, 10, 12, 9, 5).getTime(), now, 'en-GB'), /^12 Nov 09:05$/);
});
