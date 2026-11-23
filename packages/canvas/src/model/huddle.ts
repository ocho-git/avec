// The huddle: voice, faces and a shared screen on one canvas. Pure: the face crop, who is speaking, where a shared
// screen sits on the canvas. The meeting itself is Cloudflare RealtimeKit (src/huddle/).

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Eases a detected face box toward the newest detection, so the crop drifts instead of jumping. `t` is how far
 * to move this step (0 to 1); a face that moved a long way (another detection entirely) is followed at once.
 */
export function smoothBox(shown: Box | null, seen: Box, t = 0.35): Box {
  if (!shown) return seen;
  const far = Math.hypot(seen.x - shown.x, seen.y - shown.y) > Math.max(shown.width, shown.height) * 1.5;
  if (far) return seen;
  const mix = (a: number, b: number) => a + (b - a) * t;
  return { x: mix(shown.x, seen.x), y: mix(shown.y, seen.y), width: mix(shown.width, seen.width), height: mix(shown.height, seen.height) };
}

/**
 * The square of the camera picture to send: around the face with room for hair and chin, kept inside the picture.
 * Without a face, the centre square of the picture, so something is always sent and never the whole room.
 */
export function faceSquare(face: Box | null, video: { width: number; height: number }): Box {
  const shortest = Math.min(video.width, video.height);
  let side: number;
  let cx: number;
  let cy: number;
  if (face && face.width > 0 && face.height > 0) {
    side = Math.min(shortest, Math.max(face.width, face.height) * 1.9);
    cx = face.x + face.width / 2;
    // A little above the box's middle: the box sits low on the face.
    cy = face.y + face.height * 0.42;
  } else {
    side = shortest * 0.7;
    cx = video.width / 2;
    cy = video.height / 2;
  }
  const x = Math.min(video.width - side, Math.max(0, cx - side / 2));
  const y = Math.min(video.height - side, Math.max(0, cy - side / 2));
  return { x, y, width: side, height: side };
}

/** Who is speaking now: anyone the meeting named within the last `holdMs`. */
export function speakingNow(lastSpoke: ReadonlyMap<string, number>, now: number, holdMs = 900): Set<string> {
  const out = new Set<string>();
  for (const [id, at] of lastSpoke) if (now - at <= holdMs) out.add(id);
  return out;
}

/** Loudness of a block of samples (-1..1): the root of the mean square. */
export function rms(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

export interface VoiceState {
  speaking: boolean;
  /** When the voice was last above the "on" level. */
  lastLoud: number;
}

/**
 * Speaking from the level of a voice, measured a dozen times a second: on at once above `on`, and off only after
 * it has stayed below `off` for `holdMs`, so the ring follows speech without flickering between words.
 */
export function voiceStep(was: VoiceState, level: number, now: number, { on = 0.035, off = 0.018, holdMs = 450 } = {}): VoiceState {
  if (level >= on) return { speaking: true, lastLoud: now };
  if (was.speaking && (level >= off || now - was.lastLoud < holdMs)) return { speaking: true, lastLoud: level >= off ? now : was.lastLoud };
  return { speaking: false, lastLoud: was.lastLoud };
}

/**
 * The square the crop is heading for. A new detection replaces it only when the face moved or grew by more than
 * `deadzone` of the square's side, so a still face gives a still picture.
 */
export function nextGoal(goal: Box | null, target: Box, deadzone = 0.05): Box {
  if (!goal) return target;
  const side = Math.max(goal.width, 1);
  const moved = Math.hypot(target.x + target.width / 2 - (goal.x + goal.width / 2), target.y + target.height / 2 - (goal.y + goal.height / 2));
  const grew = Math.abs(target.width - goal.width);
  return moved > side * deadzone || grew > side * deadzone ? target : goal;
}

/**
 * Moves the shown square toward the goal every drawn frame, as a critically damped ease (no overshoot): position and
 * size together, so neither jumps nor breathes. `tauMs` is how slowly: about two thirds of the way in that time.
 */
export function easeBox(shown: Box, goal: Box, dtMs: number, tauMs: number): Box {
  const k = 1 - Math.exp(-Math.max(0, dtMs) / Math.max(1, tauMs));
  const step = (a: number, b: number) => (Math.abs(b - a) < 0.05 ? b : a + (b - a) * k);
  return { x: step(shown.x, goal.x), y: step(shown.y, goal.y), width: step(shown.width, goal.width), height: step(shown.height, goal.height) };
}

/** A box kept fully inside a room (all in page pixels): moved, never resized; a box larger than the room keeps its top left inside. */
export function keepInside(box: Box, room: { left: number; top: number; right: number; bottom: number }): { x: number; y: number } {
  const x = Math.max(room.left, Math.min(room.right - box.width, box.x));
  const y = Math.max(room.top, Math.min(room.bottom - box.height, box.y));
  return { x, y };
}
