// Turns captures into frames in the log: store the picture, compare it with the version before, append.
// The work runs behind the capture loop, in order, so the simulator moves on to the next screen while
// the last picture is being packed and compared.
import { MAX_FRAMES_AT_ONCE, own, subjectKey, type CanvasState, type ElementRegion, type Frame, type FrameSubject, type Id, type Lane, type Op } from '@avec/protocol';
import { newId } from '../ids.ts';
import type { Store } from '../store.ts';
import { compareStills, statusBarPoints } from './diff.ts';

export interface Capture {
  subject: FrameSubject;
  source: Frame['source'];
  web?: Frame['web'];
  webCapture?: Frame['webCapture'];
  title: string;
  /** The screenshot as the simulator gave it. */
  png: Buffer;
  /** Screen size in points. */
  screen: { width: number; height: number };
  regions: ElementRegion[];
  sourceFile?: string;
  /** Set when the picture is a stitched still of a whole scrolling screen. */
  pinned?: { top: number; bottom: number };
  /** Drawn off screen at another device's size (sizes.ts). */
  sizePreview?: boolean;
}

export class Stills {
  readonly frames: Id[] = [];
  /** Pictures that were the same as the one already shown, and so not logged. */
  unchanged = 0;
  #store: Store;
  #lane: Lane;
  #versionId: Id;
  #tail: Promise<void> = Promise.resolve();
  #failure: unknown;
  #baseline: Id | undefined;

  /** `baseline`: a lane whose newest still of the same subject a frame is compared with when it has no earlier one of its own (a take, against its lane). */
  constructor(store: Store, lane: Lane, versionId: Id, baseline?: Id) {
    this.#store = store;
    this.#lane = lane;
    this.#versionId = versionId;
    this.#baseline = baseline;
  }

  /**
   * Queues one capture. Returns at once. Captures given the same `group`, one after another (the other sizes of one
   * state), go into the log as one entry once the group is complete.
   */
  add(capture: Capture, group?: string): void {
    const capturedAt = Date.now();
    this.#tail = this.#tail.then(async () => {
      try {
        if (![capture.screen.width, capture.screen.height].every(n => Number.isFinite(n) && n > 0)) {
          throw new Error('Capture has no valid screen size. Keep the previous still and retry the capture.');
        }
        const stored = await this.#store.putStill(capture.png);
        // The same picture as the one already shown for this screen, with the same regions: nothing to log. The screen
        // keeps its still from the version that last changed it. Not for a web page: a web lane counts a page as taken
        // only by a frame of the newest version (web.ts), so skipping one would ask for it again without end.
        const shown = capture.source === 'web' ? undefined : own(this.#store.state.frames, own(own(this.#store.state.current, this.#lane.id) ?? {}, subjectKey(capture.subject)));
        if (shown && shown.image.hash === stored.hash && !shown.sizePreview === !capture.sizePreview && shown.source === capture.source
          && JSON.stringify(shown.regions) === JSON.stringify(capture.regions) && JSON.stringify(shown.pinned) === JSON.stringify(capture.pinned)) {
          this.unchanged++;
          return;
        }
        const scale = stored.width / capture.screen.width;
        if (!Number.isFinite(scale) || scale <= 0) throw new Error('Capture has an invalid image scale.');
        const frame: Frame = {
          id: newId('f'), laneId: this.#lane.id, versionId: this.#versionId, subject: capture.subject, source: capture.source, title: capture.title,
          image: { hash: stored.hash, width: stored.width, height: stored.height, scale },
          regions: capture.regions,
          capturedAt,
        };
        if (capture.web) frame.web = capture.web;
        if (capture.webCapture) frame.webCapture = capture.webCapture;
        if (capture.sourceFile) frame.sourceFile = capture.sourceFile;
        if (capture.sizePreview) frame.sizePreview = true;
        if (capture.pinned) {
          frame.viewport = capture.screen;
          frame.pinned = capture.pinned;
        }
        await markChange(this.#store, frame, this.#baseline);
        this.#push(forLog(this.#store, frame), group);
      } catch (error) {
        this.#failure ??= error;
      }
    });
  }

  #held: { group: string; frames: Frame[] } | undefined;

  #push(frame: Frame, group: string | undefined): void {
    if (this.#held && (this.#held.group !== group || this.#held.frames.length === MAX_FRAMES_AT_ONCE)) this.#flush();
    if (group === undefined) return this.#log([frame]);
    (this.#held ??= { group, frames: [] }).frames.push(frame);
  }

  #flush(): void {
    const held = this.#held;
    this.#held = undefined;
    if (held) this.#log(held.frames);
  }

