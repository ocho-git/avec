// The canvas's room (worker/room.ts) run in Node: its SQLite in node:sqlite, its sockets as plain objects that
// record what they are sent. Enough to test the room's own ordering and checks without Cloudflare.
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

// `cloudflare:workers` resolves to the stand-in beside this file.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: new URL('./cloudflare-workers.mjs', import.meta.url).href, shortCircuit: true };
    return next(specifier, context);
  },
});

/** A socket the room holds: what it was sent, its attachment, whether it was closed. */
export class FakeSocket {
  sent: string[] = [];
  closed?: { code: number; reason: string };
  tags: string[] = [];
  #attachment: unknown = null;
  send(data: string | ArrayBuffer): void {
    if (this.closed) throw new Error('closed');
    this.sent.push(typeof data === 'string' ? data : '<binary>');
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
  serializeAttachment(value: unknown): void {
    this.#attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.#attachment);
  }
  /** What it was sent, read as JSON. */
  messages(): { t: string; [key: string]: unknown }[] {
    return this.sent.filter((s) => s.startsWith('{')).map((s) => JSON.parse(s));
  }
}

const g = globalThis as Record<string, unknown>;
g.WebSocketRequestResponsePair ??= class { constructor(_request: string, _response: string) {} };
g.WebSocketPair ??= class { 0 = new FakeSocket(); 1 = new FakeSocket(); };
// The runtime answers an upgrade with 101, which Node's Response does not allow.
const NodeResponse = Response;
g.Response = class extends NodeResponse {
  webSocket?: unknown;
  constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
    if (init?.status === 101) {
      super(null, { status: 200 });
      Object.defineProperty(this, 'status', { value: 101 });
      this.webSocket = init.webSocket;
    } else super(body, init);
  }
};

function sqlOf(db: DatabaseSync) {
  return {
    exec(query: string, ...binds: unknown[]) {
      const statement = db.prepare(query);
      const reads = /^\s*select/i.test(query);
      const rows = reads ? (statement.all(...(binds as never[])) as unknown[]) : (statement.run(...(binds as never[])), []);
      return { toArray: () => rows };
    },
  };
}

/** A Durable Object's context, in memory. */
export class FakeContext {
  db = new DatabaseSync(':memory:');
  sockets: FakeSocket[] = [];
  alarm: number | null = null;
  storage = {
    sql: sqlOf(this.db),
    transactionSync: <T>(fn: () => T): T => {
      this.db.exec('begin');
      try {
        const result = fn();
        this.db.exec('commit');
        return result;
      } catch (error) {
        this.db.exec('rollback');
        throw error;
      }
    },
    getAlarm: async () => this.alarm,
    setAlarm: async (at: number) => void (this.alarm = at),
  };
  acceptWebSocket(ws: FakeSocket, tags: string[] = []): void {
    ws.tags = tags;
    this.sockets.push(ws);
  }
  getWebSockets(tag?: string): FakeSocket[] {
    return this.sockets.filter((ws) => !ws.closed && (tag === undefined || ws.tags.includes(tag)));
  }
  setWebSocketAutoResponse(): void {}
  waitUntil(promise: Promise<unknown>): void {
    void promise.catch(() => undefined);
  }
}

/**
 * D1, answering every query with nothing. `hold()` makes the next queries wait until the returned function is
 * called, to put the room's awaits where a test wants them.
 */
export class FakeD1 {
  #gate: Promise<void> | undefined;
  hold(): () => void {
    let open!: () => void;
    this.#gate = new Promise<void>((resolve) => (open = resolve));
    return () => { this.#gate = undefined; open(); };
  }
  prepare() {
    const wait = () => this.#gate ?? Promise.resolve();
    const statement = {
      bind: () => statement,
      all: async () => (await wait(), { results: [] }),
      first: async () => (await wait(), null),
      run: async () => (await wait(), {}),
    };
    return statement;
  }
}

export async function makeRoom() {
  // Named through a variable: the room is checked by the Worker's own tsconfig, not the Node one.
  const path = '../../src/worker/room.ts';
  const { CanvasRoom } = (await import(path)) as { CanvasRoom: new (ctx: never, env: never) => { fetch(r: Request): Promise<Response>; webSocketMessage(ws: never, raw: string): Promise<void>; kick(id: string, removal?: number): Promise<number>; disconnect(t: object): Promise<number> } };
  const ctx = new FakeContext();
  const env = { DB: new FakeD1() };
  const room = new CanvasRoom(ctx as never, env as never);
  /** Connects like the Worker does, with headers it built. Returns the room's end of the socket, or the refusal. */
  const connect = async (headers: Headers): Promise<FakeSocket | Response> => {
    headers.set('upgrade', 'websocket');
    const answer = (await room.fetch(new Request('https://avec.dev/c/c1/host', { headers }))) as Response & { webSocket?: FakeSocket };
    if (answer.status !== 101) return answer;
    return ctx.sockets.at(-1)!;
  };
  const say = (ws: FakeSocket, message: object) => room.webSocketMessage(ws as never, JSON.stringify(message));
  /** The same Durable Object after a sleep: a new instance over the same storage and sockets. */
  const wake = () => new CanvasRoom(ctx as never, env as never);
  return { room, ctx, env, connect, say, wake };
}

/** R2, in memory: enough for the Worker's pictures. */
export class FakeR2 {
  objects = new Map<string, { bytes: Uint8Array; httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }>();
  async put(key: string, value: ArrayBuffer | Uint8Array, options: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> } = {}) {
    this.objects.set(key, { bytes: new Uint8Array(value instanceof Uint8Array ? value : new Uint8Array(value)), ...options });
  }
  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { customMetadata: o.customMetadata, httpMetadata: o.httpMetadata } : null;
  }
  async get(key: string) {
    const o = this.objects.get(key);
    return o ? { body: o.bytes, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata, httpEtag: '"e"' } : null;
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
}

/** The Worker, in development mode: a Mac is let in with the dev secret, a person with the dev cookie. */
export async function makeWorker() {
  const path = '../../src/worker/index.ts';
  const worker = ((await import(path)) as { default: { fetch(r: Request, env: unknown): Promise<Response> } }).default;
  const env = { DEV: '1', DEV_HOST_SECRET: 'dev-secret', DB: new FakeD1(), IMAGES: new FakeR2() };
  const asMac = (host: string) => ({ authorization: 'Bearer dev-secret', 'x-avec-host': host, 'x-avec-owner': encodeURIComponent(JSON.stringify({ id: `p_${host.slice(5)}`, name: host })) });
  const asPerson = { cookie: `avec_dev=${encodeURIComponent(JSON.stringify({ id: 'p_viewer', name: 'Viewer' }))}` };
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://avec.dev${path}`, init), env);
  return { env, call, asMac, asPerson };
}
