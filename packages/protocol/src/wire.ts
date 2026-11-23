// Messages on the WebSocket between a canvas and whoever holds the log:
// the local daemon in private mode, the shared room later. Same messages both ways.
import type { LogEntry, Op } from './ops.ts';

export type ClientMessage =
  /** First message. `since` is the last sequence number the client already has (0 for none). */
  | { t: 'hello'; canvasId: string; since: number }
  /** Ask for an op to be appended. `id` is the client's own, echoed back in `ack` or `reject`. */
  | { t: 'propose'; id: string; op: Op };

export type ServerMessage =
  /**
   * `logId` names this log. It stays the same for the log's whole life and differs for any other log,
   * so a canvas that reconnects can tell when the log it was holding has been replaced, and start over.
   */
  | { t: 'welcome'; canvasId: string; head: number; logId?: string }
  /** Entries in order. Sent after `welcome` to catch up, then as they happen. */
  | { t: 'entries'; entries: LogEntry[] }
  | { t: 'ack'; id: string; seq: number }
  | { t: 'reject'; id: string; reason: string }
  /**
   * Not part of the log: the lanes where an agent session is idle and listening right now, so a comment
   * tagged for the agent wakes it at once. Sent after `welcome` and whenever it changes. A lane with a turn
   * running is not listed; the log says that. A lane in neither has nobody to pick a comment up.
   */
  | { t: 'listening'; lanes: string[] };

export function parseClientMessage(raw: string): ClientMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null) return null;
  const o = m as Record<string, unknown>;
  if (o.t === 'hello' && typeof o.canvasId === 'string' && Number.isInteger(o.since) && (o.since as number) >= 0) {
    return { t: 'hello', canvasId: o.canvasId, since: o.since as number };
  }
  if (o.t === 'propose' && typeof o.id === 'string' && typeof o.op === 'object' && o.op !== null && typeof (o.op as { type?: unknown }).type === 'string') {
    return { t: 'propose', id: o.id, op: o.op as Op };
  }
  return null;
}

export function parseServerMessage(raw: string): ServerMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null) return null;
  const o = m as Record<string, unknown>;
  if (o.t === 'welcome' && typeof o.canvasId === 'string' && Number.isInteger(o.head)) {
    return { t: 'welcome', canvasId: o.canvasId, head: o.head as number, ...(typeof o.logId === 'string' ? { logId: o.logId } : {}) };
  }
  if (o.t === 'entries' && Array.isArray(o.entries) && o.entries.every((e) => typeof e === 'object' && e !== null && Number.isInteger((e as { seq?: unknown }).seq))) {
    return { t: 'entries', entries: o.entries as LogEntry[] };
  }
  if (o.t === 'ack' && typeof o.id === 'string' && Number.isInteger(o.seq)) return { t: 'ack', id: o.id, seq: o.seq as number };
  if (o.t === 'reject' && typeof o.id === 'string' && typeof o.reason === 'string') return { t: 'reject', id: o.id, reason: o.reason };
  if (o.t === 'listening' && Array.isArray(o.lanes) && o.lanes.every((l) => typeof l === 'string')) return { t: 'listening', lanes: o.lanes as string[] };
  return null;
}
