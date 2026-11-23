// A still of a whole scrolling screen: scroll it in the simulator, take a picture and the element tree at each
// stop, and stitch them into one tall picture with regions for everything.
// How far each scroll went is read from the tree: elements that are in both readings moved by the same amount.
// Elements that did not move are pinned (a header, a bar at the bottom) and are kept apart.
import sharp from 'sharp';
import type { ElementRegion } from '@avec/protocol';
import { regionsWithin } from './regions.ts';
import type { ScreenCapture, Simulator } from './simulator.ts';

/** One stop: the picture, and every named element with its frame as the tree reports it (off-screen ones included). */
export interface Stop {
  png: Buffer;
  elements: ElementRegion[];
}

const key = (e: ElementRegion) => `${e.identifier ?? ''}|${e.label ?? ''}|${e.kind}|${Math.round(e.frame.width)}x${Math.round(e.frame.height)}|${Math.round(e.frame.x)}`;

/**
 * How far the content moved up between two readings, in points, and which elements stayed put.
 * 0 when nothing moved: the end of the content, or a screen that does not scroll. Undefined when the
 * elements disagree about how far, which means the screen changed in some other way while scrolling.
 */
export function scrolledBy(before: ElementRegion[], after: ElementRegion[]): { dy: number; pinned: Set<string> } | undefined {
  const then = new Map<string, ElementRegion[]>();
  for (const e of before) then.set(key(e), [...(then.get(key(e)) ?? []), e]);
  const moves: number[] = [];
  const pinned = new Set<string>();
  for (const e of after) {
    const candidates = then.get(key(e));
    if (!candidates || candidates.length !== 1) continue; // Not there before, or not told apart from its twins.
    const delta = candidates[0]!.frame.y - e.frame.y;
    if (Math.abs(delta) < 0.75) pinned.add(key(e));
    else moves.push(delta);
  }
  if (!moves.length) return { dy: 0, pinned };
  // Elements do not all move by exactly the same amount: a large title settles a point or two apart from the
  // rows under it. So: the middle value, and most of what moved must be within a few points of it, and upward.
  moves.sort((a, b) => a - b);
  const middle = moves[Math.floor(moves.length / 2)]!;
  const together = moves.filter((d) => Math.abs(d - middle) <= 3).length;
  if (middle <= 0 || together / moves.length < 0.7) return undefined;
  return { dy: Math.round(middle), pinned };
}

export interface TallPlan {
  /** Size of the stitched picture, in points. */
  size: { width: number; height: number };
  /** Heights, in points, of what stays put at the top and at the bottom of the screen while the rest scrolls. */
  pinned: { top: number; bottom: number };
  /** Bands to copy: from stop `stop`, rows `from` to `to` (points, in that stop's picture), placed at `at`. */
  bands: { stop: number; from: number; to: number; at: number }[];
  regions: ElementRegion[];
}

/**
 * Works out the stitched picture from the stops and how far each scroll went (`offsets[i]`: how far stop i
 * is scrolled from the top, so `offsets[0]` is 0).
 */
