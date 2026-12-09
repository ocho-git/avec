// A project's preview stills after a change, through hot reload when it can, otherwise through today's build.
import { own, captureAppearances, mapSizes, subjectKey, type Frame, type Id, type Lane, type ScreenMap } from '@avec/protocol';
import { newId } from '../ids.ts';
import { forLog, previousFrame } from './stills.ts';
import type { Store } from '../store.ts';
import { buildAndInstall } from './build.ts';
import type { Records } from './coverage.ts';
import type { HotHosts, PointRect } from './hot.ts';
import { capturePreviews } from './previews.ts';
import { statusBarPoints } from './diff.ts';
import { joinStatusBar } from './exact.ts';
import type { ScreenCapture, Simulator } from './simulator.ts';
import { drawSizes, otherSizes, ownSize, type TallKind } from './sizes.ts';
import { step } from '../timings.ts';

export const OVERTAKEN = 'A newer version is waiting, and its round builds the app. The previous screens remain visible.';
export const RELOAD_WAITS = 'This change waits for its owner’s yes on the canvas before it runs.';

type Shot = { frames: Id[]; problems: string[] };

/**
 * The fast path: the running host takes the change, and the states in `map` (those coverage names) are drawn again
 * in it. Undefined when the change needs today's build; the reason is logged.
 *
 * With a host file that draws off screen, every size is drawn there, the project's own first, and is on the canvas
 * within seconds as a size preview. `exact` then takes the project's own size on screen, with the status bar and a
 * whole scrolling screen, to be run in the background: each exact still replaces its preview as the same screen of
 * the same version, and the pass stops when something newer comes.
 */
