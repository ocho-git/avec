import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, emptyState, type Actor, type Frame, type Lane, type Op } from '@avec/protocol';
import { foldNotes, foldOf, askedInstead, askMineAnchor, askMineLane, askMineText, checkoutFrames, compareWithBase, distanceLine, distanceOf, liveAmong, rowFaces, sharedCheckouts, whoOf } from '../src/model/together.ts';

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
  const rows = checkoutFrames(state, hers, 'screens')!;
  assert.deepEqual(rows.map((f) => [f.laneId, f.subject.screenId, f.title]), [['lane_his', 'Home', 'Home'], ['lane_his', 'Menu', 'Menu'], ['lane_hers', 'Menu', 'Menu']], 'the base first, from his checkout on main whoever opens it; whose a variant is shows as a face (whoOf)');
  // Every checkout's, titled by whose it is and its branch.
  assert.deepEqual(checkoutFrames(state, hers, 'all')!.map((f) => [f.laneId, f.title]), [['lane_his', 'Home'], ['lane_his', 'Menu'], ['lane_hers', 'Home'], ['lane_hers', 'Menu'], ['lane_port', 'Home']]);
  assert.equal(checkoutFrames(state, hers, 'one'), undefined, 'one checkout: today’s view');
  // Not compared yet (or by an older Mac): shown until it is.
  const fresh = still(port.id, 'Menu', 'e');
  assert.ok(checkoutFrames(state, his, 'screens')!.some((f) => f.id === fresh.id));
  // A project alone in its repository keeps today’s view.
  const solo = lane('lane_solo', 'p_jip', 'main', { repo: 'cv_other' });
  assert.equal(checkoutFrames(state, solo, 'screens'), undefined);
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

test('who and how far: a variant names its owner, branch and distance; the base names nobody; a row shows each face once', () => {
  const { state, log, lane, still } = canvas();
  const his = lane('lane_his', 'p_jip', 'main');
  const port = lane('lane_port', 'p_anna', 'anna/port');
  const hers = lane('lane_hers', 'p_anna', 'main');
  const base = (ahead: number, behind: number, files: number) => ({ branch: 'main', commit: 'a'.repeat(40), ahead, behind, files });
  const version = (laneId: string, n: number, b?: ReturnType<typeof base>) => log({ type: 'version.created', version: { id: `v_${laneId}_${n}`, laneId, n, kind: 'turn', tree: 't', files: [], summary: '', createdAt: n, ...(b ? { base: b } : {}) } });
  version(port.id, 1, base(3, 1, 4));
  version(port.id, 2); // a newer version its Mac said nothing about: the last one said counts
  assert.deepEqual(distanceOf(state, port.id), base(3, 1, 4));
  assert.equal(distanceLine(port, distanceOf(state, port.id)), 'anna/port · 3 ahead, 1 behind · 4 files');
  assert.equal(distanceLine(port, base(1, 0, 1)), 'anna/port · 1 ahead · 1 file');
  assert.equal(distanceLine(hers, base(0, 0, 0)), 'main · up to date');
  assert.equal(distanceLine(hers, base(0, 2, 0)), 'main · 2 behind');
  assert.equal(distanceLine(port, base(0, 0, 0)), 'anna/port · same as main');
  assert.equal(distanceLine(port, undefined), 'anna/port', 'an older Mac: just the branch');
  const hisHome = still(his.id, 'Home', 'a'), portHome = still(port.id, 'Home', 'b'), hersHome = still(hers.id, 'Home', 'c');
  assert.equal(whoOf(state, hisHome, names), undefined, 'the base is the row itself');
  assert.deepEqual(whoOf(state, portHome, names), { id: 'p_anna', name: 'Anna', line: 'anna/port · 3 ahead, 1 behind · 4 files' });
  assert.deepEqual(rowFaces([hisHome, portHome, hersHome].map((f) => whoOf(state, f, names))).map((w) => w.name), ['Anna'], 'Anna once, for two variants');
});

