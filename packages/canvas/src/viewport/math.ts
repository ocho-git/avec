// Viewport math. Pure: no DOM, no clock.
// A viewport maps world units (points of the app's screens) to pixels on the page:
//   page = world * k + (x, y)
import type { Rect } from '@avec/protocol';

export interface Viewport {
  x: number;
  y: number;
  /** Pixels per world unit. 1 shows a still at its size in points. */
  k: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Page pixels kept clear around what is fitted: the bar, the chrome above a frame, a sheet. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const MIN_K = 0.001; // A long full-page strip can be much wider than the organized grid.
export const MAX_K = 8;

export function clampK(k: number): number {
  return Math.min(MAX_K, Math.max(MIN_K, k));
}

export function toWorld(v: Viewport, p: Point): Point {
  return { x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k };
}

export function toPage(v: Viewport, p: Point): Point {
  return { x: p.x * v.k + v.x, y: p.y * v.k + v.y };
}

export function panBy(v: Viewport, dx: number, dy: number): Viewport {
  return { x: v.x + dx, y: v.y + dy, k: v.k };
}

/** Sets the zoom to `k`, keeping the world point under the page point `at` where it is. */
export function zoomTo(v: Viewport, at: Point, k: number): Viewport {
  const next = clampK(k);
  const ratio = next / v.k;
  return { x: at.x - (at.x - v.x) * ratio, y: at.y - (at.y - v.y) * ratio, k: next };
}

/** Multiplies the zoom by `factor` around the page point `at`. */
export function zoomBy(v: Viewport, at: Point, factor: number): Viewport {
  return zoomTo(v, at, v.k * factor);
}

/** The viewport that shows all of `rect`, centred in what the insets leave free. Never zooms past `maxK`. */
export function fitRect(rect: Rect, size: Size, insets: Insets, maxK = 1): Viewport {
  const freeW = Math.max(1, size.width - insets.left - insets.right);
  const freeH = Math.max(1, size.height - insets.top - insets.bottom);
  const k = clampK(Math.min(maxK, freeW / Math.max(1, rect.width), freeH / Math.max(1, rect.height)));
  return {
    k,
    x: insets.left + (freeW - rect.width * k) / 2 - rect.x * k,
    y: insets.top + (freeH - rect.height * k) / 2 - rect.y * k,
  };
}

/** The viewport that fits the width of `rect` and puts its top at the top inset. For a first look on a narrow screen. */
export function fitWidth(rect: Rect, size: Size, insets: Insets, maxK = 1): Viewport {
  const freeW = Math.max(1, size.width - insets.left - insets.right);
  const k = clampK(Math.min(maxK, freeW / Math.max(1, rect.width)));
  return { k, x: insets.left + (freeW - rect.width * k) / 2 - rect.x * k, y: insets.top - rect.y * k };
}

/** The part of the world that is on the page, grown by `margin` page pixels on every side. */
export function visibleRect(v: Viewport, size: Size, margin = 0): Rect {
  return {
    x: (-margin - v.x) / v.k,
    y: (-margin - v.y) / v.k,
    width: (size.width + margin * 2) / v.k,
    height: (size.height + margin * 2) / v.k,
  };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

/**
 * The viewport part of the way from `a` to `b`. Zoom moves evenly in ratio, and the world point
 * at the centre of the page moves in a straight line, so a move reads as one motion.
 */
export function between(a: Viewport, b: Viewport, t: number, size: Size): Viewport {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const centre = { x: size.width / 2, y: size.height / 2 };
  const from = toWorld(a, centre);
  const to = toWorld(b, centre);
  const k = a.k * Math.pow(b.k / a.k, t);
  // Move the centre by the share of the zoom already covered, so zooming out does not swing wide.
  const s = a.k === b.k ? t : (1 / a.k - 1 / k) / (1 / a.k - 1 / b.k);
  const cx = from.x + (to.x - from.x) * s;
  const cy = from.y + (to.y - from.y) * s;
  return { k, x: centre.x - cx * k, y: centre.y - cy * k };
}

export function sameViewport(a: Viewport, b: Viewport): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.k / b.k - 1) < 1e-5;
}
