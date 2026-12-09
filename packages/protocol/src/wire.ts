// Messages on the WebSocket between a canvas and whoever holds the log:
// the local daemon in private mode, the shared room later. Same messages both ways.
import { parseProgress, type Progress } from './progress.ts';
import { parseChatItems, type ChatItem } from './chat.ts';
import type { LogEntry, Op } from './ops.ts';
import type { ViewMode } from './records.ts';
import { parseChatTargets, parseConversationCommand, parseConversationUpdate, type ChatTarget, type ConversationCommand, type ConversationResult, type ConversationUpdate } from './conversation.ts';
export interface ConversationWatcher { target: ChatTarget; person: { id: string; name: string }; to: string }

/**
 * Where someone is on the canvas right now. Never logged and never stored: it is passed on as it arrives and
 * gone when they leave. Positions are in the layout units of that view, the same units notes and pictures use.
 */
export interface Presence {
  cursor?: { view: ViewMode; x: number; y: number };
  /** What they have selected, as the canvas names it (a frame, an element, a thread). */
  selection?: string;
  /** What part of the canvas they are looking at, for following them. */
  viewport?: { view: ViewMode; x: number; y: number; zoom: number };
  /** A short note beside their cursor that fades. */
  chat?: string;
  /** They are in the canvas's huddle. People who are not in it can see who is. */
  huddle?: boolean;
}

export type SelectedPick = { frameId: string; region?: number } | { threadId: string };

export type ClientMessage =
  /**
   * What the owner has selected on this Mac's canvas, by id (a screen's picture and one of its elements, or a comment
   * thread), for the lane's chat's next prompt; null when nothing. The Mac makes the words itself from what it knows.
   */
  | { t: 'selected'; laneId: string; pick: SelectedPick | null }
  | { t: 'conversations'; targets: ChatTarget[] }
  | { t: 'conversationCommand'; command: ConversationCommand }
  | { t: 'conversationItems'; update: ConversationUpdate; to: string }
  | { t: 'conversationResult'; result: ConversationResult; to: string }
  /** First message. `since` is the last sequence number the client already has (0 for none). */
  | { t: 'hello'; canvasId: string; since: number }
  /** Ask for an op to be appended. `id` is the client's own, echoed back in `ack` or `reject`. */
  | { t: 'propose'; id: string; op: Op }
  /**
   * First message from a host's daemon to the room, in place of `hello`. `have` is the room's number of the
   * last entry this host has copied down (0 for none). The room answers `welcome` with `yours`.
   */
  | { t: 'host'; canvasId: string; have: number; /** This Mac's Avec, as `avecVersion` reads it. Absent from older Macs. */ version?: string }
  /** A host's own entries, in its log's order, each with its number there. Sending one twice is harmless. */
  | { t: 'forward'; entries: LogEntry[] }
  /** From a host: the lanes where an idle agent session is listening. The room passes it on to people. */
  | { t: 'listening'; lanes: string[] }
  /** From a person: where they are now. Sent only when it changes, at most about 30 times a second. */
  | { t: 'presence'; presence: Presence }
  /** From a person: show me this lane's conversation with its agent, as it happens (null: stop). */
  | { t: 'chat'; laneId: string | null }
  /** From a person: the pictures of a lane on their screen, by subject key, so those are drawn first after a change. */
  | { t: 'inView'; laneId: string; keys: string[] }
  /**
   * From a host: part of a lane's conversation. `reset`: everything shown so far is replaced by these. `to`: for
   * one connection only (the history it asked for); without it, for everyone watching that lane.
   */
  | { t: 'chatItems'; laneId: string; items: ChatItem[]; reset?: boolean; to?: string }
  /** From a host: where delivery and captures stand on its lanes now, all of it. Beside the log, never in it. */
  | { t: 'progress'; progress: Progress };

