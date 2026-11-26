// Where to look when a layout first opens. Pure.
import { clampK, fitRect, type Insets, type Size, type Viewport } from '../viewport/math.ts';
import type { Layout } from './types.ts';

/** A frame narrower than this on the page is too small to tell apart at a first look. */
export const MIN_FIRST_LOOK = 88;
/** How wide a frame is drawn when everything does not fit. */
export const FIRST_LOOK = 160;

/**
 * Everything, if the stills stay large enough to read. Otherwise the top left corner, with frames
 * at a readable size; on a phone that is two of them side by side.
 * The layout itself never depends on the page size, only this does.
 */
export function firstLook(layout: Layout, size: Size, insets: Insets): Viewport {
  const all = fitRect(layout.bounds, size, insets);
  const first = layout.sections?.[0] ?? layout.groups[0];
  const frame = layout.frames[0];
  if (!first || !frame) return all;
  if (frame.width * all.k >= MIN_FIRST_LOOK) return all;
  const k = clampK(FIRST_LOOK / frame.width);
  return { k, x: insets.left - first.x * k, y: insets.top - first.y * k };
}