export async function reloadPreviews(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, tree: string, versionId: Id, assertTree: () => void | Promise<void>): Promise<(Shot & { exact?: () => Promise<void> }) | undefined> {
  // Off for this project, or off since a reload stopped its host: every change builds (hot.ts `reloads`).
  if (!hot.usable(lane, map) || !hot.reloads(lane) || hot.running(lane.id) === undefined) return undefined;
  // Exact stills still being taken for an older change stop: this one is newer.
  hot.supersede(lane.id);
  const started = Date.now();
  // The engine compiles the files as they are on disk, and the checks before it read the version's tree: the two must be
  // the same before the reload and after it, or the pictures would be of code that is not this version's.
  await assertTree();
  const result = await sim.queue.run(() => step('reload', () => hot.reload(lane, sim, tree)));
  if (result.kind === 'waits') throw new Error(RELOAD_WAITS);
  if (result.kind !== 'rebuild') {
    try { await assertTree(); } catch (error) {
      // Saved again while it compiled: the host may hold code of no version. It is built again for the newer one.
      await sim.queue.run(() => hot.stop(lane.id, sim));
      throw error;
    }
  }
  if (result.kind === 'rebuild') {
    // Overtaken: a newer version waits, and its round builds. This one takes no stills the slow way first.
    if (hot.overtaken(lane)) {
      console.log(`${new Date().toISOString()} ${lane.title}: a build is needed (${result.reason}); left to the newer version that waits`);
      throw new Error(OVERTAKEN);
    }
    console.log(`${new Date().toISOString()} ${lane.title}: building instead of reloading, because ${result.reason}`);
    return undefined;
  }
  // Did not compile: said with file and line, as a failed build is, and the last good stills stay. Nothing was loaded.
  if (result.kind === 'failed') {
    throw new Error(`The app did not build.\n${result.errors.join('\n')}`);
  }
  const reloaded = `reloaded ${result.files.length} file${result.files.length === 1 ? '' : 's'} in ${result.ms} ms`;
  // Stopped after the reload, while drawing: the project builds from now on (hot.ts `lost`), this change too.
  const crashed = (): Promise<undefined> => {
    const crash = hot.lost(lane.id);
    console.log(`${new Date().toISOString()} ${lane.title}: ${crash ? 'the preview host stopped after a reload' : 'Avec ended the preview host (an install or the input repair)'}; building it again`);
    return Promise.resolve(undefined);
  };
  const ownAt = hot.drawsSizes(lane) ? ownSize(sim.screen) : undefined;
  if (!ownAt) {
    // A host file from before off-screen drawing, or a simulator of a size Avec does not know: exact stills first.
    const shot = await capturePreviews(store, lane, map, sim, undefined, undefined, versionId, { open: (preview) => hot.open(lane, sim, preview) });
    if (!(await sim.queue.run(() => hot.alive(lane.id, sim)))) return crashed();
    const exact = Date.now();
    const chosen = hot.chosen(lane.id);
    const others = otherSizes(sim.screen, mapSizes(map)).filter((s) => chosen.has(s.name));
    const sized = hot.drawsSizes(lane) && others.length ? await sim.queue.run(() => drawSizes(hot, store, lane, map, sim, versionId, others)) : { frames: [], problems: [] };
    hot.drew(lane.id, { versionId, map, tree, sizes: new Set(others.map((s) => s.name)) });
    console.log(`${new Date().toISOString()} ${lane.title}: ${reloaded}, ${shot.frames.length} stills in ${exact - started} ms, ${sized.frames.length} size previews in ${Date.now() - exact} ms`);
    return { frames: [...shot.frames, ...sized.frames], problems: [...shot.problems, ...sized.problems.map((p) => `Other sizes: ${p}`)] };
  }
  const drawing = Date.now();
  // The project's own size always; another only when someone has chosen it in the last half hour (the rest are drawn
  // when chosen, `catchUp`).
  const chosen = hot.chosen(lane.id);
  const others = otherSizes(ownAt, mapSizes(map)).filter((s) => chosen.has(s.name));
  const drawn = await sim.queue.run(() => step('previews', () => drawSizes(hot, store, lane, map, sim, versionId, [ownAt, ...others], ownAt)));
  hot.drew(lane.id, { versionId, map, tree, sizes: new Set(others.map((s) => s.name)) });
  if (!(await sim.queue.run(() => hot.alive(lane.id, sim)))) return crashed();
  const kinds = (kind: TallKind) => [...drawn.tall].filter(([, k]) => k === kind).map(([state]) => state);
  const tall = [kinds('whole').length ? `whole: ${kinds('whole').join(', ')}` : '', kinds('first').length ? `first screen only: ${kinds('first').join(', ')}` : ''].filter(Boolean).join('; ');
  console.log(`${new Date().toISOString()} ${lane.title}: ${reloaded}, previews at its own size in ${drawing - started + (drawn.ownMs ?? 0)} ms, ${drawn.frames.length} previews in ${Date.now() - started} ms${tall ? ` (scrolling screens ${tall})` : ''}`);
  return {
    frames: drawn.frames, problems: drawn.problems.map((p) => `Previews: ${p}`),
    // The count is read when the pass starts, after the capture has put back what someone looked at live.
    exact: () => exactSoon(hot, store, lane, map, sim, versionId),
  };
}

/** One exact pass per project at a time; another asked for meanwhile runs after it, for what is still wanted then. */
const passes = new Map<string, Promise<void>>();
export function exactSoon(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, versionId: Id): Promise<void> {
  const generation = hot.generation(lane.id);
  // With none running it starts now, in this tick, so it is in the simulator's queue before what is asked after it
  // (the build for the flows): a tick later it waited behind that build, about 35 s.
  const prior = passes.get(lane.id);
  const next = prior ? prior.then(() => exactStills(hot, store, lane, map, sim, versionId, generation)) : exactStills(hot, store, lane, map, sim, versionId, generation);
  passes.set(lane.id, next);
  void next.finally(() => { if (passes.get(lane.id) === next) passes.delete(lane.id); });
  return next;
}

/**
 * Someone chose a size or has new pictures in view: what the last redraw did not draw is drawn now, for the same
 * version, in the running host. Other sizes chosen in the last half hour first, what is in view of them first; then
 * the exact stills of what is in view at the project's own size. Nothing when the host has moved on or a gate waits.
 */
