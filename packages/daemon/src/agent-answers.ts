// What build_app and capture_screens answer when several chats edit one app at once: never "do it again".
//
// build_app is answered once per tree of the live folder (a snapshot at the call, about 60 ms): a chat whose tree is the
// one a build is running for, or has just built, joins that build or gets its answer; any other tree builds. capture_screens waits, for a while, on Avec's own round for the version
// as it is now (the one that takes only the screens the change touches), and says it is still coming after that.

/**
 * One build_app answer per tree of the live folder: a chat asking while a build of exactly its tree runs joins it, and
 * one asking again with nothing changed since a build that passed gets that answer. A tree that changed in any way (an
 * edit of its own mid-turn, another chat's) is built again. `started` is told the tree the build reads as it starts.
 */
export class OncePerTree<T extends { ok: boolean; tree?: string }> {
  #last = new Map<string, { tree: string; answer: Promise<T>; done?: T }>();

  run(key: string, tree: string, build: (started: (tree: string) => void) => Promise<T>): Promise<T & { reused?: boolean; newer?: boolean }> {
    const say = (answer: T, reused: boolean) => ({ ...answer, ...(reused ? { reused: true } : {}), ...(answer.tree && answer.tree !== tree ? { newer: true } : {}) });
    const last = this.#last.get(key);
    if (last && last.tree === tree && (!last.done || last.done.ok)) return last.answer.then((answer) => say(answer, true));
    const entry: { tree: string; answer: Promise<T>; done?: T } = { tree, answer: undefined as unknown as Promise<T> };
    this.#last.set(key, entry);
    entry.answer = build((read) => { entry.tree = read; });
    entry.answer.then((done) => { entry.done = done; if (done.tree) entry.tree = done.tree; }, () => { if (this.#last.get(key) === entry) this.#last.delete(key); });
    return entry.answer.then((answer) => say(answer, false));
  }
}

export interface Settled { versionId: string; phase: 'ready' | 'failed'; note?: string }

/** The last round each lane finished, and who waits for one of a given version. */
export class RoundWaits {
  #settled = new Map<string, Settled>();
  #waiters = new Set<() => void>();
  readonly #order: (laneId: string) => readonly string[];
  constructor(order: (laneId: string) => readonly string[]) { this.#order = order; }

  /** A round ended (capture.updated ready or failed, not one skipped for a newer version). */
  settled(laneId: string, done: Settled): void {
    this.#settled.set(laneId, done);
    for (const wake of [...this.#waiters]) wake();
  }

  /** The lane's last round, if it was of `versionId` or a newer version. */
  of(laneId: string, versionId: string): Settled | undefined {
    const done = this.#settled.get(laneId), order = this.#order(laneId);
    return done && order.indexOf(done.versionId) >= order.indexOf(versionId) && order.indexOf(versionId) >= 0 ? done : undefined;
  }

  /** Waits up to `ms` for a round of `versionId` or newer. */
  wait(laneId: string, versionId: string, ms: number): Promise<Settled | undefined> {
    const now = this.of(laneId, versionId);
    if (now) return Promise.resolve(now);
    return new Promise((resolve) => {
      const wake = () => { const done = this.of(laneId, versionId); if (done) { clearTimeout(timer); this.#waiters.delete(wake); resolve(done); } };
      const timer = setTimeout(() => { this.#waiters.delete(wake); resolve(undefined); }, ms);
      timer.unref?.();
      this.#waiters.add(wake);
    });
  }
}