  #log(frames: Frame[]): void {
    try {
      this.#store.append({ kind: 'system' }, grouped(frames));
      this.frames.push(...frames.map((f) => f.id));
    } catch (error) {
      this.#failure ??= error;
    }
  }

  /** Resolves when everything queued so far is in the log, whatever happened to it. */
  settled(): Promise<void> {
    return this.#tail.then(() => this.#flush());
  }

  /** Resolves when everything queued is in the log. Throws the first failure, if there was one. */
  async done(): Promise<Id[]> {
    await this.settled();
    if (this.#failure) throw this.#failure;
    return this.frames;
  }
}

/**
 * The newest still of the same subject from an earlier version of the lane, to compare against. A size preview is
 * compared with a size preview and an exact still with an exact one where the version before has both, so the
 * difference is what changed, not how the picture was taken (a status bar, a stitch).
 */
export function previousFrame(state: CanvasState, frame: Frame): Frame | undefined {
  const key = subjectKey(frame.subject);
  const n = (id: Id) => own(state.versions, id)?.n ?? 0;
  const before = Object.values(state.frames)
    .filter((f) => f.laneId === frame.laneId && f.versionId !== frame.versionId && subjectKey(f.subject) === key && n(f.versionId) < n(frame.versionId))
    .sort((a, b) => n(b.versionId) - n(a.versionId) || b.capturedAt - a.capturedAt);
  const newest = before[0];
  return before.find((f) => f.versionId === newest?.versionId && !f.sizePreview === !frame.sizePreview) ?? newest;
}

/**
 * Sets `frame.change` when the still differs from the same subject in the version before, or, with nothing
 * before it, from the newest still of the same subject in `baseline`.
 */
export async function markChange(store: Store, frame: Frame, baseline?: Id): Promise<void> {
  const before = previousFrame(store.state, frame) ?? (baseline ? own(store.state.frames, store.state.current[baseline]?.[subjectKey(frame.subject)] ?? '') : undefined);
  if (!before || before.image.hash === frame.image.hash) return;
  // A density or capture-chrome upgrade is a new baseline, not an application change.
  if (frame.source === 'web' && (before.image.scale !== frame.image.scale || before.webCapture?.chromeVersion !== frame.webCapture?.chromeVersion)) return;
  const was = store.image(before.image.hash), is = store.image(frame.image.hash);
  if (!was || !is) return;
  const found = await compareStills(was, is, frame.image.scale, frame.source === 'web' ? 0 : statusBarPoints);
  if (found.ratio > 0) frame.change = { fromFrameId: before.id, boxes: found.boxes, ratio: found.ratio };
}

/**
 * A frame as it goes into the log: its regions and change boxes kept beside it (`Frame.details`), so a still's entry
 * stays a few hundred bytes. This Mac's store fills them back in as it reads the entry.
 */
export function forLog(store: Store, frame: Frame): Frame {
  if (!frame.regions.length && !frame.change?.boxes.length) return frame;
  const details = store.putDetails({ regions: frame.regions, boxes: frame.change?.boxes ?? [] });
  return { ...frame, regions: [], ...(frame.change ? { change: { ...frame.change, boxes: [] } } : {}), details };
}

/** One frame as a `frame.captured`; several as one `frames.captured`, with what they share said once. */
export function grouped(frames: Frame[]): Op {
  if (frames.length === 1) return { type: 'frame.captured', frame: frames[0]! };
  // They went into the log together: one moment for all, said once.
  const at = Math.max(...frames.map((f) => f.capturedAt));
  frames = frames.map((f) => ({ ...f, capturedAt: at }));
  const same = <T extends object>(all: T[], key: keyof T) => all[0]![key] !== undefined && all.every((f) => JSON.stringify(f[key]) === JSON.stringify(all[0]![key]));
  const record = (f: object) => f as Record<string, unknown>;
  const common: Record<string, unknown> = {};
  for (const key of new Set(frames.flatMap((f) => Object.keys(f)))) {
    if (key !== 'id' && key !== 'subject' && same(frames.map(record), key)) common[key] = record(frames[0]!)[key];
  }
  const subjects = frames.map((f) => record(f.subject));
  const subject: Record<string, unknown> = {};
  for (const key of new Set(subjects.flatMap((s) => Object.keys(s)))) if (same(subjects, key)) subject[key] = subjects[0]![key];
  common.subject = subject;
  const parts = frames.map((f) => {
    const part: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(f)) if (key !== 'subject' && !(key in common)) part[key] = value;
    const own = Object.fromEntries(Object.entries(record(f.subject)).filter(([key]) => !(key in subject)));
    if (Object.keys(own).length) part.subject = own;
    return part as Partial<Frame>;
  });
  return { type: 'frames.captured', common: common as Partial<Frame>, frames: parts };
}