export async function catchUp(hot: HotHosts, store: Store, lane: Lane, sim: Simulator, live: () => boolean = () => false): Promise<void> {
  const drawn = hot.drawnFor(lane.id);
  const current = () => !!drawn && hot.running(lane.id) === drawn.tree && own(store.state.laneVersions, lane.id)?.at(-1) === drawn.versionId && hot.mayRun(lane);
  if (!drawn || !current() || !hot.drawsSizes(lane)) return;
  const ownAt = ownSize(sim.screen);
  if (!ownAt) return;
  const chosen = hot.chosen(lane.id);
  const sizes = otherSizes(ownAt, mapSizes(drawn.map)).filter((s) => chosen.has(s.name) && !drawn.sizes.has(s.name));
  // Drawing needs the host in front. It is brought there only for the owner's own pages and never over the owner's
  // live view; otherwise what other people chose waits, undrawn, for a pass that may (the next capture, the owner's look).
  const owner = hot.ownerAsked(lane.id);
  const mayDraw = !live() && (hot.inFront(lane.id) || owner);
  if (sizes.length && !mayDraw) console.log(`${new Date().toISOString()} ${lane.title}: ${sizes.map((s) => s.name).join(', ')} chosen; drawn when the preview host is next in front`);
  if (sizes.length && mayDraw) {
    for (const size of sizes) drawn.sizes.add(size.name);
    const started = Date.now();
    const shot = await sim.queue.run(async () => (current() ? await drawSizes(hot, store, lane, drawn.map, sim, drawn.versionId, sizes) : undefined));
    if (shot) console.log(`${new Date().toISOString()} ${lane.title}: ${sizes.map((s) => s.name).join(', ')} chosen: ${shot.frames.length} previews in ${Date.now() - started} ms${shot.problems.length ? `; ${shot.problems.join('; ')}` : ''}`);
  }
  // Exact stills follow the owner's own pages only, and only when what they have in view changed.
  const changed = hot.ownerViewChanged(lane.id), again = hot.exactAgain(lane.id, changed);
  if (current() && (changed || again)) await exactSoon(hot, store, lane, drawn.map, sim, drawn.versionId);
}

/**
 * The pictures at the project's own size the owner's own pages have in view, by subject key. Not other people's
 * hints: an exact still opens its state on the simulator's screen, and someone else scrolling must never move it.
 */
function ownInView(hot: HotHosts, lane: Lane): Set<string> {
  return new Set([...hot.ownerInView(lane.id)].filter((key) => !key.includes('@') && !key.includes('flow:')));
}

/**
 * The project's own size, on screen: the exact stills that replace its previews. Taken at the back of the simulator's
 * queue, and dropped between two states as soon as something newer wants the simulator or the version is not the
 * project's newest any more. Never throws: what it could not take stays a preview.
 */
