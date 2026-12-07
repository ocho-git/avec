// This Mac's stills against its repository's base (docs/PLAN.md "Two people, one project", slice 3). Each of its
// checkouts' newest stills is compared with the base checkout's still of the same subject, whoever's Mac that is, and
// what differs goes up as `frame.compared`. Compared again when the base gets a newer still. Pictures come from the
// room, never code: another Mac's still is read from the room's copy, and this Mac's own is packed the same way first,
// so two equal screens compare equal.
import sharp, { type Sharp } from 'sharp';
import { baseFrameOf, framesOf, isBaseFrame, movedRegions, readDetails, subjectKey, type ElementRegion, type Frame, type Id, type LogEntry } from '@avec/protocol';
import { compareStills, statusBarPoints, type Difference } from './capture/diff.ts';
import type { Lanes } from './lanes.ts';
import { roomCopy } from './share.ts';
import type { Store } from './store.ts';

/** What this Mac can read from the room: the shared canvas's pictures and details. */
export interface Room { fromRoom(path: string, limit?: number): Promise<Buffer | undefined> }

/** Pictures and hosts as the room names them: anything else never reaches a URL. */
const HASH = /^[0-9a-f]{32}$/, HOST = /^host_[A-Za-z0-9]{3,40}$/;
/** The most a base picture may be, in pixels each way, before it is decoded. */
const MAX_SIDE = 8192;
/** A base picture that could not be had is asked for again this many times, a little later each time. */
const RETRIES = 5, RETRY_MS = 15_000;

export class Comparisons {
  #queue = new Set<Id>();
  #tries = new Map<Id, number>();
  #timers = new Set<ReturnType<typeof setTimeout>>();
  #running: Promise<void> | undefined;
  #stopped = false;

  private readonly store: Store;
  private readonly lanes: Lanes;
  private readonly room: () => Room | undefined;

  private readonly retryMs: number;

  constructor(store: Store, lanes: Lanes, room: () => Room | undefined, retryMs = RETRY_MS) {
    this.store = store;
    this.lanes = lanes;
    this.room = room;
    this.retryMs = retryMs;
  }

