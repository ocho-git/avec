// What a canvas looks like from the outside, for its card on the home page: one picture, when it last moved,
// who is in it, and whether an agent is listening. The room works it out and keeps it in the directory, so the
// home page reads every canvas at once without waking rooms that are asleep. Pure.
import type { CanvasState, Frame } from '@avec/protocol';

export interface Cover {
  /** The still, as stored in the canvas's images. */
  hash: string;
  width: number;
  height: number;
  /** Pixels per point. */
  scale: number;
  /** Set on a still taller than the screen: the screen's size in points. The card shows its top. */
  viewport?: { width: number; height: number };
  /** The lane's title and the screen's, for the picture's label. */
  lane: string;
  title: string;
}

export interface Glance {
  cover?: Cover;
  /** When anything last happened on the canvas. */
  activeAt?: number;
  /** People with the canvas open now. */
  here: string[];
  /** How many lanes have an agent listening now. */
  listening: number;
}

/**
 * The canvas's picture: for a website its home page, otherwise the screen that changed most recently. On a canvas where nothing has changed yet, the
 * lane's first screen in its map; failing that, the newest still. Takes are left out: they are tries, not the app.
 */
export function coverOf(state: CanvasState): Cover | undefined {
  let best: { frame: Frame; rank: number } | undefined;
  for (const [laneId, subjects] of Object.entries(state.current)) {
    const lane = state.lanes[laneId];
    if (!lane) continue; // A take's stills.
    const first = state.maps[laneId]?.screens[0]?.id;
    for (const frameId of Object.values(subjects)) {
      const frame = state.frames[frameId];
      if (!frame) continue;
      // Changed beats first screen beats the rest; newer beats older within each.
      // A website's picture is its home page, as wide as it is captured, not whichever route changed last.
      const home = frame.web?.path === '/' ? 3e13 + frame.web.viewport.width * 1e3 : 0;
      const rank = (home || (frame.change ? 2e13 : frame.subject.screenId === first && frame.subject.flowId === undefined ? 1e13 : 0)) + frame.capturedAt;
      if (!best || rank > best.rank) best = { frame, rank };
    }
  }
  if (!best) return undefined;
  const { frame } = best;
  const lane = state.lanes[frame.laneId]!;
  return {
    hash: frame.image.hash, width: frame.image.width, height: frame.image.height, scale: frame.image.scale,
    ...(frame.viewport ? { viewport: frame.viewport } : {}),
    lane: lane.title, title: frame.title,
  };
}

/** Whether two glances differ in anything the home page shows. */
export function sameGlance(a: Glance | undefined, b: Glance): boolean {
  return !!a && JSON.stringify(a) === JSON.stringify(b);
}
