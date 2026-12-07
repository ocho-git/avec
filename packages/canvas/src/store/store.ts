// The canvas's copy of the log, replayed into a state. One interface whatever the source.
import { apply, emptyProgress, own, readDetails, emptyState, framesOf, LogGapError, overlayProgress, SLICES, touches, type CanvasState, type FrameDetails, type LogEntry, type Op, type Presence, type Progress, type Slice } from '@avec/protocol';
import { ChatHub } from './chat.ts';
import { ConversationHub } from './conversations.ts';
import type { ChatTarget, ConversationCommand, ConversationResult, SelectedPick } from '@avec/protocol';
import { PresenceHub } from './presence.ts';
import { indexedCache, type LogCache } from './logcache.ts';
import type { LogSource, ProposeResult, SourceHandle, SourceName, SourceSink, SourceStatus, Shown, UploadResult, You } from './source.ts';

export interface Snapshot {
  state: CanvasState;
  /** Goes up whenever the state changed. The state object itself is changed in place. */
  rev: number;
  /**
   * Per part of the state (`touches` in the protocol), goes up when an op changed that part. A view that depends
   * on threads only is redrawn when `revs.threads` moves, not on every still or cursor-free op that arrives.
   */
  revs: Readonly<Record<Slice, number>>;
  source: SourceName | null;
  status: SourceStatus;
  imageBase: string;
  /**
   * Lanes with an idle agent session waiting for comments. `all` for a source with no agents to ask (the
   * fixture), null while not known. Not part of the log, so kept beside the state.
   */
  listening: readonly string[] | 'all' | null;
  /** Macs connected now (the room says); null while not known, and always on this Mac's own page. */
  online: readonly string[] | null;
  /** On this Mac's own page while it shares: which Mac this is, and its owner in the room. */
  you: You | null;
  /** The last place this Mac's agent asked the page to show, numbered so the same place twice still moves it. */
  shown?: Shown & { n: number };
  /** Projects of this Mac whose Claude chat does not report, and whether the Fix ran (its chat must be restarted). */
  reporting?: Record<string, 'silent' | 'restart'>;
  /** Projects of this Mac whose simulator waits to restart after a hot reload stopped the preview host. */
  stoppedSims?: Record<string, true>;
  /** Each linked Claude chat's status line words, by lane. */
  chatWords?: Record<string, string[]>;
}

const allRevs = (n: number): Record<Slice, number> => Object.fromEntries(SLICES.map((s) => [s, n])) as Record<Slice, number>;
const bump = (revs: Readonly<Record<Slice, number>>, slices: Iterable<Slice>): Record<Slice, number> => {
  const next = { ...revs };
  for (const slice of slices) next[slice]++;
  return next;
};

