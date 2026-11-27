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
  /** The rect is a screen in its card: the panel lines up with the card (its top and its right edge), not the picture. */
  card?: boolean;
}

/** A screen's card: the room round the picture (up to 16 page pixels, and no more than 28 world units), and the lines above it. */
export const CARD_PAD = 16;
export const CARD_PAD_MAX = 28;
export const CARD_HEAD = 28;
/** Page pixels between a card's right edge and its panel: a little tighter than beside a bare picture. */
export const CARD_GAP = 12;

/** Where the panel goes on the page, given the target and the panel's size. Pure. */
export function panelPlace(
  target: PanelTarget,
  v: { x: number; y: number; k: number },
  view: { width: number; height: number },
  panel: { width: number; height: number },
  top: number,
): { left: number; top: number; overflow: number } {
  const pad = target.card ? Math.min(CARD_PAD, CARD_PAD_MAX * v.k) : 0;
  const left = (target.rect.x + target.rect.width) * v.k + v.x + pad + (target.card ? CARD_GAP : PANEL_GAP);
  const frameTop = target.rect.y * v.k + v.y - (target.card ? pad + CARD_HEAD : 0);
  const focusTop = target.focus.y * v.k + v.y;
  const maxTop = Math.max(top, view.height - panel.height - EDGE);
  // The frame's top; or, when that is well above the view (a tall still, scrolled), the thing it is about.
  let y = top - frameTop <= 120 ? frameTop : focusTop - 24;
  y = Math.min(maxTop, Math.max(top, y));
  return { left, top: y, overflow: Math.max(0, left + panel.width + EDGE - view.width) };
}

