// Versions of a lane and what the canvas looked like at each. Pure.
import { subjectKey, type CanvasState, type ChangedFile, type Frame, type Id, type Rect, type Version } from '@avec/protocol';

/** A lane's versions, newest first. */
export function versionsOf(state: CanvasState, laneId: Id): Version[] {
  return (state.laneVersions[laneId] ?? [])
    .map((id) => state.versions[id])
    .filter((v): v is Version => v !== undefined)
    .sort((a, b) => b.n - a.n);
}

/**
 * Per subject, the newest frame whose version number is at or below `n`. Without `n`, the newest of all.
 * Frames of a version the canvas does not know are left out of a past view, but kept in the newest.
 */
export function framesAsOf(state: CanvasState, laneId: Id, n?: number): Frame[] {
  const best = new Map<string, { frame: Frame; n: number; order: number }>();
  let order = 0;
  for (const frame of Object.values(state.frames)) {
    order++;
    if (frame.laneId !== laneId) continue;
    const vn = state.versions[frame.versionId]?.n;
    if (n !== undefined && (vn === undefined || vn > n)) continue;
    const rank = vn ?? Number.MAX_SAFE_INTEGER;
    const key = subjectKey(frame.subject);
    const seen = best.get(key);
    // Same version: the later capture wins, as it does in the log.
    if (!seen || rank > seen.n || (rank === seen.n && order > seen.order)) best.set(key, { frame, n: rank, order });
  }
  return [...best.values()].map((b) => b.frame);
}

/** The version a reply's before and after live in: by its own version id, or by the turn it was written in. */
export function versionForReply(state: CanvasState, laneId: Id, reply: { turnId?: Id; versionId?: Id }): Version | undefined {
  if (reply.versionId) return state.versions[reply.versionId];
  if (!reply.turnId) return undefined;
  return versionsOf(state, laneId).find((v) => v.turnId === reply.turnId);
}

/** Frames captured in a version, optionally for one screen. */
export function framesOfVersion(state: CanvasState, versionId: Id, screenId?: string): Frame[] {
  return Object.values(state.frames).filter((f) => f.versionId === versionId && (screenId === undefined || f.subject.screenId === screenId));
}

export function sourceLabel(source: ChangedFile['source']): string {
  return source === 'tool' ? 'Edited by the agent' : 'Found by git';
}

export function statusLabel(status: ChangedFile['status']): string {
  return { A: 'Added', M: 'Changed', D: 'Deleted', R: 'Renamed', T: 'Type changed' }[status];
}

export function filesLabel(count: number): string {
  return count === 1 ? '1 file' : `${count} files`;
}

/**
 * How to describe a frame's change. Preview stills render sample data, so any difference is a change.
 * Flow stills come from the live app, which never draws the same twice, so they are only "re-captured".
 */
export function changeLabel(frame: Frame): { kind: 'changed' | 'recaptured'; text: string } | null {
  if (!frame.change) return null;
  if (frame.source === 'flow') return { kind: 'recaptured', text: `Re-captured · ${percent(frame.change.ratio)}` };
  return { kind: 'changed', text: 'Changed' };
}

/** 0.0004 reads as "0.04%"; nothing reads as "0%"; small but present reads as "<0.01%". */
export function percent(ratio: number): string {
  const p = ratio * 100;
  if (p <= 0) return '0%';
  if (p < 0.01) return '<0.01%';
  if (p < 1) return `${p.toFixed(2).replace(/0$/, '')}%`;
  if (p < 10) return `${p.toFixed(1).replace(/\.0$/, '')}%`;
  return `${Math.round(p)}%`;
}

// Boxes around what changed ----------------------------------------------------------------------

/** Points: boxes closer than this are one change. */
export const BOX_GAP = 16;
/** At most this many boxes on a still. Past it, the nearest are merged. */
export const BOX_MAX = 6;
/** When the boxes cover this share of the still or more, most of it moved: no boxes, a word instead. */
export const BOX_MOST = 0.3;

export interface ChangeMarks {
  /** Boxes to draw, in points of the still. */
  boxes: Rect[];
  /** Most of the still moved (a strip that grew pushed everything below it): the wipe says it better than boxes. */
  most: boolean;
}

const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, width: r.width + by * 2, height: r.height + by * 2 });
const touches = (a: Rect, b: Rect) => a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
const join = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};

