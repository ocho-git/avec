import { captureAppearances, subjectKey } from '@avec/protocol';
import type { Frame, Lane, ScreenMap } from '@avec/protocol';
/** Live sites have their own JS heaps, timers and sockets. Bound these independently of the catalog. */
export const LIVE_WEB_LIMIT = 3;

/** Matching source pixels overlap adjacent bands, hiding antialiased edges at fractional zoom.
 * Quantized padding keeps cache reuse while covering at least two displayed device pixels.
 * Never stretch a band: crop coordinates and displayed geometry both include the same gutter. */
export function paddedPreviewBand(image: { width: number; height: number }, top: number, height: number, devicePixels: number) {
  const needed = Math.max(8, 2 * image.width / Math.max(1, devicePixels));
  const gutter = Math.min(image.height, 2 ** Math.ceil(Math.log2(needed)));
  const start = Math.max(0, top - gutter);
  return { top: start, height: Math.min(image.height, top + height + gutter) - start };
}

/** Bounded crops in physical image pixels for an expanded page. */
export function previewBands(imageHeight: number, scale: number, top: number, bottom: number, bandHeight: number) {
  if (bottom <= top) return [];
  const first = Math.max(0, Math.floor(top * scale / bandHeight) - 1);
  const last = Math.min(Math.ceil(imageHeight / bandHeight) - 1, Math.ceil(bottom * scale / bandHeight));
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
    const y = (first + i) * bandHeight;
    return { top: y, height: Math.min(bandHeight, imageHeight - y) };
  });
}

/** Physical 1024px bands intersecting the visible scroll window, with one adjacent band. */
export function webPreviewTiles(imageHeight: number, scale: number, scroll: number, top: number, bottom: number): number[] {
  if (bottom <= top) return [];
  const first = Math.max(0, Math.floor((scroll + top) * scale / 1024) - 1);
  const last = Math.min(Math.ceil(imageHeight / 1024) - 1, Math.ceil((scroll + bottom) * scale / 1024));
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}
export function activateWebFrame(current: readonly string[], key: string): string[] {
  return [...current.filter(id => id !== key), key].slice(-LIVE_WEB_LIMIT);
}
/** Live recipes occupy the same layout and comment anchors as native stills. */
export function withWebFrames(frames: Frame[], map: ScreenMap | undefined, lane: Lane, versionId: string): Frame[] {
  if (!map?.app.web) return frames;
  const result = [...frames];
  const positions = new Map(result.map((f, i) => [subjectKey(f.subject), i]));
  for (const screen of map.screens) for (const state of screen.states) for (const appearance of captureAppearances(map)) {
    if (!state.web) continue;
    const found = positions.get(subjectKey({screenId:screen.id,stateId:state.id,appearance})) ?? -1;
    const prior = result[found];
    const frame: Frame = { id: `web_${lane.id}_${screen.id}_${state.id}${appearance === 'dark' ? '_dark' : ''}`, laneId: lane.id, versionId, subject: { screenId: screen.id, stateId: state.id, appearance }, source: 'web', web: state.web, title: screen.title,
      image: prior?.image ?? { hash: '', ...state.web.viewport, scale: 1 }, viewport: state.web.viewport, pinned: { top: 0, bottom: 0 }, ...(prior ? { referenceFrameId: prior.id, webCapture: prior.webCapture } : {}), regions: prior?.regions ?? [], ...(prior?.change ? { change: prior.change } : {}), ...(screen.source ? { sourceFile: screen.source } : {}), capturedAt: prior?.capturedAt ?? 0 };
    if (found < 0) result.push(frame); else result[found] = frame;
  }
  return result;
}
