// The camera as a face bubble: the face is found in the picture and only a small square around it is sent, so no
// room is ever shown. Without a detector, or without a face, the centre square is sent instead of nothing.
//
// The crop runs in a Worker (face-worker.ts) on the camera's own frames, so it keeps its pace when this tab is in the
// background. Where the browser cannot hand frames to a Worker, the page draws instead, on a Worker's beat.
import { FaceFollower, seenFrom } from '../model/facefollow.ts';
import type { FromWorker, ToWorker } from './face-worker.ts';

/** Loaded only when the camera is turned on. Pinned: the detector's code, and Google's own face model. */
const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
/**
 * The square sent, in pixels, and its pace (the huddle's preset takes 30 a second). 480: sharp at the largest face
 * (224 px, 269 while hovered) on a 2x screen, and still fewer pixels than the preset's VGA (640 x 480) it is
 * encoded within. The camera is asked for 720p so the crop around a face has that much detail to give.
 */
const SIDE = 480;
const FPS = 30;

export type FaceStats = Omit<Extract<FromWorker, { type: 'stats' }>, 'type'>;

export interface FaceCam {
  /** The cropped face, to publish. */
  track: MediaStreamTrack;
  /** Whether a face detector is running (false: the centre square is sent). */
  readonly detecting: boolean;
  /** "worker": frames cropped in a Worker. "page": drawn on the page on a Worker's beat. */
  readonly mode: 'worker' | 'page';
  /** The last second's counts, for measuring. */
  readonly stats: FaceStats | null;
  stop(): void;
}

declare const MediaStreamTrackProcessor: (new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> }) | undefined;
declare const MediaStreamTrackGenerator: (new (init: { kind: 'video' }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> }) | undefined;

/** Starts the face crop on the camera, or on `source` (a test picture); `trace` reports every crop, for measuring. */
export async function startFaceCam(source?: MediaStreamTrack, trace = false): Promise<FaceCam> {
  const camera = source
    ? new MediaStream([source])
    : await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: FPS }, facingMode: 'user' }, audio: false });
  const input = camera.getVideoTracks()[0]!;
  const worker = new Worker(new URL('./face-worker.ts', import.meta.url), { type: 'module' });
  const send = (m: ToWorker, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
  const withFrames = typeof MediaStreamTrackProcessor === 'function' && typeof MediaStreamTrackGenerator === 'function';
  return withFrames ? inWorker(input, camera, worker, send, trace) : onPage(input, camera, worker, send);
}

function inWorker(input: MediaStreamTrack, camera: MediaStream, worker: Worker, send: (m: ToWorker, t?: Transferable[]) => void, trace: boolean): FaceCam {
  const { readable } = new MediaStreamTrackProcessor!({ track: input });
  const generator = new MediaStreamTrackGenerator!({ kind: 'video' });
  let detecting = false;
  let stats: FaceStats | null = null;
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    if (m.type === 'detector') {
      detecting = m.ok;
      if (!m.ok) console.warn('[face] no face detector, sending the centre square:', m.error);
    }
    else if (m.type === 'stats') {
      const { type: _, ...rest } = m;
      stats = rest;
    }
  };
  send({ type: 'frames', readable, writable: generator.writable, side: SIDE, wasm: WASM, model: MODEL, trace }, [readable, generator.writable] as unknown as Transferable[]);
  return {
    track: generator,
    mode: 'worker',
    get detecting() {
      return detecting;
    },
    get stats() {
      return stats;
    },
    stop() {
      send({ type: 'stop' });
      for (const t of camera.getTracks()) t.stop();
      generator.stop();
      setTimeout(() => worker.terminate(), 500);
    },
  };
}

type PageDetector = { detectForVideo(video: HTMLVideoElement, at: number): { detections: { boundingBox?: { originX: number; originY: number; width: number; height: number }; categories?: { score: number }[] }[] }; close(): void };

async function loadDetector(): Promise<PageDetector | null> {
  try {
    const { FilesetResolver, FaceDetector } = await import('@mediapipe/tasks-vision');
    const files = await FilesetResolver.forVisionTasks(WASM);
    return (await FaceDetector.createFromOptions(files, { baseOptions: { modelAssetPath: MODEL, delegate: 'GPU' }, runningMode: 'VIDEO', minDetectionConfidence: 0.3 })) as unknown as PageDetector;
  } catch {
    return null;
  }
}

/** Where frames cannot go to a Worker: the page draws on each of the Worker's beats, which a background tab does not slow. */
async function onPage(input: MediaStreamTrack, camera: MediaStream, worker: Worker, send: (m: ToWorker) => void): Promise<FaceCam> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([input]);
  await video.play();
  const canvas = document.createElement('canvas');
  canvas.width = SIDE;
  canvas.height = SIDE;
  const ctx = canvas.getContext('2d')!;
  const track = canvas.captureStream(FPS).getVideoTracks()[0]!;

  let detector = null as PageDetector | null;
  let stopped = false;
  void loadDetector().then((d) => {
    if (stopped) d?.close();
    else detector = d;
  });
  let follower: FaceFollower | null = null;
  let beat = 0;
  let count = { frames: 0, detects: 0, skipped: 0 };
  let detectMs: number[] = [];
  let stats: FaceStats | null = null;
  let lastStats = performance.now();
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    if (e.data.type !== 'tick' || stopped || !video.videoWidth) return;
    const now = performance.now();
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!follower || follower.size.width !== w || follower.size.height !== h) follower = new FaceFollower({ width: w, height: h });
    const crop = follower.frame(now);
    ctx.save();
    ctx.translate(SIDE, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, SIDE, SIDE);
    ctx.restore();
    count.frames++;
    // A face looked for on every other beat, after the frame is drawn.
    if (detector && beat++ % 2 === 0) {
      const t0 = performance.now();
      try {
        follower.seen(seenFrom(detector.detectForVideo(video, now).detections), now);
      } catch {
        detector = null;
      }
      detectMs.push(Math.round((performance.now() - t0) * 10) / 10);
      count.detects++;
    }
    if (now - lastStats >= 1000) {
      stats = { ...count, detectMs, following: follower.following(now) };
      count = { frames: 0, detects: 0, skipped: 0 };
      detectMs = [];
      lastStats = now;
    }
  };
  send({ type: 'ticks', fps: FPS });
  return {
    track,
    mode: 'page',
    get detecting() {
      return detector !== null;
    },
    get stats() {
      return stats;
    },
    stop() {
      stopped = true;
      send({ type: 'stop' });
      worker.terminate();
      detector?.close();
      for (const t of camera.getTracks()) t.stop();
      track.stop();
      video.srcObject = null;
    },
  };
}