export type ServerMessage =
  /** Not part of the log: this Mac's agent asks its owner's open canvas to show a screen or a thread (`show_on_canvas`). */
  | { t: 'show'; laneId: string; screenId?: string; stateId?: string; threadId?: string }
  /**
   * Not part of the log, to the owner's own pages only: a Claude chat at work in the project has never reported to
   * Avec (`silent`), or the Fix ran and the chat has to be restarted (`restart`); null when it reports.
   */
  | { t: 'reporting'; laneId: string; state: 'silent' | 'restart' | null }
  /** To the owner's own pages: a hot reload stopped the project's preview host and its simulator waits to restart. */
  | { t: 'simulatorStopped'; laneId: string; stopped: boolean }
  /** Where the project's Claude chat stands, in the status line's words (status-words.ts); null: no chat linked. */
  | { t: 'chatStatus'; laneId: string; words: string[] | null }
  /** Where delivery and captures stand now, on every lane the sender knows of. Beside the log, never in it. */
  | { t: 'progress'; progress: Progress }
  | { t: 'conversation'; update: ConversationUpdate }
  | { t: 'conversationResult'; result: ConversationResult }
  | { t: 'conversationWatch'; watchers: ConversationWatcher[] }
  | { t: 'conversationCommand'; command: ConversationCommand; person: { id: string; name: string }; to: string }
  /**
   * `logId` names this log. It stays the same for the log's whole life and differs for any other log,
   * so a canvas that reconnects can tell when the log it was holding has been replaced, and start over.
   * To a host, `yours` is the number, in that host's own log, of its last entry the room already holds,
   * and `you` says which Mac the room takes it for and who its owner is, and who owns the canvas.
   */
  | { t: 'welcome'; canvasId: string; head: number; logId?: string; yours?: number; workStatus?: boolean; /** This server answers the text `ping` with `pong`. A room always has; a daemon from before 0.5 does not. */ pong?: boolean; /** To a person: who the room takes them for, so a page keeps a log in the browser only for them. */ person?: string; /** From this Mac's daemon: the page is its owner's own (not the viewer beside a chat). */ owner?: true; you?: { host: string; owner: { id: string; name: string; /** The email they signed in with, checked by Firebase. To their own Mac only. */ email?: string }; canvasOwner?: string } }
  /** Not part of the log: the Macs that are connected right now. A lane on a Mac that is not listed is offline. */
  | { t: 'hosts'; online: string[] }
  /**
   * Not part of the log: who else is on the canvas. `here` comes once after hello, with this connection's own
   * name for itself (`you`) and everyone already there. `presence` is one connection's position, or its arrival
   * when `presence` is empty. `left` is a connection going away. One person in two tabs is two connections.
   */
  | { t: 'here'; you: string; people: { conn: string; person: { id: string; name: string } }[] }
  | { t: 'presence'; conn: string; person: { id: string; name: string }; presence: Presence }
  | { t: 'left'; conn: string }
  /**
   * To a host: the room now holds this host's entries up to that number of the host's own log. `refused`: the
   * ones it looked at and turned down, by the host's own number, and why. They are not asked for again.
   */
  | { t: 'forwarded'; upTo: number; refused?: { seq: number; reason: string }[] }
  /** Entries in order. Sent after `welcome` to catch up, then as they happen. */
  | { t: 'entries'; entries: LogEntry[] }
  | { t: 'ack'; id: string; seq: number }
  | { t: 'reject'; id: string; reason: string }
  /**
   * Not part of the log: the lanes where an agent session is idle and listening right now, so a comment
   * tagged for the agent wakes it at once. Sent after `welcome` and whenever it changes. A lane with a turn
   * running is not listed; the log says that. A lane in neither has nobody to pick a comment up.
   */
  | { t: 'listening'; lanes: string[] }
  /**
   * A lane's conversation with its agent: to a person watching it. `closed`: it cannot be shown, and why.
   * `reset`: replace what is shown with these.
   */
  | { t: 'chat'; laneId: string; items: ChatItem[]; reset?: boolean; closed?: string }
  /**
   * To a host: someone allowed to see a lane's conversation opened it (`to` names their connection; send them
   * the history), or how many are watching each lane now (follow those, and only those).
   */
  | { t: 'chatWant'; laneId: string; person: string; to: string }
  | { t: 'chatWatch'; lanes: string[] }
  /**
   * To a host: what one person (`from`, their connection) has on screen of a lane, by subject key, and the sizes they
   * chose (`screen:*@<size>`). Only a hint for what to draw first; the host draws only what its map and gates allow.
   */
  | { t: 'inViewHint'; laneId: string; keys: string[]; from: string };

/** Looks like a log entry: a number, a time, someone who did it, and an op with a type. Its content is checked by whoever applies it. */
function isEntry(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const o = e as Record<string, unknown>;
  const op = o.op as { type?: unknown } | null;
  return Number.isInteger(o.seq) && (o.seq as number) > 0 && typeof o.at === 'number' && typeof o.actor === 'object' && o.actor !== null && typeof op === 'object' && op !== null && typeof op.type === 'string';
}