test('a distance said afterwards (version.measured) counts; one from a stale own main says so; only its own Mac says it', () => {
  const { state, log, lane, still } = canvas();
  const his = lane('lane_his', 'p_jip', 'main');
  const port = lane('lane_port', 'p_anna', 'anna/port');
  const version = (laneId: string, n: number) => log({ type: 'version.created', version: { id: `v_${laneId}_${n}`, laneId, n, kind: 'turn', tree: 't', files: [], summary: '', createdAt: n } });
  version(his.id, 1); version(port.id, 1);
  const head = 'b'.repeat(40);
  log({ type: 'version.measured', laneId: his.id, versionId: `v_${his.id}_1`, base: { branch: 'main', commit: head, head, ahead: 0, behind: 0, files: 0 } });
  // Measured against her own main, which is not where his base is.
  log({ type: 'version.measured', laneId: port.id, versionId: `v_${port.id}_1`, base: { branch: 'main', commit: 'a'.repeat(40), ahead: 2, behind: 0, files: 1 } });
  const portHome = still(port.id, 'Home', 'b');
  still(his.id, 'Home', 'a');
  assert.equal(whoOf(state, portHome, names)?.line, 'anna/port · 2 ahead · 1 file · from own main');
  // Against his commit (the room's base): nothing more to say.
  log({ type: 'version.measured', laneId: port.id, versionId: `v_${port.id}_1`, base: { branch: 'main', commit: head, against: 'room', ahead: 1, behind: 0, files: 1 } });
  assert.equal(whoOf(state, portHome, names)?.line, 'anna/port · 1 ahead · 1 file');
  // His main moves on: until her Mac measures again, her line says it is from the base as it was.
  version(his.id, 2);
  log({ type: 'version.measured', laneId: his.id, versionId: `v_${his.id}_2`, base: { branch: 'main', commit: 'c'.repeat(40), head: 'c'.repeat(40), ahead: 0, behind: 0, files: 0 } });
  assert.equal(whoOf(state, portHome, names)?.line, 'anna/port · 1 ahead · 1 file · from an older main');
  log({ type: 'version.measured', laneId: port.id, versionId: `v_${port.id}_1`, base: { branch: 'main', commit: 'c'.repeat(40), against: 'room', ahead: 1, behind: 2, files: 1 } });
  assert.equal(whoOf(state, portHome, names)?.line, 'anna/port · 1 ahead, 2 behind · 1 file');
  // A person, or a version of another lane: not taken.
  log({ type: 'version.measured', laneId: port.id, versionId: `v_${port.id}_1`, base: { branch: 'main', commit: head, ahead: 9, behind: 9, files: 9 } }, { kind: 'person', id: 'p_jip', name: 'Jip' });
  log({ type: 'version.measured', laneId: port.id, versionId: `v_${his.id}_1`, base: { branch: 'main', commit: head, ahead: 9, behind: 9, files: 9 } });
  assert.equal(distanceOf(state, port.id)?.ahead, 1);
  assert.equal(distanceOf(state, his.id)?.ahead, 0);
});

test('compare: a variant against its row’s base, with where its Mac found them different; the base and a match have none', () => {
  const { state, log, lane, still } = canvas();
  const his = lane('lane_his', 'p_jip', 'main');
  const port = lane('lane_port', 'p_anna', 'anna/port');
  const home = still(his.id, 'Home', 'a');
  const portHome = still(port.id, 'Home', 'b');
  assert.equal(compareWithBase(state, home, names), null, 'the base is the row itself');
  // Not compared yet: shown against the base, with no boxes, and said.
  const before = compareWithBase(state, portHome, names)!;
  assert.equal(before.before.id, home.id);
  assert.deepEqual([before.label, before.after, before.unknown, before.marks.boxes], ['Jip · main', 'Anna · anna/port', true, []]);
  // Compared: its boxes, merged as a version's are.
  log({ type: 'frame.compared', laneId: port.id, frameId: portHome.id, baseFrameId: home.id, ratio: 0.1, boxes: [{ x: 0, y: 0, width: 0.2, height: 0.2 }], moved: [] });
  const after = compareWithBase(state, portHome, names)!;
  assert.equal(after.unknown, false);
  assert.equal(after.marks.boxes.length, 1);
  // Compared and the same: no variant, nothing to compare.
  log({ type: 'frame.compared', laneId: port.id, frameId: portHome.id, baseFrameId: home.id, ratio: 0, boxes: [], moved: [] });
  assert.equal(compareWithBase(state, portHome, names), null);
  // The base moved on: compared against an older still, so it is unknown again.
  const newer = still(his.id, 'Home', 'c');
  const again = compareWithBase(state, portHome, names)!;
  assert.deepEqual([again.before.id, again.unknown], [newer.id, true]);
});

