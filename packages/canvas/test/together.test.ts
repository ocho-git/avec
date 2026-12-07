import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, emptyState, type Actor, type Frame, type Lane, type Op } from '@avec/protocol';
import { checkoutFrames, liveAmong, sharedCheckouts } from '../src/model/together.ts';

const sys: Actor = { kind: 'system' };
function canvas() {
  const state = emptyState();
  let seq = 0;
  const log = (op: Op, actor: Actor = sys) => apply(state, { seq: ++seq, at: seq, actor, op });
  const lane = (id: string, owner: string, branch: string, extra: Partial<Lane> = {}): Lane => {
    const l: Lane = { id, title: 'Kitchen', platform: 'web', repoRoot: id, branch, owner, createdAt: seq + 1, repo: 'cv_kitchen', ...extra };
    log({ type: 'lane.registered', lane: l });
    return l;
  };
  const still = (laneId: string, screenId: string, hash: string): Frame => {
    const frame: Frame = { id: `f_${laneId}_${screenId}_${seq + 1}`, laneId, versionId: `v_${laneId}`, subject: { screenId }, source: 'web', title: screenId, image: { hash: hash.repeat(32), width: 2, height: 2, scale: 1 }, regions: [], capturedAt: seq };
    log({ type: 'frame.captured', frame });
    return frame;
  };
  return { state, log, lane, still };
}
const names = (id: string) => ({ p_jip: 'Jip', p_anna: 'Anna' })[id] ?? 'Someone';

test('by screen: the base’s stills, and a variant only where a checkout’s differs', () => {
  const { state, log, lane, still } = canvas();
  const his = lane('lane_his', 'p_jip', 'main');
  const hers = lane('lane_hers', 'p_anna', 'main');
  const port = lane('lane_port', 'p_anna', 'anna/port');
  const [home, menu] = [still(his.id, 'Home', 'a'), still(his.id, 'Menu', 'b')];
  still(hers.id, 'Home', 'a'); // the same picture: never a variant
  const herMenu = still(hers.id, 'Menu', 'c');
  const portHome = still(port.id, 'Home', 'd');
  log({ type: 'frame.compared', laneId: hers.id, frameId: herMenu.id, baseFrameId: menu.id, ratio: 0.3, boxes: [], moved: [] });
  log({ type: 'frame.compared', laneId: port.id, frameId: portHome.id, baseFrameId: home.id, ratio: 0, boxes: [], moved: [] });
  assert.equal(sharedCheckouts(state, hers).length, 3);
  const rows = checkoutFrames(state, hers, 'screens', names)!;
  assert.deepEqual(rows.map((f) => [f.laneId, f.subject.screenId, f.title]), [['lane_his', 'Home', 'Home'], ['lane_his', 'Menu', 'Menu'], ['lane_hers', 'Menu', 'Menu · Anna']], 'the base first, from his checkout on main whoever opens it');
  // Every checkout's, titled by whose it is and its branch.
  assert.deepEqual(checkoutFrames(state, hers, 'all', names)!.map((f) => f.title), ['Home', 'Menu', 'Home · Anna', 'Menu · Anna', 'Home · Anna · anna/port']);
  assert.equal(checkoutFrames(state, hers, 'one', names), undefined, 'one checkout: today’s view');
  // Not compared yet (or by an older Mac): shown until it is.
  const fresh = still(port.id, 'Menu', 'e');
  assert.ok(checkoutFrames(state, his, 'screens', names)!.some((f) => f.id === fresh.id));
  // A project alone in its repository keeps today’s view.
  const solo = lane('lane_solo', 'p_jip', 'main', { repo: 'cv_other' });
  assert.equal(checkoutFrames(state, solo, 'screens', names), undefined);
  // Its own Mac's word only: a person cannot say a still matches.
  log({ type: 'frame.compared', laneId: port.id, frameId: fresh.id, baseFrameId: menu.id, ratio: 0, boxes: [], moved: [] }, { kind: 'person', id: 'p_jip', name: 'Jip' });
  assert.equal(state.compared?.[fresh.id], undefined);
});

test('by screen, this checkout’s live pages take the place of its own stills only', () => {
  const f = (id: string, laneId: string, screenId: string) => ({ id, laneId, subject: { screenId } }) as never;
  const rows = [f('b1', 'base', 'Home'), f('m1', 'mine', 'Home'), f('b2', 'base', 'Cart')];
  const live = [f('web_home', 'mine', 'Home'), f('web_cart', 'mine', 'Cart'), f('web_new', 'mine', 'New')];
  assert.deepEqual(liveAmong(rows, 'mine', live).map((x: { id: string }) => x.id), ['b1', 'web_home', 'b2', 'web_new']);
});