export async function exactStills(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, versionId: Id, generation: number): Promise<void> {
  const stale = () => hot.generation(lane.id) !== generation || own(store.state.laneVersions, lane.id)?.at(-1) !== versionId || !hot.mayRun(lane) || hot.running(lane.id) === undefined;
  if (stale()) return;
  const started = Date.now();
  try {
    const { take: changed, carried } = carryExact(store, lane, map, versionId);
    if (!changed.size) return void console.log(`${new Date().toISOString()} ${lane.title}: no preview changed; ${carried} exact still${carried === 1 ? '' : 's'} carried over`);
    // Only what someone has in view: the rest stay previews until they are looked at (`catchUp`).
    const shown = ownInView(hot, lane);
    const take = new Set([...changed].filter((key) => shown.has(key)));
    if (!take.size) return void console.log(`${new Date().toISOString()} ${lane.title}: ${changed.size} exact still${changed.size === 1 ? '' : 's'} wait until someone has them in view${carried ? `; ${carried} carried over unchanged` : ''}`);
    // The largest share of a screen that differed from its preview where they were still taken to match.
    let matched = 0;
    const shot = await capturePreviews(store, lane, map, sim, undefined, undefined, versionId, {
      open: (preview) => hot.open(lane, sim, preview), stale, only: take,
      join: (key, shot, live) => joinExact(store, lane, versionId, key, shot, ownSize(sim.screen)?.top ?? statusBarPoints, (d) => { matched = Math.max(matched, d); }, { screen: live, preview: hot.liveOf(lane.id, versionId, key) }),
    });
    const alive = await sim.queue.run(() => hot.alive(lane.id, sim));
    if (!alive) hot.lost(lane.id);
    // Stopped for something newer: the next catch-up takes it again once, without waiting for the owner to scroll.
    if (shot.dropped) hot.exactDropped(lane.id);
    else hot.exactFinished(lane.id);
    console.log(`${new Date().toISOString()} ${lane.title}: ${shot.frames.length} exact still${shot.frames.length === 1 ? '' : 's'} in ${Date.now() - started} ms${changed.size > take.size ? ` (${changed.size - take.size} not in view wait)` : ''} (at most ${(matched * 100).toFixed(2)}% of a screen apart from its preview)${carried ? `, ${carried} carried over unchanged` : ''}${shot.dropped ? ', then stopped: something newer came' : ''}${shot.problems.length ? `; ${shot.problems.join('; ')}` : ''}${alive ? '' : '; the preview host stopped'}`);
  } catch (error) {
    console.error(`${new Date().toISOString()} ${lane.title}: the exact stills were not taken: ${error instanceof Error ? error.message : error}`);
  }
}

/**
 * The exact still of one picture: its preview at the project's own size, with the status bar from `shot`, one picture
 * of the first screen on screen, once the rest of that screen matches the top of the preview (exact.ts). A string says
 * why the preview stays instead.
 */
export async function joinExact(store: Store, lane: Lane, versionId: Id, key: string, shot: ScreenCapture, barPoints: number, matched: (differing: number) => void = () => undefined, live: { screen: PointRect[]; preview: PointRect[] } = { screen: [], preview: [] }): Promise<Partial<ScreenCapture> | string> {
  const preview = own(store.state.frames, own(own(store.state.current, lane.id) ?? {}, key));
  if (!preview?.sizePreview || preview.versionId !== versionId) return 'its preview is not of this version, which stays as it is.';
  const image = store.image(preview.image.hash);
  if (!image) return 'its preview’s picture is missing; the preview stays.';
  const scale = preview.image.scale;
  const px = (r: PointRect) => ({ x: r.x * scale, y: r.y * scale, width: r.width * scale, height: r.height * scale });
  const joined = await joinStatusBar(shot.png, image, Math.round(barPoints * scale), Math.round((preview.pinned?.bottom ?? 0) * scale), { ignore: [...live.screen, ...live.preview].map(px), fromScreen: live.screen.map(px) });
  if (!('png' in joined)) return `${joined.why}; the preview stays.`;
  matched(joined.differing);
  // A whole scrolling screen keeps the regions read in the app, for all of it; one that fits takes the simulator's own.
  return preview.pinned
    ? { png: joined.png, screen: preview.viewport ?? shot.screen, regions: preview.regions, pinned: preview.pinned }
    : { png: joined.png };
}

/**
 * A picture whose preview is the same as in the version before, where that version also has its exact still, keeps
 * that still: it is logged again for this version, the same picture with the same regions. Returns the pictures to take
 * on screen (by subject), and how many were carried. Light unchanged and dark changed: only dark is taken.
 */
