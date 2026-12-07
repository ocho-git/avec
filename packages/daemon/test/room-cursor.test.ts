// The room cursors in the Mac's log: one per canvas, so a Mac sharing projects to several canvases copies each
// room's entries once, and a log from before counting by canvas carries on where it was.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { LogEntry } from '@avec/protocol';
import { Store } from '../src/store.ts';

const home = (t: { after: (f: () => void) => void }) => { const d = mkdtempSync(join(tmpdir(), 'avec-cursor-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const lane = (seq: number, id: string): LogEntry => ({ seq, at: seq, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: { id, title: id, platform: 'web', repoRoot: `/x/${id}`, branch: 'main', createdAt: 1, host: 'host_other', owner: 'p_other' } } });

test('two canvases keep their own cursor, and a new log for one starts only that one again', (t) => {
  const store = new Store(home(t));
  t.after(() => store.close());
  assert.ok(store.copyDown(lane(1, 'lane_a1'), 'cv_a'));
  assert.ok(store.copyDown(lane(2, 'lane_a2'), 'cv_a'));
  // Room B's first entry has a number room A has passed: it is still copied.
  assert.ok(store.copyDown(lane(1, 'lane_b1'), 'cv_b'));
  assert.equal(store.copyDown(lane(2, 'lane_a2'), 'cv_a'), undefined, 'one already copied is ignored');
  assert.deepEqual([store.roomHeadOf('cv_a'), store.roomHeadOf('cv_b')], [2, 1]);
  assert.equal(store.enterRoom('log_a', 'cv_a'), true, 'a first log id after entries says it moved');
  assert.equal(store.roomHeadOf('cv_a'), 0);
  assert.equal(store.roomHeadOf('cv_b'), 1);
  assert.equal(store.enterRoom('log_a', 'cv_a'), false);
});

test('cursors survive a restart, read from the log when their meta is missing', (t) => {
  const dir = home(t);
  let store = new Store(dir);
  store.copyDown(lane(5, 'lane_a'), 'cv_a');
  store.deleteMeta('roomHead:cv_a');
  store.close();
  store = new Store(dir);
  t.after(() => store.close());
  assert.equal(store.roomHeadOf('cv_a'), 5);
  assert.equal(store.roomHeadOf('cv_b'), 0);
});

test('a log from before counting by canvas carries on for the canvas it shared, and only that one', (t) => {
  const dir = home(t);
  let store = new Store(dir);
  store.enterRoom('log_old');
  store.copyDown(lane(7, 'lane_old'));
  store.setMeta('canvasId', 'cv_old');
  store.close();
  store = new Store(dir);
  t.after(() => store.close());
  assert.equal(store.enterRoom('log_old', 'cv_old'), false, 'the same room: nothing starts again');
  assert.equal(store.roomHeadOf('cv_old'), 7);
  assert.equal(store.copyDown(lane(7, 'lane_old'), 'cv_old'), undefined);
  assert.equal(store.roomHeadOf('cv_new'), 0);
});