const views: readonly string[] = ['grid', 'flows', 'map', 'play', 'full'];
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e9;

/** Keeps only what a presence may hold, each part checked. Null when it is not a presence at all. */
export function parsePresence(input: unknown): Presence | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const p = input as Record<string, unknown>;
  const out: Presence = {};
  const cursor = p.cursor as Record<string, unknown> | undefined;
  if (cursor && views.includes(String(cursor.view)) && finite(cursor.x) && finite(cursor.y)) out.cursor = { view: cursor.view as ViewMode, x: cursor.x, y: cursor.y };
  if (typeof p.selection === 'string' && p.selection.length > 0 && p.selection.length <= 200) out.selection = p.selection;
  const viewport = p.viewport as Record<string, unknown> | undefined;
  if (viewport && views.includes(String(viewport.view)) && finite(viewport.x) && finite(viewport.y) && finite(viewport.zoom) && viewport.zoom > 0) {
    out.viewport = { view: viewport.view as ViewMode, x: viewport.x, y: viewport.y, zoom: viewport.zoom };
  }
  if (typeof p.chat === 'string' && p.chat.length > 0) out.chat = p.chat.slice(0, 120);
  if (p.huddle === true) out.huddle = true;
  return out;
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
  if (o.t === 'conversations') { const targets = parseChatTargets(o.targets); return targets && { t: 'conversations', targets }; }
  if (o.t === 'conversationCommand') { const command = parseConversationCommand(o.command); return command && { t: 'conversationCommand', command }; }
  if (o.t === 'conversationItems' && typeof o.to === 'string') { const update = parseConversationUpdate(o.update); return update && { t: 'conversationItems', update, to: o.to }; }
  if (o.t === 'conversationResult' && typeof o.to === 'string') { const result = parseResult(o.result); return result && { t: 'conversationResult', result, to: o.to }; }
  if (o.t === 'hello' && typeof o.canvasId === 'string' && Number.isInteger(o.since) && (o.since as number) >= 0) {
    return { t: 'hello', canvasId: o.canvasId, since: o.since as number };
  }
  if (o.t === 'propose' && typeof o.id === 'string' && typeof o.op === 'object' && o.op !== null && typeof (o.op as { type?: unknown }).type === 'string') {
    return { t: 'propose', id: o.id, op: o.op as Op };
  }
  if (o.t === 'host' && typeof o.canvasId === 'string' && Number.isInteger(o.have) && (o.have as number) >= 0) {
    // A version the room cannot read is left out, never a reason to turn the Mac away.
    const version = avecVersion(o.version);
    return { t: 'host', canvasId: o.canvasId, have: o.have as number, ...(version ? { version } : {}) };
  }
  if (o.t === 'forward' && Array.isArray(o.entries) && o.entries.length <= 500 && o.entries.every(isEntry)) return { t: 'forward', entries: o.entries as LogEntry[] };
  if (o.t === 'listening' && Array.isArray(o.lanes) && o.lanes.length <= 1000 && o.lanes.every((l) => typeof l === 'string')) return { t: 'listening', lanes: o.lanes as string[] };
  if (o.t === 'progress') { const progress = parseProgress(o.progress); return progress && { t: 'progress', progress }; }
  if (o.t === 'presence') {
    const presence = parsePresence(o.presence);
    return presence && { t: 'presence', presence };
  }
  if (o.t === 'inView' && typeof o.laneId === 'string' && o.laneId.length <= 200 && Array.isArray(o.keys) && o.keys.length <= 500 && o.keys.every((k) => typeof k === 'string' && k.length <= 600)) return { t: 'inView', laneId: o.laneId, keys: o.keys as string[] };
  if (o.t === 'selected' && typeof o.laneId === 'string' && o.laneId.length <= 200) {
    if (o.pick === null) return { t: 'selected', laneId: o.laneId, pick: null };
    const pick = o.pick as Record<string, unknown> | undefined;
    const id = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 200;
    if (pick && id(pick.threadId)) return { t: 'selected', laneId: o.laneId, pick: { threadId: pick.threadId as string } };
    if (pick && id(pick.frameId) && (pick.region === undefined || (Number.isInteger(pick.region) && (pick.region as number) >= 0 && (pick.region as number) < 100_000))) return { t: 'selected', laneId: o.laneId, pick: { frameId: pick.frameId as string, ...(pick.region !== undefined ? { region: pick.region as number } : {}) } };
    return null;
  }
  if (o.t === 'chat' && (o.laneId === null || (typeof o.laneId === 'string' && o.laneId.length <= 200))) return { t: 'chat', laneId: o.laneId };
  if (o.t === 'chatItems' && typeof o.laneId === 'string') {
    const items = parseChatItems(o.items);
    return items && { t: 'chatItems', laneId: o.laneId, items, ...(o.reset === true ? { reset: true } : {}), ...(typeof o.to === 'string' ? { to: o.to } : {}) };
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
  if (o.t === 'conversation') { const update = parseConversationUpdate(o.update); return update && { t: 'conversation', update }; }
  if (o.t === 'conversationResult') { const result = parseResult(o.result); return result && { t: 'conversationResult', result }; }
  if (o.t === 'conversationCommand' && typeof o.to === 'string' && person(o.person)) { const command = parseConversationCommand(o.command); return command && { t: 'conversationCommand', command, person: o.person, to: o.to }; }
  if (o.t === 'conversationWatch' && Array.isArray(o.watchers) && o.watchers.length <= 1000) {
    const watchers: ConversationWatcher[] = [];
    for (const w of o.watchers) {
      const targets = parseChatTargets([w?.target]);
      if (!targets?.[0] || !person(w.person) || typeof w.to !== 'string') return null;
      watchers.push({ target: targets[0], person: w.person, to: w.to });
    }
    return { t: 'conversationWatch', watchers };
  }
  if (o.t === 'welcome' && typeof o.canvasId === 'string' && Number.isInteger(o.head)) {
    const you = o.you as { host?: unknown; owner?: { id?: unknown; name?: unknown; email?: unknown }; canvasOwner?: unknown } | undefined;
    const known = you && typeof you.host === 'string' && typeof you.owner?.id === 'string' && typeof you.owner.name === 'string' ? { you: { host: you.host, owner: { id: you.owner.id, name: you.owner.name, ...(typeof you.owner.email === 'string' && you.owner.email.length <= 200 ? { email: you.owner.email } : {}) }, ...(typeof you.canvasOwner === 'string' ? { canvasOwner: you.canvasOwner } : {}) } } : {};
    return { t: 'welcome', canvasId: o.canvasId, head: o.head as number, ...(o.workStatus === true ? { workStatus: true } : {}), ...(o.pong === true ? { pong: true } : {}), ...(typeof o.person === 'string' ? { person: o.person } : {}), ...(typeof o.logId === 'string' ? { logId: o.logId } : {}), ...(Number.isInteger(o.yours) ? { yours: o.yours as number } : {}), ...(o.owner === true ? { owner: true as const } : {}), ...known };
  }
  if (o.t === 'chatStatus' && typeof o.laneId === 'string' && o.laneId.length <= 200 && (o.words === null || (Array.isArray(o.words) && o.words.length <= 8 && o.words.every((w) => typeof w === 'string' && w.length <= 80)))) return { t: 'chatStatus', laneId: o.laneId, words: o.words as string[] | null };
  if (o.t === 'simulatorStopped' && typeof o.laneId === 'string' && o.laneId.length <= 200 && typeof o.stopped === 'boolean') return { t: 'simulatorStopped', laneId: o.laneId, stopped: o.stopped };
  if (o.t === 'reporting' && typeof o.laneId === 'string' && o.laneId.length <= 200 && (o.state === null || o.state === 'silent' || o.state === 'restart')) return { t: 'reporting', laneId: o.laneId, state: o.state as 'silent' | 'restart' | null };
  if (o.t === 'show' && typeof o.laneId === 'string') {
    const str = (v: unknown) => (typeof v === 'string' && v.length <= 200 ? v : undefined);
    const screenId = str(o.screenId), stateId = str(o.stateId), threadId = str(o.threadId);
    if (!screenId && !threadId) return null;
    return { t: 'show', laneId: o.laneId, ...(threadId ? { threadId } : { screenId: screenId!, ...(stateId ? { stateId } : {}) }) };
  }
  if (o.t === 'entries' && Array.isArray(o.entries) && o.entries.every((e) => typeof e === 'object' && e !== null && Number.isInteger((e as { seq?: unknown }).seq))) {
    return { t: 'entries', entries: o.entries as LogEntry[] };
  }
  if (o.t === 'progress') { const progress = parseProgress(o.progress); return progress && { t: 'progress', progress }; }
  if (o.t === 'forwarded' && Number.isInteger(o.upTo)) {
    const refused = Array.isArray(o.refused) ? o.refused.filter((r): r is { seq: number; reason: string } => typeof r === 'object' && r !== null && Number.isInteger(r.seq) && typeof r.reason === 'string').map((r) => ({ seq: r.seq, reason: r.reason.slice(0, 500) })) : [];
    return { t: 'forwarded', upTo: o.upTo as number, ...(refused.length ? { refused } : {}) };
  }
  if (o.t === 'hosts' && Array.isArray(o.online) && o.online.every((h) => typeof h === 'string')) return { t: 'hosts', online: o.online as string[] };
  const who = (p: unknown): { id: string; name: string } | undefined => {
    const person = p as { id?: unknown; name?: unknown } | null;
    return person && typeof person.id === 'string' && typeof person.name === 'string' ? { id: person.id, name: person.name } : undefined;
  };
  if (o.t === 'left' && typeof o.conn === 'string') return { t: 'left', conn: o.conn };
  if (o.t === 'presence' && typeof o.conn === 'string') {
    const person = who(o.person), presence = parsePresence(o.presence);
    return person && presence ? { t: 'presence', conn: o.conn, person, presence } : null;
  }
  if (o.t === 'here' && typeof o.you === 'string' && Array.isArray(o.people)) {
    const people = o.people.map((p) => ({ conn: (p as { conn?: unknown })?.conn, person: who((p as { person?: unknown })?.person) }));
    return people.every((p) => typeof p.conn === 'string' && p.person) ? { t: 'here', you: o.you, people: people as { conn: string; person: { id: string; name: string } }[] } : null;
  }
  if (o.t === 'ack' && typeof o.id === 'string' && Number.isInteger(o.seq)) return { t: 'ack', id: o.id, seq: o.seq as number };
  if (o.t === 'reject' && typeof o.id === 'string' && typeof o.reason === 'string') return { t: 'reject', id: o.id, reason: o.reason };
  if (o.t === 'listening' && Array.isArray(o.lanes) && o.lanes.every((l) => typeof l === 'string')) return { t: 'listening', lanes: o.lanes as string[] };
  if (o.t === 'chat' && typeof o.laneId === 'string') {
    const items = parseChatItems(o.items);
    return items && { t: 'chat', laneId: o.laneId, items, ...(o.reset === true ? { reset: true } : {}), ...(typeof o.closed === 'string' ? { closed: o.closed } : {}) };
  }
  if (o.t === 'chatWant' && typeof o.laneId === 'string' && typeof o.person === 'string' && typeof o.to === 'string') return { t: 'chatWant', laneId: o.laneId, person: o.person, to: o.to };
  if (o.t === 'chatWatch' && Array.isArray(o.lanes) && o.lanes.every((l) => typeof l === 'string')) return { t: 'chatWatch', lanes: o.lanes as string[] };
  if (o.t === 'inViewHint' && typeof o.laneId === 'string' && o.laneId.length <= 200 && typeof o.from === 'string' && o.from.length <= 200 && Array.isArray(o.keys) && o.keys.length <= 500 && o.keys.every((k) => typeof k === 'string' && k.length <= 600)) return { t: 'inViewHint', laneId: o.laneId, keys: o.keys as string[], from: o.from };
  return null;
}

function person(v: unknown): v is { id: string; name: string } {
  const p = v as { id?: unknown; name?: unknown } | null;
  return !!p && typeof p.id === 'string' && typeof p.name === 'string';
}
function parseResult(v: unknown): ConversationResult | null {
  const r = v as { id?: unknown; ok?: unknown; reason?: unknown } | null;
  return r && typeof r.id === 'string' && typeof r.ok === 'boolean' ? { id: r.id, ok: r.ok, ...(typeof r.reason === 'string' ? { reason: r.reason.slice(0, 2000) } : {}) } : null;
}

/** An Avec version as a Mac reports it: digits and dots, an optional short tag after "-", 40 characters at most. */
export function avecVersion(v: unknown): string | undefined {
  return typeof v === 'string' && v.length <= 40 && /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,20})?$/.test(v) ? v : undefined;
}
