// A still's regions and change boxes are kept beside the log, and other sizes go in a group at a time.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { framesOf, type Frame } from '@avec/protocol';
import { Store } from '../src/store.ts';
import { forLog, grouped } from '../src/capture/stills.ts';

const region = { kind: 'Button', label: 'Menu', identifier: 'Home.menu', frame: { x: 16, y: 70, width: 44, height: 44 } };
const frame = (id: string, size?: string, extra: Partial<Frame> = {}): Frame => ({
  id, laneId: 'lane_aaaaaaaa', versionId: 'v_aaaaaaaa', source: 'preview', title: 'Home', sourceFile: 'App/Home.swift', sizePreview: true,
  subject: { screenId: 'Home', stateId: 'list', appearance: 'light', ...(size ? { size } : {}) },
  image: { hash: id.padEnd(32, '0').replace(/[^0-9a-f]/g, 'a').slice(0, 32), width: 402, height: 874, scale: 1 }, regions: [region], capturedAt: 1, ...extra,
});

test('a still goes into the log without its regions and change boxes, and reads back whole, after a restart too', () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-details-'));
  try {
    const store = new Store(home);
    const still = frame('f_aaaaaaa1', undefined, { change: { fromFrameId: 'f_old00000', boxes: [{ x: 1, y: 2, width: 3, height: 4 }], ratio: 0.1 } });
    const entry = store.append({ kind: 'system' }, { type: 'frame.captured', frame: forLog(store, still) });
    const logged = (entry.op as { frame: Frame }).frame;
    assert.deepEqual([logged.regions, logged.change?.boxes], [[], []], 'the entry carries neither');
    assert.match(logged.details!, /^[0-9a-f]{32}$/);
    assert.ok(JSON.stringify(entry.op).length < 600, `a few hundred bytes (${JSON.stringify(entry.op).length})`);
    assert.deepEqual(store.state.frames[still.id]!.regions, [region], 'read here as before');
    assert.deepEqual(store.state.frames[still.id]!.change!.boxes, still.change!.boxes);
    store.close();
    const again = new Store(home);
    assert.deepEqual(again.state.frames[still.id]!.regions, [region], 'and after a restart');
    again.close();
    // Nothing to keep beside it: the frame goes in as it is.
    assert.equal(forLog(new Store(home), { ...still, regions: [], change: undefined }).details, undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('other sizes are one entry that gives back the frames it was made from, with one moment for all', () => {
  const frames = [frame('f_aaaaaaa1', 'iPhone SE 3'), frame('f_aaaaaaa2', 'iPhone Air', { change: { fromFrameId: 'f_old00000', boxes: [], ratio: 0.2 } }), frame('f_aaaaaaa3', 'iPhone 18 Pro Max', { capturedAt: 2 })];
  const op = grouped(frames);
  assert.equal(op.type, 'frames.captured');
  assert.deepEqual(framesOf(op), frames.map((f) => ({ ...f, capturedAt: 2 })), 'the moment they went in together');
  assert.equal((op as { common: Partial<Frame> }).common.capturedAt, 2);
  const common = (op as { common: Partial<Frame> }).common;
  assert.equal(common.title, 'Home', 'what they share is said once');
  assert.equal(common.subject?.size, undefined);
  assert.equal((op as { frames: Partial<Frame>[] }).frames[0]!.title, undefined);
  assert.deepEqual(grouped([frames[0]!]), { type: 'frame.captured', frame: frames[0] }, 'one alone is a frame.captured');
});
