// A Mac's simulator, watched through the room: the socket, the decoder, and drawing. The Mac sends only while
// someone is connected, so the socket is opened when the panel is open and seen, and closed otherwise.
//
// The stream comes in sizes (1x, 2x, 3x; @avec/protocol). This viewer asks for the sharpest its panel can show and
// steps down and up by what it measures (model/ladder.ts): skipping ahead when decoding falls behind, and the round
// trip of a ping that travels back behind the video.
import { retry, watchLine, type Liveness, type Retry } from './connection.ts';
import { isRung, type Rung } from '@avec/protocol';
import { ladderStep, startLadder, type Ladder, type LadderEvent } from '../model/ladder.ts';
import { codecOf, emptyStream, parseChunk, streamMessage, type StreamState } from '../model/stream.ts';
import type { SimMessage } from '../model/sim.ts';

export interface StreamStats {
  /** Pictures drawn in the last second. */
  fps: number;
  /** From a picture's bytes arriving to it being drawn, in ms: the median and the slowest of the last 120. */
  delayMs: number;
  worstMs: number;
  drawn: number;
  /** The size asked for, and the one the room says it sends. */
  rung: Rung;
  sending: Rung | null;
  /** Chosen by hand, or stepping by itself. */
  pinned: boolean;
  /** Why the size last changed. */
  why: string;
  /** Pictures that arrived in the last second. */
  arriving: number;
  /** Pictures waiting to be decoded now. */
  queue: number;
  skips: number;
  /** The last round trip to the room and back behind the video, ms; null before the first. */
  pingMs: number | null;
  /** Whether this browser offers hardware decoding for this stream's codec (null: not known yet). */
  hardware: boolean | null;
  codec: string | null;
}

/** Behind: more pictures waiting to decode than this, or one painted this late (ms) after it arrived. */
const BEHIND_QUEUE = 3;
const BEHIND_MS = 400;
/** Waiting this long for a whole picture after asking for one, the stream is joined again (it starts with one). */
const REJOIN_AFTER_MS = 3000;
/** A ping to the room this often while connected; the ladder looks again on the same beat. */
const PING_MS = 1000;
const REJOIN_EVERY_MS = 10_000;

export const canDecode = (): boolean => typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined';

export class RoomStream {
  #ws: WebSocket | null = null;
  #decoder: VideoDecoder | null = null;
  #description: Uint8Array | null = null;
  #needKey = true;
  #ts = 0;
  #arrived = new Map<number, number>();
  #delays: number[] = [];
  #drawnAt: number[] = [];
  #drawn = 0;
  #state: StreamState = emptyStream;
  #closed = false;
  /** Skipping ahead to the next whole picture since then (performance.now()), or 0. */
  #skipping = 0;
  #rejoined = 0;
  /** Times the stream fell behind and skipped ahead, for measuring. */
  skips = 0;
  #ladder: Ladder;
  #sending: Rung | null = null;
  /** The open line's watch: a ping a second, and a line that answers nothing for five is dropped and tried again. */
  #line: Liveness | undefined;
  /** Tries again after a drop the viewer did not ask for: a blip, a deploy, a laptop waking. */
  #again: Retry | undefined;
  #pingMs: number | null = null;
  /**
   * Since when the size now asked for has been on screen (its first picture drawn). A ping sent before that measured
   * video of the old size still draining down the line, so it does not move the ladder.
   */
  #steadySince = Infinity;
  /** Asked for another size, and its description has not come yet: pictures still arriving are the old size's. */
  #awaitingSize = false;
  #arrivedAt: number[] = [];
  #codec: string | null = null;
  #hardware: boolean | null = null;
  readonly #onRung: (l: Ladder) => void;
  /** When the last picture was drawn (performance.now()), 0 before the first. */
  lastPicture = 0;
  /** A whole picture has been drawn since the last description (not only the JPEG). */
  video = false;
  readonly #url: string;
  readonly #canvas: HTMLCanvasElement;
  readonly #onState: (s: StreamState) => void;
  readonly #onPicture: () => void;

  constructor(
    url: string,
    canvas: HTMLCanvasElement,
    onState: (s: StreamState) => void,
    onPicture: () => void,
    ladder: { cap: Rung; pinned: Rung | null; onRung?: (l: Ladder) => void } = { cap: '2x', pinned: null },
  ) {
    this.#url = url;
    this.#canvas = canvas;
    this.#onState = onState;
    this.#onPicture = onPicture;
    this.#ladder = startLadder(ladder.cap, ladder.pinned, performance.now());
    this.#onRung = ladder.onRung ?? (() => undefined);
  }

  get ladder(): Ladder {
    return this.#ladder;
  }

  /** The sharpest the panel can show now (it was resized, or moved to another screen). */
  setCap(cap: Rung): void {
    this.#step({ kind: 'cap', cap });
  }

  /** A size chosen by hand, or null for Automatic. */
  pin(rung: Rung | null): void {
    this.#step({ kind: 'pin', rung });
  }

