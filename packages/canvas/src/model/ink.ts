// The pen. Pure: smoothing, the outline a stroke is drawn as, where it is anchored, and which strokes show.
//
// A stroke drawn on a still is anchored to that still's subject (its screen and state, and its flow step when
// drawn on one), with its points in the still's own points, so it shows on that still in every view and version.
// A stroke drawn in empty space belongs to that view's layout only, with its points in layout units.
// `width` is in page pixels: a stroke looks the same weight at any zoom.
import type { Anchor, Frame, Id, Stroke, ViewMode } from '@avec/protocol';
import type { PlacedFrame } from '../layout/types.ts';
import { pictureBox } from './tall.ts';

/**
 * Whether a stroke with this anchor belongs on this frame: the very same subject. A stroke drawn on a flow step
 * names the step, because a flow step and the preview of the same screen and state are different pictures.
 */
export function inkOnFrame(anchor: Anchor, frame: Frame): boolean {
  if ((anchor.appearance ?? 'light') !== (frame.subject.appearance ?? 'light')) return false;
  if (anchor.place || anchor.laneId !== frame.laneId || anchor.screenId !== frame.subject.screenId) return false;
  if (anchor.stateId !== frame.subject.stateId) return false;
  if (anchor.flowId === undefined) return frame.subject.flowId === undefined;
  return anchor.flowId === frame.subject.flowId && (anchor.stepIndex ?? 0) === (frame.subject.stepIndex ?? 0);
}

export type InkPoint = [x: number, y: number, pressure: number];

/** Colours that read on a light still and on the canvas in both themes. */
export const INK = [
  { color: '#f2423a', name: 'Red' },
  { color: '#f08a00', name: 'Orange' },
  { color: '#22a84a', name: 'Green' },
  { color: '#1a7cf5', name: 'Blue' },
  { color: '#9b51e0', name: 'Purple' },
] as const;

/** Page pixels: the one width there is. */
export const INK_WIDTH = 3;

/** Pressure for input that does not report it (a mouse, a finger): a steady line. */
export const STEADY = 0.5;

/**
 * Fewer, smoother points that still follow the hand: points closer than `minDist` to the last kept one are
 * dropped, then each inner point moves a quarter of the way toward its neighbours' middle. The first and last
 * points stay exactly where the pen went down and came up.
 */
export function smoothStroke(points: readonly InkPoint[], minDist: number): InkPoint[] {
  if (points.length === 0) return [];
  const kept: InkPoint[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    const last = kept[kept.length - 1]!;
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= minDist) kept.push(p);
  }
  const end = points[points.length - 1]!;
  const last = kept[kept.length - 1]!;
  if (kept.length > 1 && last !== end) kept[kept.length - 1] = end;
  else if (kept.length === 1 && end !== kept[0]) kept.push(end);
  if (kept.length < 3) return kept.map((p) => [...p] as InkPoint);
  const out: InkPoint[] = [[...kept[0]!] as InkPoint];
  for (let i = 1; i < kept.length - 1; i++) {
    const a = kept[i - 1]!, b = kept[i]!, c = kept[i + 1]!;
    out.push([(a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4, (a[2] + 2 * b[2] + c[2]) / 4]);
  }
  out.push([...kept[kept.length - 1]!] as InkPoint);
  return out;
}

/** How wide the line is at a point, as a share of the stroke's width: 0.5 to 1.5, 1 at steady pressure. */
export function pressureFactor(p: number): number {
  return 0.5 + Math.min(1, Math.max(0, p));
}

/**
 * The outline of a stroke as a closed polygon, for filling: the left edge out, a round cap, the right
 * edge back, a round cap. `width` is in the same units as the points.
 */
export function strokeOutline(points: readonly InkPoint[], width: number): [number, number][] {
  if (points.length === 0) return [];
  const r = (i: number) => (width * pressureFactor(points[i]![2])) / 2;
  if (points.length === 1) return circle(points[0]![0], points[0]![1], r(0));
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)]!;
    const next = points[Math.min(points.length - 1, i + 1)]!;
    let dx = next[0] - prev[0];
    let dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const [x, y] = points[i]!;
    const w = r(i);
    left.push([x - dy * w, y + dx * w]);
    right.push([x + dy * w, y - dx * w]);
  }
  const end = points[points.length - 1]!;
  const start = points[0]!;
  return [...left, ...cap(end, points[points.length - 2]!, r(points.length - 1)), ...right.reverse(), ...cap(start, points[1]!, r(0))];
}

/** A half circle around `at`, facing away from `from`, from the left edge round to the right. */
function cap(at: InkPoint, from: InkPoint, r: number): [number, number][] {
  const angle = Math.atan2(at[1] - from[1], at[0] - from[0]);
  const out: [number, number][] = [];
  for (let i = 1; i < 8; i++) {
    const a = angle + Math.PI / 2 - (i * Math.PI) / 8;
    out.push([at[0] + Math.cos(a) * r, at[1] + Math.sin(a) * r]);
  }
  return out;
}

function circle(x: number, y: number, r: number): [number, number][] {
  return Array.from({ length: 12 }, (_, i) => [x + Math.cos((i * Math.PI) / 6) * r, y + Math.sin((i * Math.PI) / 6) * r] as [number, number]);
}

