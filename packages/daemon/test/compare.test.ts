// A checkout's stills against its repository's base (compare.ts): equal screens add nothing to their row, a changed one
// says where, the base being on another Mac is read through the room's copy, and a newer base still compares again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { differsFromBase, type ElementRegion, type Frame, type Lane } from '@avec/protocol';
import { Comparisons } from '../src/compare.ts';
import { roomCopy } from '../src/share.ts';
import { Store } from '../src/store.ts';
import type { Lanes } from '../src/lanes.ts';

const me = 'h_me';
/** A screen of 120 by 80 pixels at 2x: white, with a dark button that `at` moves along. */
async function screen(at = 10, colour = '#223344'): Promise<Buffer> {
  const button = await sharp({ create: { width: 40, height: 20, channels: 3, background: colour } }).png().toBuffer();
  return sharp({ create: { width: 120, height: 80, channels: 3, background: '#ffffff' } }).composite([{ input: button, left: at, top: 30 }]).png().toBuffer();
}
function setup(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'avec-compare-'));
  const store = new Store(home);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const lanes = { isLocal: (l: Lane) => !l.host || l.host === me } as unknown as Lanes;
  const roomPictures = new Map<string, Buffer>();
  const asked: string[] = [];
  const room = { fromRoom: async (path: string) => { asked.push(path); return roomPictures.get(path.split('?')[0]!); } };
  const comparisons = new Comparisons(store, lanes, () => room);
  store.subscribe(comparisons.saw);
  t.after(() => comparisons.stop());
  let n = 0;
  const lane = (id: string, branch: string, host?: string): Lane => {
    const l: Lane = { id, title: 'Kitchen', platform: 'web', repoRoot: `/r/${id}`, branch, owner: 'p_x', createdAt: ++n, repo: 'cv_kitchen', ...(host ? { host } : {}) };
    store.append({ kind: 'system' }, { type: 'lane.registered', lane: l });
    return l;
  };
  /** A still of Home on the lane: kept here when the lane is this Mac's, else only in the room (as its copy). */
  const still = async (laneId: string, png: Buffer, regions: ElementRegion[] = []): Promise<Frame> => {
    const local = lanes.isLocal(store.state.lanes[laneId]!);
    const hash = local ? store.putImage(png) : `${'f'.repeat(30)}${String(++n).padStart(2, '0')}`;
    if (!local) roomPictures.set(`images/${hash}`, await roomCopy(sharp(png), 120));
    const frame: Frame = { id: `f_${laneId}_${++n}`, laneId, versionId: `v_${laneId}`, subject: { screenId: 'Home', stateId: 'desktop' }, source: 'web', title: 'Desktop', image: { hash, width: 120, height: 80, scale: 2 }, regions, capturedAt: n };
    store.append({ kind: 'system' }, { type: 'frame.captured', frame });
    return frame;
  };
  return { store, comparisons, lane, still, asked };
}
const said = (store: Store, frame: Frame) => store.state.compared?.[frame.id];

test('two checkouts on this Mac: an equal screen adds nothing, a changed one says where, in points', async (t) => {
  const { store, comparisons, lane, still } = setup(t);
  const base = lane('lane_main', 'main'), branch = lane('lane_port', 'anna/port');
  const b1 = await still(base.id, await screen());
  const same = await still(branch.id, await screen());
  await comparisons.idle();
  assert.equal(said(store, same)?.ratio, 0, 'the same picture');
  assert.equal(said(store, same)?.baseFrameId, b1.id);
  assert.equal(differsFromBase(store.state, same), false);
  const moved = await still(branch.id, await screen(60));
  await comparisons.idle();
  const c = said(store, moved)!;
  assert.ok(c.ratio > 0 && c.boxes.length > 0, JSON.stringify(c));
  assert.ok(c.boxes.every((b) => b.x + b.width <= 60 && b.y + b.height <= 40), 'boxes in points of a 60 by 40 screen');
  assert.equal(differsFromBase(store.state, moved), true);
  assert.equal(said(store, b1), undefined, 'the base is never compared with itself');
});

test('a base on another Mac is read from the room’s copy: an equal screen still compares equal', async (t) => {
  const { store, comparisons, lane, still, asked } = setup(t);
  const base = lane('lane_his', 'main', 'h_his'), mine = lane('lane_hers', 'main');
  const b1 = await still(base.id, await screen());
  const equal = await still(mine.id, await screen());
  await comparisons.idle();
  assert.ok(asked.some((p) => p.startsWith('images/') && p.includes('host=h_his')), 'his picture, as his Mac sent it');
  assert.equal(said(store, equal)?.ratio, 0, 'packed the same way, the same screen matches');
  assert.equal(differsFromBase(store.state, equal), false);
  // His newer still is a new base: hers is compared again, and now differs.
  const b2 = await still(base.id, await screen(10, '#cc2200'));
  await comparisons.idle();
  assert.equal(said(store, equal)?.baseFrameId, b2.id);
  assert.ok(said(store, equal)!.ratio > 0);
  assert.equal(differsFromBase(store.state, equal), true);
  void b1;
});

test('regions that moved or are only in one still are named; a picture the room does not have is not guessed', async (t) => {
  const { store, comparisons, lane, still } = setup(t);
  const base = lane('lane_main', 'main', 'h_his'), mine = lane('lane_b', 'feature');
  const r = (identifier: string, x: number): ElementRegion => ({ identifier, kind: 'button', frame: { x, y: 15, width: 20, height: 10 } });
  await still(base.id, await screen(), [r('order', 5), r('cancel', 40)]);
  const f = await still(mine.id, await screen(), [r('order', 30), r('help', 0)]);
  await comparisons.idle();
  assert.deepEqual(said(store, f)?.moved, ['cancel', 'help', 'order']);
  assert.equal(differsFromBase(store.state, f), true, 'same pixels, but its elements moved');
  // A base still whose picture the room never got: nothing is said, and the row shows hers until it can be compared.
  store.append({ kind: 'system' }, { type: 'frame.captured', frame: { ...store.state.frames[f.id]!, id: 'f_gone', laneId: base.id, image: { hash: '0'.repeat(32), width: 120, height: 80, scale: 2 } } });
  await comparisons.idle();
  assert.notEqual(said(store, f)?.baseFrameId, 'f_gone');
  assert.equal(differsFromBase(store.state, f), true);
});
