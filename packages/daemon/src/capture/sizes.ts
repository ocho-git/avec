// A project's previews at other iPhone sizes, drawn off screen in its running preview host after a reload
// (docs/FAST-CAPTURE.md, spikes 19 to 21). The project's own simulator gives the exact picture; every other size is
// a size preview, and says so. On a 3x iPhone a size preview matches a real simulator of that size, except for the
// status bar, which it does not draw.
import { captureAppearances, IPHONE_SIZES, subjectKey, type DeviceSize, type Id, type Lane, type ScreenMap } from '@avec/protocol';
import type { Store } from '../store.ts';
import { liveRects, type HotHosts, type SizeAsk } from './hot.ts';
import { namedElements, regionsWithin, type AxNode } from './regions.ts';
import type { Simulator } from './simulator.ts';
import { Stills } from './stills.ts';

export { IPHONE_SIZES, type DeviceSize };

/** The sizes to draw off screen: all but the one the project's own simulator already shows exactly. */
export function otherSizes(own: { width: number; height: number } | undefined, sizes: DeviceSize[] = IPHONE_SIZES): DeviceSize[] {
  return sizes.filter((s) => !own || s.width !== own.width || s.height !== own.height);
}

/** The iPhone size the project's own simulator has, when it is one Avec knows. */
export function ownSize(screen: { width: number; height: number } | undefined): DeviceSize | undefined {
  return screen && IPHONE_SIZES.find((s) => s.width === screen.width && s.height === screen.height);
}

/** How each state's picture at the project's own size came out: on one screen, whole, or its first screen only. */
export type TallKind = 'fits' | 'whole' | 'first';

export interface Drawn {
  frames: Id[];
  problems: string[];
  /** When the last picture at the project's own size was in the log, in ms since `drawSizes` was called. */
  ownMs?: number;
  /** By `screenId/stateId`, for the project's own size. */
  tall: Map<string, TallKind>;
}

/**
 * Every state in `map` that has a preview, at every size, light and dark as the map asks, drawn in the running host.
 * Each picture goes through the same stills as today's, with its size in its subject, so it is compared with the same
 * size in the version before, and comments and history work as they do for any still.
 *
 * `own`: the project's own size, drawn first and kept with no size in its subject, as the exact picture is, so the
 * exact one replaces it later as the same screen of the same version. A screen that scrolls is drawn whole where its
 * scroll view can be made taller.
 */
export async function drawSizes(hot: HotHosts, store: Store, lane: Lane, map: ScreenMap, sim: Pick<Simulator, 'udid' | 'simctl' | 'simctlWith' | 'install'>, versionId: Id, sizes: DeviceSize[], own?: DeviceSize): Promise<Drawn> {
  const started = Date.now();
  const isOwn = (size: DeviceSize) => !!own && size.width === own.width && size.height === own.height;
  const asks: (SizeAsk & { screen: ScreenMap['screens'][number]; state: ScreenMap['screens'][number]['states'][number]; size: DeviceSize; appearance: 'light' | 'dark'; own: boolean })[] = [];
  for (const appearance of captureAppearances(map)) {
    for (const screen of map.screens) {
      for (const state of screen.states) {
        if (!state.preview) continue;
        for (const size of sizes) {
          asks.push({ file: state.preview.file, name: state.preview.name, width: size.width, height: size.height, scale: size.scale, top: size.top, bottom: size.bottom, dark: appearance === 'dark', ...(isOwn(size) ? { whole: true } : {}), screen, state, size, appearance, own: isOwn(size) });
        }
      }
    }
  }
  const tall = new Map<string, TallKind>();
  if (!asks.length) return { frames: [], problems: [], tall };
  // The project's own size first, then what is on someone's screen: that very picture, then other sizes of what
  // they look at, then the rest.
  const shown = hot.inView(lane.id);
  const rank = (a: (typeof asks)[number]) => {
    const subject = { screenId: a.screen.id, stateId: a.state.id, appearance: a.appearance };
    const seen = shown.has(subjectKey(a.own ? subject : { ...subject, size: a.size.name })) ? 0 : shown.has(subjectKey(subject)) || [...shown].some((k) => k.startsWith(`${subjectKey(subject)}@`)) ? 1 : 2;
    return (a.own ? 0 : 3) + seen;
  };
  asks.sort((a, b) => rank(a) - rank(b));
  const owns = asks.filter((a) => a.own).length;
  let ownLeft = owns;
  const stills = new Stills(store, lane, versionId);
  let ownMs: number | undefined;
  const problems = await hot.draw(lane, sim, asks.map(({ screen: _s, state: _t, size: _z, appearance: _a, own: _o, ...ask }) => ask), (n, png, tree, said) => {
    const ask = asks[n];
    if (!ask) return;
    const { screen, elements } = namedElements(tree as AxNode[]);
    const whole = ask.own && said.tall ? said.tall : undefined;
    if (ask.own) hot.noteLive(lane.id, versionId, subjectKey({ screenId: ask.screen.id, stateId: ask.state.id, appearance: ask.appearance }), liveRects(said.live));
    if (ask.own && ask.appearance === captureAppearances(map)[0]) tall.set(`${ask.screen.id}/${ask.state.id}`, whole ? 'whole' : said.first ? 'first' : 'fits');
    stills.add({
      subject: { screenId: ask.screen.id, stateId: ask.state.id, appearance: ask.appearance, ...(ask.own ? {} : { size: ask.size.name }) }, source: 'preview',
      title: ask.screen.states.length > 1 ? `${ask.screen.title}: ${ask.state.title}` : ask.screen.title,
      png, regions: regionsWithin(elements, screen), sizePreview: true,
      // A whole scrolling screen is laid out at the device's height, as a stitched still is.
      ...(whole ? { screen: { width: screen.width, height: whole.height }, pinned: { top: whole.top, bottom: whole.bottom } } : { screen }),
      ...(ask.screen.source ? { sourceFile: ask.screen.source } : {}),
    // The other sizes go into the log a group at a time, as they come.
    }, ask.own ? undefined : 'other sizes');
    if (ask.own && --ownLeft === 0) void stills.settled().then(() => { ownMs = Date.now() - started; });
  });
  const frames = await stills.done();
  if (owns && ownMs === undefined) ownMs = Date.now() - started;
  return { frames, problems, tall, ...(owns ? { ownMs } : {}) };
}
