// This Mac's simulator, live on a shared canvas. The daemon dials out to the room and sends serve-sim's H.264
// stream there, but only while someone is watching. Touches and keys come back the same way.
//
// What comes back is checked here, on the Mac, whatever the room says: it must be from someone this Mac's
// owner lets prompt its agents, and it must be one of the few things `parseInput` knows (a touch, a key from
// its table, the home button). Nothing that arrives this way can run a command on the Mac.
import { WebSocket } from 'ws';
import { levelOn } from '@avec/protocol';
import type { Simulator } from './capture/simulator.ts';
import type { Lanes } from './lanes.ts';
import { parseInput } from './live.ts';
import type { ShareConfig } from './share.ts';
import type { Store } from './store.ts';

/** Cuts serve-sim's AVCC stream into its chunks: a 4-byte length, then that many bytes (a tag and its payload). */
export class Chunks {
  #held = Buffer.alloc(0);
  /** Takes more bytes and returns every chunk now complete, each with its 4-byte length still in front. */
  push(bytes: Uint8Array): Buffer[] {
    this.#held = this.#held.length ? Buffer.concat([this.#held, bytes]) : Buffer.from(bytes);
    const out: Buffer[] = [];
    while (this.#held.length >= 4) {
      const length = this.#held.readUInt32BE(0);
      if (length < 1 || length > 16_000_000) throw new Error('Not a stream we know.');
      if (this.#held.length < 4 + length) break;
      out.push(this.#held.subarray(0, 4 + length));
      this.#held = this.#held.subarray(4 + length);
    }
    return out;
  }
}

export class Broadcast {
  #store: Store;
  #lanes: Lanes;
  #config: ShareConfig;
  #simulator: () => { laneId: string; sim: Simulator } | undefined;
  #ws: WebSocket | undefined;
  #stopped = false;
  #retry = 1000;
  #upstream: AbortController | undefined;
  #timers = new Set<NodeJS.Timeout>();
  /** For `avec status` and tests. */
  status = { connected: false, viewers: 0, sending: false, chunks: 0, driver: undefined as string | undefined };

  constructor(store: Store, lanes: Lanes, config: ShareConfig, simulator: () => { laneId: string; sim: Simulator } | undefined) {
    this.#store = store;
    this.#lanes = lanes;
    this.#config = config;
    this.#simulator = simulator;
  }

  start(): void {
    this.#connect();
  }

  stop(): void {
    this.#stopped = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#upstream?.abort();
    this.#ws?.terminate();
  }

  #headers(): Record<string, string> {
    const { dev, host, token } = this.#config;
    if (token) return { authorization: `Bearer ${token}` };
    return dev ? { authorization: `Bearer ${dev.secret}`, 'x-avec-host': host, 'x-avec-owner': encodeURIComponent(JSON.stringify(dev.owner)) } : {};
  }

  #connect(): void {
    if (this.#stopped) return;
    const ws = new WebSocket(`${this.#config.url.replace(/^http/, 'ws')}/c/${this.#config.canvasId}/stream/host`, { headers: this.#headers() });
    this.#ws = ws;
    let alive = true;
    const beat = setInterval(() => {
      if (!alive) return void ws.terminate();
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, 30_000);
    beat.unref();
    ws.on('open', () => {
      this.status.connected = true;
      this.#retry = 1000;
    });
    ws.on('message', (raw, binary) => {
      alive = true;
      if (binary) return;
      const text = String(raw);
      if (text === 'pong') return;
      let m: { t?: string; count?: unknown; person?: unknown; input?: unknown; driver?: { person?: { name?: string } } | null };
      try {
        m = JSON.parse(text);
      } catch {
        return;
      }
      if (m.t === 'viewers' && typeof m.count === 'number') {
        const more = m.count > this.status.viewers;
        this.status.viewers = m.count;
        // Nobody watching: stop. Someone new: start, or start again, so they get a whole picture at once.
        if (m.count === 0) this.#halt();
        else if (more || !this.#upstream) void this.#send(ws);
      } else if (m.t === 'driver') {
        this.status.driver = m.driver?.person?.name;
      } else if (m.t === 'input' && typeof m.person === 'string' && typeof m.input === 'string') {
        this.#input(m.person, m.input);
      }
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      clearInterval(beat);
      this.status.connected = false;
      this.status.viewers = 0;
      this.#halt();
      if (this.#stopped) return;
      const timer = setTimeout(() => {
        this.#timers.delete(timer);
        this.#connect();
      }, this.#retry);
      timer.unref();
      this.#timers.add(timer);
      this.#retry = Math.min(this.#retry * 2, 30_000);
    });
  }

  #halt(): void {
    this.#upstream?.abort();
    this.#upstream = undefined;
    this.status.sending = false;
  }

  /** Reads the simulator's stream and passes each chunk on, until nobody is watching or the line drops. */
  async #send(ws: WebSocket): Promise<void> {
    this.#halt();
    const live = this.#simulator();
    if (!live) return;
    const abort = new AbortController();
    this.#upstream = abort;
    try {
      await live.sim.ready();
      const screen = live.sim.screen ?? (await live.sim.tree()).screen;
      if (abort.signal.aborted || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ t: 'screen', width: screen.width, height: screen.height }));
      const response = await fetch(`http://127.0.0.1:${live.sim.port}/helper/${live.sim.udid}/stream.avcc`, { signal: abort.signal });
      if (!response.ok || !response.body) return;
      this.status.sending = true;
      const chunks = new Chunks();
      for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
        if (ws.readyState !== WebSocket.OPEN) break;
        for (const chunk of chunks.push(bytes)) {
          // A slow line: skip pictures that only build on earlier ones until it has caught up. The next
          // whole picture (every 5 s, or sooner when someone joins) puts things right.
          if (ws.bufferedAmount > 4_000_000 && chunk[4] === 0x03) continue;
          ws.send(chunk, { binary: true });
          this.status.chunks++;
        }
      }
    } catch {
      // Stopped, or the simulator went away. A viewer joining starts it again.
    } finally {
      if (this.#upstream === abort) {
        this.#upstream = undefined;
        this.status.sending = false;
      }
    }
  }

  /** A touch or a key from whoever is driving. This Mac decides whether they may, and what counts as input. */
  #input(person: string, raw: string): void {
    const live = this.#simulator();
    if (!live || live.sim.queue.busy) return;
    const lane = this.#store.state.lanes[live.laneId];
    if (levelOn(this.#store.state, lane, person, this.#lanes.here) < 2) return;
    const input = parseInput(raw);
    if (!input) return;
    const sent = input.type === 'key' ? live.sim.key(input.phase, input.usage) : input.type === 'button' ? live.sim.home() : live.sim.touch(input.type, input.x, input.y);
    sent.catch(() => undefined);
  }
}
