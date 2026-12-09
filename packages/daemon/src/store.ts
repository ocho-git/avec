// The canvas log on this Mac: every entry in SQLite, the state it adds up to in memory, images on disk by hash.
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp, { type Sharp } from 'sharp';
import { recordsOf, type RecordKind } from './record-ids.ts';
import { Tiles } from './tiles.ts';
import { apply, emptyProgress, fitDetails, own, emptyState, framesOf, isProgress, overlayProgress, takeProgress, type Actor, type CanvasState, type DeviceKey, type FrameDetails, type Id, type LogEntry, type Op, type Progress } from '@avec/protocol';

/** A browser this Mac's owner trusts to sign answers for them, kept on this Mac only. */
export interface TrustedDevice {
  id: string;
  personId: string;
  name: string;
  publicKey: DeviceKey;
  trustedAt: number;
}

/** Where Avec keeps its data. `AVEC_HOME` overrides it, which the tests use. */
export function avecHome(): string {
  return process.env.AVEC_HOME ?? join(homedir(), 'Library', 'Application Support', 'Avec');
}

/** A record's origin when this Mac made it. */
export const LOCAL = '';
/** A record's origin when a room sent it before this log told rooms apart and named no canvas: any canvas's, then. */
export const ROOM_UNKNOWN = '?';

export class Store {
  readonly dir: string;
  /** Stills, kept as shared tiles. */
  readonly tiles: Tiles;
  readonly state: CanvasState = emptyState();
  /** Names this log: made once, kept with it. A canvas uses it to tell this log from any other. */
  readonly logId: string;
  #db: DatabaseSync;
  #listeners = new Set<(entry: LogEntry) => void>();
  #outbox: LogEntry[] = [];
  #notifying = false;
  /** The room's number of the last entry copied down, by canvas ('' for a log from before several canvases). */
  #roomHeads = new Map<string, number>();
  /**
   * Looks at each entry the room sends down before it is copied: returns the entry to copy (maybe changed), or why it
   * is left out. Set by the daemon once it knows which canvas it shares (devices.ts).
   */
  roomGate: ((entry: LogEntry, canvasId: string) => LogEntry | string) | undefined;

  /** The room's number of the last entry copied down from it: the one room, for a Mac that shares one canvas. */
  get roomHead(): number {
    return this.roomHeadOf();
  }

