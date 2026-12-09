// The room's rules, with nothing of Cloudflare in them: what goes into a shared canvas's log, and who is sent what.
// The Durable Object in room.ts is a thin shell around this: it keeps the entries in its SQLite and the sockets open.
// Kept apart so it runs, and is tested, in plain Node.
import {
  LogGapError, STATE_RULES, admit, apply, emptyState, forViewer, fromHost, onDefaultBranch, replay,
  type Actor, type CanvasState, type Id, type Lane, type LogEntry, type Op, type ServerMessage,
} from '@avec/protocol';

export type Person = Actor & { kind: 'person' };

/** Keeping an entry failed: it was not stored, and may be sent again. */
class StorageFailed extends Error {
  constructor(cause: unknown) {
    super(`Could not store the entry: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** An entry that could not be applied, as it is read and sent on: the same number, an op every reader skips. */
const skipped = (entry: LogEntry): LogEntry => ({ ...entry, op: { type: 'entry.skipped' } as unknown as Op });

/** Where the room keeps its log. In the Durable Object this is its own SQLite. */
export interface RoomStorage {
  /** Every entry, oldest first. Read once, when the room wakes. */
  load(after?: number): Iterable<LogEntry>;
  append(entry: LogEntry): void;
  /** Names this log for its whole life. */
  logId(): string;
  /**
   * How far each host's entries were looked at, where that is past its last kept entry: entries it sent that were
   * refused leave no row, and without this they would be sent and refused again every time the room wakes.
   */
  marks?(): Iterable<[Id, number]>;
  setMark?(host: Id, seq: number): void;
  /**
   * The state as of an entry, saved now and then so a room wakes from it and the entries after it, not from its whole
   * log. With a snapshot, `load(after)` reads only what follows it, and `since` serves a page that asks for more.
   */
  snapshot?(): Snapshot | undefined;
  saveSnapshot?(snapshot: Snapshot): void;
  /** Every entry after `seq`, oldest first: for a page that asks for what came before the snapshot. */
  since?(seq: number): Iterable<LogEntry>;
  /** Puts this entry in place of the one stored under its number: a row that could not be applied, as skipped. */
  replace?(entry: LogEntry): void;
}

/** The room's state as of entry `seq`, with what it knows of each host then. */
export interface Snapshot {
  /** The rules it was made by (`REDUCER_VERSION`). */
  version?: string;
  seq: number;
  /** The state, as JSON. */
  state: string;
  marks: [Id, number][];
  lastAt?: number;
}

/**
 * The rules a state is made by: the text of the reducer and of an empty state. Any change to them makes a new
 * version, and a snapshot made by other rules is not used.
 */
export const REDUCER_VERSION = (() => {
  const text = `${apply.toString()}\n${emptyState.toString()}\n${STATE_RULES}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16);
})();

/**
 * A long text cut into parts of at most `size` UTF-16 units, never between the two halves of one character (an
 * emoji, say), so the parts joined again are the text exactly.
 */
export function splitParts(text: string, size: number): string[] {
  const parts: string[] = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(text.length, at + size);
    const code = text.charCodeAt(end - 1);
    if (end < text.length && code >= 0xd800 && code <= 0xdbff) end--; // A high surrogate: its pair goes with it.
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
}

/** How many entries a room holds in memory after its snapshot before it saves a new one. */
export const SNAPSHOT_EVERY = 500;

/**
 * Who a connection is. Decided by the Worker from the sign-in, never by what the connection says. `role`: the
 * person's on this canvas, or the Mac owner's. Absent on a connection from before it was recorded: a member.
 */
export type Who = { kind: 'person'; person: Person; signedInAt?: number; role?: 'owner' | 'member' } | { kind: 'host'; host: Id; owner: Person; /** Its owner's email as Firebase checked it: for this Mac's welcome only. */ ownerEmail?: string; role?: 'owner' | 'member' };

/**
 * Whether a connection is one to close: a person's own pages (`person`, signed out everywhere), one Mac's
 * (`host`, unlinked), or, taken off the canvas (`removed`), both their pages and their Macs.
 */
