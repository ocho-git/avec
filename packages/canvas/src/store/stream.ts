// A Mac's simulator, watched through the room: the socket, the decoder, and drawing. The Mac sends only while
// someone is connected, so the socket is opened when the panel is open and seen, and closed otherwise.
import { codecOf, emptyStream, parseChunk, streamMessage, type StreamState } from '../model/stream.ts';
import type { SimMessage } from '../model/sim.ts';

export interface StreamStats {
  /** Pictures drawn in the last second. */
  fps: number;
  /** From a picture's bytes arriving to it being drawn, in ms: the median and the slowest of the last 120. */
  delayMs: number;
  worstMs: number;
  drawn: number;
}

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
  /** When the last picture was drawn (performance.now()), 0 before the first. */
  lastPicture = 0;
  /** A whole picture has been drawn since the last description (not only the JPEG). */
  video = false;
  readonly #url: string;
  readonly #canvas: HTMLCanvasElement;
  readonly #onState: (s: StreamState) => void;
  readonly #onPicture: () => void;

  constructor(url: string, canvas: HTMLCanvasElement, onState: (s: StreamState) => void, onPicture: () => void) {
    this.#url = url;
    this.#canvas = canvas;
    this.#onState = onState;
    this.#onPicture = onPicture;
  }

  open(): void {
    const ws = new WebSocket(this.#url);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        this.#state = streamMessage(this.#state, e.data);
        this.#onState(this.#state);
      } else this.#chunk(e.data as ArrayBuffer);
    };
    ws.onclose = () => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      this.#state = { ...this.#state, live: false, driver: this.#state.driver };
      this.#onState({ ...this.#state, refused: this.#closed ? null : this.#state.refused });
    };
    this.#ws = ws;
  }

  /** Sends to the room: asking to drive, giving it up, and while driving a touch, a key or the home button. */
  send(message: { t: 'drive' } | { t: 'release' } | SimMessage): void {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
  }

  close(): void {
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
    return { fps: this.#drawnAt.length, delayMs: sorted[Math.floor(sorted.length / 2)] ?? 0, worstMs: sorted.at(-1) ?? 0, drawn: this.#drawn };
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
    const decoder = this.#decoder;
    if (!decoder || decoder.state !== 'configured') return;
    if (chunk.kind === 'delta' && this.#needKey) return;
    this.#needKey = false;
    const timestamp = (this.#ts += 16_667);
    this.#arrived.set(timestamp, performance.now());
    try {
      decoder.decode(new EncodedVideoChunk({ type: chunk.kind === 'key' ? 'key' : 'delta', timestamp, data: chunk.data }));
    } catch {
      this.#needKey = true;
    }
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
