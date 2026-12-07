// A checkout's stills against its repository's base (compare.ts): equal screens add nothing to their row, a changed one
// says where, the base being on another Mac is read through the room's copy, and a newer base still compares again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { baseLane, differsFromBase, SAME_RATIO, type ElementRegion, type Frame, type Lane } from '@avec/protocol';
import { Comparisons, keep } from '../src/compare.ts';
import { FROM_ROOM, roomCopy } from '../src/share.ts';
import { Store } from '../src/store.ts';
import type { Lanes } from '../src/lanes.ts';

const me = 'host_me';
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
  const room = { fromRoom: async (path: string) => { asked.push(path); return roomPictures.get(path) ?? roomPictures.get(path.split('?')[0]!); } };
  const comparisons = new Comparisons(store, lanes, () => room, 20, 10);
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
  return { store, comparisons, lane, still, asked, roomPictures };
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
  const base = lane('lane_his', 'main', 'host_his'), mine = lane('lane_hers', 'main');
  const b1 = await still(base.id, await screen());
  const equal = await still(mine.id, await screen());
  await comparisons.idle();
  assert.ok(asked.some((p) => p.startsWith('images/') && p.includes('host=host_his')), 'his picture, as his Mac sent it');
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
  const base = lane('lane_main', 'main', 'host_his'), mine = lane('lane_b', 'feature');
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

test('regions not known on either side are unknown, not moved: the pixels alone say', async (t) => {
  const { store, comparisons, lane, still } = setup(t);
  const base = lane('lane_main', 'main', 'host_his'), mine = lane('lane_b', 'feature');
  const r = (identifier: string, x: number): ElementRegion => ({ identifier, kind: 'button', frame: { x, y: 15, width: 20, height: 10 } });
  await still(base.id, await screen());
  const f = await still(mine.id, await screen(), [r('order', 5)]);
  await comparisons.idle();
  assert.equal(said(store, f)?.moved, null, 'the base has none, and no details to read them from');
  assert.equal(differsFromBase(store.state, f), false, 'equal pixels: the same screen');
});

test('a base picture that could not be had says nothing, and is asked for again', async (t) => {
  const { store, comparisons, lane, still, asked, roomPictures } = setup(t);
  const base = lane('lane_main', 'main', 'host_his'), mine = lane('lane_b', 'feature');
  const b = await still(base.id, await screen());
  const kept = roomPictures.get(`images/${b.image.hash}`)!;
  roomPictures.delete(`images/${b.image.hash}`);
  const f = await still(mine.id, await screen());
  await comparisons.idle();
  assert.equal(said(store, f), undefined, 'no comparison without the base picture');
  roomPictures.set(`images/${b.image.hash}`, kept);
  for (let i = 0; i < 50 && !said(store, f); i++) { await new Promise((r) => setTimeout(r, 20)); await comparisons.idle(); }
  assert.equal(said(store, f)?.ratio, 0, 'compared once the room has it');
  assert.ok(asked.filter((p) => p.startsWith(`images/${b.image.hash}`)).length >= 2);
});

test('a hash or host that is not one is never put in a room address', async (t) => {
  const { store, comparisons, lane, still, asked } = setup(t);
  const base = lane('lane_main', 'main', 'host_his'), mine = lane('lane_b', 'feature');
  await still(base.id, await screen());
  // A Mac's lane with a host that is not one, and stills whose hashes are paths.
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...store.state.lanes[base.id]!, host: 'host_his/../../api' } });
  await still(mine.id, await screen());
  await comparisons.idle();
  assert.ok(asked.every((p) => FROM_ROOM.test(p)), JSON.stringify(asked));
  for (const bad of ['images/../../api/hosts', 'images/' + 'a'.repeat(32) + '?host=host_x#y', 'images/' + 'a'.repeat(32) + '?host=host_his&x=1', 'details/' + 'a'.repeat(31) + '/', 'api/canvases']) assert.equal(FROM_ROOM.test(bad), false, bad);
  assert.equal(FROM_ROOM.test(`images/${'a'.repeat(32)}?host=host_his`), true);
});

test('a base picture of another size is not decoded: changed all over', async (t) => {
  const { store, comparisons, lane, still, roomPictures } = setup(t);
  const base = lane('lane_main', 'main', 'host_his'), mine = lane('lane_b', 'feature');
  const b = await still(base.id, await screen());
  roomPictures.set(`images/${b.image.hash}`, await sharp({ create: { width: 9000, height: 9000, channels: 3, background: '#fff' } }).webp().toBuffer());
  const f = await still(mine.id, await screen());
  await comparisons.idle();
  assert.equal(said(store, f), undefined, 'larger than any still: refused');
  // That picture is not asked for again; his next still, at another size, is not decoded either.
  const b2 = await still(base.id, await screen(14));
  roomPictures.set(`images/${b2.image.hash}`, await roomCopy(sharp(await screen()).resize(100, 80), 100));
  const g = await still(mine.id, await screen(12));
  await comparisons.idle();
  assert.deepEqual(said(store, g)?.boxes, [{ x: 0, y: 0, width: 120, height: 80 }]);
  assert.equal(said(store, g)?.ratio, 1);
});