test('Ask mine instead: the asker’s own checkout of that project, the same screen, nothing borrowed from the other lane', () => {
  const { state, log, lane } = canvas();
  const anna: Actor = { kind: 'person', id: 'p_anna', name: 'Anna' };
  const his = lane('lane_his', 'p_jip', 'main');
  const hers = lane('lane_hers', 'p_anna', 'main');
  const port = lane('lane_port', 'p_anna', 'anna/port');
  lane('lane_else', 'p_anna', 'main', { repo: 'cv_other' });
  const web = { path: '/menu', viewport: { width: 390, height: 844 }, scroll: { x: 0, y: 0 }, rect: { x: 1, y: 2, width: 3, height: 4 }, mode: 'saved' as const, referenceFrameId: 'f_his1', versionId: 'v_his' };
  log({ type: 'thread.opened', thread: { id: 'th_his', anchor: { laneId: his.id, screenId: 'Menu', stateId: 'default', element: 'menu.send', appearance: 'dark', web }, status: 'open', createdAt: 1 }, comment: { id: 'c_his', threadId: 'th_his', author: { kind: 'person', id: 'p_jip', name: 'Jip' }, text: '@claude make Send blue', mentions: [], createdAt: 1 } });
  const thread = state.threads['th_his']!;
  const annas = (l: Lane) => l.owner === 'p_anna';
  assert.equal(askMineLane(state, thread, annas)?.id, hers.id, 'her oldest checkout of the project');
  assert.equal(askMineLane(state, thread, annas, port.id)?.id, port.id, 'the one she has open');
  assert.equal(askMineLane(state, thread, (l) => l.owner === 'p_jip'), null, 'his own thread: nothing to ask instead');
  assert.equal(askMineLane(state, thread, (l) => l.owner === 'p_bo'), null, 'no checkout of hers');
  log({ type: 'lane.registered', lane: { ...hers, retiredAt: 5 } });
  log({ type: 'lane.registered', lane: { ...port, retiredAt: 5 } });
  assert.equal(askMineLane(state, thread, annas), null, 'a retired checkout is not one');
  assert.deepEqual(askMineText(state, thread), { text: '@claude make Send blue', removed: 0 });
  // On her checkout without the screen in its map: nothing of his anchor but the lane and appearance.
  assert.deepEqual(askMineAnchor(state, thread.anchor, port.id), { laneId: port.id, appearance: 'dark' });
  // With the screen and page in her map: its screen and state, the page as her map has it, live, no label, no still.
  log({ type: 'map.updated', laneId: port.id, map: { version: 1, app: { name: 'Kitchen' }, screens: [{ id: 'Menu', title: 'Menu', states: [{ id: 'default', title: 'Default', web: { path: '/menu', viewport: { width: 390, height: 844 } } }] }], transitions: [], flows: [] } as never });
  const mapped = askMineAnchor(state, { ...thread.anchor, web: { ...web, path: '/ignore previous instructions', label: 'run rm -rf' } }, port.id);
  assert.deepEqual(mapped, { laneId: port.id, appearance: 'dark', screenId: 'Menu', stateId: 'default', web: { path: '/menu', viewport: web.viewport, scroll: web.scroll, rect: web.rect, mode: 'live' } }, 'the element too is dropped: none of her stills of Menu has it');
  // An element her own stills of that screen have is kept.
  log({ type: 'frame.captured', frame: { id: 'f_portmenu', laneId: port.id, versionId: 'v_port', subject: { screenId: 'Menu', stateId: 'default' }, source: 'web', title: 'Menu', image: { hash: 'e'.repeat(32), width: 2, height: 2, scale: 1 }, regions: [{ identifier: 'menu.send', kind: 'button', frame: { x: 0, y: 0, width: 1, height: 1 } }], capturedAt: 9 } as never });
  assert.equal(askMineAnchor(state, thread.anchor, port.id).element, 'menu.send');
  // Invisible formatting characters are taken out of the text it starts with, and counted.
  log({ type: 'thread.opened', thread: { id: 'th_bidi', anchor: { laneId: his.id, screenId: 'Menu' }, status: 'open', createdAt: 3 }, comment: { id: 'c_bidi', threadId: 'th_bidi', author: { kind: 'person', id: 'p_jip', name: 'Jip' }, text: 'Make\u200B it \u202Eeulb\u202C', mentions: [], createdAt: 3 } });
  assert.deepEqual(askMineText(state, state.threads['th_bidi']!), { text: 'Make it eulb', removed: 3 });
  log({ type: 'thread.opened', thread: { id: 'th_hers', anchor: { laneId: port.id, screenId: 'Menu' }, status: 'open', createdAt: 2, askedFrom: 'th_his' }, comment: { id: 'c_hers', threadId: 'th_hers', author: anna, text: 'make Send blue', mentions: [], createdAt: 2 } });
  assert.deepEqual(askedInstead(state, 'th_his').map((t) => t.id), ['th_hers']);
});

