// The huddle: voice, faces and a shared screen on one canvas. Pure: who is speaking, and keeping a floating box in
// view. How the face crop follows a face is in facefollow.ts. The meeting itself is Cloudflare RealtimeKit (src/huddle/).

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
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

/** A box kept fully inside a room (all in page pixels): moved, never resized; a box larger than the room keeps its top left inside. */
export function keepInside(box: Box, room: { left: number; top: number; right: number; bottom: number }): { x: number; y: number } {
  const x = Math.max(room.left, Math.min(room.right - box.width, box.x));
  const y = Math.max(room.top, Math.min(room.bottom - box.height, box.y));
  return { x, y };
}

/**
 * The size of each face in the cluster: the size asked for, but never more than fits in the room with `count`
 * faces in a row (or a column), so the cluster never leaves the window. Gap 8 px, padding 6 px on each side.
 */
export function clusterFaceSize(want: number, count: number, column: boolean, room: { left: number; top: number; right: number; bottom: number }, min = 32): number {
  const along = column ? room.bottom - room.top : room.right - room.left;
  const across = column ? room.right - room.left : room.bottom - room.top;
  const n = Math.max(1, count);
  const fits = Math.min((along - 12 - 8 * (n - 1)) / n, across - 12);
  return Math.max(min, Math.floor(Math.min(want, fits)));
}
