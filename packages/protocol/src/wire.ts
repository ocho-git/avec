// Messages on the WebSocket between a canvas and whoever holds the log:
// the local daemon in private mode, the shared room later. Same messages both ways.
import type { LogEntry, Op } from './ops.ts';

export type ClientMessage =
  /** First message. `since` is the last sequence number the client already has (0 for none). */
  | { t: 'hello'; canvasId: string; since: number }
  /** Ask for an op to be appended. `id` is the client's own, echoed back in `ack` or `reject`. */
  | { t: 'propose'; id: string; op: Op }
  /**
   * First message from a host's daemon to the room, in place of `hello`. `have` is the room's number of the
   * last entry this host has copied down (0 for none). The room answers `welcome` with `yours`.
   */
  | { t: 'host'; canvasId: string; have: number }
  /** A host's own entries, in its log's order, each with its number there. Sending one twice is harmless. */
  | { t: 'forward'; entries: LogEntry[] }
  /** From a host: the lanes where an idle agent session is listening. The room passes it on to people. */
  | { t: 'listening'; lanes: string[] };

export type ServerMessage =
  /**
   * `logId` names this log. It stays the same for the log's whole life and differs for any other log,
   * so a canvas that reconnects can tell when the log it was holding has been replaced, and start over.
   * To a host, `yours` is the number, in that host's own log, of its last entry the room already holds,
   * and `you` says which Mac the room takes it for and who its owner is.
   */
  | { t: 'welcome'; canvasId: string; head: number; logId?: string; yours?: number; you?: { host: string; owner: { id: string; name: string } } }
  /** Not part of the log: the Macs that are connected right now. A lane on a Mac that is not listed is offline. */
  | { t: 'hosts'; online: string[] }
  /** To a host: the room now holds this host's entries up to that number of the host's own log. */
  | { t: 'forwarded'; upTo: number }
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

/** Looks like a log entry: a number, a time, someone who did it, and an op with a type. Its content is checked by whoever applies it. */
function isEntry(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const o = e as Record<string, unknown>;
  const op = o.op as { type?: unknown } | null;
  return Number.isInteger(o.seq) && (o.seq as number) > 0 && typeof o.at === 'number' && typeof o.actor === 'object' && o.actor !== null && typeof op === 'object' && op !== null && typeof op.type === 'string';
}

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
  if (o.t === 'host' && typeof o.canvasId === 'string' && Number.isInteger(o.have) && (o.have as number) >= 0) return { t: 'host', canvasId: o.canvasId, have: o.have as number };
  if (o.t === 'forward' && Array.isArray(o.entries) && o.entries.length <= 500 && o.entries.every(isEntry)) return { t: 'forward', entries: o.entries as LogEntry[] };
  if (o.t === 'listening' && Array.isArray(o.lanes) && o.lanes.length <= 1000 && o.lanes.every((l) => typeof l === 'string')) return { t: 'listening', lanes: o.lanes as string[] };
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
    const you = o.you as { host?: unknown; owner?: { id?: unknown; name?: unknown } } | undefined;
    const known = you && typeof you.host === 'string' && typeof you.owner?.id === 'string' && typeof you.owner.name === 'string' ? { you: { host: you.host, owner: { id: you.owner.id, name: you.owner.name } } } : {};
    return { t: 'welcome', canvasId: o.canvasId, head: o.head as number, ...(typeof o.logId === 'string' ? { logId: o.logId } : {}), ...(Number.isInteger(o.yours) ? { yours: o.yours as number } : {}), ...known };
  }
  if (o.t === 'entries' && Array.isArray(o.entries) && o.entries.every((e) => typeof e === 'object' && e !== null && Number.isInteger((e as { seq?: unknown }).seq))) {
    return { t: 'entries', entries: o.entries as LogEntry[] };
  }
  if (o.t === 'forwarded' && Number.isInteger(o.upTo)) return { t: 'forwarded', upTo: o.upTo as number };
  if (o.t === 'hosts' && Array.isArray(o.online) && o.online.every((h) => typeof h === 'string')) return { t: 'hosts', online: o.online as string[] };
  if (o.t === 'ack' && typeof o.id === 'string' && Number.isInteger(o.seq)) return { t: 'ack', id: o.id, seq: o.seq as number };
  if (o.t === 'reject' && typeof o.id === 'string' && typeof o.reason === 'string') return { t: 'reject', id: o.id, reason: o.reason };
  if (o.t === 'listening' && Array.isArray(o.lanes) && o.lanes.every((l) => typeof l === 'string')) return { t: 'listening', lanes: o.lanes as string[] };
  return null;
}
