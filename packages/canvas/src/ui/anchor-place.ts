// Where a panel floats beside what it belongs to. Pure.
import type { Rect } from '@avec/protocol';

/** Page pixels kept clear at the page's edges. */
const EDGE = 16;

/** Page pixels between a frame's right edge and its panel, at any zoom. */
export const PANEL_GAP = 20;

export interface PanelTarget {
  /** What the panel belongs to, in world units: a still, a picture, a drawing, a spot. The panel sits to its right. */
  rect: Rect;
  /** What the panel is about, in world units (an element, a pin, a drawing). Kept in view; on a phone, above the sheet. */
  focus: Rect;
  /** Changes when the panel is opened for something else: the canvas moves to make room once per key. */
  key: string;
}

/** Where the panel goes on the page, given the target and the panel's size. Pure. */
export function panelPlace(
  target: PanelTarget,
  v: { x: number; y: number; k: number },
  view: { width: number; height: number },
  panel: { width: number; height: number },
  top: number,
): { left: number; top: number; overflow: number } {
  const left = (target.rect.x + target.rect.width) * v.k + v.x + PANEL_GAP;
  const frameTop = target.rect.y * v.k + v.y;
  const focusTop = target.focus.y * v.k + v.y;
  const maxTop = Math.max(top, view.height - panel.height - EDGE);
  // The frame's top; or, when that is well above the view (a tall still, scrolled), the thing it is about.
  let y = top - frameTop <= 120 ? frameTop : focusTop - 24;
  y = Math.min(maxTop, Math.max(top, y));
  return { left, top: y, overflow: Math.max(0, left + panel.width + EDGE - view.width) };
}

