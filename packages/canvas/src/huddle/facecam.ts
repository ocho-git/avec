// The camera as a face bubble: the face is found in the picture, the box smoothed, and only a small square around
// it is drawn to a canvas and sent, so no room is ever shown. Without a detector, or without a face, the centre
// square is sent instead of nothing.
import { easeBox, faceSquare, nextGoal, type Box } from '../model/huddle.ts';

/** Loaded only when the camera is turned on. Pinned: the detector's code, and Google's own face model. */
const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
/** The square sent, in pixels, and how often a face is looked for. */
const SIDE = 288;
const DETECT_MS = 125;
/** How the crop follows: briskly toward a face that moved, slowly back to the centre when the face is lost. */
const FOLLOW_MS = 220;
const LOST_AFTER_MS = 1200;
const DRIFT_MS = 1600;

export interface FaceCam {
  /** The cropped face, to publish. */
  track: MediaStreamTrack;
  /** Whether a face detector is running (false: the centre square is sent). */
  detecting: boolean;
  stop(): void;
}

type Detector = { detectForVideo(video: HTMLVideoElement, at: number): { detections: { boundingBox?: { originX: number; originY: number; width: number; height: number } }[] }; close(): void };

async function loadDetector(): Promise<Detector | null> {
  try {
    const { FilesetResolver, FaceDetector } = await import('@mediapipe/tasks-vision');
    const files = await FilesetResolver.forVisionTasks(WASM);
    return (await FaceDetector.createFromOptions(files, { baseOptions: { modelAssetPath: MODEL, delegate: 'GPU' }, runningMode: 'VIDEO', minDetectionConfidence: 0.5 })) as unknown as Detector;
  } catch {
    return null;
  }
}

export async function startFaceCam(): Promise<FaceCam> {
  const camera = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = camera;
  await video.play();

  const canvas = document.createElement('canvas');
  canvas.width = SIDE;
  canvas.height = SIDE;
  const ctx = canvas.getContext('2d')!;
  const track = canvas.captureStream(24).getVideoTracks()[0]!;

  let detector: Detector | null = null;
  let stopped = false;
  void loadDetector().then((d) => {
    if (stopped) d?.close();
    else detector = d;
  });

  // The detector names the face 8 times a second; the crop moves every drawn frame toward it, so it glides.
  let goal: Box | null = null;
  let shown: Box | null = null;
  let lastDetect = 0;
  let lastSeen = -Infinity;
  let lastFrame = performance.now();
  let frame = 0;
  const draw = () => {
    if (stopped) return;
    const now = performance.now();
    const dt = Math.min(100, now - lastFrame);
    lastFrame = now;
    const size = { width: video.videoWidth, height: video.videoHeight };
    if (detector && now - lastDetect >= DETECT_MS && size.width > 0) {
      lastDetect = now;
      try {
        const box = detector.detectForVideo(video, now).detections[0]?.boundingBox;
        if (box) {
          lastSeen = now;
          goal = nextGoal(goal, faceSquare({ x: box.originX, y: box.originY, width: box.width, height: box.height }, size));
        }
      } catch {
        detector = null;
      }
    }
    if (size.width > 0) {
      // Lost for a moment: hold where it was; lost for longer (or no detector): drift slowly to the centre.
      const lost = now - lastSeen > LOST_AFTER_MS;
      if (lost || !goal) goal = faceSquare(null, size);
      shown = shown ? easeBox(shown, goal, dt, lost ? DRIFT_MS : FOLLOW_MS) : goal;
      const crop = shown;
      // Mirrored, as people expect to see themselves; the others see the same, which reads as natural for a face.
      ctx.save();
      ctx.translate(SIDE, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, SIDE, SIDE);
      ctx.restore();
    }
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);

  return {
    track,
    get detecting() {
      return detector !== null;
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(frame);
      detector?.close();
      for (const t of camera.getTracks()) t.stop();
      track.stop();
      video.srcObject = null;
    },
  };
}
