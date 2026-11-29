// The room's rules, with nothing of Cloudflare in them: what goes into a shared canvas's log, and who is sent what.
// The Durable Object in room.ts is a thin shell around this: it keeps the entries in its SQLite and the sockets open.
// Kept apart so it runs, and is tested, in plain Node.
import {
  admit, apply, emptyState, fromHost,
  type Actor, type CanvasState, type Id, type LogEntry, type Op, type ServerMessage,
} from '@avec/protocol';

export type Person = Actor & { kind: 'person' };

/** Where the room keeps its log. In the Durable Object this is its own SQLite. */
export interface RoomStorage {
  /** Every entry, oldest first. Read once, when the room wakes. */
  load(): Iterable<LogEntry>;
  append(entry: LogEntry): void;
  /** Names this log for its whole life. */
  logId(): string;
}

/**
 * Who a connection is. Decided by the Worker from the sign-in, never by what the connection says. `role`: the
 * person's on this canvas, or the Mac owner's. Absent on a connection from before it was recorded: a member.
 */
export type Who = { kind: 'person'; person: Person; signedInAt?: number; role?: 'owner' | 'member' } | { kind: 'host'; host: Id; owner: Person; role?: 'owner' | 'member' };

/** How recent a real sign-in must be to approve what an agent does: a day. A stolen session cookie alone is not enough. */
export const APPROVAL_SIGN_IN_MS = 24 * 3600_000;

export class Room {
  readonly canvasId: string;
  readonly state: CanvasState = emptyState();
  #storage: RoomStorage;
  #entries: LogEntry[] = [];
  /** Per host: the number, in that host's own log, of its last entry held here. */
  #marks = new Map<Id, number>();
  /** Per host: the lanes where an idle agent session is listening. Not in the log: it is only true while the host is connected. */
  #listening = new Map<Id, string[]>();

  constructor(canvasId: string, storage: RoomStorage) {
    this.canvasId = canvasId;
    this.#storage = storage;
    for (const entry of storage.load()) this.#take(entry);
  }

  get head(): number {
    return this.state.seq;
  }

  /** When the newest entry was made. */
  lastAt: number | undefined;

  #take(entry: LogEntry): void {
    apply(this.state, structuredClone(entry));
    this.lastAt = Math.max(this.lastAt ?? 0, entry.at);
    this.#entries.push(entry);
    if (entry.origin) this.#marks.set(entry.origin.host, Math.max(this.#marks.get(entry.origin.host) ?? 0, entry.origin.seq));
  }

  #append(entry: Omit<LogEntry, 'seq'>): LogEntry {
    const full: LogEntry = { ...entry, seq: this.state.seq + 1 };
    this.#storage.append(full); // Kept first, then counted: a crash in between loses nothing that was acknowledged.
    this.#take(full);
    return full;
  }

  /** What `who` should be sent of the entries after `since`. A host is not sent its own entries back. */
  #for(who: Who, entries: LogEntry[]): LogEntry[] {
    return who.kind === 'host' ? entries.filter((entry) => entry.origin?.host !== who.host) : entries;
  }

  /** A canvas says hello: everything after what it already has. */
  hello(since: number): ServerMessage[] {
    const missed = this.#entries.slice(Math.max(0, since));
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
  hostHello(host: Id, have: number, owner?: Person, canvasOwner?: Id): ServerMessage[] {
    const missed = this.#for({ kind: 'host', host, owner: { kind: 'person', id: '', name: '' } }, this.#entries.slice(Math.max(0, have)));
    return [
      { t: 'welcome', workStatus: true, canvasId: this.canvasId, head: this.head, logId: this.#storage.logId(), yours: this.#marks.get(host) ?? 0, ...(owner ? { you: { host, owner: { id: owner.id, name: owner.name }, ...(canvasOwner ? { canvasOwner } : {}) } } : {}) },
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
    const entry = this.#append({ at: now, actor: person, op: admitted });
    return { reply: { t: 'ack', id, seq: entry.seq }, entry };
  }

  /**
   * A host forwards entries of its own log. Ones already held are skipped, so sending twice is harmless.
   * One it may not send is refused and skipped; the rest still go in, since a host's later entries do not
   * depend on our view of an earlier one.
   */
  forward(host: Id, owner: Person, entries: LogEntry[], now: number = Date.now(), canvasOwner = false): { reply: ServerMessage; appended: LogEntry[]; refused: { seq: number; reason: string }[] } {
    const appended: LogEntry[] = [], refused: { seq: number; reason: string }[] = [];
    let upTo = this.#marks.get(host) ?? 0;
    for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
      if (entry.seq <= upTo) continue;
      upTo = entry.seq;
      const taken = fromHost(entry, this.state, host, owner, now, canvasOwner);
      if (typeof taken === 'string') {
        refused.push({ seq: entry.seq, reason: taken });
        this.#marks.set(host, upTo); // Looked at and turned down: not asked for again.
        continue;
      }
      appended.push(this.#append(taken));
    }
    return { reply: { t: 'forwarded', upTo }, appended, refused };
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