export function closes(who: Who | undefined, target: { person: string } | { host: string } | { removed: string }): boolean {
  if (!who) return false;
  if ('host' in target) return who.kind === 'host' && who.host === target.host;
  if ('person' in target) return who.kind === 'person' && who.person.id === target.person;
  return who.kind === 'person' ? who.person.id === target.removed : who.owner.id === target.removed;
}

/** How recent a real sign-in must be to approve what an agent does: a day. A stolen session cookie alone is not enough. */
export const APPROVAL_SIGN_IN_MS = 24 * 3600_000;

/** A lane may come onto a default branch, and be dated, at most this often: a flapping base is held back. */
const MAX_DATINGS = 3, DATING_WINDOW_MS = 10 * 60_000;

/** What the directory holds of a Mac's link: whose it is, to which canvas, and whether it was revoked. */
export type HostRecord = { person: Id; canvas: string; revoked: boolean };

/**
 * Whether a lane another Mac registered here may move to `host`, which registers it by the same id now: both Macs are
 * the same person's by the directory (not by anything a Mac sent), the old one was linked to this canvas and its link
 * is revoked (so nothing more comes from it), and the room holds the lane for that person. Never anyone else's lane.
 */
export function mayHandOver(lane: Lane | undefined, from: HostRecord | undefined, owner: Person, canvasId: string): boolean {
  return !!lane && !!from && from.revoked && from.person === owner.id && from.canvas === canvasId && lane.owner === owner.id;
}

