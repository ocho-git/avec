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

/**
 * Where a shared screen sits on the canvas, the same for everyone: to the right of everything in the view, in its
 * own column, at a readable size. Several share side by side, in the order they started.
 */
export function screenPlace(bounds: Box, index: number, aspect: number, width = 1280, gap = 160): Box {
  const height = width / (aspect > 0 ? aspect : 16 / 10);
  const right = bounds.width > 0 ? bounds.x + bounds.width : 0;
  return { x: right + gap + index * (width + gap), y: bounds.height > 0 ? bounds.y : 0, width, height };
}