export class CanvasStore {
  /** Where the log is kept in the browser between visits; undefined where it cannot be. */
  private readonly cache: LogCache | undefined;
  constructor(options: { cache?: LogCache | null } = {}) {
    this.cache = options.cache === undefined ? indexedCache() : (options.cache ?? undefined);
  }
  private state = emptyState();
  /** The kept log this page reads and adds to, and the name of the log it came from. */
  private kept: {
    key: string;
    logId?: string;
    /** Who it is kept for, as the welcome named them. */
    person?: string;
    /** Read from the browser and not shown yet: drawn only once the welcome names the same person and log. */
    pending?: LogEntry[];
    /** A room that names nobody (an older one): nothing is kept for it. */
    room: boolean;
  } | undefined;
  /** Where delivery and captures stand, as last said beside the log. Laid over the state as `work` and `captures`. */
  private progress: Progress = emptyProgress();
  private snapshot: Snapshot = { state: this.state, rev: 0, revs: allRevs(0), source: null, status: 'connecting', imageBase: '', listening: null, online: null, you: null };
  private readonly listeners = new Set<() => void>();
  private handle: SourceHandle | null = null;
  private stopCurrent: (() => void) | null = null;
  /** Other people on a shared canvas. Beside the log, never in it. */
  readonly presence = new PresenceHub();
  /** A lane's conversation with its agent, while the page has it open. Beside the log, never in it. */
  readonly chat = new ChatHub();
  readonly conversations = new ConversationHub();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): Snapshot => this.snapshot;

  private set(patch: Partial<Snapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  /**
   * Takes entries in order. Entries we already have are skipped. Returns false on a gap,
   * leaving the state at the last entry that fitted.
   */
  private take(entries: readonly LogEntry[]): boolean {
    let changed = false;
    let fits = true;
    const touched = new Set<Slice>();
    const applied: LogEntry[] = [];
    for (const entry of entries) {
      if (entry.seq <= this.state.seq) continue;
      try {
        apply(this.state, entry);
        changed = true;
        for (const slice of touches(entry.op)) touched.add(slice);
        applied.push(entry);
      } catch (error) {
        if (!(error instanceof LogGapError)) throw error;
        fits = false;
        break;
      }
    }
    if (changed) {
      this.fillDetails(applied);
      // An old log's progress entries never win over newer live progress.
      overlayProgress(this.state, this.progress);
      this.set({ rev: this.snapshot.rev + 1, revs: bump(this.snapshot.revs, touched) });
      if (this.kept && this.cache && !this.reading && (!this.kept.room || this.kept.person)) this.cache.append(this.kept.key, this.kept.logId, applied, this.kept.person);
    }
    return fits;
  }

  /** A still's details by their hash, fetched once (`Frame.details`). */
  private readonly details = new Map<string, Promise<FrameDetails | undefined>>();
  private detailsArrived: ReturnType<typeof setTimeout> | undefined;

  /**
   * Stills whose regions and change boxes are kept beside the log get them from `/details/<hash>`, and are shown
   * with them once they come. Until then a still has no regions: it shows, but nothing on it can be pinned to yet.
   */
  private fillDetails(entries: readonly LogEntry[], tries = 3): void {
    const state = this.state;
    for (const entry of entries) for (const logged of framesOf(entry.op)) {
      const hash = own(state.frames, logged.id)?.details;
      if (!hash || own(state.frames, logged.id)!.regions.length) continue;
      let got = this.details.get(hash);
      if (!got) {
        // Checked as the log checks a frame's regions, whoever sent them: a bad file gives the still no regions.
        got = fetch(`${this.snapshot.imageBase}/details/${hash}`).then((r) => (r.ok ? r.json() : undefined)).then((v) => readDetails(v) as FrameDetails | undefined).catch(() => undefined);
        this.details.set(hash, got);
      }
      void got.then((details) => {
        if (this.state !== state) return; // Another canvas since.
        if (!details || !Array.isArray(details.regions)) {
          // Not there yet (its Mac may still be sending it): asked again in a while.
          this.details.delete(hash);
          if (tries > 1) setTimeout(() => { if (this.state === state) this.fillDetails([entry], tries - 1); }, 5000);
          return;
        }
        const frame = own(state.frames, logged.id);
        if (!frame || frame.regions.length) return;
        state.frames[logged.id] = { ...frame, regions: details.regions, ...(frame.change ? { change: { ...frame.change, boxes: Array.isArray(details.boxes) ? details.boxes : [] } } : {}) };
        // Many come at once after a change: one redraw for all that came within a moment.
        this.detailsArrived ??= setTimeout(() => {
          this.detailsArrived = undefined;
          if (this.state === state) this.set({ rev: this.snapshot.rev + 1, revs: bump(this.snapshot.revs, new Set<Slice>(['frames'])) });
        }, 50);
      });
    }
  }

  /** Starts reading from `source`, dropping whatever was read from another. */
  use(source: LogSource, onStatus?: (status: SourceStatus) => void): void {
    this.stopCurrent?.();
    this.presence.reset();
    this.state = emptyState();
    this.progress = emptyProgress();
    this.set({ state: this.state, rev: this.snapshot.rev + 1, revs: bump(this.snapshot.revs, SLICES), source: source.name, status: 'connecting', imageBase: source.imageBase, listening: source.name === 'fixture' ? 'all' : null, online: null, you: null });
    let live = true;
    const sink: SourceSink = {
      // Hello asks from the end of what is kept, though it is not shown until the welcome says whose it is.
      seq: () => this.state.seq || (this.kept?.pending?.at(-1)?.seq ?? 0),
      knownLogId: () => this.kept?.logId,
      welcomed: ({ person, logId }) => {
        const kept = this.kept;
        if (!live || !kept) return 'none';
        const pending = kept.pending;
        delete kept.pending;
        // A room must name the person: one that does not (an older room) gets nothing kept for it.
        const sameLog = kept.logId === undefined || kept.logId === logId;
        const ok = sameLog && kept.person === person && (!kept.room || person !== undefined);
        if (!ok && pending) this.cache?.clear(kept.key);
        kept.person = person;
        if (logId !== undefined) kept.logId = logId;
        if (!pending) return 'none';
        if (!ok) return 'dropped';
        this.reading = true;
        try {
          if (!this.take(pending)) { this.state = emptyState(); this.cache?.clear(kept.key); this.set({ state: this.state, rev: this.snapshot.rev + 1, revs: bump(this.snapshot.revs, SLICES) }); return 'dropped'; }
        } finally {
          this.reading = false;
        }
        return 'kept';
      },
      logIdIs: (logId) => {
        if (!live || !this.kept || this.kept.logId === logId) return;
        // What is kept came from no named log (an older page) or another one: start the kept copy afresh.
        if (this.kept.logId !== undefined) this.cache?.clear(this.kept.key);
        this.kept.logId = logId;
      },
      entries: (entries) => (live ? this.take(entries) : true),
      reset: () => {
        if (!live) return;
        if (this.kept) { this.cache?.clear(this.kept.key); delete this.kept.logId; }
        this.conversations.reset();
        this.state = emptyState();
        this.set({ state: this.state, rev: this.snapshot.rev + 1, revs: bump(this.snapshot.revs, SLICES) });
      },
      status: (status) => {
        if (!live) return;
        // Refused, or never reached: what this browser kept of the canvas goes, whoever it was kept for.
        if (status === 'failed' && this.kept) { this.cache?.clear(this.kept.key); delete this.kept.pending; }
        // Connected again: ask again for the conversation that was open.
        if (status === 'ready' && this.snapshot.status !== 'ready' && this.chat.want) this.handle?.sendChat?.(this.chat.want);
        if (status === 'ready' && this.snapshot.status !== 'ready') this.handle?.sendConversations?.(this.conversations.targets);
        if (status !== this.snapshot.status) this.set({ status });
        onStatus?.(status);
      },
      listening: (lanes) => {
        if (!live || source.name === 'fixture') return;
        const now = this.snapshot.listening;
        const same = lanes === null ? now === null : Array.isArray(now) && now.length === lanes.length && lanes.every((l) => now.includes(l));
        if (!same) this.set({ listening: lanes ? [...lanes] : null });
      },
      progress: (progress) => {
        if (!live) return;
        // Laid over what the log says: a Mac from before this still writes progress into the log, and the newer wins.
        // What was said before and is not said now (a Mac that left, a capture that is over) goes.
        for (const key of Object.keys(this.progress.work)) if (!(key in progress.work) && this.state.work?.[key] === this.progress.work[key]) delete this.state.work![key];
        for (const key of Object.keys(this.progress.captures)) if (!(key in progress.captures) && this.state.captures?.[key] === this.progress.captures[key]) delete this.state.captures![key];
        this.progress = progress;
        overlayProgress(this.state, progress);
        this.set({ rev: this.snapshot.rev + 1, revs: bump(this.snapshot.revs, ['progress']) });
      },
      chatStatus: (laneId, words) => {
        const next = { ...(this.snapshot.chatWords ?? {}) };
        if (words) next[laneId] = words; else delete next[laneId];
        this.set({ chatWords: next });
      },
      reporting: (laneId, state) => {
        const next = { ...(this.snapshot.reporting ?? {}) };
        if (state) next[laneId] = state; else delete next[laneId];
        this.set({ reporting: next });
      },
      simulatorStopped: (laneId, stopped) => {
        const next = { ...(this.snapshot.stoppedSims ?? {}) };
        if (stopped) next[laneId] = true; else delete next[laneId];
        this.set({ stoppedSims: next });
      },
      show: (target) => {
        if (live) this.set({ shown: { ...target, n: (this.snapshot.shown?.n ?? 0) + 1 } });
      },
      hosts: (online) => {
        if (!live) return;
        const now = this.snapshot.online;
        const same = online === null ? now === null : now !== null && now.length === online.length && online.every((h) => now.includes(h));
        if (!same) this.set({ online: online ? [...online] : null });
      },
      people: (event) => {
        if (!live) return;
        if (event.t === 'here') this.presence.here(event.you, event.people);
        else if (event.t === 'presence') this.presence.presence(event.conn, event.person, event.presence);
        else if (event.t === 'left') this.presence.left(event.conn);
        else this.presence.reset();
      },
      chat: (laneId, items, reset, closed) => {
        if (live) this.chat.receive(laneId, items, reset, closed);
      },
      conversation: (update) => { if (live) this.conversations.receive(update); },
      you: (you) => {
        if (!live) return;
        if (JSON.stringify(you) !== JSON.stringify(this.snapshot.you)) this.set({ you });
      },
    };
    let handle: SourceHandle | null = null;
    const begin = () => {
      if (!live) return;
      handle = source.start(sink);
      this.handle = handle;
    };
    this.stopCurrent = () => {
      live = false;
      if (handle && this.handle === handle) this.handle = null;
      handle?.stop();
    };
    // The log kept in this browser from an earlier visit, first: then the other side is asked only for what is new.
    // Nothing of it is shown before the welcome names the same person and log (`welcomed`).
    this.kept = this.cache && source.cacheKey ? { key: source.cacheKey, room: source.name === 'room' } : undefined;
    if (!this.kept || !this.cache) return begin();
    const kept = this.kept;
    // A short wait at most: a browser slow to read its own copy must not hold up the connection.
    const slow = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500));
    void Promise.race([this.cache.load(kept.key), slow]).then((log) => {
      if (!live || !log?.entries.length) return;
      kept.pending = log.entries;
      if (log.logId) kept.logId = log.logId;
      if (log.person) kept.person = log.person;
    }).catch(() => undefined).finally(begin);
  }

  /** True while the kept log is being read back: what is read is not written again. */
  private reading = false;

  /** Stops reading from the current source. */
  stop(): void {
    this.stopCurrent?.();
    this.stopCurrent = null;
  }

  /** Tries each source in turn and stays with the first that works. */
  useFirst(sources: readonly LogSource[]): void {
    const [first, ...rest] = sources;
    if (!first) return;
    this.use(first, (status) => {
      if (status === 'failed' && rest.length > 0) this.useFirst(rest);
    });
  }

  /** Asks whoever holds the log to append an op. */
  propose(op: Op): Promise<ProposeResult> {
    if (!this.handle) return Promise.resolve({ ok: false, reason: 'Not connected.' });
    return this.handle.propose(op);
  }

  /** What the owner has selected on a lane, in words: this Mac's chat gets it with its next prompt. */
  select(laneId: string, pick: SelectedPick | null): void {
    this.handle?.sendSelected?.(laneId, pick);
  }

  /** Whether this page is this Mac's owner's own, not the viewer beside a chat. */
  ownerPage(): boolean {
    return this.handle?.ownerPage?.() ?? false;
  }

  /** Opens a lane's conversation with its agent (null: closes it). */
  openChat(laneId: string | null): void {
    this.chat.open(laneId);
    this.handle?.sendChat?.(laneId);
  }

  openConversations(targets: ChatTarget[]): void {
    this.conversations.targets = targets;
    this.handle?.sendConversations?.(targets);
  }
  conversationCommand(command: ConversationCommand): Promise<ConversationResult> {
    return this.handle?.conversationCommand?.(command) ?? Promise.resolve({ id: command.id, ok: false, reason: 'This canvas is not connected to an updated Avec daemon.' });
  }

  /** Tells others on a shared canvas where we are. */
  sendInView(laneId: string, keys: string[]): void {
    this.handle?.sendInView?.(laneId, keys);
  }

  sendPresence(presence: Presence): boolean {
    return this.handle?.sendPresence?.(presence) ?? false;
  }

  /** Stores a picture with whoever holds the log. */
  upload(file: Blob): Promise<UploadResult> {
    if (!this.handle) return Promise.resolve({ ok: false, reason: 'Not connected.' });
    return this.handle.upload(file);
  }

  close(): void {
    this.stopCurrent?.();
    this.stopCurrent = null;
  }
}