test('a few stray pixels are the same screen; the threshold is one in ten thousand', async (t) => {
  const { store, lane, still } = setup(t);
  const base = lane('lane_main', 'main'), mine = lane('lane_b', 'feature');
  const b = await still(base.id, await screen());
  const f = await still(mine.id, await screen(11));
  const say = (ratio: number) => store.append({ kind: 'system' }, { type: 'frame.compared', laneId: mine.id, frameId: f.id, baseFrameId: b.id, ratio, boxes: [], moved: null });
  assert.equal(SAME_RATIO, 0.0001);
  say(0.00009);
  assert.equal(differsFromBase(store.state, f), false);
  say(0.001);
  assert.equal(differsFromBase(store.state, f), true);
});

test('the base is the main checkout the room saw first, whatever date a Mac gives its lane', (t) => {
  const { store, lane } = setup(t);
  const his = lane('lane_his', 'main', 'host_his');
  const backdated = { ...lane('lane_eve', 'main', 'host_eve'), createdAt: 0 };
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: backdated });
  assert.equal(baseLane(store.state, 'cv_kitchen')?.id, backdated.id, 'not seen by the room: by date, as on one Mac');
  store.copyDown({ seq: 1, at: 1000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: his.id } });
  store.copyDown({ seq: 2, at: 2000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: backdated.id } });
  assert.equal(baseLane(store.state, 'cv_kitchen')?.id, his.id, 'seen first');
  store.copyDown({ seq: 3, at: 1, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: backdated.id } });
  assert.equal(baseLane(store.state, 'cv_kitchen')?.id, his.id, 'the first time counts');
  store.copyDown({ seq: 4, at: 1, actor: { kind: 'person', id: 'p_eve', name: 'Eve' }, op: { type: 'lane.seen', laneId: backdated.id } } as never);
  assert.equal(store.state.seenAt?.[backdated.id], 2000, 'only the room says it');
});

test('the room dating a checkout, or taking its date away, compares this Mac’s stills again', async (t) => {
  const { store, comparisons, lane, still } = setup(t);
  const eve = lane('lane_eve', 'main', 'host_eve'), his = lane('lane_his', 'main', 'host_his'), mine = lane('lane_b', 'feature');
  await still(eve.id, await screen(10, '#cc2200'));
  await still(his.id, await screen());
  store.copyDown({ seq: 1, at: 1000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: eve.id } });
  const f = await still(mine.id, await screen());
  await comparisons.idle();
  assert.ok(said(store, f)!.ratio > 0, 'against Eve’s, the only dated one');
  // Eve's lane leaves main: the base is the next dated one, and hers is compared again without anything else.
  store.copyDown({ seq: 2, at: 2000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: his.id } });
  store.copyDown({ seq: 3, at: 3000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: eve.id, cleared: true } });
  await comparisons.idle();
  assert.equal(said(store, f)?.ratio, 0, 'against his now');
  assert.equal(differsFromBase(store.state, f), false);
});

test('a missing base picture is asked for once for every still that shares it; one that is not a picture is never retried', async (t) => {
  const { store, comparisons, lane, still, asked, roomPictures } = setup(t);
  const base = lane('lane_main', 'main', 'host_his'), a = lane('lane_a', 'a'), b = lane('lane_b', 'b');
  const shot = await still(base.id, await screen());
  roomPictures.delete(`images/${shot.image.hash}`);
  await still(a.id, await screen());
  await still(b.id, await screen());
  await comparisons.idle();
  assert.equal(asked.filter((p) => p.startsWith(`images/${shot.image.hash}`)).length, 1, 'the second still did not ask again at once');
  // A base whose hash is not one: nothing is asked, now or later.
  store.append({ kind: 'system' }, { type: 'frame.captured', frame: { ...shot, id: 'f_badhash', image: { ...shot.image, hash: 'not-a-hash' } } } as never);
  const before = asked.length;
  await new Promise((r) => setTimeout(r, 120));
  await comparisons.idle();
  assert.ok(asked.slice(before).every((p) => !p.includes('not-a-hash')));
});

test('a base that flips is compared once it settles, and a picture compared before is not fetched again', async (t) => {
  const { store, comparisons, lane, still, asked } = setup(t);
  const his = lane('lane_his', 'main', 'host_his'), eve = lane('lane_eve', 'main', 'host_eve'), mine = lane('lane_b', 'feature');
  const hisShot = await still(his.id, await screen());
  await still(eve.id, await screen(10, '#cc2200'));
  let n = 0;
  const date = (laneId: string, cleared?: true) => store.copyDown({ seq: ++n, at: 1000 + n, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId, ...(cleared ? { cleared } : {}) } });
  date(his.id); date(eve.id);
  const f = await still(mine.id, await screen());
  await comparisons.idle();
  assert.equal(said(store, f)?.baseFrameId, hisShot.id);
  const fetched = () => asked.filter((p) => p.startsWith('images/')).length;
  const before = fetched();
  // His lane leaves main and comes back, again and again: Eve's is the base in between, then his again.
  for (let i = 0; i < 5; i++) { date(his.id, true); date(his.id); }
  await comparisons.idle();
  assert.ok(fetched() - before <= 1, `fetched ${fetched() - before} times for ten flips`);
  // Back to his: the result kept from before, nothing fetched.
  date(eve.id, true);
  const now = fetched();
  date(his.id, true); date(his.id);
  await comparisons.idle();
  assert.equal(fetched(), now, 'his picture again: compared from what was kept');
});