  #step(e: LadderEvent): void {
    const before = this.#ladder;
    this.#ladder = ladderStep(before, e, performance.now());
    if (this.#ladder.rung !== before.rung) this.#ask();
    if (this.#ladder.rung !== before.rung || this.#ladder.pinned !== before.pinned) this.#onRung(this.#ladder);
  }

  #ask(): void {
    this.#steadySince = Infinity;
    this.#awaitingSize = true;
    this.#say({ t: 'rung', want: this.#ladder.rung });
  }

  #say(message: object): void {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
  }

  open(): void {
    this.#closed = false;
    this.#again ??= retry(() => { if (!this.#closed && !this.#ws) this.open(); });
    const ws = new WebSocket(this.#url);
    ws.binaryType = 'arraybuffer';
    // The size first, before the room's default would matter; then a ping a second, which also moves the ladder.
    // Gone, by a close event or by not answering: shown as not live, and tried again unless the viewer closed it.
    const lost = () => {
      if (this.#ws !== ws) return;
      this.#line?.stop();
      this.#ws = null;
      this.#state = { ...this.#state, live: false, driver: this.#state.driver };
      this.#onState({ ...this.#state, refused: this.#closed ? null : this.#state.refused });
      if (!this.#closed && !this.#state.refused) this.#again?.later();
      try {
        ws.close();
      } catch {
        // Already closed.
      }
    };
    ws.onopen = () => {
      if (this.#ws !== ws) return;
      this.#again?.worked();
      this.#ask();
      this.#line?.stop();
      this.#line = watchLine({
        ping: () => {
          this.#say({ t: 'ping', n: performance.now() });
          this.#step({ kind: 'tick' });
        },
        beatMs: PING_MS,
        answerMs: 5000,
        dead: lost,
      });
    };
    ws.onmessage = (e) => {
      if (this.#ws === ws) this.#line?.heard();
      if (typeof e.data === 'string') {
        if (this.#text(e.data)) return;
        this.#state = streamMessage(this.#state, e.data);
        this.#onState(this.#state);
      } else this.#chunk(e.data as ArrayBuffer);
    };
    ws.onclose = lost;
    this.#ws = ws;
  }

  /** Sends to the room: asking to drive, giving it up, and while driving a touch, a key or the home button. */
  send(message: { t: 'drive' } | { t: 'release' } | SimMessage): void {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
  }

  /** The room's answers about sizes and pings. True when the message was one of those. */
  #text(raw: string): boolean {
    let m: { t?: unknown; n?: unknown; rung?: unknown };
    try {
      m = JSON.parse(raw) as typeof m;
    } catch {
      return false;
    }
    if (m.t === 'pong' && typeof m.n === 'number') {
      this.#pingMs = Math.round(performance.now() - m.n);
      if (m.n >= this.#steadySince) this.#step({ kind: 'ping', ms: this.#pingMs });
      return true;
    }
    if (m.t === 'rung') {
      this.#sending = isRung(m.rung) ? m.rung : null;
      return true;
    }
    return false;
  }

  close(): void {
    this.#line?.stop();
    this.#again?.stop();
    this.#again = undefined;
    this.#closed = true;
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
    cancelAnimationFrame(this.#raf);
    this.#raf = 0;
    this.#pending?.frame.close();
    this.#pending = null;
    this.#resetDecoder();
  }

  stats(): StreamStats {
    const now = performance.now();
    this.#drawnAt = this.#drawnAt.filter((t) => now - t <= 1000);
    const sorted = [...this.#delays].sort((a, b) => a - b);
    this.#arrivedAt = this.#arrivedAt.filter((t) => now - t <= 1000);
    return {
      fps: this.#drawnAt.length,
      delayMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
      worstMs: sorted.at(-1) ?? 0,
      drawn: this.#drawn,
      rung: this.#ladder.rung,
      sending: this.#sending,
      pinned: this.#ladder.pinned !== null,
      why: this.#ladder.why,
      arriving: this.#arrivedAt.length,
      queue: this.#decoder?.decodeQueueSize ?? 0,
      skips: this.skips,
      pingMs: this.#pingMs,
      hardware: this.#hardware,
      codec: this.#codec,
    };
  }

  #resetDecoder(): void {
    try {
      if (this.#decoder && this.#decoder.state !== 'closed') this.#decoder.close();
    } catch {
      // Already closed.
    }
    this.#decoder = null;
    this.#needKey = true;
    this.#arrived.clear();
  }

  #configure(description: Uint8Array): void {
    this.#resetDecoder();
    this.#description = description;
    const codec = codecOf(description);
    if (!codec || !canDecode()) return;
    if (codec !== this.#codec) {
      this.#codec = codec;
      this.#hardware = null;
      // For the readout: whether this browser would decode this codec in hardware.
      void VideoDecoder.isConfigSupported({ codec, description, hardwareAcceleration: 'prefer-hardware' }).then(
        (r) => (this.#hardware = r.supported === true),
        () => (this.#hardware = false),
      );
    }
    const decoder = new VideoDecoder({
      output: (frame) => this.#draw(frame),
      // A picture that would not decode: start again from the next whole one.
      error: () => {
        if (this.#decoder === decoder) {
          this.#decoder = null;
          this.#needKey = true;
          if (this.#description) this.#configure(this.#description);
        }
      },
    });
    decoder.configure({ codec, description, optimizeForLatency: true, hardwareAcceleration: 'no-preference' });
    this.#decoder = decoder;
  }

  #chunk(buffer: ArrayBuffer): void {
    const chunk = parseChunk(buffer);
    if (!chunk) return;
    if (chunk.kind === 'description') {
      this.#awaitingSize = false;
      // A new description can come at any time (someone joined): a fresh decoder.
      this.#configure(chunk.data.slice());
      return;
    }
    if (chunk.kind === 'jpeg') {
      // Something to see before the first whole picture; never over video already shown.
      if (this.video) return;
      void createImageBitmap(new Blob([chunk.data.slice()], { type: 'image/jpeg' })).then((bitmap) => {
        if (this.video || this.#closed) return bitmap.close();
        this.#paint(bitmap, bitmap.width, bitmap.height);
        bitmap.close();
      }, () => undefined);
      return;
    }
    let decoder = this.#decoder;
    if (!decoder || decoder.state !== 'configured') return;
    this.#arrivedAt.push(performance.now());
    // Behind (a device that decodes slower than the Mac sends, or a stall): never let the delay build up. Drop what
    // is queued, ask the room for a picture that stands on its own, and decode from there. Twice in a few seconds,
    // the ladder steps down a size. Joining again is the last resort, if no whole picture comes.
    if (chunk.kind === 'delta' && !this.#needKey && this.#behind(decoder)) {
      this.skips++;
      if (this.#description) this.#configure(this.#description);
      this.#skipping = performance.now();
      this.#say({ t: 'whole' });
      this.#step({ kind: 'skip' });
      decoder = this.#decoder;
      if (!decoder || decoder.state !== 'configured') return;
    }
    if (chunk.kind === 'delta' && this.#needKey) {
      if (this.#skipping && performance.now() - this.#skipping > REJOIN_AFTER_MS) this.#rejoin();
      return;
    }
    this.#needKey = false;
    this.#skipping = 0;
    // Paced by the size's own rate: 60 a second for 3x, 30 for the others.
    const timestamp = (this.#ts += this.#sending === '3x' || (this.#sending === null && this.#ladder.rung === '3x') ? 16_667 : 33_333);
    this.#arrived.set(timestamp, performance.now());
    try {
      decoder.decode(new EncodedVideoChunk({ type: chunk.kind === 'key' ? 'key' : 'delta', timestamp, data: chunk.data }));
    } catch {
      this.#needKey = true;
    }
  }

  #behind(decoder: VideoDecoder): boolean {
    if (decoder.decodeQueueSize > BEHIND_QUEUE) return true;
    // The oldest picture still waiting to be decoded or painted.
    let oldest = Infinity;
    for (const at of this.#arrived.values()) oldest = Math.min(oldest, at);
    return oldest !== Infinity && performance.now() - oldest > BEHIND_MS;
  }

  /** Leaves and joins the stream again, at most every few seconds: the Mac then starts with a whole picture. */
  #rejoin(): void {
    const now = performance.now();
    if (now - this.#rejoined < REJOIN_EVERY_MS || this.#closed) return;
    this.#rejoined = now;
    this.#skipping = now;
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
    this.open();
  }

  /** The newest decoded picture waits for the next animation frame; one replaced before then is never painted. */
  #pending: { frame: VideoFrame; arrived: number | undefined } | null = null;
  #raf = 0;

  #draw(frame: VideoFrame): void {
    const arrived = this.#arrived.get(frame.timestamp);
    this.#arrived.delete(frame.timestamp);
    if (this.#closed) return frame.close();
    this.#pending?.frame.close();
    this.#pending = { frame, arrived };
    if (!this.#raf) this.#raf = requestAnimationFrame(() => this.#paintPending());
  }

  #paintPending(): void {
    this.#raf = 0;
    const p = this.#pending;
    this.#pending = null;
    if (!p) return;
    if (this.#closed) return p.frame.close();
    this.#paint(p.frame, p.frame.displayWidth, p.frame.displayHeight);
    p.frame.close();
    this.video = true;
    const now = performance.now();
    // From the picture's bytes arriving to it painted in the frame the screen shows next.
    if (p.arrived !== undefined) {
      this.#delays.push(now - p.arrived);
      if (this.#delays.length > 120) this.#delays.shift();
    }
    this.#drawnAt.push(now);
    this.#drawn++;
    if (this.#steadySince === Infinity && !this.#awaitingSize) this.#steadySince = now;
  }

  #paint(source: CanvasImageSource, width: number, height: number): void {
    const canvas = this.#canvas;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.getContext('2d')?.drawImage(source, 0, 0, width, height);
    this.lastPicture = performance.now();
    this.#onPicture();
  }
}