export function carryExact(store: Store, lane: Lane, map: ScreenMap, versionId: Id): { take: Set<string>; carried: number } {
  const state = store.state;
  const current = own(state.current, lane.id) ?? {};
  const take = new Set<string>();
  const carry: Frame[] = [];
  for (const appearance of captureAppearances(map)) for (const screen of map.screens) for (const st of screen.states) {
    if (!st.preview) continue;
    const key = subjectKey({ screenId: screen.id, stateId: st.id, appearance });
    const preview = own(state.frames, own(current, key));
    // Taken already, or not drawn for this version: nothing to do here.
    if (!preview?.sizePreview || preview.versionId !== versionId) continue;
    const before = preview && preview.versionId === versionId && preview.sizePreview && !preview.change ? previousFrame(state, preview) : undefined;
    const exact = before?.sizePreview && before.image.hash === preview!.image.hash
      ? Object.values(state.frames)
        .filter((f) => f.laneId === lane.id && f.versionId === before.versionId && !f.sizePreview && subjectKey(f.subject) === key)
        .sort((x, y) => y.capturedAt - x.capturedAt)[0]
      : undefined;
    // Only where the preview covers what the exact still shows: a preview of the first screen only says nothing of
    // what is below it in a stitched still.
    if (exact && !!exact.pinned === !!preview!.pinned) carry.push(exact);
    else take.add(key);
  }
  for (const f of carry) {
    const { change: _change, ...rest } = f;
    store.append({ kind: 'system' }, { type: 'frame.captured', frame: forLog(store, { ...rest, id: newId('f'), versionId, capturedAt: Date.now() }) });
  }
  return { take, carried: carry.length };
}

/** It crashed drawing the new code: build and launch it again, as if it had never reloaded. */
/**
 * Today's path for the preview stills: build, a launch and a still per state, with coverage. With hot reload the
 * build has its settings; `ready` says the host can be launched with the library once the capture is done (`launchHot`).
 */
export async function buildPreviews(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, coverage: { records: Records }, versionId: Id | undefined, assertTree: () => void | Promise<void>, why?: () => Promise<string | undefined>): Promise<Shot & { ready: boolean; app?: string }> {
  const host = map.app.previewHost!;
  // What a gate that waits says: a project's first build waits in other words than a held change (server.ts `why`).
  const waits = async () => new Error((await why?.()) ?? RELOAD_WAITS);
  // Exact stills still being taken for an older change stop: this capture takes them anew.
  hot.supersede(lane.id);
  // Each build asks the gate again as it starts (in `hot.build`, or here): it may have waited its turn in the queue.
  const usable = hot.usable(lane, map);
  const hotBuilt = usable ? await sim.queue.run(async () => { await assertTree(); return hot.build(lane, map, sim); }) : undefined;
  // Turned away by a gate: nothing is built at all. A host the map names no scheme for is not built: the installed one
  // is captured, as before hot reload.
  if (usable && !hotBuilt && !(await hot.mayRunNow(lane, true))) throw await waits();
  const built = hotBuilt ?? await sim.queue.run(async () => {
    if (!(await hot.mayRunNow(lane, true))) throw await waits();
    await assertTree();
    // Through the gate's `exec`: while guarded, from the approved copy.
    return buildAndInstall(store.dir, lane, map, sim, host, undefined, hot.buildExec);
  });
  await assertTree();
  // Coverage names files as the build saw them: in the folder it built (the private copy, while guarded).
  const shot = await step('previews', () => capturePreviews(store, built ? { ...lane, repoRoot: built.root } : lane, map, sim, built && { records: coverage.records, app: built.app }, undefined, versionId));
  return { ...shot, ready: !!hotBuilt, ...(hotBuilt ? { app: hotBuilt.app } : {}) };
}

/**
 * After a capture: the host just built, launched with the library, ready for the next change. Last, since walking the
 * flows and installing the app can stop it.
 */
export async function launchHot(hot: HotHosts, lane: Lane, map: ScreenMap, sim: Simulator, tree: string): Promise<void> {
  // The simulator can turn a launch away as busy (seen while another simulator was booting): once more, a moment later.
  const once = () => sim.queue.run(() => hot.launch(lane, map, sim, tree));
  await once().catch(async (error) => {
    if (!String(error instanceof Error ? error.message : error).includes('Busy')) throw error;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return once();
  }).catch((error) => {
    console.error(`${new Date().toISOString()} ${lane.title}: the preview host did not start: ${error instanceof Error ? error.message : error}`);
    hot.forget(lane.id);
  });
}
