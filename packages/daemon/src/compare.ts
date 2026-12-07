// This Mac's stills against its repository's base (docs/PLAN.md "Two people, one project", slice 3). Each of its
// checkouts' newest stills is compared with the base checkout's still of the same subject, whoever's Mac that is, and
// what differs goes up as `frame.compared`. Compared again when the base gets a newer still. Pictures come from the
// room, never code: another Mac's still is read from the room's copy, and this Mac's own is packed the same way first,
// so two equal screens compare equal.
import sharp, { type Sharp } from 'sharp';
import { baseFrameOf, framesOf, MAX_ROOM_PICTURE_BYTES, isBaseFrame, movedRegions, readDetails, subjectKey, type ElementRegion, type Frame, type Id, type LogEntry } from '@avec/protocol';
import { compareStills, statusBarPoints, type Difference } from './capture/diff.ts';
import type { Lanes } from './lanes.ts';
import { roomCopy } from './share.ts';
import type { Store } from './store.ts';

/** What this Mac can read from the room: the shared canvas's pictures and details. */
export interface Room { fromRoom(path: string, limit?: number): Promise<Buffer | undefined> }

/** Pictures and hosts as the room names them: anything else never reaches a URL. */
const HASH = /^[0-9a-f]{32}$/, HOST = /^host_[A-Za-z0-9]{3,40}$/;
/**
 * The most a base picture may be before it is decoded: as tall as the room's copy can be (`roomCopy`, 16383), and
 * no more pixels than a full page of a wide site at 2x (2880 by 16383), so the two decoded pictures stay under about
 * 400 MB together.
 */
const MAX_SIDE = 16383, MAX_PIXELS = 48_000_000;
/** A base picture that could not be had is asked for again this many times, a little later each time. */
const RETRIES = 5, RETRY_MS = 15_000;
/** After a lane moves or is dated, a repository's stills wait this long, so a base that flips is compared once. */
const SETTLE_MS = 3_000;
/** However often lanes keep moving, a repository's stills are compared again at most this long after the first move. */
const SETTLE_MAX_MS = 15_000;
/** Differences kept by the two pictures compared: a base that comes back is not fetched and compared again. */
const KEPT_RESULTS = 500;
/** Pictures marked as never to be had, or waited on, kept at most this many each: the oldest go first. */
const KEPT_MARKS = 500;
/** Trims a kept map or set to `most`, the oldest added first to go. */
export function keep<K>(kept: Set<K> | Map<K, unknown>, most: number, fresh?: K): void {
  // The one just set counts as newest, even when it was there before: a Map or Set keeps a key's first place.
  if (fresh !== undefined && kept.has(fresh)) {
    if (kept instanceof Map) { const value = kept.get(fresh); kept.delete(fresh); kept.set(fresh, value); }
    else { kept.delete(fresh); kept.add(fresh); }
  }
  while (kept.size > most) kept.delete(kept.keys().next().value!);
}

export class Comparisons {
  #queue = new Set<Id>();
  #tries = new Map<Id, number>();
  /** Base pictures the room did not give, until when: stills that share one do not each ask for it again. */
  #missing = new Map<string, number>();
  /** Base pictures that are not ones to read or decode: never asked for again. */
  #never = new Set<string>();
  /** `own hash > base hash` to how they differ, newest last. */
  #results = new Map<string, Difference>();
  /** Repositories whose stills are compared again once lanes settle. */
  #settling = new Map<string, { timer: ReturnType<typeof setTimeout>; since: number }>();
  #timers = new Set<ReturnType<typeof setTimeout>>();
  #running: Promise<void> | undefined;
  #stopped = false;

  private readonly store: Store;
  private readonly lanes: Lanes;
  /** The room of a canvas (a lane's `repo`), through which this Mac reads another Mac's pictures there. */
  private readonly room: (canvasId: string | undefined) => Room | undefined;

  private readonly retryMs: number;
  private readonly settleMs: number;

  constructor(store: Store, lanes: Lanes, room: (canvasId: string | undefined) => Room | undefined, retryMs = RETRY_MS, settleMs = SETTLE_MS) {
    this.store = store;
    this.lanes = lanes;
    this.room = room;
    this.retryMs = retryMs;
    this.settleMs = settleMs;
  }

