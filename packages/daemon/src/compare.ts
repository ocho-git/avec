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

export class Comparisons {
  #queue = new Set<Id>();
  #running: Promise<void> | undefined;
  #stopped = false;

  private readonly store: Store;
  private readonly lanes: Lanes;
  private readonly room: () => Room | undefined;

  constructor(store: Store, lanes: Lanes, room: () => Room | undefined) {
    this.store = store;
    this.lanes = lanes;
    this.room = room;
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
    if (!found || this.#stopped) return;
    const moved = movedRegions(await this.#regions(frame), await this.#regions(base));
    // Said only if the base is still the one compared with.
    if (baseFrameOf(this.store.state, frame)?.id !== base.id) return;
    this.store.append({ kind: 'system' }, { type: 'frame.compared', laneId: frame.laneId, frameId: frame.id, baseFrameId: base.id, ratio: found.ratio, boxes: found.boxes.slice(0, 200), moved: moved.slice(0, 200) });
  }

  /** Where the two pictures differ, in points of this Mac's still. Undefined when the base's picture can't be had. */
  async #difference(frame: Frame, base: Frame): Promise<Difference | undefined> {
    if (frame.image.hash === base.image.hash) return { ratio: 0, boxes: [] };
    const own = this.store.image(frame.image.hash);
    if (!own) return undefined;
    const skip = frame.source === 'web' ? 0 : statusBarPoints;
    // Both on this Mac (two checkouts here): the originals.
    const local = this.store.image(base.image.hash);
    if (local) return compareStills(local, own, frame.image.scale, skip);
    // Another Mac's: the room's copy of it, and this one packed as the room would keep it.
    const baseHost = this.store.state.lanes[base.laneId]?.host;
    const bytes = await this.room()?.fromRoom(`images/${base.image.hash}${baseHost ? `?host=${encodeURIComponent(baseHost)}` : ''}`);
    if (!bytes) return undefined;
    let theirs: Sharp;
    try { theirs = sharp(bytes, { limitInputPixels: 100_000_000 }); await theirs.metadata(); } catch { return undefined; }
    const ours = sharp(await roomCopy(own, frame.image.width));
    return compareStills(theirs, ours, frame.image.scale, skip);
  }

  /** A still's element regions: in the log, kept beside it here, or read from the room. */
  async #regions(frame: Frame): Promise<ElementRegion[]> {
    if (frame.regions.length || !frame.details) return frame.regions;
    const here = this.store.details(frame.details);
    if (here) return here.regions;
    const bytes = await this.room()?.fromRoom(`details/${frame.details}`, 2_000_000);
    if (!bytes) return [];
    try { return (readDetails(JSON.parse(bytes.toString('utf8')), false)?.regions ?? []) as ElementRegion[]; } catch { return []; }
  }
}
