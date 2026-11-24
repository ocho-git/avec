// The canvas's huddle, on Cloudflare RealtimeKit (core SDK, no UI kit), loaded only when someone joins. One meeting
// per canvas; the room hands each person a pass. Everything here is off until Join is pressed: no microphone or
// camera is asked for before that.
import type { RoomApi } from '../auth/api.ts';
import { awayTooLong, echoStep, onSpeakers, quietEcho, speakingNow, type EchoState } from '../model/huddle.ts';
import { startFaceCam, type FaceCam } from './facecam.ts';
import { VoiceMeter } from './meter.ts';

export interface HuddlePerson {
  peerId: string;
  /** Our person id (the pass sets it as the participant's custom id), to match a face to a cursor and a colour. */
  personId: string;
  name: string;
  self: boolean;
  audio: MediaStreamTrack | null;
  /** The cropped face. */
  face: MediaStreamTrack | null;
  screen: MediaStreamTrack | null;
  muted: boolean;
}

export interface HuddleState {
  status: 'idle' | 'joining' | 'joined';
  /** Why joining or a step failed, in plain words. */
  problem: string | null;
  people: HuddlePerson[];
  /** Person ids speaking now. */
  speaking: ReadonlySet<string>;
  muted: boolean;
  camera: 'off' | 'starting' | 'on';
  /** The camera runs without a face detector: the centre square is sent. */
  noDetector: boolean;
  sharing: boolean;
  /** People sitting together: no sound is played here, so the room does not echo. */
  sameRoom: boolean;
  /** Something to tell this person once, not a problem: "You left the huddle while you were away." */
  notice: string | null;
  /** People this viewer has muted for themselves (person ids). Only this page stops playing them. */
  mutedByMe: ReadonlySet<string>;
}

const idle: HuddleState = { status: 'idle', problem: null, people: [], speaking: new Set(), muted: false, camera: 'off', noDetector: false, sharing: false, sameRoom: false, notice: null, mutedByMe: new Set() };

type Meeting = Awaited<ReturnType<(typeof import('@cloudflare/realtimekit'))['default']['init']>>;
type Participant = { id: string; name: string; customParticipantId?: string; audioTrack?: MediaStreamTrack; videoTrack?: MediaStreamTrack; audioEnabled?: boolean; videoEnabled?: boolean; screenShareEnabled?: boolean; screenShareTracks?: { video?: MediaStreamTrack; audio?: MediaStreamTrack } };

export class Huddle {
  #state: HuddleState = idle;
  #listeners = new Set<() => void>();
  #meeting: Meeting | null = null;
  #face: FaceCam | null = null;
  /** Follow me, or keep my picture still until Reframe. */
  #follow = true;
  #audio = new Map<string, HTMLAudioElement>();
  #holder: HTMLDivElement | null = null;
  #lastSpoke = new Map<string, number>();
  #speakTimer: ReturnType<typeof setTimeout> | undefined;
  /** Speaking measured from each voice's own level (the main source); activeSpeaker adds to it. */
  #meter: VoiceMeter | null = null;
  #levelSpeaking: ReadonlySet<string> = new Set();
  /** Echo from this person's speakers (`echoStep`): watched on a copy of the microphone, held on the one sent. */
  #echo: EchoState = quietEcho;
  #me: { personId: string; sent: MediaStreamTrack; measured: MediaStreamTrack } | null = null;
  /** When anyone in the huddle last spoke (performance.now()), and when this page was hidden, or null. */
  #lastVoice = 0;
  #hiddenSince: number | null = null;
  #awayTimer: ReturnType<typeof setInterval> | undefined;
  /** Left because this page was away; said when it is looked at again. */
  #leftAway = false;
  /** The last activeSpeaker events, as they came, for checking in a real meeting. */
  #events: { at: number; payload: unknown }[] = [];

  readonly subscribe = (l: () => void) => {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  };
  readonly getSnapshot = () => this.#state;

