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
  /** The quiet between words (it drops at once and rises slowly), and the loudest lately (it fades slowly). */
  floor?: number;
  peak?: number;
}

/**
 * Speaking from the level of a voice, measured a dozen times a second: on at once above its "on" level, and off
 * only after it has stayed below its "off" level for `holdMs`, so the ring follows speech without flickering.
 *
 * The levels are each voice's own. Microphones differ a lot: a quiet one never reached a fixed bar, and a noisy
 * room crossed it all the time. So each voice keeps its own quiet (`floor`) and its own loud (`peak`), and it is
 * speaking when clearly above its quiet and not far below its loud. `max` caps the bar for the loudest rooms.
 */
export function voiceStep(was: VoiceState, level: number, now: number, { min = 0.006, max = 0.035, holdMs = 450 } = {}): VoiceState {
  const f0 = was.floor ?? level;
  const floor = Math.max(0.0005, level < f0 ? f0 + (level - f0) * 0.3 : f0 + (level - f0) * 0.005);
  const peak = Math.max(level, (was.peak ?? 0) * 0.998);
  const on = Math.min(max, Math.max(min, floor * 3, peak * 0.2));
  const off = Math.max(on * 0.55, floor * 1.8);
  if (level >= on) return { speaking: true, lastLoud: now, floor, peak };
  if (was.speaking && (level >= off || now - was.lastLoud < holdMs)) return { speaking: true, lastLoud: level >= off ? now : was.lastLoud, floor, peak };
  return { speaking: false, lastLoud: was.lastLoud, floor, peak };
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

/** Away this long, with nobody speaking, and the huddle is left: a tab forgotten in the background costs minutes. */
export const AWAY_MS = 10 * 60_000;

/**
 * Whether to leave the huddle now: the page has been hidden for `AWAY_MS` and nobody has spoken since it was
 * hidden (or for `AWAY_MS`, whichever is less). Never while the huddle floats in a window of its own, since
 * that window is still in front of someone.
 */
export function awayTooLong(a: { hiddenSince: number | null; lastVoice: number; floating: boolean; now: number }): boolean {
  if (a.hiddenSince === null || a.floating) return false;
  return a.now - a.hiddenSince >= AWAY_MS && a.now - a.lastVoice >= AWAY_MS;
}

// Echo from someone's speakers. Browsers cancel the voices they play from their own microphone, but not always: loud
// or external speakers, Bluetooth delay, a microphone on another device. Then the others hear themselves back,
// a moment late. Seen from the leaking side, the sign is plain: its microphone rises and falls with the other voices.
// When that is seen, its microphone is held quiet while others speak, unless it is clearly someone talking over them.

/** About seven seconds of levels, read 14 times a second. */
const ECHO_WINDOW = 100;
/** Enough of others speaking to judge by: about two seconds. */
const ECHO_MIN_TICKS = 28;
/** How closely the microphone must follow the others to be called echo. */
const ECHO_FOLLOW = 0.6;
/** Talking over someone: this much louder than their echo would be. */
const OVER_ECHO = 3;
/** The microphone stays held this long after the others stop, for the tail of the echo. */
const ECHO_TAIL_MS = 250;
const VOICE_ON = 0.035;

export interface EchoState {
  /** Recent levels, oldest first: this microphone, and the loudest of the others. */
  mine: number[];
  others: number[];
  /** Echo has been seen on this microphone (it stays so for the rest of the huddle). */
  leaking: boolean;
  /** How loud the echo is next to the voices it comes from, once seen. */
  ratio: number;
  /** When the others were last speaking (ms). */
  othersAt: number;
  /** Sound comes out of speakers, not headphones: hold the microphone while others speak from the start. */
  speakers: boolean;
  /** For the trace: the closest the microphone came to following the others, and how often it was held. */
  best: number;
  held: number;
}

export const quietEcho: EchoState = { mine: [], others: [], leaking: false, ratio: 0, othersAt: -Infinity, speakers: false, best: 0, held: 0 };

/**
 * Whether sound plays out of speakers, from the name of the output device ("Default - MacBook Pro Speakers
 * (Built-in)"). Headphones and headsets are not speakers; a name we cannot read is not known (`null`).
 */
export function onSpeakers(outputLabel: string | undefined): boolean | null {
  if (!outputLabel) return null;
  if (/head(phone|set)|airpods|buds|beats|bose|sony wh|jabra|earpods|hands-free/i.test(outputLabel)) return false;
  if (/speaker|built-in|display audio|monitor|studio display|hdmi|displayport/i.test(outputLabel)) return true;
  return null;
}

/** Pearson correlation of two series, `b` shifted `lag` steps later; NaN when either is flat. */
function follows(a: readonly number[], b: readonly number[], lag: number, keep: readonly boolean[]): number {
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let i = 0; i + lag < b.length; i++) {
    if (!keep[i]) continue;
    const x = a[i]!, y = b[i + lag]!;
    n++;
    sa += x;
    sb += y;
    saa += x * x;
    sbb += y * y;
    sab += x * y;
  }
  if (n < 2) return NaN;
  const cov = sab / n - (sa / n) * (sb / n);
  const va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2;
  return va > 1e-9 && vb > 1e-9 ? cov / Math.sqrt(va * vb) : NaN;
}

