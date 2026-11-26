// How wide the right panel is. Pulled by its left edge; kept in this browser, and the page works without it.
export const RAIL_DEFAULT = 380;
/** Narrow enough to show the tabs, the open tab's name and the huddle in one row; no narrower. */
export const RAIL_MIN = 360;
export const RAIL_MAX = 720;
const KEY = 'avec.rail.right.v1';

/** The gap kept between the panels, and at the page's edge: the same as the padding outside them. */
export const RAIL_GAP = 12;

/**
 * Within the limits, and never closer to the left panel than the gap. `leftEdge` is where the left panel ends,
 * measured from the page's left (its own gap included).
 */
export function clampRailWidth(width: number, page: number, leftEdge: number): number {
  const room = page - RAIL_GAP - leftEdge - RAIL_GAP;
  const max = Math.min(RAIL_MAX, Math.max(200, room));
  return Math.round(Math.max(Math.min(RAIL_MIN, max), Math.min(max, width)));
}

export function loadRailWidth(storage?: Pick<Storage, 'getItem'>): number {
  try {
    const v = Number((storage ?? localStorage).getItem(KEY));
    // A width kept from when the minimum was lower is taken up to the new one.
    return Number.isFinite(v) && v > 0 && v <= RAIL_MAX ? Math.max(RAIL_MIN, Math.round(v)) : RAIL_DEFAULT;
  } catch {
    return RAIL_DEFAULT;
  }
}

export function saveRailWidth(width: number, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(KEY, String(Math.round(width)));
  } catch {
    // Not saved: it is the default again next time.
  }
}
