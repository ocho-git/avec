// One room per canvas: a Durable Object that keeps the canvas's log in its own SQLite and its people's and
// hosts' sockets open. The rules are in core.ts; this is only storage and sockets.
//
// The room sleeps whenever nobody is sending anything, sockets still open, and costs nothing while it does.
// So: no timers, nothing kept only in memory that matters, and pings answered without waking up.
import { DurableObject } from 'cloudflare:workers';
import { levelOn, parseClientMessage, type LogEntry, type ServerMessage } from '@avec/protocol';
import { Room, type RoomStorage, type Who } from '../core.ts';
import { compose, due } from '../mail.ts';
import { directory, type Env } from './auth.ts';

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
  /** On a Mac's stream connection: the simulator's screen size in points, for viewers who join later. */
  screen?: { width: number; height: number };
}

interface Row extends Record<string, SqlStorageValue> {
  seq: number;
  at: number;
  actor: string;
  op: string;
  origin_host: string | null;
  origin_seq: number | null;
}

export class CanvasRoom extends DurableObject<Env> {
  #room: Room | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec('create table if not exists log (seq integer primary key, at integer not null, actor text not null, op text not null, origin_host text, origin_seq integer)');
    sql.exec('create table if not exists meta (key text primary key, value text not null)');
    // Which pings have gone out as email, so nobody is told the same thing twice.
    sql.exec('create table if not exists emailed (key text primary key, at integer not null)');
    // A connection checks it is still alive with "ping". This answers without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** The room, read from storage when it has just woken. */
  #get(canvasId: string): Room {
    if (this.#room) return this.#room;
    const sql = this.ctx.storage.sql;
    const storage: RoomStorage = {
      load: () =>
        sql.exec<Row>('select seq, at, actor, op, origin_host, origin_seq from log order by seq').toArray().map((row): LogEntry => ({
          seq: row.seq, at: row.at, actor: JSON.parse(row.actor), op: JSON.parse(row.op),
          ...(row.origin_host !== null && row.origin_seq !== null ? { origin: { host: row.origin_host, seq: row.origin_seq } } : {}),
        })),
      append: (entry) => {
        sql.exec('insert into log (seq, at, actor, op, origin_host, origin_seq) values (?, ?, ?, ?, ?, ?)', entry.seq, entry.at, JSON.stringify(entry.actor), JSON.stringify(entry.op), entry.origin?.host ?? null, entry.origin?.seq ?? null);
      },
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
    const stream = request.headers.get('x-avec-stream') ?? undefined;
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
      this.#text([ws], { t: 'viewers', count: this.#viewers(host).length });
      this.#text(this.#viewers(host), { t: 'stream', live: true });
      return;
    }
    const screen = senders.map((s) => (s.deserializeAttachment() as Attached | null)?.screen).find(Boolean);
    this.#text([ws], { t: 'stream', live: senders.length > 0, you: attached.conn, ...(screen ? { screen } : {}) });
    this.#text([ws], { t: 'driver', driver: this.#driverOf(host) });
    // Someone new is watching: the Mac starts sending, or starts again so the newcomer gets a whole picture.
    this.#text(senders, { t: 'viewers', count: this.#viewers(host).length });
  }