  #set(patch: Partial<HuddleState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const l of this.#listeners) l();
  }

  /** Development only: show the huddle in a given state, to look at it without a meeting. */
  preview(patch: Partial<HuddleState>): void {
    this.#set(patch);
  }

  async join(api: RoomApi, canvasId: string): Promise<void> {
    if (this.#state.status !== 'idle') return;
    this.#set({ status: 'joining', problem: null, notice: null });
    // Players for the others' voices, started here in the click: joining takes seconds, and by then a browser may no
    // longer count it as the person's own doing and refuse to play sound (heard only after a mute and unmute).
    this.#players = Array.from({ length: 8 }, () => this.#unlockedPlayer());
    this.#leftAway = false;
    this.#lastVoice = performance.now();
    this.#watchAway();
    // Made here, in the click that joins, so the browser lets it measure.
    this.#meter?.stop();
    this.#meter = new VoiceMeter(
      (speaking) => {
        this.#levelSpeaking = speaking;
        this.#speaking();
      },
      (levels, now) => this.#checkEcho(levels, now),
    );
    (window as unknown as { __avecHuddle?: unknown }).__avecHuddle = { check: () => this.check() };
    const pass = await api.huddlePass(canvasId);
    if (!pass.ok) {
      this.#meter?.stop();
      this.#meter = null;
      return this.#set({ status: 'idle', problem: pass.reason });
    }
    try {
      const { default: RealtimeKitClient } = await import('@cloudflare/realtimekit');
      const meeting = await RealtimeKitClient.init({
        authToken: pass.value.token,
        defaults: {
          audio: true,
          video: false,
          mediaConfiguration: {
            audio: { echoCancellation: true, noiseSupression: true, autoGainControl: true },
            // A shared screen: sharp text, not motion.
            screenshare: { width: { max: 1920 }, frameRate: { ideal: 12, max: 15 } },
          },
        },
      });
      this.#meeting = meeting;
      const joined = meeting.participants.joined as unknown as { on(e: string, f: (...a: unknown[]) => void): void };
      for (const e of ['participantJoined', 'participantLeft', 'audioUpdate', 'videoUpdate', 'screenShareUpdate']) joined.on(e, () => this.#sync());
      (meeting.participants as unknown as { on(e: string, f: (p: { peerId: string }) => void): void }).on('activeSpeaker', (payload) => {
        this.#events.push({ at: Math.round(performance.now()), payload });
        if (this.#events.length > 50) this.#events.shift();
        this.#spoke(payload.peerId);
      });
      (meeting.self as unknown as { on(e: string, f: () => void): void }).on('screenShareUpdate', () => this.#sync());
      await meeting.join();
      this.#set({ status: 'joined' });
      this.#sync();
      // Joining is with voice and face: the camera starts with it. If it is not allowed, the huddle goes on with voice
      // alone and says so.
      void this.setCamera(true);
      void this.#readOutput(true);
      navigator.mediaDevices?.addEventListener?.('devicechange', this.#onDevices);
    } catch (error) {
      this.#meeting = null;
      this.#meter?.stop();
      this.#meter = null;
      this.#set({ status: 'idle', problem: error instanceof Error && /permission|NotAllowed/i.test(error.message) ? 'The microphone was not allowed. Allow it for this page, then join again.' : 'Joining the huddle did not work. Try again.' });
    }
  }

  async leave(): Promise<void> {
    this.#unwatchAway();
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.#onDevices);
    const meeting = this.#meeting;
    this.#meeting = null;
    this.#face?.stop();
    this.#face = null;
    this.#meter?.stop();
    this.#meter = null;
    this.#levelSpeaking = new Set();
    this.#me?.measured.stop();
    this.#me = null;
    this.#echo = quietEcho;
    for (const a of this.#audio.values()) a.remove();
    this.#audio.clear();
    this.#players = [];
    clearTimeout(this.#speakTimer);
    this.#lastSpoke.clear();
    // Who I muted stays muted if I come back: I chose not to hear them.
    this.#set({ ...idle, sameRoom: this.#state.sameRoom, mutedByMe: this.#state.mutedByMe });
    try {
      await meeting?.leave();
    } catch {
      // Gone regardless.
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    const self = this.#meeting?.self;
    if (!self) return;
    if (muted) await self.disableAudio();
    else await self.enableAudio();
    // Never come back from mute still held by the echo check.
    if (!muted && this.#me) this.#me.sent.enabled = true;
    this.#set({ muted });
    this.#sync();
  }

  /** The camera, as a face bubble only: the cropped square is what is published. */
  async setCamera(on: boolean): Promise<void> {
    const self = this.#meeting?.self;
    if (!self) return;
    if (!on) {
      await self.disableVideo();
      this.#face?.stop();
      this.#face = null;
      this.#set({ camera: 'off', noDetector: false });
      this.#sync();
      return;
    }
    this.#set({ camera: 'starting' });
    try {
      const face = await startFaceCam(undefined, { follow: this.#follow });
      this.#face = face;
      await self.enableVideo(face.track);
      this.#set({ camera: 'on' });
      // The detector loads after the camera: say so if it never came.
      setTimeout(() => this.#face === face && this.#set({ noDetector: !face.detecting }), 6000);
    } catch {
      this.#face?.stop();
      this.#face = null;
      this.#set({ camera: 'off', problem: 'The camera was not allowed, or is in use.' });
    }
    this.#sync();
  }

  async setSharing(on: boolean): Promise<void> {
    const self = this.#meeting?.self;
    if (!self) return;
    try {
      if (on) {
        await self.enableScreenShare();
        const video = (self as unknown as Participant).screenShareTracks?.video;
        // Text and lines, not motion: keep it sharp at a low frame rate.
        if (video) video.contentHint = 'detail';
      } else await self.disableScreenShare();
      this.#set({ sharing: on });
    } catch {
      this.#set({ sharing: false });
    }
    this.#sync();
  }

  /** Recentre my picture on my face now. */
  reframe(): void {
    this.#face?.reframe();
  }

  /** Follow me (one slow move when I leave the middle), or keep my picture still until Reframe. */
  setFollow(on: boolean): void {
    this.#follow = on;
    this.#face?.setFollow(on);
  }

  setSameRoom(sameRoom: boolean): void {
    this.#set({ sameRoom });
    this.#applyMutes();
  }

  /** Stops (or starts again) playing one person's voice on this page only. They are not told, and others still hear them. */
  setPersonMuted(personId: string, muted: boolean): void {
    const mutedByMe = new Set(this.#state.mutedByMe);
    if (muted) mutedByMe.add(personId);
    else mutedByMe.delete(personId);
    this.#set({ mutedByMe });
    this.#applyMutes();
  }

  /** Each voice is silent here when we sit in the same room, or when this viewer muted that person. */
  #applyMutes(): void {
    for (const [peerId, el] of this.#audio) {
      const personId = this.#state.people.find((p) => p.peerId === peerId)?.personId;
      el.muted = this.#state.sameRoom || (personId !== undefined && this.#state.mutedByMe.has(personId));
    }
  }

  #spoke(peerId: string): void {
    const p = this.#people().find((x) => x.peerId === peerId);
    if (!p) return;
    this.#lastSpoke.set(p.personId, performance.now());
    this.#speaking();
  }

  #speaking(): void {
    const now = performance.now();
    const speaking = speakingNow(this.#lastSpoke, now);
    for (const id of this.#levelSpeaking) speaking.add(id);
    if (speaking.size > 0) this.#lastVoice = now;
    const same = speaking.size === this.#state.speaking.size && [...speaking].every((s) => this.#state.speaking.has(s));
    if (!same) this.#set({ speaking });
    clearTimeout(this.#speakTimer);
    // While someone is speaking, look again soon to let the ring go; nothing runs once everyone is quiet.
    if ([...this.#lastSpoke.values()].some((at) => now - at < 900)) this.#speakTimer = setTimeout(() => this.#speaking(), 300);
  }

  // A huddle forgotten in a background tab: left after a while hidden with nobody speaking (`awayTooLong`). Hidden
  // tabs run timers once a minute at most, which is plenty here.
  #onVisibility = (): void => {
    if (document.visibilityState === 'hidden') {
      this.#hiddenSince ??= performance.now();
      return;
    }
    this.#hiddenSince = null;
    if (this.#leftAway) {
      this.#leftAway = false;
      this.#set({ notice: 'You left the huddle while you were away.' });
    }
  };

  #watchAway(): void {
    this.#unwatchAway();
    this.#hiddenSince = document.visibilityState === 'hidden' ? performance.now() : null;
    document.addEventListener('visibilitychange', this.#onVisibility);
    this.#awayTimer = setInterval(() => {
      if (this.#state.status !== 'joined') return;
      const floating = !!(window as unknown as { documentPictureInPicture?: { window: Window | null } }).documentPictureInPicture?.window;
      if (!awayTooLong({ hiddenSince: this.#hiddenSince, lastVoice: this.#lastVoice, floating, now: performance.now() })) return;
      void this.leave().then(() => {
        // Told when they look again; the listener is put back for that one message.
        this.#leftAway = true;
        document.addEventListener('visibilitychange', this.#onVisibility, { once: true });
      });
    }, 30_000);
  }

  #unwatchAway(): void {
    clearInterval(this.#awayTimer);
    this.#awayTimer = undefined;
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.#hiddenSince = null;
  }

  /** The output device's name, for telling speakers from headphones. Browsers that do not say (Safari) leave it out. */
  #output = '';
  #onDevices = (): void => void this.#readOutput(false);

  async #readOutput(joining: boolean): Promise<void> {
    try {
      const outputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
      const used = outputs.find((d) => d.deviceId === 'default') ?? outputs[0];
      this.#output = used?.label ?? '';
    } catch {
      this.#output = '';
    }
    const speakers = onSpeakers(this.#output) === true;
    const was = this.#echo.speakers;
    this.#echo = { ...this.#echo, speakers };
    if (speakers && (!was || joining) && this.#state.people.length > 1) this.#set({ notice: 'You are on speakers, so your microphone pauses while others talk. Headphones give you a full conversation.' });
  }

  /** Unused players for voices, each started inside the join click (see `join`). */
  #players: HTMLAudioElement[] = [];
  #waitingForTouch = false;

  #unlockedPlayer(): HTMLAudioElement {
    const el = document.createElement('audio');
    el.autoplay = true;
    el.srcObject = new MediaStream();
    void el.play().catch(() => undefined);
    return el;
  }

  #playOnNextTouch(): void {
    if (this.#waitingForTouch) return;
    this.#waitingForTouch = true;
    const go = (): void => {
      this.#waitingForTouch = false;
      window.removeEventListener('pointerdown', go, true);
      window.removeEventListener('keydown', go, true);
      for (const el of this.#audio.values()) void el.play().catch(() => undefined);
      this.#meter?.resume();
    };
    window.addEventListener('pointerdown', go, true);
    window.addEventListener('keydown', go, true);
  }

  #checkEcho(levels: ReadonlyMap<string, number>, now: number): void {
    const me = this.#me;
    if (!me || this.#state.muted) return;
    let others = 0;
    for (const [id, level] of levels) if (id !== me.personId) others = Math.max(others, level);
    const was = this.#echo.leaking;
    const { state, open } = echoStep(this.#echo, levels.get(me.personId) ?? 0, others, now);
    this.#echo = state;
    if (me.sent.enabled !== open) me.sent.enabled = open;
    if (!was && state.leaking) this.#set({ notice: 'Others were hearing themselves through your speakers. Your microphone now stays quiet while they speak. Headphones avoid this.' });
  }

  /** The notice has been shown. */
  clearNotice(): void {
    if (this.#state.notice) this.#set({ notice: null });
  }

  #people(): HuddlePerson[] {
    const meeting = this.#meeting;
    if (!meeting) return [];
    const self = meeting.self as unknown as Participant;
    const others = (meeting.participants.joined as unknown as { toArray(): Participant[] }).toArray();
    const person = (p: Participant, isSelf: boolean): HuddlePerson => ({
      peerId: p.id,
      personId: p.customParticipantId ?? p.id,
      name: p.name,
      self: isSelf,
      audio: isSelf ? null : p.audioEnabled ? (p.audioTrack ?? null) : null,
      face: isSelf ? (this.#face?.track ?? null) : p.videoEnabled ? (p.videoTrack ?? null) : null,
      screen: p.screenShareEnabled ? (p.screenShareTracks?.video ?? null) : null,
      muted: !p.audioEnabled,
    });
    return [person(self, true), ...others.map((p) => person(p, false))];
  }

  /** Everyone as they are now, and their voices on <audio> elements (the core SDK does not play them). */
  #sync(): void {
    const people = this.#people();
    this.#holder ??= Object.assign(document.createElement('div'), { hidden: true });
    if (!this.#holder.isConnected) document.body.append(this.#holder);
    for (const [peerId, el] of this.#audio) {
      if (!people.some((p) => p.peerId === peerId && p.audio)) {
        el.remove();
        this.#audio.delete(peerId);
      }
    }
    for (const p of people) {
      if (!p.audio) continue;
      let el = this.#audio.get(p.peerId);
      if (!el) {
        el = this.#players.pop() ?? document.createElement('audio');
        el.autoplay = true;
        this.#holder.append(el);
        this.#audio.set(p.peerId, el);
      }
      const current = (el.srcObject as MediaStream | null)?.getAudioTracks()[0];
      if (current !== p.audio) el.srcObject = new MediaStream([p.audio]);
      el.muted = this.#state.sameRoom || this.#state.mutedByMe.has(p.personId);
      // Refused all the same: play on the next click or key anywhere on the page.
      void el.play().catch(() => this.#playOnNextTouch());
    }
    // Each voice measured: everyone else's, and my own microphone while I am not muted.
    const self = this.#meeting?.self as unknown as Participant | undefined;
    const voices = new Map<string, MediaStreamTrack>();
    for (const p of people) if (p.audio) voices.set(p.personId, p.audio);
    const me = people.find((p) => p.self);
    if (me && self?.audioTrack && self.audioEnabled && !this.#state.muted) {
      // Measured on a copy: the echo check may hold the sent track quiet, and must still hear this microphone.
      if (this.#me?.sent !== self.audioTrack) {
        this.#me?.measured.stop();
        this.#me = { personId: me.personId, sent: self.audioTrack, measured: self.audioTrack.clone() };
      }
      voices.set(me.personId, this.#me.measured);
    }
    this.#meter?.set(voices);
    if (this.#meter && !this.#meter.running) this.#playOnNextTouch();
    this.#set({ people });
  }

  /** For checking in a real meeting: who speaks by level and by activeSpeaker, the levels, and the last events. */
  check(): { levels: Record<string, number>; speaking: string[]; activeSpeakerEvents: { at: number; payload: unknown }[]; people: { personId: string; name: string; audio: boolean; self: boolean }[]; echo: Record<string, unknown> } {
    const mic = this.#me?.sent.getSettings() as (MediaTrackSettings & { voiceIsolation?: boolean }) | undefined;
    return {
      // For finding out why someone hears themselves: what this microphone does, and what the echo check sees.
      echo: {
        browser: navigator.userAgent.match(/(Edg|Arc|Chrome|Firefox|Version)\/[\d.]+/g)?.join(' ') ?? navigator.userAgent.slice(0, 80),
        output: this.#output,
        speakers: this.#echo.speakers,
        leaking: this.#echo.leaking,
        ratio: Math.round(this.#echo.ratio * 1000) / 1000,
        best: Math.round(this.#echo.best * 100) / 100,
        held: this.#echo.held,
        sending: this.#me?.sent.enabled ?? null,
        measuring: this.#meter?.running ?? null,
        mic: mic ? { echoCancellation: mic.echoCancellation, noiseSuppression: mic.noiseSuppression, autoGainControl: mic.autoGainControl, sampleRate: mic.sampleRate, channelCount: mic.channelCount, voiceIsolation: mic.voiceIsolation } : null,
      },
      levels: this.#meter?.levels() ?? {},
      speaking: [...this.#state.speaking],
      activeSpeakerEvents: this.#events.slice(-10),
      people: this.#state.people.map((p) => ({ personId: p.personId, name: p.name, audio: p.audio !== null, self: p.self })),
    };
  }
}