/** Exact union area, normalized to the picture. Work depends on box count, never image dimensions. */
export function coverage(boxes: readonly Rect[], size: { width: number; height: number }): number {
  if (![size.width, size.height].every(n => Number.isFinite(n) && n > 0)) return 0;
  const rects = boxes.filter(b => [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0)
    .map(b => ({ left: Math.max(0, b.x / size.width), right: Math.min(1, (b.x + b.width) / size.width),
      top: Math.max(0, b.y / size.height), bottom: Math.min(1, (b.y + b.height) / size.height) }))
    .filter(b => b.right > b.left && b.bottom > b.top);
  const xs = [...new Set(rects.flatMap(b => [b.left, b.right]))].sort((a, b) => a - b);
  let area = 0;
  for (let i = 1; i < xs.length; i++) {
    const left = xs[i - 1]!, right = xs[i]!;
    const intervals = rects.filter(b => b.left < right && b.right > left).sort((a, b) => a.top - b.top);
    let end = 0, height = 0;
    for (const b of intervals) {
      height += Math.max(0, b.bottom - Math.max(end, b.top));
      end = Math.max(end, b.bottom);
    }
    area += (right - left) * height;
  }
  return Math.min(1, area);
}

/**
 * Which boxes to draw on a changed still. The rule:
 * - A re-captured flow still gets none: a live app never draws the same twice, so its boxes are mostly noise.
 * - Boxes within 16 points of each other become one; then, while there are more than 6, the two nearest merge.
 * - If what is left covers 30% of the still or more, most of it moved: no boxes, and the wipe says "Most of the
 *   screen moved". Boxes that cover the picture only fight the wipe.
 */
export function changeMarks(frame: Frame): ChangeMarks {
  const change = frame.change;
  if (!change || frame.source === 'flow') return { boxes: [], most: false };
  const size = { width: frame.image.width / frame.image.scale, height: frame.image.height / frame.image.scale };
  return mergeBoxes(change.boxes, size);
}

export function mergeBoxes(input: readonly Rect[], size: { width: number; height: number }): ChangeMarks {
  let boxes = input.filter(b => [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0).map((b) => ({ ...b }));
  // Join what touches once grown by the gap, until nothing more joins.
  for (let joined = true; joined; ) {
    joined = false;
    outer: for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        if (touches(grow(boxes[i]!, BOX_GAP / 2), grow(boxes[j]!, BOX_GAP / 2))) {
          boxes[i] = join(boxes[i]!, boxes[j]!);
          boxes.splice(j, 1);
          joined = true;
          break outer;
        }
      }
    }
  }
  // Too many: merge the pair whose joined box adds the least area.
  while (boxes.length > BOX_MAX) {
    let best = [0, 1], cost = Infinity;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!, b = boxes[j]!, u = join(a, b);
        const c = u.width * u.height - a.width * a.height - b.width * b.height;
        if (c < cost) {
          cost = c;
          best = [i, j];
        }
      }
    }
    const [i, j] = best as [number, number];
    boxes[i] = join(boxes[i]!, boxes[j]!);
    boxes.splice(j, 1);
  }
  if (coverage(boxes, size) >= BOX_MOST) return { boxes: [], most: true };
  return { boxes, most: false };
}

// Before and after on the still ----------------------------------------------------------------

/** What a changed still is compared with: the same subject in the version before, and its label. */
export function compareFor(state: CanvasState, frame: Frame): { before: Frame; label: string } | null {
  const before = frame.change ? state.frames[frame.change.fromFrameId] : undefined;
  if (!before) return null;
  const n = state.versions[before.versionId]?.n;
  return { before, label: n === undefined ? 'Before' : `v${n}` };
}

/**
 * The stills to show as before and after when a thread with an agent's reply is opened: those the thread is
 * pinned to (its screen and state, or its element where found) that changed in the reply's version.
 */
export function stillsForReply(
  state: CanvasState,
  anchor: { laneId: Id; screenId?: string; stateId?: string; element?: string; place?: unknown },
  reply: { turnId?: Id; versionId?: Id },
  frames: readonly Frame[],
): Id[] {
  if (anchor.place || anchor.screenId === undefined) return [];
  const version = versionForReply(state, anchor.laneId, reply);
  if (!version) return [];
  return frames
    .filter((f) => f.versionId === version.id && f.change && state.frames[f.change.fromFrameId] && f.subject.screenId === anchor.screenId)
    .filter((f) => {
      if (anchor.stateId === f.subject.stateId) return true;
      // A flow step, or a thread without a state: only where the element is.
      if (anchor.stateId !== undefined && f.subject.stateId !== undefined) return false;
      return anchor.element !== undefined && f.regions.some((r) => r.identifier === anchor.element);
    })
    .map((f) => f.id);
}

/** The stills that changed in a version, screens first (previews), then re-captured flow steps; the given screen leads. */
export function changedInVersion(state: CanvasState, versionId: Id, screenFirst?: string): { screens: Frame[]; recaptured: Frame[] } {
  const all = framesOfVersion(state, versionId).filter((f) => f.change && state.frames[f.change.fromFrameId]);
  const lead = (a: Frame, b: Frame) => Number(b.subject.screenId === screenFirst) - Number(a.subject.screenId === screenFirst);
  return {
    screens: all.filter((f) => f.source !== 'flow').sort(lead),
    recaptured: all.filter((f) => f.source === 'flow').sort(lead),
  };
}

/**
 * Which version the canvas must show for a still to be on it: the still's own version, as a number to pick,
 * or null for the newest. Undefined when the still is not there in its own version either (its subject was
 * retaken within that version, or its version is unknown): it cannot be shown.
 */
export function versionToShow(state: CanvasState, frame: Frame): number | null | undefined {
  const n = state.versions[frame.versionId]?.n;
  if (n === undefined) return undefined;
  if (!framesAsOf(state, frame.laneId, n).some((f) => f.id === frame.id)) return undefined;
  const newest = versionsOf(state, frame.laneId)[0]?.n;
  return n === newest ? null : n;
}
