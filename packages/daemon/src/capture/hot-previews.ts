// A project's preview stills after a change, through hot reload when it can, otherwise through today's build.
import { captureAppearances, mapSizes, subjectKey, type Frame, type Id, type Lane, type ScreenMap } from '@avec/protocol';
import { newId } from '../ids.ts';
import { previousFrame } from './stills.ts';
import type { Store } from '../store.ts';
import { buildAndInstall } from './build.ts';
import type { Records } from './coverage.ts';
import type { HotHosts } from './hot.ts';
import { capturePreviews } from './previews.ts';
import type { Simulator } from './simulator.ts';
import { drawSizes, otherSizes, ownSize, type TallKind } from './sizes.ts';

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
export async function reloadPreviews(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, tree: string, versionId: Id): Promise<(Shot & { exact?: () => Promise<void> }) | undefined> {
  if (!hot.usable(lane, map) || hot.running(lane.id) === undefined) return undefined;
  // Exact stills still being taken for an older change stop: this one is newer.
  hot.supersede(lane.id);
  const started = Date.now();
  const result = await sim.queue.run(() => hot.reload(lane, sim, tree));
  if (result.kind === 'waits') throw new Error(RELOAD_WAITS);
  if (result.kind === 'rebuild') {
    console.log(`${new Date().toISOString()} ${lane.title}: building instead of reloading, because ${result.reason}`);
    return undefined;
  }
  // Did not compile: said with file and line, as a failed build is, and the last good stills stay.
  if (result.kind === 'failed') throw new Error(`The app did not build.\n${result.errors.join('\n')}`);
  const reloaded = `reloaded ${result.files.length} file${result.files.length === 1 ? '' : 's'} in ${result.ms} ms`;
  const own = hot.drawsSizes(lane) ? ownSize(sim.screen) : undefined;
  if (!own) {
    // A host file from before off-screen drawing, or a simulator of a size Avec does not know: exact stills first.
    const shot = await capturePreviews(store, lane, map, sim, undefined, undefined, versionId, { open: (preview) => hot.open(lane, sim, preview) });
    if (!(await sim.queue.run(() => hot.alive(lane.id, sim)))) return crashed(hot, lane);
    const exact = Date.now();
    const sized = hot.drawsSizes(lane) ? await sim.queue.run(() => drawSizes(hot, store, lane, map, sim, versionId, otherSizes(sim.screen, mapSizes(map)))) : { frames: [], problems: [] };
    console.log(`${new Date().toISOString()} ${lane.title}: ${reloaded}, ${shot.frames.length} stills in ${exact - started} ms, ${sized.frames.length} size previews in ${Date.now() - exact} ms`);
    return { frames: [...shot.frames, ...sized.frames], problems: [...shot.problems, ...sized.problems.map((p) => `Other sizes: ${p}`)] };
  }
  const drawing = Date.now();
  const drawn = await sim.queue.run(() => drawSizes(hot, store, lane, map, sim, versionId, [own, ...otherSizes(own, mapSizes(map))], own));
  if (!(await sim.queue.run(() => hot.alive(lane.id, sim)))) return crashed(hot, lane);
  const kinds = (kind: TallKind) => [...drawn.tall].filter(([, k]) => k === kind).map(([state]) => state);
  const tall = [kinds('whole').length ? `whole: ${kinds('whole').join(', ')}` : '', kinds('first').length ? `first screen only: ${kinds('first').join(', ')}` : ''].filter(Boolean).join('; ');
  console.log(`${new Date().toISOString()} ${lane.title}: ${reloaded}, previews at its own size in ${drawing - started + (drawn.ownMs ?? 0)} ms, ${drawn.frames.length} previews in ${Date.now() - started} ms${tall ? ` (scrolling screens ${tall})` : ''}`);
  return {
    frames: drawn.frames, problems: drawn.problems.map((p) => `Previews: ${p}`),
    // The count is read when the pass starts, after the capture has put back what someone looked at live.
    exact: () => exactStills(hot, store, lane, map, sim, versionId, hot.generation(lane.id)),
  };
}

/**
 * The project's own size, on screen: the exact stills that replace its previews. Taken at the back of the simulator's
 * queue, and dropped between two states as soon as something newer wants the simulator or the version is not the
 * project's newest any more. Never throws: what it could not take stays a preview.
 */
export async function exactStills(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, versionId: Id, generation: number): Promise<void> {
  const stale = () => hot.generation(lane.id) !== generation || store.state.laneVersions[lane.id]?.at(-1) !== versionId || !hot.mayRun(lane) || hot.running(lane.id) === undefined;
  if (stale()) return;
  const started = Date.now();
  try {
    const { map: changed, carried } = carryExact(store, lane, map, versionId);
    if (!changed.screens.length) return void console.log(`${new Date().toISOString()} ${lane.title}: no preview changed; ${carried} exact still${carried === 1 ? '' : 's'} carried over`);
    const shot = await capturePreviews(store, lane, changed, sim, undefined, undefined, versionId, { open: (preview) => hot.open(lane, sim, preview), stale });
    const alive = await sim.queue.run(() => hot.alive(lane.id, sim));
    if (!alive) hot.forget(lane.id);
    console.log(`${new Date().toISOString()} ${lane.title}: ${shot.frames.length} exact still${shot.frames.length === 1 ? '' : 's'} in ${Date.now() - started} ms${carried ? `, ${carried} carried over unchanged` : ''}${shot.dropped ? ', then stopped: something newer came' : ''}${shot.problems.length ? `; ${shot.problems.join('; ')}` : ''}${alive ? '' : '; the preview host stopped'}`);
  } catch (error) {
    console.error(`${new Date().toISOString()} ${lane.title}: the exact stills were not taken: ${error instanceof Error ? error.message : error}`);
  }
}