  /**
   * The room's number of the last entry copied down from a canvas's room. A canvas first asked for here takes over
   * what this log kept before it counted by canvas, when that was this canvas (meta `canvasId`).
   */
  roomHeadOf(canvasId = ''): number {
    const kept = this.#roomHeads.get(canvasId);
    if (kept !== undefined) return kept;
    const key = canvasId ? `roomHead:${canvasId}` : 'roomHead';
    const own = this.meta(key);
    let head: number;
    if (own !== undefined) head = Number(own);
    else if (canvasId && this.meta('canvasId') === canvasId) {
      head = this.roomHeadOf('');
      const logId = this.meta('roomLogId');
      if (logId !== undefined) this.setMeta(`roomLogId:${canvasId}`, logId);
      this.setMeta(key, String(head));
    } else {
      head = canvasId
        ? ((this.#db.prepare('select max(room) as head from log where canvas = ?').get(canvasId) as { head: number | null }).head ?? 0)
        : ((this.#db.prepare('select max(room) as head from log where canvas is null').get() as { head: number | null }).head ?? 0);
    }
    this.#roomHeads.set(canvasId, head);
    return head;
  }

  constructor(dir: string = avecHome()) {
    this.dir = dir;
    mkdirSync(join(dir, 'images'), { recursive: true });
    this.tiles = new Tiles(dir);
    this.#db = new DatabaseSync(join(dir, 'canvas.sqlite'));
    // Private conversation bindings/history live in metadata, beside the shared log.
    chmodSync(join(dir, 'canvas.sqlite'), 0o600);
    this.#db.exec('pragma journal_mode = wal');
    this.#db.exec('create table if not exists log (seq integer primary key, at integer not null, actor text not null, op text not null)');
    this.#db.exec('create table if not exists meta (key text primary key, value text not null)');
    // The stills a canvas's room has taken from this Mac: what a still may be compared with there (share.ts).
    this.#db.exec('create table if not exists stills_up (canvas text not null, frame text not null, primary key (canvas, frame))');
    // The numbers this log's entries go up to each canvas's room under: one count per room, so a room learns nothing of
    // what else happened on this Mac (other projects, other rooms) from gaps between them.
    this.#db.exec('create table if not exists outgoing (canvas text not null, out integer not null, local integer not null, primary key (canvas, out))');
    // `host`: which of this Mac's names in that room sent it. Two shares to one room (a second clone joined its canvas)
    // each resume from their own; rows from before it was kept ('') count for each.
    // In one step, and every start: an older Avec run in between makes its one-name index again.
    this.#db.exec('begin immediate');
    try {
      if (!(this.#db.prepare('pragma table_info(outgoing)').all() as { name: string }[]).some((column) => column.name === 'host')) this.#db.exec("alter table outgoing add column host text not null default ''");
      this.#db.exec('drop index if exists outgoing_local');
      this.#db.exec('create unique index if not exists outgoing_host_local on outgoing (canvas, host, local)');
      this.#db.exec('commit');
    } catch (error) { this.#db.exec('rollback'); throw error; }
    // Browsers the owner trusts, decided on this Mac. Never filled from the room.
    this.#db.exec('create table if not exists devices (id text primary key, person text not null, name text not null, key text not null, trusted_at integer not null)');
    // `room`: set on entries that were born in a shared room and copied down, to the room's number for them.
    if (!(this.#db.prepare('pragma table_info(log)').all() as { name: string }[]).some((column) => column.name === 'room')) this.#db.exec('alter table log add column room integer');
    // `canvas`: on those, which canvas's room they came from. Null on entries copied down before it was kept.
    if (!(this.#db.prepare('pragma table_info(log)').all() as { name: string }[]).some((column) => column.name === 'canvas')) this.#db.exec('alter table log add column canvas text');
    const known = this.#db.prepare("select value from meta where key = 'logId'").get() as { value: string } | undefined;
    this.logId = known?.value ?? randomUUID();
    if (!known) this.#db.prepare("insert into meta (key, value) values ('logId', ?)").run(this.logId);
    // Which canvas each lane and browser the rooms sent came from. Copied before that was kept: the canvas this log
    // shared then (meta `canvasId`).
    const legacy = this.meta('canvasId');
    const canvasOf = new Map((this.#db.prepare('select seq, canvas from log where room is not null').all() as { seq: number; canvas: string | null }[]).map((r) => [r.seq, r.canvas ?? legacy ?? ROOM_UNKNOWN]));
    for (const entry of this.since(0)) {
      const refs = recordsOf(entry.op, this.state);
      apply(this.state, entry);
      this.#fill(entry.op);
      const canvas = canvasOf.get(entry.seq);
      this.#keepOrigins(refs, canvas ?? LOCAL);
      if (canvas && canvas !== ROOM_UNKNOWN) this.#cameFrom(entry.op, canvas);
    }
  }

  /** Where each record this log holds came from, by kind and id: a canvas's room, or this Mac (`LOCAL`). The first to make it. */
  #origins = new Map<string, { canvas: string; lane?: Id }>();
  #keepOrigins(refs: ReturnType<typeof recordsOf>, canvas: string): void {
    for (const ref of refs) {
      if (!ref.creates) continue;
      const key = `${ref.kind}:${ref.id}`;
      if (!this.#origins.has(key)) this.#origins.set(key, { canvas, ...(ref.lane !== undefined ? { lane: ref.lane } : {}) });
      const kinds = this.#holders.get(ref.id) ?? new Set<RecordKind>();
      kinds.add(ref.kind);
      this.#holders.set(ref.id, kinds);
    }
  }
  /** Every id this log made a record under, of any kind: one namespace (a take's id is never a lane's). */
  #holders = new Map<Id, Set<RecordKind>>();
  /** The kinds of record that hold an id here. */
  kindsHolding(id: Id): ReadonlySet<RecordKind> {
    return this.#holders.get(id) ?? new Set();
  }
  /** Where a record came from: a canvas id, `LOCAL` for this Mac, `ROOM_UNKNOWN` for a room before rooms were told apart. */
  originOf(kind: RecordKind, id: Id): { canvas: string; lane?: Id } | undefined {
    return this.#origins.get(`${kind}:${id}`);
  }
  /** The canvas an entry from a room counts as: the one named, else the one this log shared before canvases were told apart. */
  roomCanvas(canvasId: string): string {
    return canvasId || this.meta('canvasId') || ROOM_UNKNOWN;
  }
  /** The Macs a canvas's room has shown here, by the projects it sent: the only hosts it may speak of. */
  hostsShownBy(canvas: string): Set<Id> {
    const hosts = new Set<Id>();
    for (const lane of Object.values(this.state.lanes)) {
      const from = this.originOf('lane', lane.id)?.canvas;
      if (lane.host !== undefined && (from === canvas || (from === ROOM_UNKNOWN && canvas !== LOCAL))) hosts.add(lane.host);
    }
    return hosts;
  }

  /** Lanes and browsers by the canvas whose room sent them: another room may not speak for them. */
  #laneCanvas = new Map<Id, string>();
  #deviceCanvases = new Map<Id, Set<string>>();
  #cameFrom(op: Op, canvas: string): void {
    if (op.type === 'lane.registered' && !this.#laneCanvas.has(op.lane.id)) this.#laneCanvas.set(op.lane.id, canvas);
    // Offered there only when the log holds that offer: the same person's same key (the id is the key's hash).
    const held = op.type === 'device.offered' ? this.state.devices?.[op.deviceId] : undefined;
    if (op.type === 'device.offered' && held?.personId === op.personId && JSON.stringify(held.publicKey) === JSON.stringify(op.publicKey)) { const set = this.#deviceCanvases.get(op.deviceId) ?? new Set(); set.add(canvas); this.#deviceCanvases.set(op.deviceId, set); }
  }
  /** The canvas whose room first sent this lane, or undefined for this Mac's own lanes and ones never sent. */
  canvasOfLane(laneId: Id): string | undefined {
    return this.#laneCanvas.get(laneId);
  }
  /**
   * The number an entry of this log goes up to a canvas's room under: the one it had, or the next. The first after a
   * room that counted by this log's own numbers (before rooms were counted apart) comes after the last it holds.
   */
  outFor(canvas: string, local: number, host = ''): number {
    // Only a number this very name sent it under. A row from before names were kept may be another name's, and an
    // entry sent again under a number the room already counted for this name would be skipped without a word.
    const had = this.#db.prepare('select out from outgoing where canvas = ? and local = ? and host = ?').get(canvas, local, host) as { out: number } | undefined;
    if (had) return had.out;
    // One count per room, whichever name sends: each name's own numbers still only grow, which is all the room needs.
    // Past the floor too: a room that counted more for this Mac than these rows show (`localFor`) skips anything under it.
    const top = this.#db.prepare('select max(out) as out from outgoing where canvas = ?').get(canvas) as { out: number | null };
    const out = Math.max(top.out ?? 0, Number(this.meta(`out-base:${canvas}`) ?? 0)) + 1;
    this.#db.prepare('insert into outgoing (canvas, out, local, host) values (?, ?, ?, ?)').run(canvas, out, local, host);
    return out;
  }

  /**
   * A new number for an entry sent again through this name (share.ts handover): past every number this room was given,
   * never its old one, which the room counted and would skip without a word.
   */
  renumberOut(canvas: string, local: number, host: string): number {
    const top = this.#db.prepare('select max(out) as out from outgoing where canvas = ?').get(canvas) as { out: number | null };
    const out = Math.max(top.out ?? 0, Number(this.meta(`out-base:${canvas}`) ?? 0)) + 1;
    this.#db.prepare('delete from outgoing where canvas = ? and local = ? and host = ?').run(canvas, local, host);
    this.#db.prepare('insert into outgoing (canvas, out, local, host) values (?, ?, ?, ?)').run(canvas, out, local, host);
    return out;
  }
  /** Whether an entry went up to a canvas's room under another name of this Mac (or before names were kept). */
  sentElsewhere(canvas: string, local: number, host: string): boolean {
    return !!this.#db.prepare('select 1 from outgoing where canvas = ? and local = ? and host != ? limit 1').get(canvas, local, host);
  }
  /**
   * Whether a canvas's room has taken a still from this Mac, under any of its names. Read by key; the stills that went
   * up before this was kept are found once per canvas, from what went up (a still alone or a group of them).
   */
  stillUp(canvas: string, frame: string): boolean {
    if (this.meta(`stills-up:${canvas}`) === undefined) {
      // By the start of the entry (`{"type":"frame…`), not by reading each one: a long log is read in well under a second.
      const rows = this.#db.prepare(`select log.op as op from outgoing join log on log.seq = outgoing.local where outgoing.canvas = ? and substr(log.op, 1, 14) = '{"type":"frame'`).all(canvas) as { op: string }[];
      this.stillsUp(canvas, rows.flatMap((row) => { const op = JSON.parse(row.op) as Op; return op.type === 'frame.captured' || op.type === 'frames.captured' ? framesOf(op).map((f) => f.id ?? '').filter(Boolean) : []; }));
      this.setMeta(`stills-up:${canvas}`, 'kept');
    }
    return !!this.#db.prepare('select 1 from stills_up where canvas = ? and frame = ?').get(canvas, frame);
  }
  /** Stills a canvas's room has taken. */
  stillsUp(canvas: string, frames: readonly string[]): void {
    const insert = this.#db.prepare('insert or ignore into stills_up (canvas, frame) values (?, ?)');
    this.#db.exec('begin');
    try { for (const frame of frames) insert.run(canvas, frame); this.#db.exec('commit'); } catch (error) { this.#db.exec('rollback'); throw error; }
  }
  /** Another room under this canvas's name: it has none of the stills the last one had. */
  forgetStillsUp(canvas: string): void {
    this.#db.prepare('delete from stills_up where canvas = ?').run(canvas);
    this.setMeta(`stills-up:${canvas}`, 'kept');
  }
  /** The furthest entry of this log that went up to a canvas's room under a name (`''`: before names were kept). */
  lastOut(canvas: string, host: string): number | undefined {
    return (this.#db.prepare('select max(local) as local from outgoing where canvas = ? and host = ?').get(canvas, host) as { local: number | null }).local ?? undefined;
  }

  /** The number an entry went up to a canvas's room under through this name, if it went up. */
  outHad(canvas: string, local: number, host = ''): number | undefined {
    return (this.#db.prepare('select out from outgoing where canvas = ? and local = ? and host = ?').get(canvas, local, host) as { out: number } | undefined)?.out;
  }

  /**
   * The entry of this log a room's number stands for: where to carry on after what the room holds (`yours`). A room
   * that holds entries this log never numbered for it counted by this log's own numbers: they are the same, and the
   * next one goes up after them.
   */
  localFor(canvas: string, out: number, host = ''): number {
    if (out <= 0) return 0;
    // A room that counted more for this Mac than any row here (rows lost, or numbered by this log's own numbers): the
    // next number goes past its count, or the room would skip it without a word.
    const top = (this.#db.prepare('select max(out) as out from outgoing where canvas = ?').get(canvas) as { out: number | null }).out;
    if (top !== null && out > top && out > Number(this.meta(`out-base:${canvas}`) ?? 0)) this.setMeta(`out-base:${canvas}`, String(out));
    // The furthest this name's own entries got (entries sent again later, a worktree lane catching up in share.ts,
    // carry older numbers), never another name's: what another share sent says nothing of what this one did.
    const own = (this.#db.prepare('select max(local) as local from outgoing where canvas = ? and host = ? and out <= ?').get(canvas, host, out) as { local: number | null }).local;
    // Rows from before names were kept (''): two shares on one canvas wrote them alike. The room's number for this name
    // is one this name sent, so the row with exactly that number is provably its own; nothing else there is.
    const exact = (this.#db.prepare("select local from outgoing where canvas = ? and host = '' and out = ?").get(canvas, out) as { local: number } | undefined)?.local;
    if (own !== null || exact !== undefined) return Math.max(own ?? 0, exact ?? 0);
    // Older rows, none provably its own: as far as they got up to the room's count. Never from the start: the room drops
    // only what it counted, so entries without an id of their own (messages, grants, maps) would show twice.
    const legacy = (this.#db.prepare("select max(local) as local from outgoing where canvas = ? and host = '' and out <= ?").get(canvas, out) as { local: number | null }).local;
    if (legacy !== null) return legacy;
    const base = Number(this.meta(`out-base:${canvas}`) ?? 0);
    if (!base && !(this.#db.prepare('select 1 from outgoing where canvas = ? limit 1').get(canvas))) this.setMeta(`out-base:${canvas}`, String(out));
    return Math.min(out, base || out);
  }

  /** Whether a person has written in this canvas's room, as far as what it sent here shows. */
  seenIn(canvas: string, personId: Id): boolean {
    const legacy = this.meta('canvasId') === canvas;
    const row = this.#db.prepare(`select 1 from log where room is not null and (canvas = ?${legacy ? ' or canvas is null' : ''}) and json_extract(actor, '$.id') = ? limit 1`).get(canvas, personId);
    return row !== undefined;
  }
  /** Told of each entry a room sent that was copied, with that room's canvas. */
  onCopied: ((entry: LogEntry, canvas: string) => void) | undefined;
  /** Whether a browser was offered on this canvas's room. */
  offeredOn(deviceId: Id, canvas: string): boolean {
    return this.#deviceCanvases.get(deviceId)?.has(canvas) ?? false;
  }

  /**
   * Appends an op and returns its entry. The only way anything gets into the log. Progress (`work.updated`,
   * `capture.updated`) is the exception: it is kept beside the log as live state (`progress`), and the entry
   * returned for it is not in the log.
   */
  append(actor: Actor, op: Op, at: number = Date.now()): LogEntry {
    if (isProgress(op)) {
      takeProgress(this.progress, op, at);
      overlayProgress(this.state, this.progress);
      this.#sayProgress();
      return { seq: this.state.seq, at, actor, op };
    }
    return this.#add({ seq: this.state.seq + 1, at, actor, op });
  }

  /** Where delivery and captures stand now. Not in the log; laid over the state so readers see it there too. */
  readonly progress: Progress = emptyProgress();
  #progressListeners = new Set<(progress: Progress) => void>();
  /**
   * Progress is told at most four times a second, always ending with the latest: a pass of 200 stills is a few
   * messages, not 200 that each wake the room and reach every viewer.
   */
  progressEveryMs = 250;
  #progressTold = 0;
  #progressTimer: NodeJS.Timeout | undefined;
  #sayProgress(): void {
    if (this.#progressTimer) return;
    const wait = Math.max(0, this.#progressTold + this.progressEveryMs - Date.now());
    const tell = () => {
      this.#progressTimer = undefined;
      this.#progressTold = Date.now();
      for (const listener of this.#progressListeners) listener(this.progress);
    };
    if (wait === 0) return tell();
    this.#progressTimer = setTimeout(tell, wait);
    this.#progressTimer.unref();
  }

  /** Calls `listener` whenever progress changes. Returns how to stop. */
  onProgress(listener: (progress: Progress) => void): () => void {
    this.#progressListeners.add(listener);
    return () => this.#progressListeners.delete(listener);
  }

  /**
   * Copies down an entry that was born in a shared room: someone else's comment, another Mac's lane.
   * It keeps its time and its author and gets this log's next number. One already copied is ignored.
   */
  copyDown(entry: LogEntry, canvasId = ''): LogEntry | undefined {
    if (entry.seq <= this.roomHeadOf(canvasId)) return undefined;
    this.#setRoomHead(entry.seq, canvasId);
    const kept = this.roomGate ? this.roomGate(entry, canvasId) : entry;
    if (typeof kept === 'string') {
      console.log(`${new Date().toISOString()} left out room entry ${entry.seq} (${entry.op.type}): ${kept}`);
      return undefined;
    }
    const canvas = canvasId || this.meta('canvasId');
    const added = this.#add({ seq: this.state.seq + 1, at: kept.at, actor: kept.actor, op: kept.op, room: entry.seq }, canvasId || undefined);
    if (canvas) this.#cameFrom(kept.op, canvas);
    if (canvas) this.onCopied?.(added, canvas);
    return added;
  }

  /** The browsers this Mac's owner trusts. */
  trustedDevices(): TrustedDevice[] {
    const rows = this.#db.prepare('select id, person, name, key, trusted_at from devices order by trusted_at').all() as { id: string; person: string; name: string; key: string; trusted_at: number }[];
    return rows.map((r) => ({ id: r.id, personId: r.person, name: r.name, publicKey: JSON.parse(r.key) as DeviceKey, trustedAt: r.trusted_at }));
  }

  trustedDevice(id: string): TrustedDevice | undefined {
    return this.trustedDevices().find((d) => d.id === id);
  }

  trustDevice(device: Omit<TrustedDevice, 'trustedAt'>, at = Date.now()): void {
    this.#db.prepare('insert into devices (id, person, name, key, trusted_at) values (?, ?, ?, ?, ?) on conflict (id) do update set person = excluded.person, name = excluded.name, key = excluded.key').run(device.id, device.personId, device.name, JSON.stringify(device.publicKey), at);
  }

  /** Returns whether there was one. */
  forgetDevice(id: string): boolean {
    return Number(this.#db.prepare('delete from devices where id = ?').run(id).changes) > 0;
  }

  /** A small thing remembered beside the log, such as which Mac the room takes this one for. */
  /** Every metadata record whose key starts with `prefix`. */
  metaPrefixed(prefix: string): [string, string][] {
    const rows = this.#db.prepare("select key, value from meta where key >= ? and key < ?").all(prefix, `${prefix}\uffff`) as { key: string; value: string }[];
    return rows.map((row) => [row.key, row.value]);
  }

  meta(key: string): string | undefined {
    return (this.#db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined)?.value;
  }

  deleteMeta(key: string): void {
    this.#db.prepare('delete from meta where key = ?').run(key);
  }

  setMeta(key: string, value: string): void {
    this.#db.prepare('insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value').run(key, value);
  }

  #setRoomHead(seq: number, canvasId = ''): void {
    this.#roomHeads.set(canvasId, seq);
    this.setMeta(canvasId ? `roomHead:${canvasId}` : 'roomHead', String(seq));
  }

  /**
   * Says which room this log is now shared with, by the room's own name for its log. A different room than
   * last time starts from nothing: what was copied down from the other one stays here, and is not counted.
   * Returns true when the room is a different one.
   */
  enterRoom(logId: string, canvasId = ''): boolean {
    const head = this.roomHeadOf(canvasId); // Takes over what was kept before counting by canvas, first.
    const key = canvasId ? `roomLogId:${canvasId}` : 'roomLogId';
    const known = this.meta(key);
    if (known === logId) return false;
    this.setMeta(key, logId);
    const moved = known !== undefined || head > 0;
    if (moved) this.#setRoomHead(0, canvasId);
    return moved;
  }

  #add(entry: LogEntry, canvasId?: string): LogEntry {
    const { at, actor, op } = entry;
    this.#db.prepare('insert into log (seq, at, actor, op, room, canvas) values (?, ?, ?, ?, ?, ?)').run(entry.seq, at, JSON.stringify(actor), JSON.stringify(op), entry.room ?? null, canvasId ?? null);
    const refs = recordsOf(op, this.state);
    // The state keeps and later edits objects from the op, so it gets its own copy.
    apply(this.state, structuredClone(entry));
    this.#fill(op);
    this.#keepOrigins(refs, entry.room === undefined ? LOCAL : this.roomCanvas(canvasId ?? ''));
    // A listener may append in response (a comment arrives, so it is handed to the agent). Listeners must still
    // see entries in order, so anything appended meanwhile waits its turn here.
    this.#outbox.push(entry);
    if (!this.#notifying) {
      this.#notifying = true;
      try {
        for (let next = this.#outbox.shift(); next; next = this.#outbox.shift()) {
          for (const listener of this.#listeners) listener(next);
        }
      } finally {
        this.#notifying = false;
      }
    }
    return entry;
  }

  /**
   * What a lane is now, as entries of this log up to `upTo`: its latest record, and unless `recordOnly` its latest map,
   * its current version and the stills of that version, in order. Looked up by SQLite, not read whole into memory: a
   * worktree joining a shared canvas costs the same on a log of years as on a new one.
   */
  currentOf(laneId: string, upTo: number, recordOnly = false): LogEntry[] {
    type Row = { seq: number; at: number; actor: string; op: string; room: number | null };
    const one = (type: string, path: string) => this.#db.prepare(`select seq, at, actor, op, room from log where seq <= ? and room is null and instr(op, ?) > 0 and json_extract(op, '$.type') = ? and json_extract(op, ?) = ? order by seq desc limit 1`).get(upTo, laneId, type, path, laneId) as Row | undefined;
    const rows: Row[] = [];
    const record = one('lane.registered', '$.lane.id');
    if (record) rows.push(record);
    if (!recordOnly) {
      const map = one('map.updated', '$.laneId');
      if (map) rows.push(map);
      const version = one('version.created', '$.version.laneId');
      if (version) {
        rows.push(version);
        const versionId = (JSON.parse(version.op) as { version: { id: string } }).version.id;
        rows.push(...this.#db.prepare(`select seq, at, actor, op, room from log where seq <= ? and seq > ? and room is null and instr(op, ?) > 0 and json_extract(op, '$.type') = 'frames.captured' order by seq`).all(upTo, version.seq, JSON.stringify(versionId)) as Row[]);
      }
    }
    return rows.sort((a, b) => a.seq - b.seq).map((r) => ({ seq: r.seq, at: r.at, actor: JSON.parse(r.actor) as Actor, op: JSON.parse(r.op) as Op }));
  }

  /** Entries after `seq`, in order. */
  since(seq: number, limit = -1): LogEntry[] {
    const rows = this.#db.prepare('select seq, at, actor, op, room from log where seq > ? order by seq limit ?').all(seq, limit) as { seq: number; at: number; actor: string; op: string; room: number | null }[];
    return rows.map((r) => ({ seq: r.seq, at: r.at, actor: JSON.parse(r.actor) as Actor, op: JSON.parse(r.op) as Op, ...(r.room !== null ? { room: r.room } : {}) }));
  }

  subscribe(listener: (entry: LogEntry) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Keeps a frame's details beside the log (`Frame.details`): its regions and change boxes as JSON, named by the
   * sha256 of those bytes, as the room checks them. Returns the name.
   */
  putDetails(details: FrameDetails): string {
    // Cut to what every reader takes: the room refuses details it would have to cut (protocol `fitDetails`).
    const bytes = Buffer.from(JSON.stringify(fitDetails(details)));
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const path = join(this.dir, 'images', `${hash}.json`);
    if (!existsSync(path)) writeFileSync(path, bytes);
    return hash;
  }

  /** A frame's details as kept here, or undefined when this Mac does not have them. */
  details(hash: string): FrameDetails | undefined {
    const bytes = this.detailsBytes(hash);
    if (!bytes) return undefined;
    try { return JSON.parse(bytes.toString('utf8')) as FrameDetails; } catch { return undefined; }
  }

  detailsBytes(hash: string): Buffer | undefined {
    if (!/^[0-9a-f]{32}$/.test(hash)) return undefined;
    const path = join(this.dir, 'images', `${hash}.json`);
    return existsSync(path) ? readFileSync(path) : undefined;
  }

  /** The frames an entry logged, filled with the details kept beside the log, so everything here reads them as before. */
  #fill(op: Op): void {
    for (const logged of framesOf(op)) {
      const frame = own(this.state.frames, logged.id);
      if (!frame?.details || frame.regions.length || frame.change?.boxes.length) continue;
      const details = this.details(frame.details);
      if (!details) continue;
      frame.regions = details.regions;
      if (frame.change) frame.change.boxes = details.boxes;
    }
  }

  /** Stores image bytes under the hash of their content and returns the hash. The same still is stored once. */
  putImage(bytes: Uint8Array, extension: 'png' | 'jpg' | 'webp' = 'png'): string {
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const path = join(this.dir, 'images', `${hash}.${extension}`);
    if (!existsSync(path)) writeFileSync(path, bytes);
    return hash;
  }

  /**
   * Stores a screenshot with every pixel as the simulator gave it, as tiles shared with every other still
   * (tiles.ts): about a fifth of the PNG. Named by the hash of its pixels, so the same picture is stored once.
   * A picture that cannot be kept that way exactly (a colour profile, more than 8 bits) is kept as lossless WebP.
   */
  async putStill(png: Uint8Array): Promise<{ hash: string; width: number; height: number }> {
    if (await Tiles.fits(png)) {
      const { hash, width, height } = await this.tiles.put(png);
      return { hash, width, height };
    }
    const { data, info } = await sharp(png).keepIccProfile().webp({ lossless: true, effort: 4 }).toBuffer({ resolveWithObject: true });
    return { hash: this.putImage(data, 'webp'), width: info.width, height: info.height };
  }

  /** Path of an image stored as a file of its own, or undefined when there is none (it may be stored as tiles). */
  filePath(hash: string): string | undefined {
    if (!/^[0-9a-f]{32}$/.test(hash)) return undefined;
    for (const extension of ['webp', 'png', 'jpg']) {
      const path = join(this.dir, 'images', `${hash}.${extension}`);
      if (existsSync(path)) return path;
    }
    return undefined;
  }

  hasImage(hash: string): boolean {
    return /^[0-9a-f]{32}$/.test(hash) && (this.tiles.has(hash) || this.filePath(hash) !== undefined);
  }

  /** A stored image for sharp to read (a thumbnail, a crop, a comparison). A new one each call. */
  image(hash: string): Sharp | undefined {
    if (!/^[0-9a-f]{32}$/.test(hash)) return undefined;
    const tiled = this.tiles.image(hash);
    if (tiled) return tiled;
    const path = this.filePath(hash);
    return path ? sharp(path) : undefined;
  }

  async imageMetadata(hash: string): Promise<{ width: number; height: number } | undefined> {
    if (!/^[0-9a-f]{32}$/.test(hash)) return undefined;
    const tiled = this.tiles.metadata(hash);
    if (tiled) return tiled;
    const file = this.filePath(hash);
    if (!file) return undefined;
    const m = await sharp(file).metadata();
    return m.width && m.height ? { width: m.width, height: m.height } : undefined;
  }

  imageRegion(hash: string, rect: { left: number; top: number; width: number; height: number }): Sharp | undefined {
    if (!/^[0-9a-f]{32}$/.test(hash)) return undefined;
    const p = this.tiles.region(hash, rect);
    if (p) return sharp(p.data, { raw: { width: p.width, height: p.height, channels: p.channels } });
    const file = this.filePath(hash);
    return file ? sharp(file).extract(rect) : undefined;
  }

  /** The exact image as a file, to send as it is. */
  async exactFile(hash: string): Promise<string | undefined> {
    return this.filePath(hash) ?? (await this.tiles.file(hash));
  }

  close(): void {
    this.tiles.close();
    this.#db.close();
  }
}
