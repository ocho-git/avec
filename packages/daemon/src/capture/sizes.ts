// A project's previews at other iPhone sizes, drawn off screen in its running preview host after a reload
// (docs/FAST-CAPTURE.md, spikes 19 to 21). The project's own simulator gives the exact picture; every other size is
// a size preview, and says so. On a 3x iPhone a size preview matches a real simulator of that size, except for the
// status bar, which it does not draw.
import { captureAppearances, type Id, type Lane, type ScreenMap } from '@avec/protocol';
import type { Store } from '../store.ts';
import type { HotHosts, SizeAsk } from './hot.ts';
import { namedElements, regionsWithin, type AxNode } from './regions.ts';
import type { Simulator } from './simulator.ts';
import { Stills } from './stills.ts';

/** A device's screen in points, its scale, and its top and bottom safe areas in portrait. */
export interface DeviceSize { name: string; width: number; height: number; scale: number; top: number; bottom: number }

/** The iPhone sizes in use, smallest first (measured in their simulators, spike 19). */
export const IPHONE_SIZES: DeviceSize[] = [
  { name: 'iPhone SE 3', width: 375, height: 667, scale: 2, top: 20, bottom: 0 },
  { name: 'iPhone 17e', width: 390, height: 844, scale: 3, top: 47, bottom: 34 },
  { name: 'iPhone 18 Pro', width: 402, height: 874, scale: 3, top: 62, bottom: 34 },
  { name: 'iPhone Air', width: 420, height: 912, scale: 3, top: 68, bottom: 34 },
  { name: 'iPhone 18 Pro Max', width: 440, height: 956, scale: 3, top: 62, bottom: 34 },
];

/** The sizes to draw off screen: all but the one the project's own simulator already shows exactly. */
export function otherSizes(own: { width: number; height: number } | undefined, sizes: DeviceSize[] = IPHONE_SIZES): DeviceSize[] {
  return sizes.filter((s) => !own || s.width !== own.width || s.height !== own.height);
}

/**
 * Every state in `map` that has a preview, at every size, light and dark as the map asks, drawn in the running host.
 * Each picture goes through the same stills as today's, with its size in its subject, so it is compared with the same
 * size in the version before, and comments and history work as they do for any still.
 */
export async function drawSizes(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Pick<Simulator, 'udid' | 'simctl' | 'simctlWith' | 'install'>, versionId: Id, sizes: DeviceSize[]): Promise<{ frames: Id[]; problems: string[] }> {
  const asks: (SizeAsk & { screen: ScreenMap['screens'][number]; state: ScreenMap['screens'][number]['states'][number]; size: DeviceSize; appearance: 'light' | 'dark' })[] = [];
  for (const appearance of captureAppearances(map)) {
    for (const screen of map.screens) {
      for (const state of screen.states) {
        if (!state.preview) continue;
        for (const size of sizes) {
          asks.push({ file: state.preview.file, name: state.preview.name, width: size.width, height: size.height, scale: size.scale, top: size.top, bottom: size.bottom, dark: appearance === 'dark', screen, state, size, appearance });
        }
      }
    }
  }
  if (!asks.length) return { frames: [], problems: [] };
  const stills = new Stills(store, lane, versionId);
  const problems = await hot.draw(lane, sim, asks.map(({ screen: _s, state: _t, size: _z, appearance: _a, ...ask }) => ask), (n, png, tree) => {
    const ask = asks[n];
    if (!ask) return;
    const { screen, elements } = namedElements(tree as AxNode[]);
    stills.add({
      subject: { screenId: ask.screen.id, stateId: ask.state.id, appearance: ask.appearance, size: ask.size.name }, source: 'preview',
      title: ask.screen.states.length > 1 ? `${ask.screen.title}: ${ask.state.title}` : ask.screen.title,
      png, screen, regions: regionsWithin(elements, screen), sizePreview: true,
      ...(ask.screen.source ? { sourceFile: ask.screen.source } : {}),
    });
  });
  return { frames: await stills.done(), problems };
}
