// Sending again after a failure, without making a second copy. An answer can be lost after the Mac took what was
// sent: a new id on the retry would then add it twice, and a drawing's first stroke would be refused as a reused id.
import type { CanvasState, Id, Stroke } from '@avec/protocol';

/** What one attempt to send is called, kept across retries of the same thing. */
export interface Pending {
  key: string;
  id: Id;
}

/** The id for sending `key` (the text, or what else makes it the same thing): the one from the last try, or a new one. */
export function resendId(pending: Pending | null, key: string, make: () => Id): Pending {
  return pending && pending.key === key ? pending : { key, id: make() };
}

/** A drawing's strokes that are not on the canvas yet: the ones an earlier try already got there are not sent again. */
export function strokesLeft(state: CanvasState, strokes: readonly Stroke[]): Stroke[] {
  return strokes.filter((s) => !state.strokes[s.id]);
}
