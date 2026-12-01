// Progress: where delivery to an agent stands, and whether a lane's stills are being taken again. It changes
// often and matters only now, so it travels beside the log as live state, never in it (docs/SEAMLESS.md, Phase 2).
// Logs written before this hold it as `work.updated` and `capture.updated` entries, which `apply` still reads.
import type { CanvasState } from './state.ts';
import type { Id } from './records.ts';
import type { Op } from './ops.ts';

export type WorkProgress = NonNullable<CanvasState['work']>[string];
export type CaptureProgress = NonNullable<CanvasState['captures']>[string];

/** Delivery per `lane:agent`, captures per lane. Each value carries when it was said. */
export interface Progress {
  work: Record<string, WorkProgress>;
  captures: Record<Id, CaptureProgress>;
}

export const emptyProgress = (): Progress => ({ work: {}, captures: {} });

/** Whether an op is progress: kept out of the log by whoever would append it. */
export function isProgress(op: Op): op is Extract<Op, { type: 'work.updated' | 'capture.updated' }> {
  return op.type === 'work.updated' || op.type === 'capture.updated';
}

/** Puts one progress op into `progress`, as `apply` would into a state. */
export function takeProgress(progress: Progress, op: Extract<Op, { type: 'work.updated' | 'capture.updated' }>, at: number): void {
  if (op.type === 'work.updated') progress.work[`${op.laneId}:${op.agent}`] = { commentIds: op.commentIds, phase: op.phase, at };
  else progress.captures[op.laneId] = { versionId: op.versionId, phase: op.phase, ...(op.note ? { note: op.note } : {}), at };
}

/** Lays live progress over a state: per key, the newer of the two wins, whichever way it came. */
export function overlayProgress(state: CanvasState, progress: Progress): void {
  for (const [key, value] of Object.entries(progress.work)) {
    const known = state.work?.[key];
    if (!known || value.at >= known.at) (state.work ??= {})[key] = value;
  }
  for (const [key, value] of Object.entries(progress.captures)) {
    const known = state.captures?.[key];
    if (!known || value.at >= known.at) (state.captures ??= {})[key] = value;
  }
}

/** Only the lanes `keep` says yes to. */
export function progressOf(progress: Progress, keep: (laneId: Id) => boolean): Progress {
  const lane = (key: string) => key.slice(0, key.lastIndexOf(':'));
  return {
    work: Object.fromEntries(Object.entries(progress.work).filter(([key]) => keep(lane(key)))),
    captures: Object.fromEntries(Object.entries(progress.captures).filter(([laneId]) => keep(laneId))),
  };
}

const WORK = new Set(['sending', 'queued', 'received', 'paused', 'review', 'replied']);
const CAPTURE = new Set(['updating', 'ready', 'failed']);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

/** Progress as sent over the wire, kept to what it may hold: at most 500 entries of each, short notes. */
export function parseProgress(input: unknown): Progress | null {
  if (typeof input !== 'object' || input === null) return null;
  const o = input as Record<string, unknown>;
  const out = emptyProgress();
  const work = typeof o.work === 'object' && o.work !== null ? Object.entries(o.work as Record<string, unknown>).slice(0, 500) : [];
  for (const [key, raw] of work) {
    const w = raw as Record<string, unknown> | null;
    if (!isId(key) || !w || !WORK.has(String(w.phase)) || !Number.isFinite(w.at) || !Array.isArray(w.commentIds) || !w.commentIds.every(isId)) continue;
    out.work[key] = { commentIds: (w.commentIds as string[]).slice(0, 200), phase: w.phase as WorkProgress['phase'], at: w.at as number };
  }
  const captures = typeof o.captures === 'object' && o.captures !== null ? Object.entries(o.captures as Record<string, unknown>).slice(0, 500) : [];
  for (const [key, raw] of captures) {
    const c = raw as Record<string, unknown> | null;
    if (!isId(key) || !c || !CAPTURE.has(String(c.phase)) || !Number.isFinite(c.at) || !isId(c.versionId)) continue;
    out.captures[key] = { versionId: c.versionId, phase: c.phase as CaptureProgress['phase'], ...(typeof c.note === 'string' ? { note: c.note.slice(0, 500) } : {}), at: c.at as number };
  }
  return out;
}