/**
 * A state whose previews (light and dark) are the same as in the version before, where that version also has its exact
 * stills, keeps those: they are logged again for this version, the same picture with the same regions, and only the
 * states whose previews changed are taken on screen. Returns those states, and how many stills were carried.
 */
export function carryExact(store: Store, lane: Lane, map: ScreenMap, versionId: Id): { map: ScreenMap; carried: number } {
  const state = store.state;
  const current = state.current[lane.id] ?? {};
  const carry: Frame[] = [];
  const screens = map.screens.map((screen) => ({
    ...screen,
    states: screen.states.filter((st) => {
      if (!st.preview) return false;
      const exact = captureAppearances(map).map((appearance) => {
        const preview = state.frames[current[subjectKey({ screenId: screen.id, stateId: st.id, appearance })] ?? ''];
        if (!preview || preview.versionId !== versionId || !preview.sizePreview || preview.change) return undefined;
        const before = previousFrame(state, preview);
        if (!before?.sizePreview || before.image.hash !== preview.image.hash) return undefined;
        return Object.values(state.frames)
          .filter((f) => f.laneId === lane.id && f.versionId === before.versionId && !f.sizePreview && subjectKey(f.subject) === subjectKey(preview.subject))
          .sort((a, b) => b.capturedAt - a.capturedAt)[0];
      });
      if (exact.some((f) => !f)) return true;
      carry.push(...(exact as Frame[]));
      return false;
    }),
  })).filter((screen) => screen.states.length);
  for (const f of carry) {
    const { change: _change, ...rest } = f;
    store.append({ kind: 'system' }, { type: 'frame.captured', frame: { ...rest, id: newId('f'), versionId, capturedAt: Date.now() } });
  }
  return { map: { ...map, screens }, carried: carry.length };
}

/** It crashed drawing the new code: build and launch it again, as if it had never reloaded. */
function crashed(hot: HotHosts, lane: Lane): undefined {
  hot.forget(lane.id);
  console.log(`${new Date().toISOString()} ${lane.title}: the preview host stopped after a reload; building it again`);
  return undefined;
}

/**
 * Today's path for the preview stills: build, a launch and a still per state, with coverage. With hot reload the
 * build has its settings; `ready` says the host can be launched with the library once the capture is done (`launchHot`).
 */
export async function buildPreviews(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, coverage: { records: Records }, versionId: Id | undefined, assertTree: () => void): Promise<Shot & { ready: boolean; app?: string }> {
  const host = map.app.previewHost!;
  // Exact stills still being taken for an older change stop: this capture takes them anew.
  hot.supersede(lane.id);
  const hotBuilt = hot.usable(lane, map) ? await sim.queue.run(() => hot.build(lane, map, sim)) : undefined;
  const built = hotBuilt ?? await sim.queue.run(() => buildAndInstall(store.dir, lane, map, sim, host));
  assertTree();
  const shot = await capturePreviews(store, lane, map, sim, built && { records: coverage.records, app: built.app }, undefined, versionId);
  return { ...shot, ready: !!hotBuilt, ...(hotBuilt ? { app: hotBuilt.app } : {}) };
}

/**
 * After a capture: the host just built, launched with the library, ready for the next change. Last, since walking the
 * flows and installing the app can stop it.
 */
export async function launchHot(hot: HotHosts, lane: Lane, map: ScreenMap, sim: Simulator, tree: string): Promise<void> {
  // The simulator can turn a launch away as busy (seen while another simulator was booting): once more, a moment later.
  const once = () => sim.queue.run(() => hot.launch(lane, map, sim, tree));
  const launched = await once().catch(async (error) => {
    if (!String(error instanceof Error ? error.message : error).includes('Busy')) throw error;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return once();
  }).catch((error) => {
    console.error(`${new Date().toISOString()} ${lane.title}: the preview host did not start with hot reload: ${error instanceof Error ? error.message : error}`);
    hot.forget(lane.id);
    return false;
  });
  if (launched) await warm(hot, lane, map, sim);
}

/**
 * One picture drawn off screen right after the host starts, and thrown away: the first drawing in a new process finds
 * the previews, switches on the accessibility tree and loads what the views need, which made the first change after a
 * launch three times as slow as the next. Nothing goes to the log.
 */
export async function warm(hot: HotHosts, lane: Lane, map: ScreenMap, sim: Simulator): Promise<number | undefined> {
  const own = hot.drawsSizes(lane) ? ownSize(sim.screen) : undefined;
  const preview = map.screens.flatMap((screen) => screen.states).find((state) => state.preview)?.preview;
  if (!own || !preview) return undefined;
  const started = Date.now();
  const problems = await sim.queue.run(() => hot.draw(lane, sim, [{ file: preview.file, name: preview.name, width: own.width, height: own.height, scale: own.scale, top: own.top, bottom: own.bottom, dark: false, whole: true }], () => undefined));
  const ms = Date.now() - started;
  console.log(`${new Date().toISOString()} ${lane.title}: the preview host is warm in ${ms} ms${problems.length ? ` (${problems.join('; ')})` : ''}`);
  return ms;
}