export function planTall(screen: { width: number; height: number }, stops: ElementRegion[][], offsets: number[], pinnedKeys: Set<string>): TallPlan {
  const first = stops[0] ?? [];
  const onScreen = (e: ElementRegion) => e.frame.y < screen.height && e.frame.y + e.frame.height > 0;
  const fixed = first.filter((e) => pinnedKeys.has(key(e)) && onScreen(e));
  // What stays put in the upper half is the top band; in the lower half, the bottom band.
  const top = Math.max(0, ...fixed.filter((e) => e.frame.y + e.frame.height / 2 < screen.height / 2).map((e) => e.frame.y + e.frame.height));
  const bottomEdge = Math.min(screen.height, ...fixed.filter((e) => e.frame.y + e.frame.height / 2 >= screen.height / 2).map((e) => e.frame.y));
  const bottom = screen.height - bottomEdge;
  const scrolled = offsets.at(-1) ?? 0;

  // The first screen down to the bottom band, then from each later stop the rows that came into view, then the bottom band.
  const bands: TallPlan['bands'] = [{ stop: 0, from: 0, to: bottomEdge, at: 0 }];
  for (let i = 1; i < stops.length; i++) {
    const dy = offsets[i]! - offsets[i - 1]!;
    if (dy > 0) bands.push({ stop: i, from: bottomEdge - dy, to: bottomEdge, at: bottomEdge + offsets[i - 1]! });
  }
  if (bottom > 0) bands.push({ stop: stops.length - 1, from: bottomEdge, to: screen.height, at: bottomEdge + scrolled });
  const height = screen.height + scrolled;

  // Regions: pinned ones once, where they sit; scrolling ones where they are in the stitched picture.
  const placed: ElementRegion[] = [];
  const seen = new Set<string>();
  for (const e of fixed) {
    const lower = e.frame.y + e.frame.height / 2 >= screen.height / 2;
    placed.push({ ...e, frame: { ...e.frame, y: lower ? e.frame.y + scrolled : e.frame.y } });
    seen.add(key(e));
  }
  for (const [i, elements] of stops.entries()) {
    for (const e of elements) {
      if (pinnedKeys.has(key(e))) continue;
      // Only what is in the part of the screen that scrolls at this stop: under the top band, above the bottom one.
      if (e.frame.y + e.frame.height <= top || e.frame.y >= bottomEdge) continue;
      const y = e.frame.y + offsets[i]!;
      const id = `${key(e)}@${Math.round(y)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      placed.push({ ...e, frame: { ...e.frame, y } });
    }
  }
  return { size: { width: screen.width, height }, pinned: { top, bottom }, bands, regions: regionsWithin(placed, { width: screen.width, height }) };
}

/** Cuts the bands out of the stops' pictures and joins them into one. */
export async function stitch(plan: TallPlan, stops: Stop[], scale: number): Promise<Buffer> {
  const px = (points: number) => Math.round(points * scale);
  const width = px(plan.size.width);
  const parts = await Promise.all(
    plan.bands.filter((band) => px(band.to) - px(band.from) > 0).map(async (band) => ({
      input: await sharp(stops[band.stop]!.png).extract({ left: 0, top: px(band.from), width, height: px(band.to) - px(band.from) }).png().toBuffer(),
      left: 0,
      top: px(band.at),
    })),
  );
  return sharp({ create: { width, height: px(plan.size.height), channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(parts).png().toBuffer();
}

/** WebP holds at most 16383 pixels a side. A stitched still stops growing before that. */
const maxPixels = 16000;

/**
 * Captures the screen as it is, and if its content goes on below the fold, the whole of it.
 * Falls back to the one-screen capture whenever the scrolling cannot be followed with certainty.
 */
export async function captureTall(sim: Simulator, settleMs = 900): Promise<ScreenCapture> {
  const first = await sim.capture(settleMs);
  const { screen } = first;
  if (!first.elements.some((e) => e.frame.y < screen.height && e.frame.y + e.frame.height > screen.height + 1) && !first.elements.some((e) => e.frame.y >= screen.height)) return first;
  const scale = first.png.readUInt32BE(16) / screen.width;
  const stops: Stop[] = [first];
  const offsets = [0];
  let pinned: Set<string> | undefined;
  for (let i = 0; i < 14; i++) {
    await sim.scrollDown();
    const next = await sim.capture(500);
    const step = scrolledBy(stops.at(-1)!.elements, next.elements);
    if (!step || step.dy > screen.height * 0.75) return first; // Could not follow it: keep the one screen we are sure of.
    if (step.dy === 0) break;
    pinned = pinned ? new Set([...pinned].filter((k) => step.pinned.has(k))) : step.pinned;
    offsets.push(offsets.at(-1)! + step.dy);
    stops.push(next);
    if ((screen.height + offsets.at(-1)! + screen.height) * scale > maxPixels) break;
  }
  if (stops.length === 1) return first;
  const plan = planTall(screen, stops.map((s) => s.elements), offsets, pinned ?? new Set());
  return { png: await stitch(plan, stops, scale), screen, regions: plan.regions, elements: first.elements, pinned: plan.pinned };
}
