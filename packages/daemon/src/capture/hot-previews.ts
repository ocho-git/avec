// A project's preview stills after a change, through hot reload when it can, otherwise through today's build.
import { mapSizes, type Id, type Lane, type ScreenMap } from '@avec/protocol';
import type { Store } from '../store.ts';
import { buildAndInstall } from './build.ts';
import type { Records } from './coverage.ts';
import type { HotHosts } from './hot.ts';
import { capturePreviews } from './previews.ts';
import type { Simulator } from './simulator.ts';
import { drawSizes, otherSizes } from './sizes.ts';

export const RELOAD_WAITS = 'This change waits for its owner’s yes on the canvas before it runs.';

type Shot = { frames: Id[]; problems: string[] };

/**
 * The fast path: the running host takes the change, and the states in `map` (those coverage names) are drawn again
 * in it. Undefined when the change needs today's build; the reason is logged.
 */
export async function reloadPreviews(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, tree: string, versionId: Id): Promise<Shot | undefined> {
  if (!hot.usable(lane, map) || hot.running(lane.id) === undefined) return undefined;
  const started = Date.now();
  const result = await sim.queue.run(() => hot.reload(lane, sim, tree));
  if (result.kind === 'waits') throw new Error(RELOAD_WAITS);
  if (result.kind === 'rebuild') {
    console.log(`${new Date().toISOString()} ${lane.title}: building instead of reloading, because ${result.reason}`);
    return undefined;
  }
  // Did not compile: said with file and line, as a failed build is, and the last good stills stay.
  if (result.kind === 'failed') throw new Error(`The app did not build.\n${result.errors.join('\n')}`);
  const shot = await capturePreviews(store, lane, map, sim, undefined, undefined, versionId, { open: (preview) => hot.open(lane, sim, preview) });
  if (!(await sim.queue.run(() => hot.alive(lane.id, sim)))) {
    // It crashed drawing the new code: build and launch it again, as if it had never reloaded.
    hot.forget(lane.id);
    console.log(`${new Date().toISOString()} ${lane.title}: the preview host stopped after a reload; building it again`);
    return undefined;
  }
  // Then every other iPhone size, off screen in the same host. A size that fails is said; the exact stills stay.
  const exact = Date.now();
  const sized = hot.drawsSizes(lane) ? await sim.queue.run(() => drawSizes(hot, store, lane, map, sim, versionId, otherSizes(sim.screen, mapSizes(map)))) : { frames: [], problems: [] };
  console.log(`${new Date().toISOString()} ${lane.title}: reloaded ${result.files.length} file${result.files.length === 1 ? '' : 's'} in ${result.ms} ms, ${shot.frames.length} stills in ${exact - started} ms, ${sized.frames.length} size previews in ${Date.now() - exact} ms`);
  return { frames: [...shot.frames, ...sized.frames], problems: [...shot.problems, ...sized.problems.map((p) => `Other sizes: ${p}`)] };
}

/**
 * Today's path for the preview stills: build, a launch and a still per state, with coverage. With hot reload the
 * build has its settings; `ready` says the host can be launched with the library once the capture is done (`launchHot`).
 */
export async function buildPreviews(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Simulator, coverage: { records: Records }, versionId: Id | undefined, assertTree: () => void): Promise<Shot & { ready: boolean; app?: string }> {
  const host = map.app.previewHost!;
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
  await once().catch(async (error) => {
    if (!String(error instanceof Error ? error.message : error).includes('Busy')) throw error;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return once();
  }).catch((error) => {
    console.error(`${new Date().toISOString()} ${lane.title}: the preview host did not start with hot reload: ${error instanceof Error ? error.message : error}`);
    hot.forget(lane.id);
  });
}