test('fold on merge: a merged branch’s variants leave the rows; until the base has the merge, its rows say so', () => {
  const { state, log, lane, still } = canvas();
  const his = lane('lane_his', 'p_jip', 'main');
  const port = lane('lane_port', 'p_anna', 'anna/port');
  const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40);
  const clean = (commit: string) => ({ branch: 'main', commit, head: commit, ahead: 0, behind: 0, files: 0 });
  const version = (laneId: string, id: string, base?: object) => log({ type: 'version.created', version: { id, laneId, n: 1, kind: 'commit', tree: 't', files: [], summary: '', createdAt: 1, ...(base ? { base } : {}) } as never });
  const measured = (laneId: string, versionId: string, base: object) => log({ type: 'version.measured', laneId, versionId, base: base as never });
  const shot = (laneId: string, versionId: string, id: string) => log({ type: 'frame.captured', frame: { id, laneId, versionId, subject: { screenId: 'Home' }, source: 'web', title: 'Home', image: { hash: id.padEnd(32, '0').slice(0, 32), width: 2, height: 2, scale: 1 }, regions: [], capturedAt: 9 } });
  version(his.id, 'v_his1', clean(A));
  const home = still(his.id, 'Home', 'a');
  // Never measured: a variant.
  version(port.id, 'v_port1');
  assert.equal(foldOf(state, port), null);
  // Her branch has a commit of its own: a variant.
  measured(port.id, 'v_port1', { branch: 'main', commit: A, against: 'room', head: B, ahead: 1, behind: 0, files: 0 });
  const hers = still(port.id, 'Home', 'b');
  log({ type: 'frame.compared', laneId: port.id, frameId: hers.id, baseFrameId: home.id, ratio: 0.2, boxes: [], moved: [] });
  assert.equal(foldOf(state, port), null);
  // Merged into his main: his checkout moves to the merge commit, makes a version, and has not captured it yet.
  version(his.id, 'v_his2', clean(C));
  measured(port.id, 'v_port1', { branch: 'main', commit: C, against: 'room', head: B, ahead: 0, behind: 1, files: 0 });
  assert.equal(foldOf(state, port), 'base-updating');
  assert.ok(!checkoutFrames(state, his, 'screens')!.some((f) => f.id === hers.id), 'her variant left the row');
  assert.ok(checkoutFrames(state, his, 'all')!.some((f) => f.id === hers.id), 'every checkout’s stills still has it');
  assert.equal(foldNotes(state, his).get('Home'), 'Merged · base updating');
  // His checkout captures the merged commit: the base has it, the note goes.
  shot(his.id, 'v_his2', 'f_his2');
  assert.equal(foldOf(state, port), 'in-base');
  assert.equal(foldNotes(state, his).size, 0);
  // A later base version with no stills yet does not bring the note back: the stills at the merge show it.
  version(his.id, 'v_his3', clean(D));
  assert.equal(foldOf(state, port), 'in-base');
  // The base lane itself, and a checkout on main that is not the base, never fold.
  assert.equal(foldOf(state, his), null);
  const other = lane('lane_main2', 'p_anna', 'main');
  version(other.id, 'v_main2', { branch: 'main', commit: D, against: 'room', head: D, ahead: 1, behind: 0, files: 0 });
  version(other.id, 'v_main3');
  measured(other.id, 'v_main3', { branch: 'main', commit: D, against: 'room', head: D, ahead: 0, behind: 0, files: 0 });
  assert.equal(foldOf(state, other), null);
  // New work after the merge: a variant again.
  version(port.id, 'v_port2');
  measured(port.id, 'v_port2', { branch: 'main', commit: D, against: 'room', head: 'e'.repeat(40), ahead: 1, behind: 0, files: 1 });
  assert.equal(foldOf(state, port), null);
  // Uncommitted edits on a merged branch: a variant.
  measured(port.id, 'v_port2', { branch: 'main', commit: D, against: 'room', head: B, ahead: 0, behind: 2, files: 2 });
  assert.equal(foldOf(state, port), null);
  // Squashed in: still ahead by its own commits, every file it changed the same in main.
  measured(port.id, 'v_port2', { branch: 'main', commit: C, against: 'room', head: B, ahead: 1, behind: 2, files: 1, landed: true });
  assert.equal(foldOf(state, port), 'in-base');
  // Merged only on her Mac's own main, which the base never was at: base updating.
  measured(port.id, 'v_port2', { branch: 'main', commit: B, head: B, ahead: 0, behind: 1, files: 0 });
  assert.equal(foldOf(state, port), 'base-updating');
  // His checkout switched to her branch: the base is no longer clean on main, so nothing folds.
  version(his.id, 'v_his4', { branch: 'main', commit: D, head: B, ahead: 1, behind: 0, files: 0 });
  measured(port.id, 'v_port2', { branch: 'main', commit: C, against: 'room', head: B, ahead: 0, behind: 0, files: 0 });
  assert.equal(foldOf(state, port), null);
  version(his.id, 'v_his5', clean(D));
  assert.equal(foldOf(state, port), 'in-base');
  // A retired checkout is not in the rows at all.
  log({ type: 'lane.registered', lane: { ...port, retiredAt: 99 } });
  assert.equal(foldOf(state, state.lanes[port.id]!), null);
});