  #streamLeft(ws: WebSocket, attached: Attached): void {
    const host = attached.stream!;
    if (attached.who.kind === 'host') {
      if (this.ctx.getWebSockets(`sh:${host}`).filter((s) => s !== ws).length === 0) this.#text(this.#viewers(host), { t: 'stream', live: false });
      return;
    }
    const left = this.#viewers(host, ws);
    this.#text(this.ctx.getWebSockets(`sh:${host}`), { t: 'viewers', count: left.length });
    if (attached.driving) this.#text([...left, ...this.ctx.getWebSockets(`sh:${host}`)], { t: 'driver', driver: null });
  }

  #streamMessage(ws: WebSocket, attached: Attached, raw: string | ArrayBuffer): void {
    const host = attached.stream!;
    if (attached.who.kind === 'host') {
      // Video: straight on to whoever is watching.
      if (typeof raw !== 'string') {
        for (const viewer of this.#viewers(host)) {
          try {
            viewer.send(raw);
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
    if (m.t === 'drive') {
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
        await this.env.EMAIL?.send({ to: email.to.email!, from: { email: 'notifications@avec.dev', name: 'Avec' }, ...compose(canvas, this.env.ORIGIN ?? 'https://avec.dev', email.pings) });
      } catch (error) {
        console.warn(`canvas ${canvasId}: an email could not be sent: ${error instanceof Error ? error.message : error}`);
      }
    }
    if (next !== undefined) await this.ctx.storage.setAlarm(next + 1000);
  }

  /** Something was said that someone may need to hear about: look again once it has had time to be seen. */
  async #remind(entries: LogEntry[]): Promise<void> {
    if (!entries.some((entry) => entry.op.type === 'thread.opened' || entry.op.type === 'comment.added')) return;
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 5000);
  }

  /** Passes new entries on to everyone who has said hello. A host is not sent its own. */
  #broadcast(room: Room, entries: LogEntry[]): void {
    if (!entries.length) return;
    void this.#remind(entries);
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
      if (message.t === 'hello') {
        ws.serializeAttachment({ ...attached, ready: true } satisfies Attached);
        for (const answer of room.hello(message.since)) this.#send(ws, answer);
        this.#send(ws, { t: 'hosts', online: this.#online() });
        // Who is already here, and to them: someone arrived.
        const people = this.ctx.getWebSockets('person').filter((other) => other !== ws).map((other) => other.deserializeAttachment() as Attached | null)
          .filter((a): a is Attached & { who: { kind: 'person' } } => !!a?.ready && a.who.kind === 'person').map((a) => ({ conn: a.conn, person: { id: a.who.person.id, name: a.who.person.name } }));
        this.#send(ws, { t: 'here', you: attached.conn, people });
        if (!attached.ready) this.#toOthers(ws, { t: 'presence', conn: attached.conn, person: { id: who.person.id, name: who.person.name }, presence: {} });
      } else if (message.t === 'propose') {
        // A pasted picture is uploaded first; the op only names it. Look before admitting.
        const op = message.op as { type?: string; media?: { image?: { hash?: unknown } } };
        const hash = op.type === 'media.added' && typeof op.media?.image?.hash === 'string' ? op.media.image.hash : undefined;
        const stored = hash && /^[0-9a-f]{32}$/.test(hash) ? (await this.env.IMAGES.head(`${attached.canvasId}/${hash}`)) !== null : false;
        const { reply, entry } = room.propose(who.person, message.id, message.op, () => stored);
        this.#send(ws, reply);
        if (entry) this.#broadcast(room, [entry]);
      }
      return;
    }

    if (message.t === 'host') {
      ws.serializeAttachment({ ...attached, ready: true } satisfies Attached);
      for (const answer of room.hostHello(who.host, message.have, who.owner)) this.#send(ws, answer);
      this.#tellOnline();
    } else if (message.t === 'forward') {
      const { reply, appended, refused } = room.forward(who.host, who.owner, message.entries);
      for (const no of refused) console.warn(`canvas ${attached.canvasId}: refused entry ${no.seq} from ${who.host}: ${no.reason}`);
      this.#send(ws, reply);
      this.#broadcast(room, appended);
    } else if (message.t === 'listening') {
      ws.serializeAttachment({ ...attached, listening: message.lanes } satisfies Attached);
      if (room.setListening(who.host, message.lanes)) this.#tellListening(room);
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
    if (attached?.who.kind === 'person' && attached.ready) this.#toOthers(ws, { t: 'left', conn: attached.conn });
    if (attached?.who.kind !== 'host') return;
    const host = attached.who.host;
    const others = this.ctx.getWebSockets(`host:${host}`).filter((other) => other !== ws);
    const room = this.#get(attached.canvasId);
    this.#tellOnline(ws);
    const still = others.map((other) => (other.deserializeAttachment() as Attached | null)?.listening).find((lanes) => lanes);
    if (room.setListening(host, still)) this.#tellListening(room);
  }
}
