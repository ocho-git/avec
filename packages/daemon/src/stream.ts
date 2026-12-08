// This Mac's simulator, live on a shared canvas. The daemon dials out to the room and sends serve-sim's H.264
// stream there, but only while someone is watching. Touches and keys come back the same way.
//
// The stream goes out in sizes (`Rung`): the simulator's own, and smaller copies made by a helper on this Mac for
// people whose screen or connection has no use for the full one. A size is only made while someone watches it.
//
// What comes back is checked here, on the Mac, whatever the room says: it must be from someone this Mac's
// owner lets prompt its agents, and it must be one of the few things `parseInput` knows (a touch, a key from
// its table, the home button). Nothing that arrives this way can run a command on the Mac.
import type { ChildProcess } from 'node:child_process';
import { WebSocket } from 'ws';
import { own, RUNGS, isRung, levelOn, rungByte, rungSize, type Rung } from '@avec/protocol';
import type { Simulator } from './capture/simulator.ts';
import type { Lanes } from './lanes.ts';
import { parseInput } from './live.ts';
import { rescaleHelper, startRescale } from './rescale.ts';
import type { ShareConfig } from './share.ts';
import type { Store } from './store.ts';
import { guarded } from './guard.ts';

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
  #feeds = new Map<Rung, Feed>();
  /** The room knows about sizes. One that does not is sent the full stream as it always was. */
  #sized = false;
  #timers = new Set<NodeJS.Timeout>();
  /** For `avec status` and tests. */
  status = { connected: false, viewers: 0, sending: false, chunks: 0, rungs: [] as Rung[], driver: undefined as string | undefined };

  constructor(store: Store, lanes: Lanes, config: ShareConfig, simulator: () => { laneId: string; sim: Simulator } | undefined) {
    this.#store = store;
    this.#lanes = lanes;
    this.#config = config;
    this.#simulator = simulator;
  }

  /** Starts, or starts again after `stop`: the share runs it only while its room has welcomed it. */
  start(): void {
    if (!this.#stopped && this.#ws) return;
    this.#stopped = false;
    this.#retry = 1000;
    this.#connect();
  }

  stop(): void {
    this.#stopped = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    this.#halt();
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
    const beat = setInterval(guarded('the stream beat', () => {
      if (!alive) return void ws.terminate();
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }), 30_000);
    beat.unref();
    ws.on('open', () => {
      this.status.connected = true;
      this.#retry = 1000;
    });
    ws.on('message', guarded('a stream message', (raw, binary) => {
      alive = true;
      if (binary) return;
      const text = String(raw);
      if (text === 'pong') return;
      let m: { t?: string; count?: unknown; rungs?: unknown; rung?: unknown; fresh?: unknown; person?: unknown; input?: unknown; driver?: { person?: { name?: string } } | null };
      try {
        m = JSON.parse(text);
      } catch {
        return;
      }
      if (m.t === 'viewers' && typeof m.count === 'number') {
        const more = m.count > this.status.viewers;
        this.status.viewers = m.count;
        if (m.rungs && typeof m.rungs === 'object') {
          // How many are watching each size. Start the ones now wanted, stop the ones nobody watches.
          this.#sized = true;
          const counts = m.rungs as Record<string, unknown>;
          for (const rung of RUNGS) {
            const wanted = typeof counts[rung] === 'number' && counts[rung] > 0;
            if (wanted && !this.#feeds.has(rung)) this.#begin(ws, rung);
            else if (!wanted) this.#end(rung);
          }
        } else {
          // Nobody watching: stop. Someone new: start, or start again, so they get a whole picture at once.
          this.#sized = false;
          if (m.count === 0) this.#halt();
          else if (more || !this.#feeds.has('3x')) this.#begin(ws, '3x');
        }
      } else if (m.t === 'whole' && isRung(m.rung)) {
        // Someone joined or fell behind and needs a picture that stands on its own.
        const feed = this.#feeds.get(m.rung);
        if (!feed) return;
        // `fresh`: from the very start, description and all. A feed that has sent nothing yet is about to do that anyway.
        if (m.fresh === true ? feed.sent : !feed.whole()) this.#begin(ws, m.rung);
      } else if (m.t === 'driver') {
        this.status.driver = m.driver?.person?.name;
      } else if (m.t === 'input' && typeof m.person === 'string' && typeof m.input === 'string') {
        this.#input(m.person, m.input);
      }
    }));
    ws.on('error', () => undefined);
    ws.on('close', () => {
      clearInterval(beat);
      // A line stopped and replaced since: the one now running is not this one's to touch.
      if (this.#ws !== ws) return;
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
    for (const rung of [...this.#feeds.keys()]) this.#end(rung);
  }

  #end(rung: Rung): void {
    this.#feeds.get(rung)?.stop();
    this.#feeds.delete(rung);
    this.#told();
  }

  #told(): void {
    this.status.rungs = [...this.#feeds.keys()];
    this.status.sending = this.#feeds.size > 0;
  }

  /** Starts one size, or starts it again from a whole picture. */
  #begin(ws: WebSocket, rung: Rung): void {
    this.#feeds.get(rung)?.stop();
    const live = this.#simulator();
    if (!live) return void this.#end(rung);
    const feed = new Feed(rung, live.sim, this.#store.dir, {
      open: () => ws.readyState === WebSocket.OPEN,
      waiting: () => ws.bufferedAmount,
      screen: (screen) => ws.send(JSON.stringify({ t: 'screen', width: screen.width, height: screen.height })),
      chunk: (chunk) => {
        // To a room that knows about sizes, each piece says which size it is, in one byte in front.
        ws.send(this.#sized ? Buffer.concat([Buffer.from([rungByte(rung)]), chunk]) : chunk, { binary: true });
        this.status.chunks++;
      },
      ended: () => {
        if (this.#feeds.get(rung) !== feed) return;
        this.#feeds.delete(rung);
        this.#told();
      },
    });
    this.#feeds.set(rung, feed);
    this.#told();
    void feed.run();
  }

  /** A touch or a key from whoever is driving. This Mac decides whether they may, and what counts as input. */
  #input(person: string, raw: string): void {
    const live = this.#simulator();
    if (!live || live.sim.queue.busy) return;
    const lane = own(this.#store.state.lanes, live.laneId);
    if (levelOn(this.#store.state, lane, person, this.#lanes.here) < 2) return;
    const input = parseInput(raw);
    if (!input) return;
    const sent = input.type === 'key' ? live.sim.key(input.phase, input.usage) : input.type === 'button' ? live.sim.home() : live.sim.touch(input.type, input.x, input.y);
    sent.catch(() => undefined);
  }
}

interface Line {
  open(): boolean;
  /** Bytes handed to the socket that have not left this Mac yet. */
  waiting(): number;
  screen(screen: { width: number; height: number }): void;
  chunk(chunk: Buffer): void;
  ended(): void;
}

/** Behind by this much on the way out, pictures are skipped until the line has room again. */
const BACKED_UP = 2_000_000;

/** One size of the stream, from the simulator to the line, until stopped or the simulator goes away. */
export class Feed {
  #rung: Rung;
  #sim: Simulator;
  #dir: string;
  #line: Line;
  #abort = new AbortController();
  #helper: ChildProcess | undefined;
  /** The line was full and pictures were dropped: nothing more until a whole picture can go out. */
  #skipping = false;
  /** Something has gone out on this feed. */
  sent = false;

  constructor(rung: Rung, sim: Simulator, dir: string, line: Line) {
    this.#rung = rung;
    this.#sim = sim;
    this.#dir = dir;
    this.#line = line;
  }

  stop(): void {
    this.#abort.abort();
    this.#helper?.kill();
  }

  /** Asks for a whole picture next. False when this feed can only give one by starting again. */
  whole(): boolean {
    return this.#helper?.kill('SIGUSR1') ?? false;
  }

  async run(): Promise<void> {
    const signal = this.#abort.signal;
    try {
      await this.#sim.ready();
      const screen = this.#sim.screen ?? (await this.#sim.tree()).screen;
      if (signal.aborted || !this.#line.open()) return;
      this.#line.screen(screen);
      const response = await fetch(`http://127.0.0.1:${this.#sim.port}/helper/${this.#sim.udid}/stream.avcc`, { signal });
      if (!response.ok || !response.body) return;
      let source = response.body as unknown as AsyncIterable<Uint8Array>;
      // A smaller size: through the helper. If it cannot be built on this Mac, the full stream goes out instead.
      const helper = this.#rung === '3x' ? undefined : await rescaleHelper(this.#dir);
      if (signal.aborted) return;
      if (helper) {
        const child = startRescale(helper, rungSize(this.#rung, screen));
        this.#helper = child;
        child.on('error', () => this.#abort.abort());
        child.stdin!.on('error', () => undefined);
        const full = source;
        void (async () => {
          try {
            for await (const bytes of full) if (!child.stdin!.write(bytes)) await new Promise((resolve) => child.stdin!.once('drain', resolve));
          } catch {
            // Stopped.
          } finally {
            child.stdin!.end();
          }
        })();
        source = child.stdout as unknown as AsyncIterable<Uint8Array>;
      }
      const chunks = new Chunks();
      for await (const bytes of source) {
        if (signal.aborted || !this.#line.open()) break;
        for (const chunk of chunks.push(bytes)) this.#pass(chunk);
      }
    } catch {
      // Stopped, or the simulator went away. Someone watching starts it again.
    } finally {
      this.#helper?.kill();
      this.#line.ended();
    }
  }

  /**
   * A slow line must never build up a delay. When too much is waiting, pictures are dropped; a picture that
   * builds on a dropped one would only draw rubbish, so nothing goes out again until a whole one does.
   */
  #pass(chunk: Buffer): void {
    const tag = chunk[4];
    if (tag === 0x03) {
      if (!this.#skipping && this.#line.waiting() > BACKED_UP) this.#skipping = true;
      if (this.#skipping) {
        // Room again: ask for a whole picture. The full stream gives one every 5 s by itself.
        if (this.#line.waiting() < BACKED_UP / 4) this.whole();
        return;
      }
    } else if (tag === 0x02) {
      if (this.#skipping && this.#line.waiting() > BACKED_UP) return;
      this.#skipping = false;
    }
    this.sent = true;
    this.#line.chunk(chunk);
  }
}
