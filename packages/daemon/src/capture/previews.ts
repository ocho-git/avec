// Takes one still per state of the screen map by opening that state's `#Preview` in the preview host.
// The host runs the real view in the simulator, so a preview still gets the same picture and the same
// accessibility tree as a flow step: it has element regions to pin comments to (docs/build/M3-stills.md).
import type { Frame, Id, Lane, ScreenMap } from '@avec/protocol';
import { newId } from '../ids.ts';
import type { Store } from '../store.ts';
import { markChange } from './flows.ts';
import type { Simulator } from './simulator.ts';

/** A Thursday morning, 9:41 in Amsterdam, used when the map names no moment of its own. */
export const defaultClock = '2026-01-15T09:41:00+01:00';

/** Opens every state's preview in the host, one after another, and logs a frame for each. */
export async function capturePreviews(store: Store, lane: Lane, map: ScreenMap, sim: Simulator): Promise<{ frames: Id[]; problems: string[] }> {
  const host = map.app.previewHost;
  if (!host) return { frames: [], problems: [] };
  const versionId = store.state.laneVersions[lane.id]?.at(-1);
  if (!versionId) throw new Error('The lane has no version to attach stills to.');
  return sim.queue.run(async () => {
    await sim.ready();
    const frames: Id[] = [], problems: string[] = [];
    // A fixed moment for every preview, so sample data that says "15 minutes ago" always shows the same clock time.
    const now = map.app.clock ?? defaultClock;
    // If the app itself is in front, iOS adds a "back to <app>" link to the status bar of whatever opens next,
    // and it ends up in the first still. So the app is closed and the home screen brought forward first.
    if (map.app.bundleId) await sim.simctl('terminate', sim.udid, map.app.bundleId).catch(() => undefined);
    await sim.simctl('launch', sim.udid, 'com.apple.springboard').catch(() => undefined);
    for (const screen of map.screens) {
      for (const state of screen.states) {
        if (!state.preview) continue;
        // A fresh launch per preview: nothing carries over from the one before.
        await sim.simctl('launch', '--terminate-running-process', sim.udid, host.bundleId, '-previewFile', state.preview.file, '-previewName', state.preview.name, '-avecNow', now);
        const shot = await sim.capture(900);
        if (shot.regions.some((r) => r.identifier === 'AvecPreviewHost.notFound')) {
          problems.push(`${screen.id}/${state.id}: there is no preview named "${state.preview.name}" in ${state.preview.file}.`);
          continue;
        }
        const frame: Frame = {
          id: newId('f'), laneId: lane.id, versionId, subject: { screenId: screen.id, stateId: state.id }, source: 'preview',
          title: screen.states.length > 1 ? `${screen.title}: ${state.title}` : screen.title,
          image: { hash: store.putImage(shot.png), width: shot.png.readUInt32BE(16), height: shot.png.readUInt32BE(20), scale: shot.png.readUInt32BE(16) / shot.screen.width },
          regions: shot.regions,
          capturedAt: Date.now(),
        };
        if (screen.source) frame.sourceFile = screen.source;
        await markChange(store, frame);
        store.append({ kind: 'system' }, { type: 'frame.captured', frame });
        frames.push(frame.id);
      }
    }
    await sim.simctl('terminate', sim.udid, host.bundleId).catch(() => undefined);
    return { frames, problems };
  });
}