  /** For `store.subscribe`: which of this Mac's stills to compare (again) after an entry. */
  saw = (entry: LogEntry): void => {
    const state = this.store.state;
    const op = entry.op;
    if (op.type === 'lane.registered' || op.type === 'lane.seen') {
      // A checkout joins its repository, moves branch, or the room dates it or takes its date away: the base may
      // have changed, so every one of this Mac's stills in that repository, again.
      const repo = op.type === 'lane.registered' ? op.lane.repo : state.lanes[op.laneId]?.repo;
      if (repo) this.#settle(repo);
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

  /** A repository's stills, compared again once its lanes have been still a moment: the base as it is then wins. */
  #settle(repo: string): void {
    if (this.#stopped) return;
    const was = this.#settling.get(repo);
    clearTimeout(was?.timer);
    // Each move waits again, but never past the most from the first: lanes that keep moving cannot hold it off.
    const since = was?.since ?? Date.now();
    const wait = Math.max(0, Math.min(this.settleMs, since + this.settleMs * (SETTLE_MAX_MS / SETTLE_MS) - Date.now()));
    const timer = setTimeout(() => {
      this.#settling.delete(repo);
      for (const lane of Object.values(this.store.state.lanes)) if (lane.repo === repo) this.#lane(lane.id);
    }, wait);
    timer.unref?.();
    this.#settling.set(repo, { timer, since });
  }

  /** Every one of this Mac's stills in a repository, as when it starts sharing: those compared with today's base are skipped. */
  sweep(): void {
    for (const lane of Object.values(this.store.state.lanes)) if (lane.repo) this.#lane(lane.id);
  }

  /** Settles once nothing waits to be compared (for tests). */
  async idle(): Promise<void> {
    while (this.#running || this.#settling.size) await (this.#running ?? new Promise((r) => setTimeout(r, this.settleMs)));
  }

  stop(): void {
    this.#stopped = true;
    this.#queue.clear();
    this.#tries.clear();
    this.#missing.clear();
    this.#never.clear();
    this.#results.clear();
    for (const { timer } of this.#settling.values()) clearTimeout(timer);
    this.#settling.clear();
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
    // The base's picture could not be had: nothing is said, and it is asked for again a little later. One that is
    // not a picture this Mac may read or decode is not asked for again.
    if (found === 'later') return this.#later(frameId);
    if (found === 'never') return void this.#tries.delete(frameId);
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

  /**
   * Where the two pictures differ, in points of this Mac's still. `later` when the base's picture can't be had now;
   * `never` when it is not one to ask for or decode (a hash or host that is not one, a picture too large).
   */
  async #difference(frame: Frame, base: Frame): Promise<Difference | 'later' | 'never'> {
    if (frame.image.hash === base.image.hash) return { ratio: 0, boxes: [] };
    // Kept by the host that sent the base's picture as well as its hash: the room cannot check bytes against a hash,
    // so one Mac's bad picture under another's hash spoils only what came from that Mac.
    const from = this.#from(base);
    if (!HASH.test(frame.image.hash) || !HASH.test(base.image.hash) || this.#never.has(from)) return 'never';
    const key = `${frame.image.hash}>${from}`;
    const kept = this.#results.get(key);
    if (kept) return kept;
    const found = await this.#measure(frame, base);
    if (found === 'no host') return 'never';
    if (found === 'never') { this.#never.add(from); keep(this.#never, KEPT_MARKS, from); }
    else if (found !== 'later') {
      this.#results.set(key, found);
      keep(this.#results, KEPT_RESULTS, key);
    }
    return found;
  }

  /** Where a base picture comes from, for the caches: `host/hash`, or `here/hash` for this Mac's own. */
  #from(base: Frame): string {
    return `${this.store.state.lanes[base.laneId]?.host ?? 'here'}/${base.image.hash}`;
  }

  async #measure(frame: Frame, base: Frame): Promise<Difference | 'later' | 'never' | 'no host'> {
    const own = this.store.image(frame.image.hash);
    if (!own) return 'later';
    const skip = frame.source === 'web' ? 0 : statusBarPoints;
    // Both on this Mac (two checkouts here): the originals.
    const local = this.store.image(base.image.hash);
    if (local) return compareStills(local, own, frame.image.scale, skip);
    // Another Mac's: the room's copy of it, and this one packed as the room would keep it.
    const baseHost = this.store.state.lanes[base.laneId]?.host;
    // A host that is not one: not asked for, now or later, but the picture is not marked as bad.
    if (baseHost !== undefined && !HOST.test(baseHost)) return 'no host';
    const from = this.#from(base);
    if ((this.#missing.get(from) ?? 0) > Date.now()) return 'later';
    const bytes = await this.room(this.store.state.lanes[base.laneId]?.repo)?.fromRoom(`images/${base.image.hash}${baseHost ? `?host=${baseHost}` : ''}`, MAX_ROOM_PICTURE_BYTES);
    if (!bytes) { this.#missing.delete(from); this.#missing.set(from, Date.now() + this.retryMs); keep(this.#missing, KEPT_MARKS, from); return 'later'; }
    this.#missing.delete(from);
    // This Mac's own copy first: a fault reading it is this Mac's, never the base picture's.
    let ours: Sharp, want: { width?: number; height?: number };
    try { ours = sharp(await roomCopy(own, frame.image.width)); want = await ours.metadata(); } catch { return 'later'; }
    // Its size first, from the header alone: nothing is decoded that is not the size of this still's copy.
    let theirs: Sharp, size: { width?: number; height?: number };
    try { theirs = sharp(bytes, { limitInputPixels: MAX_PIXELS }); size = await theirs.metadata(); } catch { return 'never'; }
    if (!size.width || !size.height || size.width > MAX_SIDE || size.height > MAX_SIDE || size.width * size.height > MAX_PIXELS) return 'never';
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
    const bytes = await this.room(this.store.state.lanes[frame.laneId]?.repo)?.fromRoom(`details/${frame.details}`, 2_000_000);
    if (!bytes) return undefined;
    try { return (readDetails(JSON.parse(bytes.toString('utf8')), false)?.regions as ElementRegion[] | undefined) ?? undefined; } catch { return undefined; }
  }
}
