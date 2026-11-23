// The face crop, off the page's thread: camera frames come in, the square around the face goes out, and a face is
// looked for about 25 times a second. A Worker keeps its pace when the tab is in the background, where the page's
// own frames and timers slow to a crawl, so the others keep seeing a moving face.
//
// Two modes. "frames": the camera's frames arrive as a stream and the crop is written to an outgoing track (Chrome).
// "ticks": where that is missing, the Worker only beats 30 times a second and the page draws on each beat.
import { FaceFollower, seenFrom } from '../model/facefollow.ts';

export type ToWorker =
  | { type: 'frames'; readable: ReadableStream<VideoFrame>; writable: WritableStream<VideoFrame>; side: number; wasm: string; model: string; trace?: boolean }
  | { type: 'ticks'; fps: number }
  | { type: 'stop' };

export type FromWorker =
  | { type: 'detector'; ok: boolean; error?: string }
  | { type: 'tick' }
  | { type: 'stats'; frames: number; detects: number; skipped: number; detectMs: number[]; following: boolean; crops?: number[][] }
  | { type: 'ended' };

type Detector = {
  detectForVideo(image: OffscreenCanvas, at: number): { detections: { boundingBox?: { originX: number; originY: number; width: number; height: number }; categories?: { score: number }[] }[] };
  close(): void;
};

/** Up to every frame at 30 a second (a call takes ~5 ms); a detection that ran long makes the next one wait a turn. */
const DETECT_MS = 30;
const LONG_DETECT_MS = 22;
/** Faces are looked for on a smaller copy: plenty for a face at arm's length, and a fraction of the work. */
const DETECT_WIDTH = 320;

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
let stopped = false;
let timer: ReturnType<typeof setInterval> | undefined;

async function loadDetector(wasm: string, model: string): Promise<Detector | null> {
  try {
    // In a module Worker the detector's usual loader (a classic script) cannot be loaded; its ES module form can, and
    // the library calls `self.import` for it when present. The module exports its factory instead of setting a global.
    const scope = self as unknown as { import?: (url: string) => Promise<void>; ModuleFactory?: unknown };
    scope.import = async (url) => {
      scope.ModuleFactory = ((await import(/* @vite-ignore */ url)) as { default: unknown }).default;
    };
    // The detector reports usage to Google every minute, with no option to stop it. Nothing about a person's camera
    // leaves this Worker except the picture they chose to send, so that report is refused (it then stops trying).
    const fetchAny = self.fetch.bind(self);
    self.fetch = (input, init) =>
      new URL(input instanceof Request ? input.url : String(input), self.location.href).hostname === 'odml.pa.googleapis.com'
        ? Promise.resolve(new Response(null, { status: 403 }))
        : fetchAny(input, init);
    const { FilesetResolver, FaceDetector } = await import('@mediapipe/tasks-vision');
    const files = await FilesetResolver.forVisionTasks(wasm, true);
    const make = (delegate: 'GPU' | 'CPU') =>
      FaceDetector.createFromOptions(files, { baseOptions: { modelAssetPath: model, delegate }, runningMode: 'VIDEO', minDetectionConfidence: 0.3 });
    const detector = (await make('GPU').catch(() => make('CPU'))) as unknown as Detector;
    post({ type: 'detector', ok: true });
    return detector;
  } catch (e) {
    post({ type: 'detector', ok: false, error: String((e as Error)?.message ?? e) });
    return null;
  }
}

async function frames(m: Extract<ToWorker, { type: 'frames' }>) {
  const reader = m.readable.getReader();
  const writer = m.writable.getWriter();
  const out = new OffscreenCanvas(m.side, m.side);
  const ctx = out.getContext('2d')!;
  const small = new OffscreenCanvas(DETECT_WIDTH, 240);
  const sctx = small.getContext('2d', { willReadFrequently: false })!;
  let detector = null as Detector | null;
  void loadDetector(m.wasm, m.model).then((d) => {
    if (stopped) d?.close();
    else detector = d;
  });

  let follower: FaceFollower | null = null;
  let lastDetect = -Infinity;
  let waitTurn = false;
  let count = { frames: 0, detects: 0, skipped: 0 };
  let detectMs: number[] = [];
  let crops: number[][] = [];
  let lastStats = performance.now();
  try {
    while (!stopped) {
      const { value: frame, done } = await reader.read();
      if (done || !frame) break;
      const t = frame.timestamp / 1000;
      const w = frame.displayWidth;
      const h = frame.displayHeight;
      if (!follower || follower.size.width !== w || follower.size.height !== h) follower = new FaceFollower({ width: w, height: h });

      // The picture first, so a slow detection never holds a frame back.
      const crop = follower.frame(t);
      if (m.trace) crops.push([Math.round(t), crop.x + crop.width / 2, crop.y + crop.height / 2, crop.width]);
      ctx.save();
      ctx.translate(m.side, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(frame, crop.x, crop.y, crop.width, crop.height, 0, 0, m.side, m.side);
      ctx.restore();
      const due = detector && t - lastDetect >= DETECT_MS;
      if (due) {
        small.height = Math.round((DETECT_WIDTH * h) / w);
        sctx.drawImage(frame, 0, 0, small.width, small.height);
      }
      const sent = new VideoFrame(out, { timestamp: frame.timestamp });
      frame.close();
      await writer.write(sent);
      count.frames++;

      if (due && detector) {
        lastDetect = t;
        if (waitTurn) {
          waitTurn = false;
          count.skipped++;
        } else {
          const t0 = performance.now();
          try {
            // Every face with its score; the follower chooses (a weak face where the face was, not a lamp).
            follower.seen(seenFrom(detector.detectForVideo(small, t).detections, w / small.width), t);
          } catch {
            detector = null;
          }
          const took = performance.now() - t0;
          waitTurn = took > LONG_DETECT_MS;
          detectMs.push(Math.round(took * 10) / 10);
          count.detects++;
        }
      }

      const now = performance.now();
      if (now - lastStats >= 1000) {
        post({ type: 'stats', ...count, detectMs, following: follower.following(t), ...(m.trace ? { crops } : {}) });
        count = { frames: 0, detects: 0, skipped: 0 };
        detectMs = [];
        crops = [];
        lastStats = now;
      }
    }
  } finally {
    detector?.close();
    reader.cancel().catch(() => {});
    writer.close().catch(() => {});
    post({ type: 'ended' });
  }
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'frames') void frames(m);
  else if (m.type === 'ticks') timer = setInterval(() => post({ type: 'tick' }), 1000 / m.fps);
  else if (m.type === 'stop') {
    stopped = true;
    clearInterval(timer);
  }
};