/** An SVG path for a polygon, rounded to a precision that keeps the string short. */
export function polygonPath(polygon: readonly [number, number][]): string {
  if (polygon.length === 0) return '';
  const n = (v: number) => String(Math.round(v * 100) / 100);
  return `M${polygon.map(([x, y]) => `${n(x)} ${n(y)}`).join('L')}Z`;
}

// Anchoring ----------------------------------------------------------------------------------------

/**
 * Where a stroke drawn at these world points belongs: the still most of it lies on (its screen and state,
 * points in that still's points), or else the view's layout (points as they are).
 */
export function anchorStroke(
  world: readonly InkPoint[],
  frames: readonly PlacedFrame[],
  laneId: Id,
  view: ViewMode,
): { anchor: Anchor; points: InkPoint[] } {
  let best: PlacedFrame | undefined;
  let most = 0;
  for (const f of frames) {
    let inside = 0;
    const h = pictureBox(f).height;
    for (const [x, y] of world) if (x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + h) inside++;
    if (inside > most) {
      most = inside;
      best = f;
    }
  }
  // More than half of it on one still: it is about that still.
  if (best && most * 2 > world.length) {
    const s = best.frame.subject;
    const anchor: Anchor = { laneId, screenId: s.screenId, ...(s.appearance ? { appearance: s.appearance } : {}) };
    if (s.stateId !== undefined) anchor.stateId = s.stateId;
    if (s.flowId !== undefined) {
      anchor.flowId = s.flowId;
      anchor.stepIndex = s.stepIndex ?? 0;
    }
    return { anchor, points: world.map(([x, y, p]) => [x - best!.x, y - best!.y, p]) };
  }
  const first = world[0] ?? [0, 0, STEADY];
  return { anchor: { laneId, place: { view, x: first[0], y: first[1] } }, points: world.map((p) => [...p] as InkPoint) };
}

export interface PlacedStroke {
  key: string;
  stroke: Stroke;
  /** Added to the stroke's points to place it in the layout. */
  dx: number;
  dy: number;
}

/** Each stroke, once per frame it belongs on (every placement of that very subject), or in its view's layout. */
export function placeStrokes(strokes: readonly Stroke[], frames: readonly PlacedFrame[], view: ViewMode): PlacedStroke[] {
  const out: PlacedStroke[] = [];
  for (const stroke of strokes) {
    if (stroke.anchor.place) {
      if (stroke.anchor.place.view === view) out.push({ key: stroke.id, stroke, dx: 0, dy: 0 });
      continue;
    }
    for (const f of frames) {
      if (inkOnFrame(stroke.anchor, f.frame)) out.push({ key: `${stroke.id}@${f.key}`, stroke, dx: f.x, dy: f.y });
    }
  }
  return out;
}




/** Whether a new stroke belongs to the drawing being made: the very same still, or empty space in the same view. */
export function sameDrawing(a: Anchor, b: Anchor): boolean {
  if (a.place || b.place) return !!a.place && !!b.place && a.place.view === b.place.view && a.laneId === b.laneId;
  return a.laneId === b.laneId && a.screenId === b.screenId && a.stateId === b.stateId && a.flowId === b.flowId && (a.stepIndex ?? 0) === (b.stepIndex ?? 0);
}

/** The box round some strokes' points, in their own units, or null when there are none. */
export function strokeBox(strokes: readonly { points: readonly (readonly number[])[] }[]): { x: number; y: number; width: number; height: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) {
    for (const [x, y] of s.points) {
      if (x! < x0) x0 = x!;
      if (y! < y0) y0 = y!;
      if (x! > x1) x1 = x!;
      if (y! > y1) y1 = y!;
    }
  }
  return x0 === Infinity ? null : { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Which strokes to draw. A drawing belongs to its thread: it shows while the thread is open, and while the
 * thread is selected even once resolved. Loose strokes (from before drawings were comments) always show.
 */
export function strokesToShow(strokes: readonly Stroke[], threads: readonly { id: Id; status: 'open' | 'resolved'; strokes?: Id[] }[], selectedThread?: Id): Stroke[] {
  const owner = new Map<Id, { id: Id; status: 'open' | 'resolved' }>();
  for (const t of threads) for (const id of t.strokes ?? []) owner.set(id, t);
  return strokes.filter((s) => {
    const t = owner.get(s.id);
    return !t || t.status === 'open' || t.id === selectedThread;
  });
}

/** How far a point is from a stroke's line, in the stroke's own units (a stroke of one point is a dot). */
export function distanceToStroke(points: readonly (readonly number[])[], dx: number, dy: number, at: { x: number; y: number }): number {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const ax = points[i]![0]! + dx, ay = points[i]![1]! + dy;
    const next = points[i + 1];
    const bx = next ? next[0]! + dx : ax, by = next ? next[1]! + dy : ay;
    const vx = bx - ax, vy = by - ay;
    const len2 = vx * vx + vy * vy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((at.x - ax) * vx + (at.y - ay) * vy) / len2));
    best = Math.min(best, Math.hypot(at.x - (ax + t * vx), at.y - (ay + t * vy)));
  }
  return best;
}
