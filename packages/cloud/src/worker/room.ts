// One room per canvas: a Durable Object that keeps the canvas's log in its own SQLite and its people's and
// hosts' sockets open. The rules are in core.ts; this is only storage and sockets.
//
// The room sleeps whenever nobody is sending anything, sockets still open, and costs nothing while it does.
// So: no timers, nothing kept only in memory that matters, and pings answered without waking up.
import { DurableObject } from 'cloudflare:workers';
import { DEFAULT_RUNG, RUNGS, own, emptyProgress, isRung, laneClaims, levelOn, maySeeChat, parseClientMessage, progressOf, rungOfByte, type Progress, type LogEntry, type Rung, type ServerMessage } from '@avec/protocol';
import { Room, closes, mayHandOver, splitParts, type RoomStorage, type Who } from '../core.ts';
import { coverOf, sameGlance, type Glance } from '../glance.ts';
import { compose, due } from '../mail.ts';
import { directory, type Env } from './auth.ts';
import { streamOf } from '../room-headers.ts';
import { conversationKey, mayUseConversation, type ChatTarget, type ConversationWatcher } from '@avec/protocol';

/** Kept with each socket, and still there after the room has slept. */
interface Attached {
  who: Who;
  canvasId: string;
  /** True once it has said hello and is being sent entries. */
  ready?: boolean;
  /** On a host's socket: where its agents are listening. */
  listening?: string[];
  /** This connection's name among the others on the canvas. */
  conn: string;
  /** Set on a connection that carries a Mac's live simulator instead of the log: which Mac. */
  stream?: string;
  /** On a viewer of a stream: this one is driving. */
  driving?: boolean;
  /** On a viewer of a stream: the size it asked for. */
  rung?: Rung;
  /** On a Mac's stream connection: the simulator's screen size in points, for viewers who join later. */
  screen?: { width: number; height: number };
  /** On a person's connection: the lane whose conversation with its agent they have open. */
  chat?: string;
  conversations?: ChatTarget[];
  /** Only results of commands routed to this host are allowed back to this viewer. */
  conversationRequests?: Record<string, string>;
  /** On a person's connection: when it last passed on what it has in view, and for which lane (told when it goes). */
  inViewAt?: number;
  inViewLane?: string;
}

/** What someone has in view goes to the Mac at most this often per connection. */
export const IN_VIEW_EVERY_MS = 500;

interface Row extends Record<string, SqlStorageValue> {
  seq: number;
  at: number;
  actor: string;
  op: string;
  origin_host: string | null;
  origin_seq: number | null;
}

/** Characters per part of a saved state: at most 1.5 MB even when every character takes three bytes. */
const SNAPSHOT_PART = 500_000;

export class CanvasRoom extends DurableObject<Env> {
  /** Per Mac, the forward that waits on the directory for a lane handover: the next one from that Mac waits for it. */
  #forwarding = new Map<string, Promise<void>>();
  #room: Room | undefined;
  /** What the directory was last told about this canvas, and when (glance.ts). */
  #told: { glance: Glance; at: number } | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec('create table if not exists log (seq integer primary key, at integer not null, actor text not null, op text not null, origin_host text, origin_seq integer)');
    sql.exec('create table if not exists meta (key text primary key, value text not null)');
    // Which pings have gone out as email, so nobody is told the same thing twice.
    sql.exec('create table if not exists emailed (key text primary key, at integer not null)');
    // The state as of an entry, in parts, so the room wakes from it and the entries after it (core.ts).
    sql.exec('create table if not exists snapshot (part integer primary key, data text not null)');
    // A connection checks it is still alive with "ping". This answers without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /**
   * Someone was taken off this canvas: every connection of theirs closes now (pages, streams, and their Macs).
   * They cannot connect again, since the Worker checks the canvas's list on every connect. Returns how many closed.
   */
  async kick(personId: string, removal?: number): Promise<number> {
    // Said in the log first, so the Macs drop what they had asked of their agents, then their connections close.
    // Once per removal: `removal` names it (when it was decided), so asking again only closes connections.
    const sql = this.ctx.storage.sql;
    const canvasId = sql.exec<{ value: string }>("select value from meta where key = 'canvasId'").toArray()[0]?.value;
    const key = `removed:${personId}`;
    const said = removal !== undefined && sql.exec<{ value: string }>('select value from meta where key = ?', key).toArray()[0]?.value === String(removal);
    if (canvasId && !said) {
      const room = this.#get(canvasId);
      this.#broadcast(room, [room.removeMember(personId)]);
      if (removal !== undefined) sql.exec('insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value', key, String(removal));
    }
    return this.#close({ removed: personId }, 'Taken off this canvas.');
  }

  /**
   * A person signed out everywhere (their pages close) or a Mac was unlinked (its connections close). Nobody is
   * taken off: the Worker refuses them on connecting again, since their session or the Mac's link has ended.
   */
  async disconnect(target: { person: string } | { host: string }): Promise<number> {
    return this.#close(target, 'person' in target ? 'Signed out.' : 'This Mac was unlinked.');
  }

