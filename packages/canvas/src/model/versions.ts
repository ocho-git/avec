// Versions of a lane and what the canvas looked like at each. Pure.
import { subjectKey, type CanvasState, type ChangedFile, type Frame, type Id, type Version } from '@avec/protocol';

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
