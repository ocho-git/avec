// Tall stills: one stitched picture of a whole scrolling screen, shown in a viewport-sized frame. Pure.
//
// The picture's rows, from the top: the top band (`pinned.top` points), the content, the bottom band
// (`pinned.bottom` points). In the frame, the bands stay put and the content shows through the window between
// them, moved up by the scroll. Everything else on a frame (regions, pins, drawings, boxes) is in the picture's
// coordinates, and is moved into the frame's with `toFrame`.
import type { Frame, Rect } from '@avec/protocol';

export interface Tall {
  /** The device screen, in points. */
  width: number;
  height: number;
  /** The whole picture, in points. */
  imageHeight: number;
  top: number;
  bottom: number;
  /** How tall the content is, and how much of it shows at once. */
  content: number;
  window: number;
  /** How far the content can scroll. */
  max: number;
}

/** The tall-still measures of a frame, or null for a frame of one screen. */
export function tallOf(frame: Frame): Tall | null {
  const vp = frame.viewport;
  const pinned = frame.pinned;
  if (!vp || !pinned) return null;
  const scale = frame.image.scale > 0 ? frame.image.scale : 1;
  const imageHeight = frame.image.height / scale;
  if (imageHeight <= vp.height + 0.5) return null;
  const top = Math.max(0, pinned.top);
  const bottom = Math.max(0, pinned.bottom);
  const window = Math.max(0, vp.height - top - bottom);
  const content = Math.max(0, imageHeight - top - bottom);
  return { width: vp.width, height: vp.height, imageHeight, top, bottom, content, window, max: Math.max(0, content - window) };
}

export function clampScroll(t: Tall, scroll: number): number {
  return Math.min(t.max, Math.max(0, scroll));
}

/** Which part of the picture a y belongs to. */
export function bandOf(t: Tall, pictureY: number): 'top' | 'content' | 'bottom' {
  if (pictureY < t.top) return 'top';
  if (pictureY >= t.imageHeight - t.bottom) return 'bottom';
  return 'content';
}

/** How far a band is moved up from where it sits in the picture, at a scroll. */
export function shiftOf(t: Tall, band: 'top' | 'content' | 'bottom', scroll: number): number {
  return band === 'top' ? 0 : band === 'bottom' ? t.imageHeight - t.height : clampScroll(t, scroll);
}

/** The rows of the picture that show, and where, at a scroll: the top band, the content window, the bottom band. */
export function visibleRows(t: Tall, scroll: number): { from: number; to: number; at: number }[] {
  const s = clampScroll(t, scroll);
  const rows = [];
  if (t.top > 0) rows.push({ from: 0, to: t.top, at: 0 });
  if (t.window > 0) rows.push({ from: t.top + s, to: t.top + s + t.window, at: t.top });
  if (t.bottom > 0) rows.push({ from: t.imageHeight - t.bottom, to: t.imageHeight, at: t.height - t.bottom });
  return rows;
}

/** A point in the frame to the picture's coordinates, at a scroll: what is under it. */
export function toPicture(t: Tall, frameY: number, scroll: number): number {
  if (frameY < t.top) return frameY;
  if (frameY >= t.height - t.bottom) return frameY + (t.imageHeight - t.height);
  return frameY + clampScroll(t, scroll);
}

/**
 * A rect in the picture to the frame's coordinates, at a scroll: where it shows, clipped to its band (content
 * is clipped under the bands), or null when none of it is in view. A rect that spans bands is treated as the
 * band its top is in.
 */
export function toFrame(t: Tall, r: Rect, scroll: number): Rect | null {
  const band = bandOf(t, r.y);
  const y = r.y - shiftOf(t, band, scroll);
  const [lo, hi] = band === 'top' ? [0, t.top] : band === 'bottom' ? [t.height - t.bottom, t.height] : [t.top, t.height - t.bottom];
  const y0 = Math.max(lo, y);
  const y1 = Math.min(hi, y + r.height);
  if (y1 - y0 <= 0.5) return null;
  return { x: r.x, y: y0, width: r.width, height: y1 - y0 };
}

/** Where a picture rect is relative to the window: in view, above it or below it (scrolled out). */
export function whereIs(t: Tall, r: Rect, scroll: number): 'in' | 'above' | 'below' {
  if (bandOf(t, r.y) !== 'content') return 'in';
  const y = r.y - clampScroll(t, scroll);
  if (y + r.height <= t.top + 0.5) return 'above';
  if (y >= t.height - t.bottom - 0.5) return 'below';
  return 'in';
}

/**
 * The scroll that brings a picture rect into view, moving as little as needed; centred when it does not fit.
 * Rects in a band are always in view: the scroll stays.
 */
export function scrollToShow(t: Tall, r: Rect, scroll: number): number {
  if (bandOf(t, r.y) !== 'content') return clampScroll(t, scroll);
  const s = clampScroll(t, scroll);
  const top = r.y - t.top; // the scroll that puts its top at the window's top
  const bottom = r.y + r.height - t.top - t.window; // ... its bottom at the window's bottom
  if (r.height >= t.window) return clampScroll(t, r.y + r.height / 2 - t.top - t.window / 2);
  if (top < s) return clampScroll(t, top - 12);
  if (bottom > s) return clampScroll(t, bottom + 12);
  return s;
}

/** The size of a placement's picture: a tall still is as tall as its whole picture, any other still its frame. */
export function pictureBox(p: { frame: Frame; width: number; height: number }): { width: number; height: number } {
  const t = tallOf(p.frame);
  return t ? { width: p.width, height: t.imageHeight } : { width: p.width, height: p.height };
}

/** Which band a picture rect sits in, for things drawn on it: its top's band, unless all of it is in the top band. */
export function bandOfRect(t: Tall, r: Rect): 'top' | 'content' | 'bottom' {
  if (r.y + r.height <= t.top) return 'top';
  if (r.y >= t.imageHeight - t.bottom) return 'bottom';
  return 'content';
}