  /** For `store.subscribe`: which of this Mac's stills to compare (again) after an entry. */
  saw = (entry: LogEntry): void => {
    const state = this.store.state;
    const op = entry.op;
    if (op.type === 'lane.registered') {
      // A checkout joins its repository, or the base changes: every one of this Mac's stills in it, again.
      if (op.lane.repo) for (const lane of Object.values(state.lanes)) if (lane.repo === op.lane.repo) this.#lane(lane.id);
      return;
    }
    for (const frame of framesOf(op)) {
      const lane = state.lanes[frame.laneId];
      if (!lane?.repo) continue;
      if (isBaseFrame(state, frame)) {
        // The base's newer still: this Mac's stills of the same subject, in every other checkout of the repository.
        for (const other of Object.values(state.lanes)) {
          if (other.repo !== lane.repo || other.id === lane.id || !this.#mine(other.id)) continue;
          const id = state.current[other.id]?.[subjectKey(frame.subject)];
          if (id) this.#add(id);
        }
      } else if (this.#mine(lane.id)) this.#add(frame.id);
    }
  };

  /** Every one of this Mac's stills in a repository, as when it starts sharing: those compared with today's base are skipped. */
  sweep(): void {
    for (const lane of Object.values(this.store.state.lanes)) if (lane.repo) this.#lane(lane.id);
  }

  /** Settles once nothing waits to be compared (for tests). */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  stop(): void {
    this.#stopped = true;
    this.#queue.clear();
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  #mine(laneId: Id): boolean {
    const lane = this.store.state.lanes[laneId];
    return !!lane && this.lanes.isLocal(lane) && !lane.retiredAt;
  }

  #lane(laneId: Id): void {
    if (!this.#mine(laneId)) return;
    for (const id of Object.values(this.store.state.current[laneId] ?? {})) this.#add(id);
  }

  #add(frameId: Id): void {
    if (this.#stopped) return;
    this.#queue.add(frameId);
    this.#running ??= this.#drain().finally(() => { this.#running = undefined; });
  }

  async #drain(): Promise<void> {
    while (this.#queue.size && !this.#stopped) {
      const id = this.#queue.values().next().value!;
      this.#queue.delete(id);
      try { await this.#compare(id); } catch (error) { console.error(`${new Date().toISOString()} comparing still ${id} with its base failed:`, error instanceof Error ? error.message : error); }
    }
  }

  async #compare(frameId: Id): Promise<void> {
    const state = this.store.state;
    const frame = state.frames[frameId];
    if (!frame || !this.#mine(frame.laneId)) return;
    // Only the newest of its subject: an older one no row shows.
    if (state.current[frame.laneId]?.[subjectKey(frame.subject)] !== frame.id) return;
    const base = baseFrameOf(state, frame);
    if (!base || state.compared?.[frame.id]?.baseFrameId === base.id) return;
    const found = await this.#difference(frame, base);
    if (this.#stopped) return;
    // The base's picture could not be had: nothing is said, and it is asked for again a little later.
    if (!found) return this.#later(frameId);
    this.#tries.delete(frameId);
    // Regions not known on either side (details not up yet, an older Mac): unknown, so the pixels alone say.
    const [mine, theirs] = [await this.#regions(frame), await this.#regions(base)];
    const moved = mine && theirs ? movedRegions(mine, theirs).slice(0, 200) : null;
    // Said only if the base is still the one compared with.
    if (baseFrameOf(this.store.state, frame)?.id !== base.id) return;
    this.store.append({ kind: 'system' }, { type: 'frame.compared', laneId: frame.laneId, frameId: frame.id, baseFrameId: base.id, ratio: found.ratio, boxes: found.boxes.slice(0, 200), moved });
  }

  #later(frameId: Id): void {
    const n = (this.#tries.get(frameId) ?? 0) + 1;
    if (n > RETRIES) return void this.#tries.delete(frameId);
    this.#tries.set(frameId, n);
    const timer = setTimeout(() => { this.#timers.delete(timer); this.#add(frameId); }, this.retryMs * n);
    timer.unref?.();
    this.#timers.add(timer);
  }

  /** Where the two pictures differ, in points of this Mac's still. Undefined when the base's picture can't be had. */
  async #difference(frame: Frame, base: Frame): Promise<Difference | undefined> {
    if (frame.image.hash === base.image.hash) return { ratio: 0, boxes: [] };
    if (!HASH.test(frame.image.hash) || !HASH.test(base.image.hash)) return undefined;
    const own = this.store.image(frame.image.hash);
    if (!own) return undefined;
    const skip = frame.source === 'web' ? 0 : statusBarPoints;
    // Both on this Mac (two checkouts here): the originals.
    const local = this.store.image(base.image.hash);
    if (local) return compareStills(local, own, frame.image.scale, skip);
    // Another Mac's: the room's copy of it, and this one packed as the room would keep it.
    const baseHost = this.store.state.lanes[base.laneId]?.host;
    if (baseHost !== undefined && !HOST.test(baseHost)) return undefined;
    const bytes = await this.room()?.fromRoom(`images/${base.image.hash}${baseHost ? `?host=${baseHost}` : ''}`, 8_000_000);
    if (!bytes) return undefined;
    const ours = sharp(await roomCopy(own, frame.image.width));
    // Its size first, from the header alone: nothing is decoded that is not the size of this still's copy.
    let theirs: Sharp, size: { width?: number; height?: number }, want: { width?: number; height?: number };
    try { theirs = sharp(bytes, { limitInputPixels: MAX_SIDE * MAX_SIDE }); size = await theirs.metadata(); want = await ours.metadata(); } catch { return undefined; }
    if (!size.width || !size.height || size.width > MAX_SIDE || size.height > MAX_SIDE) return undefined;
    // Another size is another screen: changed all over, without decoding it.
    if (size.width !== want.width || size.height !== want.height) return { ratio: 1, boxes: [{ x: 0, y: 0, width: frame.image.width, height: frame.image.height }] };
    return compareStills(theirs, ours, frame.image.scale, skip);
  }

  /** A still's element regions: in the log, kept beside it here, or read from the room. Undefined when not known. */
  async #regions(frame: Frame): Promise<ElementRegion[] | undefined> {
    if (frame.regions.length) return frame.regions;
    if (!frame.details || !HASH.test(frame.details)) return undefined;
    const here = this.store.details(frame.details);
    if (here) return here.regions;
    const bytes = await this.room()?.fromRoom(`details/${frame.details}`, 2_000_000);
    if (!bytes) return undefined;
    try { return (readDetails(JSON.parse(bytes.toString('utf8')), false)?.regions as ElementRegion[] | undefined) ?? undefined; } catch { return undefined; }
  }
}
