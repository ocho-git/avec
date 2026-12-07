// Where to look when a layout first opens. Pure.
import { clampK, fitRect, type Insets, type Size, type Viewport } from '../viewport/math.ts';
import { GRID } from './grid.ts';
import type { Layout, PlacedFrame } from './types.ts';

/** A frame narrower than this on the page is too small to tell apart at a first look. */
export const MIN_FIRST_LOOK = 88;
/** How wide a frame is drawn when everything does not fit. */
export const FIRST_LOOK = 160;

/**
 * Everything, if the stills stay large enough to read. Otherwise what changed last (`latest`, a still of the newest
 * version), centred, with frames at a readable size; with nothing newer, the top left corner. On a phone that is two
 * of them side by side. The layout itself never depends on the page size, only this does.
 */
export function firstLook(layout: Layout, size: Size, insets: Insets, latest?: PlacedFrame): Viewport {
  const all = fitRect(layout.bounds, size, insets);
  const first = layout.sections?.[0] ?? layout.groups[0];
  const frame = layout.frames[0];
  if (!first || !frame) return all;
  if (frame.width * all.k >= MIN_FIRST_LOOK) return all;
  const k = clampK(FIRST_LOOK / frame.width);
  if (latest && latest !== frame) {
    const cx = (insets.left + size.width - insets.right) / 2, cy = (insets.top + size.height - insets.bottom) / 2;
    let x = cx - (latest.x + latest.width / 2) * k, y = cy - (latest.y + latest.height / 2) * k;
    // A canvas cut just past its own edge (a section's title half gone) looks broken: when the edge is that close,
    // start at it instead, as long as what changed stays in view.
    // A section's outline and name reach past its groups on the left (see `.section-frame`).
    const edge = Math.min(layout.bounds.x, ...(layout.sections ?? []).map((sec) => sec.x - 2 * GRID.frameGap));
    const left = edge * k + x, top = layout.bounds.y * k + y;
    if (left < insets.left && (latest.x + latest.width) * k + x + (insets.left - left) <= size.width - insets.right) x += insets.left - left;
    if (top < insets.top && (latest.y + latest.height) * k + y + (insets.top - top) <= size.height - insets.bottom) y += insets.top - top;
    return { k, x, y };
  }
  // With sections, from the left of the first one's outline; on a phone the frames come first, two side by side.
  const outline = layout.sections?.[0] && size.width > 640 ? 2 * GRID.frameGap : 0;
  return { k, x: insets.left - (first.x - outline) * k, y: insets.top - first.y * k };
}

/** A still of the lane's newest version that has any, first in the layout's order: where the last change shows. */
export function latestChange(layout: Layout, versions: readonly string[] | undefined): PlacedFrame | undefined {
  if (!versions?.length) return undefined;
  const order = new Map(versions.map((id, i) => [id, i]));
  let best: PlacedFrame | undefined;
  for (const placed of layout.frames) if ((order.get(placed.frame.versionId) ?? -1) > (best ? order.get(best.frame.versionId) ?? -1 : -1)) best = placed;
  return best;
}