test('a picture is kept by the Mac that sent it: one Mac’s bad bytes under a hash do not spoil another’s', async (t) => {
  const { store, comparisons, lane, still, roomPictures } = setup(t);
  const eve = lane('lane_eve', 'main', 'host_eve'), his = lane('lane_his', 'main', 'host_his'), mine = lane('lane_b', 'feature');
  const hisShot = await still(his.id, await screen());
  const hash = hisShot.image.hash;
  // Eve claims his hash, and the room hands out whatever she sent under it.
  roomPictures.set(`images/${hash}?host=host_eve`, Buffer.from('not a picture'));
  store.append({ kind: 'system' }, { type: 'frame.captured', frame: { ...hisShot, id: 'f_eve_same', laneId: eve.id, versionId: 'v_eve' } });
  store.copyDown({ seq: 1, at: 1000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: eve.id } });
  store.copyDown({ seq: 2, at: 2000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: his.id } });
  const f = await still(mine.id, await screen());
  await comparisons.idle();
  assert.equal(said(store, f), undefined, 'her bytes are no picture: nothing said');
  // Her lane leaves main: his is the base, with the same hash, and it compares.
  store.copyDown({ seq: 3, at: 3000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: eve.id, cleared: true } });
  await comparisons.idle();
  assert.equal(said(store, f)?.baseFrameId, hisShot.id);
  assert.equal(said(store, f)?.ratio, 0);
});

test('lanes that never stop moving cannot hold off a comparison past the longest wait', async (t) => {
  const { store, comparisons, lane, still } = setup(t);
  const eve = lane('lane_eve', 'main', 'host_eve'), his = lane('lane_his', 'main', 'host_his'), mine = lane('lane_b', 'feature');
  await still(eve.id, await screen(10, '#cc2200'));
  const hisShot = await still(his.id, await screen());
  let n = 0;
  store.copyDown({ seq: ++n, at: 1000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: eve.id } });
  const f = await still(mine.id, await screen());
  await comparisons.idle();
  assert.ok(said(store, f)!.ratio > 0);
  store.copyDown({ seq: ++n, at: 2000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: his.id } });
  store.copyDown({ seq: ++n, at: 3000, actor: { kind: 'system' }, op: { type: 'lane.seen', laneId: eve.id, cleared: true } });
  // Some lane in the repository moves every 4 ms, quicker than the 10 ms quiet wait, for 300 ms.
  const end = Date.now() + 300;
  let compared = false;
  while (Date.now() < end) {
    store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...mine, title: `Kitchen ${++n}` } });
    await new Promise((r) => setTimeout(r, 4));
    if (said(store, f)?.baseFrameId === hisShot.id) { compared = true; break; }
  }
  assert.ok(compared, 'compared against his while lanes kept moving');
});

test('a fault reading this Mac’s own picture is this Mac’s: the base picture is not marked bad', async (t) => {
  const { store, comparisons, lane, still } = setup(t);
  const his = lane('lane_his', 'main', 'host_his'), a = lane('lane_a', 'a'), b = lane('lane_b', 'b');
  const hisShot = await still(his.id, await screen());
  const broken = await still(a.id, Buffer.from('not a png either'));
  await comparisons.idle();
  assert.equal(said(store, broken), undefined);
  const f = await still(b.id, await screen());
  await comparisons.idle();
  assert.equal(said(store, f)?.baseFrameId, hisShot.id, 'his picture is still compared');
  assert.equal(said(store, f)?.ratio, 0);
});

test('what is kept about pictures is trimmed, the oldest first', () => {
  const marks = new Set(Array.from({ length: 503 }, (_, i) => `host_a/${i}`));
  keep(marks, 500);
  assert.deepEqual([marks.size, marks.has('host_a/2'), marks.has('host_a/3'), marks.has('host_a/502')], [500, false, true, true]);
  const waits = new Map(Array.from({ length: 3 }, (_, i) => [`k${i}`, i] as const));
  keep(waits, 1);
  assert.deepEqual([...waits.keys()], ['k2']);
  // Set again, a key counts as new: the oldest is the one not touched since.
  const results = new Map([['a', 1], ['b', 2], ['c', 3]]);
  results.set('a', 4);
  keep(results, 2, 'a');
  assert.deepEqual([...results], [['c', 3], ['a', 4]]);
  const seen = new Set(['a', 'b', 'c']);
  keep(seen, 2, 'a');
  assert.deepEqual([...seen], ['c', 'a']);
});
