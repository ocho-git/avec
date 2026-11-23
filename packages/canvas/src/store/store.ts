// The canvas's copy of the log, replayed into a state. One interface whatever the source.
import { apply, emptyState, LogGapError, type CanvasState, type LogEntry, type Op } from '@avec/protocol';
import type { LogSource, ProposeResult, SourceHandle, SourceName, SourceSink, SourceStatus, UploadResult } from './source.ts';

export interface Snapshot {
  state: CanvasState;
  /** Goes up whenever the state changed. The state object itself is changed in place. */
  rev: number;
  source: SourceName | null;
  status: SourceStatus;
  imageBase: string;
}

export class CanvasStore {
  private state = emptyState();
  private snapshot: Snapshot = { state: this.state, rev: 0, source: null, status: 'connecting', imageBase: '' };
  private readonly listeners = new Set<() => void>();
  private handle: SourceHandle | null = null;
  private stopCurrent: (() => void) | null = null;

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
    for (const entry of entries) {
      if (entry.seq <= this.state.seq) continue;
      try {
        apply(this.state, entry);
        changed = true;
      } catch (error) {
        if (!(error instanceof LogGapError)) throw error;
        fits = false;
        break;
      }
    }
    if (changed) this.set({ rev: this.snapshot.rev + 1 });
    return fits;
  }

  /** Starts reading from `source`, dropping whatever was read from another. */
  use(source: LogSource, onStatus?: (status: SourceStatus) => void): void {
    this.stopCurrent?.();
    this.state = emptyState();
    this.set({ state: this.state, rev: this.snapshot.rev + 1, source: source.name, status: 'connecting', imageBase: source.imageBase });
    let live = true;
    const sink: SourceSink = {
      seq: () => this.state.seq,
      entries: (entries) => (live ? this.take(entries) : true),
      reset: () => {
        if (!live) return;
        this.state = emptyState();
        this.set({ state: this.state, rev: this.snapshot.rev + 1 });
      },
      status: (status) => {
        if (!live) return;
        if (status !== this.snapshot.status) this.set({ status });
        onStatus?.(status);
      },
    };
    const handle = source.start(sink);
    this.handle = handle;
    this.stopCurrent = () => {
      live = false;
      if (this.handle === handle) this.handle = null;
      handle.stop();
    };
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