/**
 * On speakers: how loud this microphone hears the others, from the quieter readings while they speak (a third of
 * the way up), so that moments of talking over them do not count. Null until there are enough readings.
 */
export function echoRatio(state: EchoState): number | null {
  const ratios: number[] = [];
  state.others.forEach((o, i) => {
    if (o >= VOICE_ON) ratios.push(state.mine[i]! / o);
  });
  if (ratios.length < ECHO_MIN_TICKS) return null;
  ratios.sort((a, b) => a - b);
  return ratios[Math.floor(ratios.length / 3)]!;
}

/**
 * One reading: this microphone's level and the loudest other voice's. Returns the new state, and whether the
 * microphone should send now (`open`). Until echo is seen it always sends.
 */
export function echoStep(was: EchoState, mine: number, others: number, now: number): { state: EchoState; open: boolean } {
  const state: EchoState = {
    ...was,
    mine: [...was.mine, mine].slice(-ECHO_WINDOW),
    others: [...was.others, others].slice(-ECHO_WINDOW),
    othersAt: others >= VOICE_ON ? now : was.othersAt,
  };
  if (!state.leaking) {
    const keep = state.others.map((o) => o >= VOICE_ON);
    if (keep.filter(Boolean).length >= ECHO_MIN_TICKS) {
      // Echo comes back up to a few readings late: try each delay and take the best.
      let best = -1;
      for (let lag = 0; lag <= 4; lag++) best = Math.max(best, follows(state.others, state.mine, lag, keep) || -1);
      state.best = Math.max(state.best, best);
      let sumMine = 0, sumOthers = 0;
      keep.forEach((k, i) => {
        if (!k) return;
        sumMine += state.mine[i]!;
        sumOthers += state.others[i]!;
      });
      const ratio = sumOthers > 0 ? sumMine / sumOthers : 0;
      // Following closely, and quieter than the voices themselves: their echo, not someone answering.
      if (best >= ECHO_FOLLOW && ratio > 0.02 && ratio < 1) {
        state.leaking = true;
        state.ratio = ratio;
      }
    }
  }
  if (!state.leaking && !state.speakers) return { state, open: true };
  const othersSpeaking = now - state.othersAt <= ECHO_TAIL_MS;
  // How loud this microphone hears the others: measured once echo was seen, else learned on the way (`echoRatio`),
  // and until there is enough to learn from, assumed loud. Talking over them means clearly louder than that.
  const learned = state.leaking ? state.ratio : echoRatio(state);
  const echoLevel = learned !== null ? others * Math.max(learned, 0.03) * OVER_ECHO : Math.max(others * 0.8, VOICE_ON * 2);
  const talkingOver = mine >= Math.max(VOICE_ON, echoLevel);
  const open = !othersSpeaking || talkingOver;
  if (!open) state.held++;
  return { state, open };
}