  #close(target: Parameters<typeof closes>[1], reason: string): number {
    let closed = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (!closes((ws.deserializeAttachment() as Attached | null)?.who, target)) continue;
      try {
        ws.close(4003, reason);
      } catch {
        // Already gone.
      }
      closed++;
    }
    return closed;
  }

  /** The room, read from storage when it has just woken. */
  #get(canvasId: string): Room {
    if (this.#room) return this.#room;
    const sql = this.ctx.storage.sql;
    const entriesAfter = (after: number): LogEntry[] =>
      sql.exec<Row>('select seq, at, actor, op, origin_host, origin_seq from log where seq > ? order by seq', after).toArray().map((row): LogEntry => ({
        seq: row.seq, at: row.at, actor: JSON.parse(row.actor), op: JSON.parse(row.op),
        ...(row.origin_host !== null && row.origin_seq !== null ? { origin: { host: row.origin_host, seq: row.origin_seq } } : {}),
      }));
    const storage: RoomStorage = {
      load: (after = 0) => entriesAfter(after),
      since: (seq) => entriesAfter(seq),
      replace: (entry) => void sql.exec('update log set actor = ?, op = ? where seq = ?', JSON.stringify(entry.actor), JSON.stringify(entry.op), entry.seq),
      // The state as of an entry, in parts: a row holds at most 2 MB, and a state can be larger.
      snapshot: () => {
        const head = sql.exec<{ value: string }>("select value from meta where key = 'snapshot'").toArray()[0];
        if (!head) return undefined;
        const { version, seq, marks, lastAt, parts } = JSON.parse(head.value) as { version?: string; seq: number; marks: [string, number][]; lastAt?: number; parts: number };
        const rows = sql.exec<{ data: string }>('select data from snapshot where part < ? order by part', parts).toArray();
        if (rows.length !== parts) return undefined;
        return { ...(version ? { version } : {}), seq, marks, ...(lastAt !== undefined ? { lastAt } : {}), state: rows.map((row) => row.data).join('') };
      },
      saveSnapshot: (snapshot) => {
        const parts = splitParts(snapshot.state, SNAPSHOT_PART);
        this.ctx.storage.transactionSync(() => {
          sql.exec('delete from snapshot');
          parts.forEach((data, part) => sql.exec('insert into snapshot (part, data) values (?, ?)', part, data));
          sql.exec("insert into meta (key, value) values ('snapshot', ?) on conflict (key) do update set value = excluded.value", JSON.stringify({ version: snapshot.version, seq: snapshot.seq, marks: snapshot.marks, lastAt: snapshot.lastAt, parts: parts.length }));
        });
      },
      append: (entry) => {
        sql.exec('insert into log (seq, at, actor, op, origin_host, origin_seq) values (?, ?, ?, ?, ?, ?)', entry.seq, entry.at, JSON.stringify(entry.actor), JSON.stringify(entry.op), entry.origin?.host ?? null, entry.origin?.seq ?? null);
      },
      marks: () => sql.exec<{ key: string; value: string }>("select key, value from meta where key like 'mark:%'").toArray().map((row): [string, number] => [row.key.slice(5), Number(row.value)]),
      setMark: (host, seq) => void sql.exec("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value", `mark:${host}`, String(seq)),
      logId: () => {
        const known = sql.exec<{ value: string }>("select value from meta where key = 'logId'").toArray()[0];
        if (known) return known.value;
        const made = crypto.randomUUID();
        sql.exec("insert into meta (key, value) values ('logId', ?)", made);
        return made;
      },
    };
    const started = Date.now();
    sql.exec("insert or ignore into meta (key, value) values ('canvasId', ?)", canvasId);
    const room = new Room(canvasId, storage);
    // Said once per wake, so sleeping can be seen and the cost of waking measured.
    console.log(`canvas ${canvasId}: woke with ${room.head} entries in ${Date.now() - started} ms, ${this.ctx.getWebSockets().length} connections open`);
    // What hosts said about listening is with their sockets, which outlive a sleep.
    for (const ws of this.ctx.getWebSockets()) {
      const attached = ws.deserializeAttachment() as Attached | null;
      if (attached?.who.kind === 'host' && attached.listening) room.setListening(attached.who.host, attached.listening);
    }
    this.#room = room;
    return room;
  }

  /** The Worker has checked who this is and says so in two headers. Nothing else reaches a room. */
  override async fetch(request: Request): Promise<Response> {
    const canvasId = request.headers.get('x-avec-canvas');
    let who: Who | undefined;
    try {
      who = JSON.parse(decodeURIComponent(request.headers.get('x-avec-who') ?? '')) as Who;
    } catch {
      // Falls through to the refusal.
    }
    if (!canvasId || !who || request.headers.get('upgrade') !== 'websocket') return new Response('Not a room connection.', { status: 400 });
    const pair = new WebSocketPair();
    const stream = streamOf(request.headers, who);
    if (stream === null) return new Response('A Mac sends only its own stream.', { status: 403 });
    const attached: Attached = { who, canvasId, conn: crypto.randomUUID().slice(0, 8), ...(stream ? { stream } : {}) };
    // A stream connection is kept apart from the log's connections: it is never sent entries, and video never reaches them.
    this.ctx.acceptWebSocket(pair[1], [stream ? `${who.kind === 'host' ? 'sh' : 'sv'}:${stream}` : who.kind === 'host' ? `host:${who.host}` : 'person']);
    pair[1].serializeAttachment(attached);
    if (stream) this.#streamJoined(pair[1], attached);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  // A Mac's simulator, live. The Mac sends its video here only while someone is watching; the room passes each
  // piece on as it comes and keeps none of it. One viewer at a time drives, and only someone the Mac's owner
  // lets prompt its agents. The Mac checks that again itself before a touch reaches the simulator.

  #viewers(host: string, except?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets(`sv:${host}`).filter((ws) => ws !== except);
  }

  // What the room remembers about a stream while it runs. None of it is video, and none of it needs to outlive
  // the room going to sleep: a room with a stream running does not sleep.
  /** Each viewer's size, and whether it is waiting for a picture that stands on its own. */
  #watching = new Map<WebSocket, { rung: Rung; waiting: boolean }>();
  /** The decoder's description for each Mac and size, for someone who joins or changes size. */
  #descriptions = new Map<string, Uint8Array>();
  /** When a whole picture was last asked of a Mac for a size, so one viewer cannot make it send nothing else. */
  #asked = new Map<string, number>();
  /** The newest in-view hint a connection sent inside its half second, sent when the half second ends. */
  #inViewLater = new Map<WebSocket, { laneId: string; keys: string[]; timer: ReturnType<typeof setTimeout> }>();

  #watch(ws: WebSocket): { rung: Rung; waiting: boolean } {
    let watch = this.#watching.get(ws);
    if (!watch) {
      watch = { rung: (ws.deserializeAttachment() as Attached | null)?.rung ?? DEFAULT_RUNG, waiting: false };
      this.#watching.set(ws, watch);
    }
    return watch;
  }

  /** Tells a Mac how many are watching, and how many at each size, so it makes only the sizes in use. */
  #count(host: string, except?: WebSocket): void {
    const viewers = this.#viewers(host, except);
    const rungs: Record<Rung, number> = { '1x': 0, '2x': 0, '3x': 0 };
    for (const ws of viewers) rungs[this.#watch(ws).rung]++;
    this.#text(this.ctx.getWebSockets(`sh:${host}`), { t: 'viewers', count: viewers.length, rungs });
  }

  /** Starts a viewer on a size: the description if we have it, then nothing until a whole picture, which is asked for. */
  #startOn(ws: WebSocket, host: string, rung: Rung): void {
    const watch = this.#watch(ws);
    watch.rung = rung;
    watch.waiting = true;
    const description = this.#descriptions.get(`${host}:${rung}`);
    if (description) {
      try {
        ws.send(description);
      } catch {
        // Gone.
      }
    }
    this.#whole(host, rung, !description);
  }

  /** Asks a Mac for a whole picture at a size. `fresh`: from the very start, description included. */
  #whole(host: string, rung: Rung, fresh: boolean): void {
    const key = `${host}:${rung}`;
    const now = Date.now();
    if (!fresh && now - (this.#asked.get(key) ?? 0) < 500) return;
    this.#asked.set(key, now);
    this.#text(this.ctx.getWebSockets(`sh:${host}`), { t: 'whole', rung, ...(fresh ? { fresh: true } : {}) });
  }

  /**
   * Passes on what a person has in view to the lane's Mac, checked again as it goes (they may have been taken off
   * since). Tagged with who it is, so the Mac can bound each person's pages.
   */
  #passInView(ws: WebSocket, laneId: string, keys: string[]): void {
    const attached = ws.deserializeAttachment() as Attached | null;
    if (!attached?.ready || attached.who.kind !== 'person') return;
    const room = this.#get(attached.canvasId);
    const lane = own(room.state.lanes, laneId);
    if (!lane?.host || levelOn(room.state, lane, attached.who.person.id) < 1) return;
    ws.serializeAttachment({ ...attached, inViewAt: Date.now(), inViewLane: lane.id } satisfies Attached);
    this.#text(this.ctx.getWebSockets(`host:${lane.host}`), { t: 'inViewHint', laneId: lane.id, keys, from: `${attached.who.person.id}/${attached.conn}` });
  }

  #text(sockets: WebSocket[], message: object): void {
    const text = JSON.stringify(message);
    for (const ws of sockets) {
      try {
        ws.send(text);
      } catch {
        // Gone.
      }
    }
  }

  #driverOf(host: string, except?: WebSocket): { conn: string; person: { id: string; name: string } } | null {
    for (const ws of this.#viewers(host, except)) {
      const a = ws.deserializeAttachment() as Attached | null;
      if (a?.driving && a.who.kind === 'person') return { conn: a.conn, person: { id: a.who.person.id, name: a.who.person.name } };
    }
    return null;
  }

  #streamJoined(ws: WebSocket, attached: Attached): void {
    const host = attached.stream!;
    const senders = this.ctx.getWebSockets(`sh:${host}`);
    if (attached.who.kind === 'host') {
      // A Mac's stream starts from nothing: what we kept of an earlier one no longer fits.
      for (const rung of RUNGS) this.#descriptions.delete(`${host}:${rung}`);
      for (const viewer of this.#viewers(host)) this.#watch(viewer).waiting = true;
      this.#count(host);
      this.#text(this.#viewers(host), { t: 'stream', live: true });
      return;
    }
    const screen = senders.map((s) => (s.deserializeAttachment() as Attached | null)?.screen).find(Boolean);
    this.#text([ws], { t: 'stream', live: senders.length > 0, you: attached.conn, ...(screen ? { screen } : {}) });
    this.#text([ws], { t: 'driver', driver: this.#driverOf(host) });
    // Someone new is watching: the Mac starts sending their size if it was not, and gives a whole picture.
    this.#count(host);
    this.#startOn(ws, host, this.#watch(ws).rung);
  }

  #streamLeft(ws: WebSocket, attached: Attached): void {
    const host = attached.stream!;
    if (attached.who.kind === 'host') {
      if (this.ctx.getWebSockets(`sh:${host}`).filter((s) => s !== ws).length === 0) this.#text(this.#viewers(host), { t: 'stream', live: false });
      return;
    }
    const left = this.#viewers(host, ws);
    this.#watching.delete(ws);
    this.#count(host, ws);
    if (attached.driving) this.#text([...left, ...this.ctx.getWebSockets(`sh:${host}`)], { t: 'driver', driver: null });
  }

  #streamMessage(ws: WebSocket, attached: Attached, raw: string | ArrayBuffer): void {
    const host = attached.stream!;
    if (attached.who.kind === 'host') {
      // Video: straight on to whoever is watching.
      if (typeof raw !== 'string') {
        // One byte in front says which size this piece is. A Mac that does not know about sizes sends none
        // (its pieces start with a 0), and then everyone gets its one stream.
        const all = new Uint8Array(raw);
        const rung = rungOfByte(all[0]);
        const chunk = rung ? all.subarray(1) : all;
        const tag = chunk[4];
        if (rung && tag === 1) this.#descriptions.set(`${host}:${rung}`, chunk.slice());
        for (const viewer of this.#viewers(host)) {
          const watch = this.#watch(viewer);
          if (rung && watch.rung !== rung) continue;
          // Waiting for a picture that stands on its own: ones that build on earlier pictures are no use yet.
          if (rung && watch.waiting && tag === 3) continue;
          if (tag === 2) watch.waiting = false;
          try {
            viewer.send(chunk);
          } catch {
            // Gone.
          }
        }
        return;
      }
      try {
        const m = JSON.parse(raw) as { t?: string; width?: unknown; height?: unknown };
        if (m.t === 'screen' && typeof m.width === 'number' && typeof m.height === 'number') {
          const screen = { width: m.width, height: m.height };
          ws.serializeAttachment({ ...attached, screen } satisfies Attached);
          this.#text(this.#viewers(host), { t: 'stream', live: true, screen });
        }
      } catch {
        // Not for us.
      }
      return;
    }
    if (typeof raw !== 'string' || raw.length > 300 || attached.who.kind !== 'person') return;
    let m: { t?: string };
    try {
      m = JSON.parse(raw) as { t?: string };
    } catch {
      return;
    }
    const person = attached.who.person;
    if (m.t === 'rung') {
      // Another size, because the panel changed or the connection could not keep up (or can do better again).
      const want = (m as { want?: unknown }).want;
      if (!isRung(want) || this.#watch(ws).rung === want) return;
      ws.serializeAttachment({ ...attached, rung: want } satisfies Attached);
      this.#watch(ws).rung = want;
      this.#count(host);
      this.#startOn(ws, host, want);
      this.#text([ws], { t: 'rung', rung: want });
    } else if (m.t === 'whole') {
      // It fell behind and dropped what it had: nothing more until a whole picture, which the Mac is asked for.
      const watch = this.#watch(ws);
      watch.waiting = true;
      this.#whole(host, watch.rung, false);
    } else if (m.t === 'ping') {
      // Answered down the same line as the video, so the time it takes says how much video is waiting on it.
      const n = (m as { n?: unknown }).n;
      this.#text([ws], { t: 'pong', ...(typeof n === 'number' ? { n } : {}) });
    } else if (m.t === 'drive') {
      // Only someone who may prompt that Mac's agents may drive its simulator. Its owner always may.
      const room = this.#get(attached.canvasId);
      const lane = Object.values(room.state.lanes).find((l) => l.host === host);
      if (levelOn(room.state, lane, person.id) < 2) return void this.#text([ws], { t: 'refused', reason: 'Ask the owner of this Mac to let you prompt its agents. That also lets you drive its simulator.' });
      for (const other of this.#viewers(host, ws)) {
        const a = other.deserializeAttachment() as Attached | null;
        if (a?.driving) other.serializeAttachment({ ...a, driving: false } satisfies Attached);
      }
      ws.serializeAttachment({ ...attached, driving: true } satisfies Attached);
      this.#text([...this.#viewers(host), ...this.ctx.getWebSockets(`sh:${host}`)], { t: 'driver', driver: { conn: attached.conn, person: { id: person.id, name: person.name } } });
    } else if (m.t === 'release') {
      if (!attached.driving) return;
      ws.serializeAttachment({ ...attached, driving: false } satisfies Attached);
      this.#text([...this.#viewers(host), ...this.ctx.getWebSockets(`sh:${host}`)], { t: 'driver', driver: null });
    } else if (attached.driving) {
      // A touch or a key from the driver. The Mac is told who it is from and decides for itself.
      this.#text(this.ctx.getWebSockets(`sh:${host}`), { t: 'input', person: person.id, input: raw });
    }
  }

  /**
   * Tells the directory what this canvas's card shows. Who is here and who is listening go at once; new entries
   * at most every 15 seconds, so a busy canvas is not a write per entry. `leaving` is a socket on its way out.
   */
  #glance(room: Room, leaving?: WebSocket, soon = false): void {
    const here = new Set<string>();
    for (const ws of this.ctx.getWebSockets('person')) {
      const a = ws === leaving ? null : (ws.deserializeAttachment() as Attached | null);
      if (a?.ready && a.who.kind === 'person') here.add(a.who.person.id);
    }
    const glance: Glance = {
      ...(room.lastAt ? { activeAt: room.lastAt } : {}),
      here: [...here].sort(), listening: room.listening().length,
    };
    const cover = coverOf(room.state);
    if (cover) glance.cover = cover;
    const told = this.#told;
    if (sameGlance(told?.glance, glance)) return;
    const onlyTime = !!told && JSON.stringify({ ...told.glance, activeAt: 0, cover: told.glance.cover?.hash }) === JSON.stringify({ ...glance, activeAt: 0, cover: glance.cover?.hash });
    if (soon && onlyTime && Date.now() - told.at < 15_000) return;
    this.#told = { glance, at: Date.now() };
    this.ctx.waitUntil(directory(this.env).setGlance(room.canvasId, glance).catch((error) => console.warn(`canvas ${room.canvasId}: could not keep its glance: ${error instanceof Error ? error.message : error}`)));
  }

  /** Tells each Mac which of its lanes someone who may see the conversation has open, so it follows only those. */
  #tellChatWatch(room: Room, leaving?: WebSocket): void {
    const conversations = new Map<string, ConversationWatcher[]>();
    const watched = new Map<string, Set<string>>();
    for (const ws of this.ctx.getWebSockets('person')) {
      const a = ws === leaving ? null : (ws.deserializeAttachment() as Attached | null);
      if (a?.ready && a.who.kind === 'person') for (const target of a.conversations ?? []) {
        const lane = room.state.lanes[target.laneId];
        if (!lane?.host || !maySeeChat(room.state, lane, a.who.person.id)) {
          this.#send(ws, { t: 'conversation', update: { target, items: [], reset: true, closed: 'This conversation is private.' } });
          continue;
        }
        const list = conversations.get(lane.host) ?? [];
        list.push({ target, person: { id: a.who.person.id, name: a.who.person.name }, to: a.conn });
        conversations.set(lane.host, list);
      }
      const lane = a?.chat ? room.state.lanes[a.chat] : undefined;
      if (!a?.ready || a.who.kind !== 'person' || !lane?.host || !maySeeChat(room.state, lane, a.who.person.id)) continue;
      (watched.get(lane.host) ?? watched.set(lane.host, new Set()).get(lane.host)!).add(lane.id);
    }
    for (const host of this.#online()) this.#text(this.ctx.getWebSockets(`host:${host}`), { t: 'chatWatch', lanes: [...(watched.get(host) ?? [])].sort() });
    for (const host of this.#online()) this.#text(this.ctx.getWebSockets(`host:${host}`), { t: 'conversationWatch', watchers: conversations.get(host) ?? [] });
  }

  #send(ws: WebSocket, message: ServerMessage | undefined): void {
    if (!message) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Gone. Its close handler tidies up.
    }
  }

  /**
   * Looks whether anything said on the canvas is still unseen by the person it was for, and emails them if so.
   * The only timer the room has: an alarm set when something that may need it is said, never a standing one.
   */
  override async alarm(): Promise<void> {
    const canvasId = this.ctx.storage.sql.exec<{ value: string }>("select value from meta where key = 'canvasId'").toArray()[0]?.value;
    if (!canvasId) return;
    const room = this.#get(canvasId);
    const sql = this.ctx.storage.sql;
    const dir = directory(this.env);
    const sent = (key: string) => sql.exec('select 1 from emailed where key = ?', key).toArray().length > 0;
    const { emails, next } = due(room.state, await dir.recipients(canvasId), sent, Date.now());
    const canvas = { id: canvasId, name: (await dir.canvasName(canvasId)) ?? 'your canvas' };
    for (const email of emails) {
      // Marked first: an email that fails is lost, which is better than one that is sent again and again.
      for (const key of email.keys) sql.exec('insert or ignore into emailed (key, at) values (?, ?)', key, Date.now());
      try {
        await this.env.EMAIL?.send({ to: email.to.email!, from: { email: 'notifications@avec.dev', name: 'Avec' }, ...compose(canvas, this.env.ORIGIN ?? 'https://avec.dev', email.pings, email.to.mode) });
      } catch (error) {
        console.warn(`canvas ${canvasId}: an email could not be sent: ${error instanceof Error ? error.message : error}`);
      }
    }
    if (next !== undefined) await this.ctx.storage.setAlarm(next + 1000);
  }

  /** Something was said that someone may need to hear about: look again once it has had time to be seen. */
  async #remind(entries: LogEntry[]): Promise<void> {
    if (!entries.some((entry) => entry.op.type === 'thread.opened' || entry.op.type === 'comment.added' || entry.op.type === 'approval.needed')) return;
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 5000);
  }

  /** Passes new entries on to everyone who has said hello. A host is not sent its own. */
  #broadcast(room: Room, entries: LogEntry[]): void {
    if (!entries.length) return;
    if (entries.some((e) => e.op.type === 'grant.changed' || e.op.type === 'lane.chatShared')) this.#tellChatWatch(room);
    void this.#remind(entries);
    this.#glance(room, undefined, true);
    for (const ws of this.ctx.getWebSockets()) {
      const attached = ws.deserializeAttachment() as Attached | null;
      if (attached?.ready) this.#send(ws, room.deliver(attached.who, entries));
    }
  }

  /** The Macs with a connection that has said hello. */
  #online(except?: WebSocket): string[] {
    const hosts = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const attached = ws === except ? null : (ws.deserializeAttachment() as Attached | null);
      if (attached?.ready && attached.who.kind === 'host') hosts.add(attached.who.host);
    }
    return [...hosts].sort();
  }

  /** Progress on every lane, from what each connected Mac last said. */
  #progress(): Progress {
    // Kept in the room's own table, not on a socket's attachment (about 16 KB): a Mac with many lanes would not fit.
    // Only Macs connected now count.
    const all = emptyProgress();
    const online = new Set(this.#online());
    for (const row of this.ctx.storage.sql.exec<{ key: string; value: string }>("select key, value from meta where key like 'progress:%'").toArray()) {
      if (!online.has(row.key.slice('progress:'.length))) continue;
      try {
        const p = JSON.parse(row.value) as Progress;
        Object.assign(all.work, p.work);
        Object.assign(all.captures, p.captures);
      } catch { /* Skipped. */ }
    }
    return all;
  }

  #tellProgress(): void {
    this.#text(this.ctx.getWebSockets('person').filter((p) => (p.deserializeAttachment() as Attached | null)?.ready), { t: 'progress', progress: this.#progress() });
  }

  #tellOnline(except?: WebSocket): void {
    const message: ServerMessage = { t: 'hosts', online: this.#online(except) };
    for (const ws of this.ctx.getWebSockets('person')) {
      if ((ws.deserializeAttachment() as Attached | null)?.ready) this.#send(ws, message);
    }
  }

  /** To every person who has said hello, except one. Presence is passed on like this and kept nowhere. */
  #toOthers(except: WebSocket, message: ServerMessage): void {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets('person')) {
      if (ws === except || !(ws.deserializeAttachment() as Attached | null)?.ready) continue;
      try {
        ws.send(text);
      } catch {
        // Gone. Its close handler tidies up.
      }
    }
  }

  #tellListening(room: Room): void {
    const message: ServerMessage = { t: 'listening', lanes: room.listening() };
    for (const ws of this.ctx.getWebSockets('person')) {
      if ((ws.deserializeAttachment() as Attached | null)?.ready) this.#send(ws, message);
    }
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const streaming = ws.deserializeAttachment() as Attached | null;
    if (streaming?.stream) return this.#streamMessage(ws, streaming, raw);
    if (typeof raw !== 'string' || raw.length > 4_000_000) return;
    const attached = ws.deserializeAttachment() as Attached | null;
    const message = parseClientMessage(raw);
    if (!attached || !message) return;
    const { who } = attached;
    // Where someone's cursor is: passed straight on. It never touches the log, so the room is not even read.
    if (message.t === 'presence') {
      if (who.kind === 'person' && attached.ready) this.#toOthers(ws, { t: 'presence', conn: attached.conn, person: { id: who.person.id, name: who.person.name }, presence: message.presence });
      return;
    }
    const room = this.#get(attached.canvasId);

    if (who.kind === 'person') {
      if (message.t === 'conversations' && attached.ready) {
        ws.serializeAttachment({ ...attached, conversations: message.targets } satisfies Attached);
        this.#tellChatWatch(room);
        return;
      }
      if (message.t === 'conversationCommand' && attached.ready) {
        const denied = mayUseConversation(room.state, message.command, who.person.id);
        const lane = room.state.lanes[message.command.target.laneId];
        if (denied || !lane?.host || !this.#online().includes(lane.host)) {
          this.#send(ws, { t: 'conversationResult', result: { id: message.command.id, ok: false, reason: denied ?? 'This Mac is offline.' } });
          return;
        }
        // Attachments have a 2 KB limit. Results older than this small window can time out and be retried by id.
        const pending = Object.entries(attached.conversationRequests ?? {}).slice(-3);
        ws.serializeAttachment({ ...attached, conversationRequests: Object.fromEntries([...pending, [message.command.id, lane.host]]) } satisfies Attached);
        this.#text(this.ctx.getWebSockets(`host:${lane.host}`), { t: 'conversationCommand', command: message.command, person: { id: who.person.id, name: who.person.name }, to: attached.conn });
        return;
      }
      if (message.t === 'inView' && attached.ready) {
        // Only a hint for what to draw first, from anyone who may comment (level 1), bounded by the parse, and at
        // most twice a second per connection.
        // Inside the half second, the newest one is kept and sent when it ends.
        const lane = own(room.state.lanes, message.laneId);
        const now = Date.now();
        if (!lane?.host || levelOn(room.state, lane, who.person.id) < 1) return;
        const wait = (attached.inViewAt ?? 0) + IN_VIEW_EVERY_MS - now;
        if (wait > 0) {
          const later = this.#inViewLater.get(ws);
          if (later) { later.laneId = lane.id; later.keys = message.keys; return; }
          this.#inViewLater.set(ws, { laneId: lane.id, keys: message.keys, timer: setTimeout(() => {
            const kept = this.#inViewLater.get(ws);
            this.#inViewLater.delete(ws);
            if (kept) this.#passInView(ws, kept.laneId, kept.keys);
          }, wait) });
          return;
        }
        this.#passInView(ws, lane.id, message.keys);
        return;
      }
      if (message.t === 'chat') {
        // A lane's conversation with its agent: only for its owner, or people it was shared with who may prompt it.
        const { chat: _was, ...rest } = attached;
        ws.serializeAttachment({ ...rest, ...(message.laneId ? { chat: message.laneId } : {}) } satisfies Attached);
        const lane = message.laneId ? room.state.lanes[message.laneId] : undefined;
        if (message.laneId && lane?.host) {
          if (!maySeeChat(room.state, lane, who.person.id)) {
            const reason = room.state.chatShared[lane.id] ? 'Ask the owner of this Mac to let you prompt its agent.' : 'Only its owner sees this conversation. They can share it from here.';
            this.#send(ws, { t: 'chat', laneId: lane.id, items: [], reset: true, closed: reason });
          } else {
            this.#text(this.ctx.getWebSockets(`host:${lane.host}`), { t: 'chatWant', laneId: lane.id, person: who.person.id, to: attached.conn });
          }
        }
        this.#tellChatWatch(room);
        return;
      }
      if (message.t === 'hello') {
        ws.serializeAttachment({ ...attached, ready: true } satisfies Attached);
        // The welcome names the person, so their browser keeps this canvas's log for them and nobody else.
        for (const answer of room.hello(message.since, who)) this.#send(ws, answer.t === 'welcome' ? { ...answer, person: who.person.id } : answer);
        this.#send(ws, { t: 'hosts', online: this.#online() });
        this.#send(ws, { t: 'progress', progress: this.#progress() });
        // Who is already here, and to them: someone arrived.
        const people = this.ctx.getWebSockets('person').filter((other) => other !== ws).map((other) => other.deserializeAttachment() as Attached | null)
          .filter((a): a is Attached & { who: { kind: 'person' } } => !!a?.ready && a.who.kind === 'person').map((a) => ({ conn: a.conn, person: { id: a.who.person.id, name: a.who.person.name } }));
        this.#send(ws, { t: 'here', you: attached.conn, people });
        if (!attached.ready) this.#toOthers(ws, { t: 'presence', conn: attached.conn, person: { id: who.person.id, name: who.person.name }, presence: {} });
        this.#glance(room);
      } else if (message.t === 'propose') {
        // A pasted picture is uploaded first; the op only names it. Look before admitting.
        const op = message.op as { type?: string; media?: { image?: { hash?: unknown } } };
        const hash = op.type === 'media.added' && typeof op.media?.image?.hash === 'string' ? op.media.image.hash : undefined;
        const stored = hash && /^[0-9a-f]{32}$/.test(hash) ? (await this.env.IMAGES.head(`${attached.canvasId}/${hash}`)) !== null : false;
        // Allowing what an agent does needs a real sign-in within the last day, checked in `propose`.
        const { reply, entry } = room.propose(who.person, message.id, message.op, () => stored, Date.now(), who.signedInAt, who.role === 'owner');
        this.#send(ws, reply);
        if (entry) this.#broadcast(room, [entry]);
      }
      return;
    }

    if (message.t === 'host') {
      // A hello again on a ready socket (the Mac found itself in a new room): not ready until its catch-up is sent.
      if (attached.ready) ws.serializeAttachment({ ...attached, ready: false } satisfies Attached);
      // Who owns the canvas, for the Mac's own check of changes to its threads. Looked up before the Mac counts as
      // ready: an entry broadcast while this waits would reach it ahead of its catch-up and move its place past it.
      const canvasOwner = (await directory(this.env).members(attached.canvasId).catch(() => [])).find((m) => m.role === 'owner')?.id;
      // From here to the last answer nothing waits, so no entry can come between the catch-up and being ready.
      ws.serializeAttachment({ ...(ws.deserializeAttachment() as Attached), ready: true } satisfies Attached);
      for (const answer of room.hostHello(who.host, message.have, who.owner, canvasOwner, who.ownerEmail)) this.#send(ws, answer);
      this.#tellOnline();
      // Which Avec it runs, kept on its own row for its person's page; after the catch-up, and never in its way.
      if (message.version) this.ctx.waitUntil(directory(this.env).setHostVersion(who.host, message.version).catch(() => undefined));
      // Back after a drop: what is being watched, and the history for each who is watching.
      this.#tellChatWatch(room);
      for (const other of this.ctx.getWebSockets('person')) {
        const a = other.deserializeAttachment() as Attached | null;
        const lane = a?.chat ? room.state.lanes[a.chat] : undefined;
        if (a?.ready && a.who.kind === 'person' && lane?.host === who.host && maySeeChat(room.state, lane, a.who.person.id)) this.#send(ws, { t: 'chatWant', laneId: lane.id, person: a.who.person.id, to: a.conn });
      }
    } else if (message.t === 'forward') {
      // A lane another Mac of this person registered here, whose link was revoked, moves to this one (core.ts
      // `mayHandOver`), as the directory has both links. Looked up only when a batch claims one: then this Mac's
      // forwards wait for each other, so a later batch never overtakes this one while it waits.
      const claims = laneClaims(message.entries, room.state, who.host, who.owner.id, room.markOf(who.host));
      let handOver: Map<string, string> | undefined, chain: Promise<void> | undefined;
      if (claims.length) {
        const before = this.#forwarding.get(who.host) ?? Promise.resolve();
        let done!: () => void;
        const mine = new Promise<void>((resolve) => { done = resolve; });
        this.#forwarding.set(who.host, chain = before.then(() => mine));
        await before;
        try {
          const dir = directory(this.env);
          handOver = new Map<string, string>();
          // One lookup per Mac moved from, however many lanes it held.
          const records = new Map<string, Awaited<ReturnType<typeof dir.hostRecord>>>();
          for (const claim of claims) {
            if (!records.has(claim.from)) records.set(claim.from, await dir.hostRecord(claim.from).catch(() => undefined));
            // Checked again as it applies (protocol `fromHost`): the lane must still be under that Mac then.
            if (mayHandOver(room.state.lanes[claim.laneId], records.get(claim.from), who.owner, attached.canvasId)) handOver.set(claim.laneId, claim.from);
          }
        } finally { done(); }
      } else {
        const pending = this.#forwarding.get(who.host);
        if (pending) await pending;
      }
      const { reply, appended, refused, retry } = room.forward(who.host, who.owner, message.entries, Date.now(), who.role === 'owner', handOver);
      if (chain && this.#forwarding.get(who.host) === chain) this.#forwarding.delete(who.host);
      for (const no of refused) console.warn(`canvas ${attached.canvasId}: refused entry ${no.seq} from ${who.host}: ${no.reason}`);
      this.#send(ws, reply);
      this.#broadcast(room, appended);
      // Storing failed: the Mac connects again and its welcome says where the room's copy ends, so it sends the rest again.
      if (retry) ws.close(1011, 'The room could not store that. Send it again.');
    } else if (message.t === 'conversationItems') {
      const lane = room.state.lanes[message.update.target.laneId];
      if (lane?.host !== who.host) return;
      for (const other of this.ctx.getWebSockets('person')) {
        const a = other.deserializeAttachment() as Attached | null;
        if (!a?.ready || a.who.kind !== 'person' || a.conn !== message.to || !a.conversations?.some((t) => conversationKey(t) === conversationKey(message.update.target))) continue;
        if (maySeeChat(room.state, lane, a.who.person.id)) this.#send(other, { t: 'conversation', update: message.update });
      }
    } else if (message.t === 'conversationResult') {
      for (const other of this.ctx.getWebSockets('person')) {
        const a = other.deserializeAttachment() as Attached | null;
        if (!a?.ready || a.conn !== message.to || a.conversationRequests?.[message.result.id] !== who.host) continue;
        delete a.conversationRequests[message.result.id]; other.serializeAttachment(a);
        this.#send(other, { t: 'conversationResult', result: message.result });
      }
    } else if (message.t === 'chatItems') {
      // Part of a lane's conversation, from its Mac: to whoever has it open and may see it, checked again here.
      const lane = room.state.lanes[message.laneId];
      if (lane?.host !== who.host) return;
      for (const other of this.ctx.getWebSockets('person')) {
        const a = other.deserializeAttachment() as Attached | null;
        if (!a?.ready || a.chat !== lane.id || a.who.kind !== 'person' || (message.to && a.conn !== message.to)) continue;
        if (!maySeeChat(room.state, lane, a.who.person.id)) continue;
        this.#send(other, { t: 'chat', laneId: lane.id, items: message.items, ...(message.reset ? { reset: true } : {}) });
      }
    } else if (message.t === 'progress') {
      // Only what is about this Mac's own lanes.
      const progress = progressOf(message.progress, (laneId) => room.state.lanes[laneId]?.host === who.host);
      this.ctx.storage.sql.exec("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value", `progress:${who.host}`, JSON.stringify(progress));
      this.#tellProgress();
    } else if (message.t === 'listening') {
      ws.serializeAttachment({ ...attached, listening: message.lanes } satisfies Attached);
      if (room.setListening(who.host, message.lanes)) {
        this.#tellListening(room);
        this.#glance(room);
      }
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.#gone(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.#gone(ws);
  }

  /** A person who has left takes their cursor with them. A host that has left is no longer listening, unless another of its connections is still here. */
  #gone(ws: WebSocket): void {
    const attached = ws.deserializeAttachment() as Attached | null;
    if (attached?.stream) return this.#streamLeft(ws, attached);
    const later = this.#inViewLater.get(ws);
    if (later) { clearTimeout(later.timer); this.#inViewLater.delete(ws); }
    if (attached?.who.kind === 'person' && attached.ready) {
      // What they had in view no longer counts on the Mac: an empty hint drops their page there.
      const room = this.#get(attached.canvasId);
      const lane = attached.inViewLane ? own(room.state.lanes, attached.inViewLane) : undefined;
      if (lane?.host) this.#text(this.ctx.getWebSockets(`host:${lane.host}`), { t: 'inViewHint', laneId: lane.id, keys: [], from: `${attached.who.person.id}/${attached.conn}` });
      this.#toOthers(ws, { t: 'left', conn: attached.conn });
      this.#glance(this.#get(attached.canvasId), ws);
      if (attached.chat || attached.conversations?.length) this.#tellChatWatch(this.#get(attached.canvasId), ws);
    }
    if (attached?.who.kind !== 'host') return;
    const host = attached.who.host;
    const others = this.ctx.getWebSockets(`host:${host}`).filter((other) => other !== ws);
    const room = this.#get(attached.canvasId);
    this.#tellOnline(ws);
    // A Mac that left says nothing about where its work stands any more: pages stop showing it.
    if (!others.length) {
      this.ctx.storage.sql.exec('delete from meta where key = ?', `progress:${host}`);
      this.#tellProgress();
    }
    const still = others.map((other) => (other.deserializeAttachment() as Attached | null)?.listening).find((lanes) => lanes);
    if (room.setListening(host, still)) {
      this.#tellListening(room);
      this.#glance(room);
    }
  }
}
