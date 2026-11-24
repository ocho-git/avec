// How loud each voice in the huddle is, from its own audio track: an AnalyserNode per track, read about 14 times a
// second while the huddle is joined. RealtimeKit's activeSpeaker names only the loudest, and only on a change; a
// level per voice follows each person's speech and lets the ring go when they stop.
import { rms, voiceStep, type VoiceState } from '../model/huddle.ts';

interface Meter {
  track: MediaStreamTrack;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  voice: VoiceState;
  level: number;
}

export class VoiceMeter {
  readonly #ctx: AudioContext;
  readonly #meters = new Map<string, Meter>();
  #timer: ReturnType<typeof setInterval> | undefined;
  readonly #onChange: (speaking: ReadonlySet<string>) => void;
  readonly #onLevels: ((levels: ReadonlyMap<string, number>, now: number) => void) | undefined;
  #speaking = new Set<string>();

  /** Made in the click that joins, so the browser lets it run. `onLevels` hears every reading (for the echo check). */
  constructor(onChange: (speaking: ReadonlySet<string>) => void, onLevels?: (levels: ReadonlyMap<string, number>, now: number) => void) {
    this.#ctx = new AudioContext();
    void this.#ctx.resume().catch(() => undefined);
    this.#onChange = onChange;
    this.#onLevels = onLevels;
  }

  /** The voices to measure now, by person id (a muted or missing voice is left out). */
  set(tracks: ReadonlyMap<string, MediaStreamTrack>): void {
    for (const [id, m] of this.#meters) {
      if (tracks.get(id) === m.track) continue;
      m.source.disconnect();
      this.#meters.delete(id);
    }
    for (const [id, track] of tracks) {
      if (this.#meters.has(id) || track.readyState === 'ended') continue;
      try {
        const source = this.#ctx.createMediaStreamSource(new MediaStream([track]));
        const analyser = this.#ctx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        this.#meters.set(id, { track, source, analyser, samples: new Float32Array(analyser.fftSize), voice: { speaking: false, lastLoud: 0 }, level: 0 });
      } catch {
        // A track the browser will not measure: that person simply gets no ring from here.
      }
    }
    if (this.#meters.size > 0 && !this.#timer) this.#timer = setInterval(() => this.#tick(), 70);
    if (this.#meters.size === 0 && this.#timer) {
      clearInterval(this.#timer);
      this.#timer = undefined;
      this.#emit(new Set());
    }
  }

  /**
   * Whether it is measuring. A browser can hold the measuring back like it holds back sound, until the person
   * clicks; then every level reads as silence and nobody gets a ring.
   */
  get running(): boolean {
    return this.#ctx.state === 'running';
  }

  resume(): void {
    void this.#ctx.resume().catch(() => undefined);
  }

  /** The last levels measured, by person id: for checking. */
  levels(): Record<string, number> {
    return Object.fromEntries([...this.#meters].map(([id, m]) => [id, Math.round(m.level * 1000) / 1000]));
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    for (const m of this.#meters.values()) m.source.disconnect();
    this.#meters.clear();
    void this.#ctx.close().catch(() => undefined);
  }

  #tick(): void {
    const now = performance.now();
    const speaking = new Set<string>();
    const levels = new Map<string, number>();
    for (const [id, m] of this.#meters) {
      m.analyser.getFloatTimeDomainData(m.samples);
      m.level = rms(m.samples);
      levels.set(id, m.level);
      m.voice = voiceStep(m.voice, m.level, now);
      if (m.voice.speaking) speaking.add(id);
    }
    this.#onLevels?.(levels, now);
    this.#emit(speaking);
  }

  #emit(speaking: Set<string>): void {
    if (speaking.size === this.#speaking.size && [...speaking].every((s) => this.#speaking.has(s))) return;
    this.#speaking = speaking;
    this.#onChange(speaking);
  }
}
