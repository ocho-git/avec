// A project's previews at other iPhone sizes, drawn off screen in its running preview host after a reload
// (docs/FAST-CAPTURE.md, spikes 19 to 21). The project's own simulator gives the exact picture; every other size is
// a size preview, and says so. On a 3x iPhone a size preview matches a real simulator of that size, except for the
// status bar, which it does not draw.
import { captureAppearances, IPHONE_SIZES, subjectKey, type DeviceSize, type Id, type Lane, type ScreenMap } from '@avec/protocol';
import type { Store } from '../store.ts';
import type { HotHosts, SizeAsk } from './hot.ts';
import { namedElements, regionsWithin, type AxNode } from './regions.ts';
import type { Simulator } from './simulator.ts';
import { Stills } from './stills.ts';

export { IPHONE_SIZES, type DeviceSize };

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
  // What is on someone's screen first: that very picture, then other sizes of what they look at, then the rest.
  const shown = hot.inView(lane.id);
  const rank = (a: (typeof asks)[number]) => {
    const subject = { screenId: a.screen.id, stateId: a.state.id, appearance: a.appearance };
    return shown.has(subjectKey({ ...subject, size: a.size.name })) ? 0 : shown.has(subjectKey(subject)) || [...shown].some((k) => k.startsWith(`${subjectKey(subject)}@`)) ? 1 : 2;
  };
  asks.sort((a, b) => rank(a) - rank(b));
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
