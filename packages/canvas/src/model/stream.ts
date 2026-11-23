// The simulator's stream through the room, as a viewer reads it. Pure.
//
// Binary messages are serve-sim's own chunks, one each: bytes 0-3 a big-endian length, byte 4 a tag, the rest the
// payload. Tags: 1 the avcC description, 2 a whole picture (key), 3 a picture that builds on earlier ones (delta),
// 4 a JPEG to paint at once. Text messages say whether it is live, who drives, and why a request was refused.

export type Chunk =
  | { kind: 'description'; data: Uint8Array }
  | { kind: 'key'; data: Uint8Array }
  | { kind: 'delta'; data: Uint8Array }
  | { kind: 'jpeg'; data: Uint8Array };

const KINDS: Record<number, Chunk['kind']> = { 1: 'description', 2: 'key', 3: 'delta', 4: 'jpeg' };

/** One chunk from one binary message, or null when it is not one. */
export function parseChunk(buffer: ArrayBuffer): Chunk | null {
  if (buffer.byteLength < 5) return null;
  const view = new DataView(buffer);
  const kind = KINDS[view.getUint8(4)];
  if (!kind) return null;
  // The length counts the tag and the payload (packages/daemon/src/stream.ts cuts the stream by it).
  if (view.getUint32(0) !== buffer.byteLength - 4) return null;
  return { kind, data: new Uint8Array(buffer, 5) };
}

/** The codec string for an avcC description: 'avc1.' and its profile, constraints and level in hex. */
export function codecOf(description: Uint8Array): string | null {
  if (description.length < 4 || description[0] !== 1) return null;
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `avc1.${hex(description[1]!)}${hex(description[2]!)}${hex(description[3]!)}`;
}

export interface Driver {
  conn: string;
  person: { id: string; name: string };
}

export interface StreamState {
  /** The Mac is sending. */
  live: boolean;
  /** This connection's own name, to know when we are the driver. */
  you: string | null;
  /** The simulator's screen, in points. */
  screen: { width: number; height: number } | null;
  driver: Driver | null;
  /** Why the last request was refused, in the room's own words. */
  refused: string | null;
}

export const emptyStream: StreamState = { live: false, you: null, screen: null, driver: null, refused: null };

/** A text message from the room, applied. Unknown messages change nothing. */
export function streamMessage(state: StreamState, raw: string): StreamState {
  let m: { t?: unknown; live?: unknown; you?: unknown; screen?: { width?: unknown; height?: unknown }; driver?: unknown; reason?: unknown };
  try {
    m = JSON.parse(raw) as typeof m;
  } catch {
    return state;
  }
  if (m.t === 'stream') {
    const screen = m.screen && typeof m.screen.width === 'number' && typeof m.screen.height === 'number' ? { width: m.screen.width, height: m.screen.height } : state.screen;
    return { ...state, live: m.live === true, you: typeof m.you === 'string' ? m.you : state.you, screen };
  }
  if (m.t === 'driver') {
    const d = m.driver as Driver | null;
    const driver = d && typeof d.conn === 'string' && typeof d.person?.id === 'string' && typeof d.person.name === 'string' ? { conn: d.conn, person: { id: d.person.id, name: d.person.name } } : null;
    return { ...state, driver, refused: driver && driver.conn === state.you ? null : state.refused };
  }
  if (m.t === 'refused') return { ...state, refused: typeof m.reason === 'string' ? m.reason : 'That was refused.' };
  return state;
}

/** Whether this connection is the one driving. */
export const driving = (s: StreamState): boolean => s.driver !== null && s.driver.conn === s.you;
