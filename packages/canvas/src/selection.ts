import type { Id } from '@avec/protocol';
import type { VisibleRegion } from './regions.ts';

/** What the panel is about. */
export type Selection =
  /** A still, or one element on it (`region`). `key` is the placement that was clicked, when a still shows more than once. */
  | { kind: 'frame'; frameId: Id; key?: string; region: VisibleRegion | null }
  /** A picture someone pasted or dropped. */
  | { kind: 'media'; mediaId: Id }
  /** A thread, opened from its pin or from a list. */
  /** `beside`: the placement the panel sits beside instead of its own still, after a jump from its list. */
  | { kind: 'thread'; threadId: Id; key?: string; beside?: string }
  /** A spot in empty canvas space, for a note. World units of the current view's layout. */
  | { kind: 'place'; x: number; y: number };

/** How a pin looks: what its thread is waiting on, and whether it is done with. */
export type PinLook = 'note' | 'waiting' | 'working' | 'done' | 'partly' | 'not_done' | 'question';

export interface PinView {
  threadId: Id;
  /** Unique per pin on the surface. */
  key: string;
  x: number;
  y: number;
  /** Page pixels to the right, when several pins share a spot. */
  stack: number;
  detached: boolean;
  look: PinLook;
  resolved: boolean;
  /** The element's box in world units, outlined when the pin is hovered or its thread is open. */
  box?: { x: number; y: number; width: number; height: number } | undefined;
  /** On a tall still, its element is scrolled out of the window: the pin waits at the window's edge. */
  offscreen?: 'above' | 'below' | undefined;
}