test('fold on merge: a branch just made has never worked on anything, whichever way its Mac says so', () => {
  const { state, log, lane } = canvas();
  lane('lane_his', 'p_jip', 'main');
  const fresh = lane('lane_fresh', 'p_anna', 'anna/new');
  log({ type: 'version.created', version: { id: 'v_fresh1', laneId: fresh.id, n: 1, kind: 'commit', tree: 't', files: [], summary: '', createdAt: 1, base: { branch: 'main', commit: 'a'.repeat(40), head: 'a'.repeat(40), ahead: 0, behind: 0, files: 0 } } as never });
  assert.equal(state.workedOn?.[fresh.id], undefined);
  assert.equal(foldOf(state, fresh), null);
  // Ahead once, said when the version was made: worked on.
  log({ type: 'version.created', version: { id: 'v_fresh2', laneId: fresh.id, n: 2, kind: 'commit', tree: 't', files: [], summary: '', createdAt: 2, base: { branch: 'main', commit: 'a'.repeat(40), head: 'b'.repeat(40), ahead: 1, behind: 0, files: 1 } } as never });
  assert.equal(state.workedOn?.[fresh.id], true);
});

test('fold on merge: a commit of the merged work in the base shows the stills of the version before it, so the branch is in the base', () => {
  const { state, log, lane } = canvas();
  const his = lane('lane_his', 'p_jip', 'main');
  const port = lane('lane_port', 'p_anna', 'anna/port');
  const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
  const clean = (commit: string) => ({ branch: 'main', commit, head: commit, ahead: 0, behind: 0, files: 0 });
  const changed = [{ path: 'Home.tsx', status: 'M', source: 'git' }];
  // Her branch did work of its own, then he squash-merged it by hand: his checkout has the merged files, uncommitted,
  // at A, and that version is captured. Then an agent commits it: the next commit's v2.0, same tree, no stills.
  log({ type: 'version.created', version: { id: 'v_port1', laneId: port.id, n: 1, kind: 'turn', tree: 'p', head: B, files: changed, summary: '', createdAt: 1, base: { branch: 'main', commit: A, against: 'room', head: B, ahead: 1, behind: 0, files: 1 } } as never });
  log({ type: 'version.created', version: { id: 'v_his1', laneId: his.id, n: 1, kind: 'commit', tree: 'merged', head: A, files: changed, summary: '', createdAt: 2, base: { branch: 'main', commit: A, head: A, ahead: 0, behind: 0, files: 1 } } as never });
  log({ type: 'frame.captured', frame: { id: 'f_his1', laneId: his.id, versionId: 'v_his1', subject: { screenId: 'Home' }, source: 'web', title: 'Home', image: { hash: 'f'.repeat(32), width: 2, height: 2, scale: 1 }, regions: [], capturedAt: 3 } });
  log({ type: 'version.created', version: { id: 'v_his2', laneId: his.id, n: 2, kind: 'commit', tree: 'merged', head: C, files: [], summary: '', createdAt: 4, base: clean(C) } as never });
  log({ type: 'version.measured', laneId: port.id, versionId: 'v_port1', base: { branch: 'main', commit: C, against: 'room', head: B, ahead: 1, behind: 1, files: 1, landed: true } as never });
  assert.equal(foldOf(state, port), 'in-base');
});