export class Room {
  /** How far a host's entries were looked at here: claims are read only after it (protocol `laneClaims`). */
  markOf(host: Id): number { return this.#marks.get(host) ?? 0; }
  /** When each lane was dated lately (`#dateLanes`), in memory: a room that wakes starts again. */
  #datings = new Map<Id, number[]>();
  /** When each lane that kept its date (held back) was first seen off a default branch, in memory as `#datings` is. */
  #leftAt = new Map<Id, number>();
  readonly canvasId: string;
  #state: CanvasState = emptyState();
  get state(): CanvasState {
    return this.#state;
  }
  #storage: RoomStorage;
  /** The entries after the snapshot the room woke from (all of them, with none), oldest first. */
  #entries: LogEntry[] = [];
  /** The snapshot the room woke from or saved last: `#entries` follow it. */
  #base: Snapshot | undefined;
  /** Per host: the number, in that host's own log, of its last entry held here. */
  #marks = new Map<Id, number>();
  /** Per host: how far its entries were looked at and refused, kept so as not to look at them again. */
  #lookedAt = new Map<Id, number>();
  /** Per host: the lanes where an idle agent session is listening. Not in the log: it is only true while the host is connected. */
  #listening = new Map<Id, string[]>();

  constructor(canvasId: string, storage: RoomStorage) {
    this.canvasId = canvasId;
    this.#storage = storage;
    for (const [host, seq] of storage.marks?.() ?? []) this.#lookedAt.set(host, seq);
    for (const [host, seq] of this.#lookedAt) this.#marks.set(host, seq);
    // From the saved state and what came after it; a snapshot that cannot be read is no reason not to wake.
    // Only a snapshot made by these same rules: one from before a change to `apply` would hold a state these
    // rules never made, and refuse honest entries against it.
    try {
      const base = storage.snapshot?.();
      if (base && base.version !== REDUCER_VERSION) console.log(`canvas ${canvasId}: its snapshot is from other rules, so it wakes from its whole log`);
      else if (base) {
        const state = JSON.parse(base.state) as CanvasState;
        for (const [host, seq] of base.marks) this.#marks.set(host, Math.max(this.#marks.get(host) ?? 0, seq));
        this.#state = state;
        this.lastAt = base.lastAt;
        this.#base = base;
      }
    } catch (error) {
      console.warn(`canvas ${canvasId}: its snapshot could not be read, so it wakes from its whole log: ${error instanceof Error ? error.message : String(error)}`);
      this.#state = emptyState();
      this.#base = undefined;
    }
    for (const entry of storage.load(this.#base?.seq)) {
      if (entry.seq <= this.#state.seq) continue;
      try {
        this.#take(entry);
      } catch (error) {
        if (error instanceof LogGapError) throw error;
        // One bad row must not keep the canvas from ever opening again. It stays in storage as it was, and is
        // read here, and sent on, as an entry that changes nothing: every reader skips an op it does not know.
        console.warn(`canvas ${canvasId}: entry ${entry.seq} skipped, it could not be applied: ${error instanceof Error ? error.message : String(error)}`);
        // Stored as skipped too, so every reader gets the same thing, whether from memory or from storage.
        try { storage.replace?.(skipped(entry)); } catch { /* Still skipped here. */ }
        this.#take(skipped(entry));
      }
    }
    // Lanes from before the room dated them, or one whose date could not be stored: dated now, in log order.
    this.#dateLanes(Date.now());
    this.#snapshotIfDue();
  }

  /**
   * Which checkout of the repository is the base is ordered by when the room saw it on a default branch, by the
   * room's own clock (`lane.seen`), never by a date a Mac gives. A checkout gets a date while it is on a default
   * branch and not retired, and loses it when it leaves or retires, so coming back is dated anew. Run after every
   * lane the room takes, and when it wakes: lanes from before this, or a date that could not be stored, are dated
   * then, in the order the log first had each of them on a default branch.
   */
  #dateLanes(now: number): LogEntry[] {
    const seen = { ...(this.state.seenAt ?? {}) };
    const recent = (id: Id) => (this.#datings.get(id) ?? []).filter((t) => t > now - DATING_WINDOW_MS);
    for (const [id] of this.#datings) if (!recent(id).length) this.#datings.delete(id);
    // A lane dated too often lately (it keeps leaving a default branch and coming back) keeps the date it has while
    // it is away, so coming back gives it the same place, never an earlier one, and adds nothing to the log. Off a
    // default branch it is no base anyway; once it has been quiet for the window, leaving takes its date as usual.
    const limited = (id: Id) => recent(id).length >= MAX_DATINGS;
    const lanes = Object.values(this.state.lanes);
    for (const id of this.#leftAt.keys()) if (seen[id] === undefined || !this.state.lanes[id]) this.#leftAt.delete(id);
    for (const l of lanes) if (seen[l.id] !== undefined && !onDefaultBranch(l) && limited(l.id) && !this.#leftAt.has(l.id)) this.#leftAt.set(l.id, now);
    // A kept date is honoured only for a return within the window from leaving, while still held back: one that comes
    // back later (a quiet room, where no pass ran meanwhile to take it away) is dated anew, after those dated since.
    const stale = lanes.filter((l) => {
      const left = this.#leftAt.get(l.id);
      return left !== undefined && onDefaultBranch(l) && (now - left >= DATING_WINDOW_MS || !limited(l.id));
    });
    // Every other dated lane that is no longer a default-branch checkout of the repository, one that dropped `repo` too.
    const clear = [...lanes.filter((l) => seen[l.id] !== undefined && !onDefaultBranch(l) && !limited(l.id)), ...stale];
    const date = [...lanes.filter((l) => onDefaultBranch(l) && seen[l.id] === undefined && !limited(l.id)), ...stale];
    // Several at once (a wake after this was added): in the order the log put each on a default branch.
    const order = date.length > 1 ? this.#onDefaultSince(new Set(date.map((l) => l.id))) : new Map<Id, number>();
    date.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) || (a.id < b.id ? -1 : 1));
    // Dates never tie and never go back: each a millisecond after the newest so far, ending at now when they fit.
    const newest = Math.max(-Infinity, ...Object.values(seen));
    const first = Math.max(now - (date.length - 1), newest + 1);
    const ops: [number, Op][] = [
      ...clear.map((l): [number, Op] => [now, { type: 'lane.seen', laneId: l.id, cleared: true }]),
      ...date.map((l, i): [number, Op] => [first + i, { type: 'lane.seen', laneId: l.id }]),
    ];
    // Each stored on its own; one that fails stops the rest, which are put right next time. What was kept is sent,
    // and only a date that was kept counts toward the limit.
    const out: LogEntry[] = [];
    for (const [at, op] of ops) {
      try { out.push(this.#append({ at, actor: { kind: 'system' }, op })); } catch (error) {
        console.warn(`canvas ${this.canvasId}: a lane could not be dated now: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
      if (op.type === 'lane.seen' && !op.cleared) this.#datings.set(op.laneId, [...recent(op.laneId), now]);
    }
    // Back on a default branch: kept in time, or dated anew. One whose new date could not be stored waits for the next pass.
    for (const l of lanes) {
      if (!this.#leftAt.has(l.id) || !onDefaultBranch(l)) continue;
      if (!stale.includes(l) || this.state.seenAt?.[l.id] !== seen[l.id]) this.#leftAt.delete(l.id);
    }
    return out;
  }

  /** For each lane: the log number from which it has been on a default branch, unretired, without a break. */
  #onDefaultSince(ids: Set<Id>): Map<Id, number> {
    const since = new Map<Id, number>();
    // Past a snapshot, the whole log is read from storage: only when several lanes need a date at once.
    const all = this.#base ? [...(this.#storage.since?.(0) ?? this.#entries)] : this.#entries;
    for (const e of all) {
      if (e.op.type !== 'lane.registered' || !ids.has(e.op.lane.id)) continue;
      if (!onDefaultBranch(e.op.lane)) since.delete(e.op.lane.id);
      else if (!since.has(e.op.lane.id)) since.set(e.op.lane.id, e.seq);
    }
    return since;
  }

  /** The state as of the snapshot, fresh, with the entries after it applied: for taking back a change. */
  #rebuilt(): CanvasState {
    const state = this.#base ? (JSON.parse(this.#base.state) as CanvasState) : emptyState();
    return replay(this.#entries.map((e) => structuredClone(e)), state);
  }

  /** Saves the state once enough entries followed the last snapshot; the room then holds only what comes after. */
  /** How many entries after the snapshot before the next try: it doubles after a failed save, so one is not retried on every entry. */
  #snapshotAfter = SNAPSHOT_EVERY;
  #snapshotIfDue(): void {
    if (!this.#storage.saveSnapshot || this.#entries.length < this.#snapshotAfter) return;
    const snapshot: Snapshot = { version: REDUCER_VERSION, seq: this.#state.seq, state: JSON.stringify(this.#state), marks: [...this.#marks], ...(this.lastAt !== undefined ? { lastAt: this.lastAt } : {}) };
    try {
      this.#storage.saveSnapshot(snapshot);
      this.#base = snapshot;
      this.#entries = [];
      this.#snapshotAfter = SNAPSHOT_EVERY;
    } catch (error) {
      this.#snapshotAfter = this.#entries.length + this.#snapshotAfter;
      console.warn(`canvas ${this.canvasId}: a snapshot could not be saved; the room keeps its entries: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The entries after `seq`: from memory when they follow the snapshot, else from storage. */
  #after(seq: number): LogEntry[] {
    const from = Math.max(0, seq);
    if (!this.#base || from >= this.#base.seq) return this.#entries.filter((e) => e.seq > from);
    return [...(this.#storage.since?.(from) ?? [])];
  }

  get head(): number {
    return this.state.seq;
  }

  /** When the newest entry was made. */
  lastAt: number | undefined;

  /** Applies an entry, or throws with the state as it was before it. */
  #take(entry: LogEntry): void {
    try {
      apply(this.#state, structuredClone(entry));
    } catch (error) {
      // Applying may have changed part of the state before it threw: read it again from what was taken.
      this.#state = this.#rebuilt();
      throw error;
    }
    this.lastAt = Math.max(this.lastAt ?? 0, entry.at);
    this.#entries.push(entry);
    if (entry.origin) this.#marks.set(entry.origin.host, Math.max(this.#marks.get(entry.origin.host) ?? 0, entry.origin.seq));
  }

  /**
   * Keeps an entry and applies it, both or neither: one that cannot be applied is never stored, so it cannot
   * stop the room from waking later. Nothing is sent or acknowledged until this returns, so applying first loses
   * nothing if the room dies before storing.
   */
  #append(entry: Omit<LogEntry, 'seq'>): LogEntry {
    const full: LogEntry = { ...entry, seq: this.state.seq + 1 };
    this.#take(full);
    try {
      this.#storage.append(full);
    } catch (error) {
      // Taken back whole: the entry, the state, and how far its Mac's entries go here.
      this.#entries.pop();
      this.#state = this.#rebuilt();
      if (full.origin) {
        const host = full.origin.host;
        const before = Math.max(this.#lookedAt.get(host) ?? 0, this.#base?.marks.find(([h]) => h === host)?.[1] ?? 0);
        const mark = this.#entries.reduce((most, e) => (e.origin?.host === host ? Math.max(most, e.origin.seq) : most), before);
        if (mark) this.#marks.set(host, mark);
        else this.#marks.delete(host);
      }
      throw new StorageFailed(error);
    }
    this.#snapshotIfDue();
    return full;
  }

  /** What `who` should be sent of the entries after `since`. A host is not sent its own entries back. */
  #for(who: Who, entries: LogEntry[]): LogEntry[] {
    const person = who.kind === 'host' ? who.owner.id : who.person.id;
    const theirs = who.kind === 'host' ? entries.filter((entry) => entry.origin?.host !== who.host) : entries;
    return theirs.map((entry) => forViewer(entry, this.state, person));
  }

  /** A canvas says hello: everything after what it already has. */
  hello(since: number, who?: Who): ServerMessage[] {
    const missed = who ? this.#for(who, this.#after(since)) : this.#after(since);
    // Each message can be applied and painted without waiting for the entire history.
    const batches: ServerMessage[] = [];
    for (let i = 0; i < missed.length; i += 32) batches.push({ t: 'entries', entries: missed.slice(i, i + 32) });
    return [
      { t: 'welcome', workStatus: true, canvasId: this.canvasId, head: this.head, logId: this.#storage.logId() },
      ...batches,
      { t: 'listening', lanes: this.listening() },
    ];
  }

  /**
   * A host's daemon says hello: how much of its own log is here, and everything from others after what it has.
   * `canvasOwner`: who owns the canvas, so the Mac can check changes to its threads by the same rule as the room.
   */
  hostHello(host: Id, have: number, owner?: Person, canvasOwner?: Id, ownerEmail?: string): ServerMessage[] {
    // As its owner sees them: names of changed files on that person's other Mac's lanes, nobody else's.
    const missed = this.#for({ kind: 'host', host, owner: owner ?? { kind: 'person', id: '', name: '' } }, this.#after(have));
    return [
      { t: 'welcome', workStatus: true, canvasId: this.canvasId, head: this.head, logId: this.#storage.logId(), yours: this.#marks.get(host) ?? 0, ...(owner ? { you: { host, owner: { id: owner.id, name: owner.name, ...(ownerEmail ? { email: ownerEmail } : {}) }, ...(canvasOwner ? { canvasOwner } : {}) } } : {}) },
      ...(missed.length ? [{ t: 'entries', entries: missed } satisfies ServerMessage] : []),
    ];
  }

  /**
   * A person proposes an op. Returns the answer for them, and the entry to pass on if it was taken.
   * `signedInAt`: when they last signed in for real. Allowing what an agent does needs one within the last day.
   * `canvasOwner`: they own the canvas, so they may tidy anyone's threads and marks.
   */
  propose(person: Person, id: string, op: Op, hasImage: (hash: string) => boolean, now: number = Date.now(), signedInAt?: number, canvasOwner = false): { reply: ServerMessage; entry?: LogEntry } {
    if (op?.type === 'approval.answered' && (!signedInAt || now - signedInAt > APPROVAL_SIGN_IN_MS)) return { reply: { t: 'reject', id, reason: 'Sign in again to approve.' } };
    const admitted = admit(op, this.state, person, hasImage, now, {}, canvasOwner);
    if (typeof admitted === 'string') return { reply: { t: 'reject', id, reason: admitted } };
    let entry: LogEntry;
    try {
      entry = this.#append({ at: now, actor: person, op: admitted });
    } catch (error) {
      console.error(`canvas ${this.canvasId}: a proposal of ${person.id} not taken: ${error instanceof Error ? error.message : String(error)}`);
      return { reply: { t: 'reject', id, reason: 'The canvas could not take this.' } };
    }
    return { reply: { t: 'ack', id, seq: entry.seq }, entry };
  }

  /**
   * A host forwards entries of its own log. Ones already held are skipped, so sending twice is harmless.
   * One it may not send is refused and skipped; the rest still go in, since a host's later entries do not
   * depend on our view of an earlier one.
   */
  forward(host: Id, owner: Person, entries: LogEntry[], now: number = Date.now(), canvasOwner = false, handOver?: ReadonlyMap<Id, Id>): { reply: ServerMessage; appended: LogEntry[]; refused: { seq: number; reason: string }[]; retry?: true } {
    const appended: LogEntry[] = [], refused: { seq: number; reason: string }[] = [];
    let upTo = this.#marks.get(host) ?? 0;
    for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
      if (entry.seq <= upTo) continue;
      upTo = entry.seq;
      const taken = fromHost(entry, this.state, host, owner, now, canvasOwner, this.canvasId, handOver);
      if (typeof taken === 'string') {
        refused.push({ seq: entry.seq, reason: taken });
        this.#marks.set(host, upTo); // Looked at and turned down: not asked for again, after a sleep too.
        this.#lookedAt.set(host, upTo);
        this.#storage.setMark?.(host, upTo);
        continue;
      }
      try {
        appended.push(this.#append(taken));
        if (taken.op.type === 'lane.registered') appended.push(...this.#dateLanes(now));
        // Its date, when it is on a default branch, or its date taken away. A date that cannot be stored now is put
        // right the next time a lane comes, or when the room wakes.
      } catch (error) {
        console.error(`canvas ${this.canvasId}: entry ${entry.seq} from ${host} not taken: ${error instanceof Error ? error.message : String(error)}`);
        // Storage failed: nothing of it was kept, and the Mac must send it again. Its place stays where it was,
        // and nothing after it is taken now, or the gap would be skipped for good.
        if (error instanceof StorageFailed) {
          return { reply: { t: 'forwarded', upTo: this.#marks.get(host) ?? 0, ...(refused.length ? { refused } : {}) }, appended, refused, retry: true };
        }
        // It could not be applied: it never will be. Turned down like any other.
        refused.push({ seq: entry.seq, reason: 'The canvas could not take this.' });
        this.#marks.set(host, upTo);
        this.#lookedAt.set(host, upTo);
        this.#storage.setMark?.(host, upTo);
      }
    }
    // A lane held back earlier that has settled since gets its date with whatever comes next from any Mac.
    if (appended.length) appended.push(...this.#dateLanes(now));
    return { reply: { t: 'forwarded', upTo, ...(refused.length ? { refused } : {}) }, appended, refused };
  }

  /**
   * Someone was taken off the canvas. Said in the log by the room itself, so every Mac stops taking their words to
   * its agents and drops what they had asked. Nobody else can write this.
   */
  removeMember(personId: Id, now: number = Date.now()): LogEntry {
    return this.#append({ at: now, actor: { kind: 'system' }, op: { type: 'member.removed', personId } });
  }

  /** Splits freshly appended entries by who should get them. */
  deliver(who: Who, entries: LogEntry[]): ServerMessage | undefined {
    const mine = this.#for(who, entries);
    return mine.length ? { t: 'entries', entries: mine } : undefined;
  }

  /** A host says where its agents are listening. Returns true when that changed what people should be told. */
  setListening(host: Id, lanes: string[] | undefined): boolean {
    const before = this.listening().join(' ');
    // Only for lanes that are this host's own.
    if (lanes) this.#listening.set(host, lanes.filter((lane) => this.state.lanes[lane]?.host === host));
    else this.#listening.delete(host);
    return this.listening().join(' ') !== before;
  }

  listening(): string[] {
    return [...this.#listening.values()].flat().sort();
  }
}
