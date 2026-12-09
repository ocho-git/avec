// What build_app and capture_screens answer when several chats edit one app at once: never "do it again".
//
// build_app is answered once per version: a chat that asks for the version a build is running for, or has just
// built, joins that build or gets its answer. capture_screens waits, for a while, on Avec's own round for the version
// as it is now (the one that takes only the screens the change touches), and says it is still coming after that.

/** One build_app answer per version and lane. A failed one is built again on the next ask; an ok one is reused. */
export class OncePerVersion<T extends { ok: boolean; versionId?: string }> {
  #last = new Map<string, { versionId?: string; answer: Promise<T>; done?: T }>();

  run(key: string, versionId: string | undefined, build: () => Promise<T>): Promise<T & { reused?: boolean }> {
    const last = this.#last.get(key);
    if (last && last.versionId === versionId && (!last.done || last.done.ok)) return last.answer.then((answer) => ({ ...answer, reused: true }));
    const entry: { versionId?: string; answer: Promise<T>; done?: T } = { versionId, answer: build() };
    this.#last.set(key, entry);
    // A build that took a newer version than was asked for answers for that one from then on.
    entry.answer.then((done) => { entry.done = done; if (done.versionId) entry.versionId = done.versionId; }, () => { if (this.#last.get(key) === entry) this.#last.delete(key); });
    return entry.answer;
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
