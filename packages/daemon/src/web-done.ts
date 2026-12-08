// Which web pages the newest version already has current stills of. Kept out of the capture queue's own files.
import { sameStills, type CanvasState, type Id } from '@avec/protocol';
import { currentWebCapture, webSubjectKey } from './capture/web-budget.ts';

/**
 * The web subjects with a current still for `versionId`: taken in it, or in the version whose work it shows when it
 * is a commit of work already shown (`sameStills`), which is never captured again.
 */
export function webDone(state: CanvasState, laneId: Id, versionId: Id | undefined): Set<string> {
  const counts = new Set(sameStills(state, versionId));
  return new Set(Object.values(state.frames).filter((f) => f.laneId === laneId && counts.has(f.versionId) && currentWebCapture(f)).map((f) => webSubjectKey(f.subject.screenId, f.subject.stateId ?? '', f.subject.appearance)));
}
