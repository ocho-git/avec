import { captureAppearances, representativeWebScreens, type Frame, type ScreenMap } from '@avec/protocol';
export const WEB_CAPTURE_SCALE = 2;
export const WEB_CAPTURE_CHROME_VERSION = 1;
/** Old low-density captures stay visible while the queue replaces them. */
export const currentWebCapture = (frame: Frame) => frame.source === 'web' && frame.webCapture?.elementsVersion === 2 && frame.webCapture.chromeVersion === WEB_CAPTURE_CHROME_VERSION && frame.image.scale >= WEB_CAPTURE_SCALE;
export const BACKGROUND_WEB_SNAPSHOTS = 4;
export const webSubjectKey = (screenId: string, stateId: string, appearance?: string) => JSON.stringify(appearance === 'dark' ? [screenId,stateId,'dark'] : [screenId,stateId]);
export function webSnapshotSubjects(map: ScreenMap | undefined, interested: readonly string[] = [], all = false): string[] {
  const representatives = representativeWebScreens(map);
  const requested = new Set(interested);
  return map?.screens.flatMap(s => s.states.filter(t => t.web).flatMap(t => captureAppearances(map!).filter(a => all || representatives.has(s.id) || requested.has(webSubjectKey(s.id,t.id,a))).map(a => webSubjectKey(s.id,t.id,a)))) ?? [];
}
/** Completed and failed subjects leave the queue; failures wait for an explicit retry or a new version. */
export function pendingWebSnapshots(map: ScreenMap | undefined, interested: readonly string[], completed: ReadonlySet<string>, failed: ReadonlySet<string>, all = false): Set<string> {
  const wanted = webSnapshotSubjects(map,interested,all);
  const known = new Set(wanted);
  const priority = [...new Set(interested)].filter(k=>known.has(k)).reverse();
  return new Set([...priority,...wanted.filter(k=>!priority.includes(k))].filter(k=>!completed.has(k)&&!failed.has(k)).slice(0,BACKGROUND_WEB_SNAPSHOTS));
}
