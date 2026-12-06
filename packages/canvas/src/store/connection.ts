// Keeping a connection alive, the same way for the log and for a shared simulator: a ping on a beat, a dead line
// noticed when nothing comes back, a check the moment the page comes back (online again, shown again), and tries
// again with a growing pause. Pure timing: the caller opens and closes its own socket.

/** Where the page says it is back. A stand-in in tests; the window and document in a page. */
export interface PageEvents {
  on(handler: () => void): () => void;
}

/** The page coming back online, or into view after being hidden or restored from the back/forward cache. */
export const pageEvents: PageEvents = {
  on(handler) {
    if (typeof window === 'undefined') return () => {};
    const visible = () => { if (typeof document === 'undefined' || document.visibilityState === 'visible') handler(); };
    window.addEventListener('online', handler);
    window.addEventListener('pageshow', handler);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', handler);
      window.removeEventListener('pageshow', handler);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visible);
    };
  },
};

export interface Liveness {
  /** Something arrived on the line: it is alive. */
  heard(): void;
  /** Asks at once, and counts the line dead if nothing comes back within `checkMs`. */
  check(): void;
  stop(): void;
}

/**
 * Watches one open line. Every `beatMs` (0: no beat) it pings, unless the last ping is still unanswered; a ping left
 * unanswered for more than `answerMs` makes the line dead, and `dead` is called once. Silence alone is not death: a
 * hidden tab's timers run once a minute, and its line is fine as long as each ping it sends is answered. A page
 * coming back checks at once. `answers` says whether the server answers pings at all (one that does not is never
 * judged by them). `dead` is where the caller closes and tries again.
 */
export function watchLine(options: { ping(): void; dead(): void; beatMs: number; answerMs?: number; checkMs?: number; page?: PageEvents; now?: () => number; answers?: () => boolean }): Liveness {
  const now = options.now ?? (() => Date.now());
  const answers = options.answers ?? (() => true);
  const answerMs = options.answerMs ?? 10_000;
  const checkMs = options.checkMs ?? 5000;
  let lastHeard = now();
  /** When the ping not yet answered was sent. */
  let asked: number | undefined;
  let over = false;
  let checking: ReturnType<typeof setTimeout> | undefined;
  const die = () => {
    if (over) return;
    stop();
    options.dead();
  };
  const ping = () => {
    try {
      options.ping();
    } catch {
      die();
    }
  };
  const beat = options.beatMs > 0 ? setInterval(() => {
    if (!answers()) return;
    if (asked !== undefined && lastHeard < asked) {
      if (now() - asked > answerMs) die();
      return;
    }
    asked = now();
    ping();
  }, options.beatMs) : undefined;
  (beat as { unref?: () => void } | undefined)?.unref?.();
  const check = () => {
    if (over || checking || !answers()) return;
    const at = now();
    ping();
    checking = setTimeout(() => {
      checking = undefined;
      if (lastHeard < at) die();
    }, checkMs);
    (checking as { unref?: () => void }).unref?.();
  };
  const off = (options.page ?? pageEvents).on(check);
  function stop() {
    over = true;
    clearInterval(beat);
    clearTimeout(checking);
    off();
  }
  return { heard: () => void (lastHeard = now()), check, stop };
}

export interface Retry {
  /** The line dropped: try again after the next pause, or at once when the page comes back. */
  later(): void;
  /** The line works again: the pauses start from the shortest. */
  worked(): void;
  stop(): void;
}

/** Tries `connect` again after a drop, with the pauses in `delays` (the last repeats), or at once when the page is back. */
export function retry(connect: () => void, options: { delays?: readonly number[]; page?: PageEvents } = {}): Retry {
  const delays = options.delays ?? [500, 1000, 2000, 5000];
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const go = () => {
    if (stopped || !timer) return;
    clearTimeout(timer);
    timer = undefined;
    connect();
  };
  const off = (options.page ?? pageEvents).on(go);
  return {
    later() {
      if (stopped || timer) return;
      timer = setTimeout(go, delays[Math.min(tries, delays.length - 1)] ?? 5000);
      tries++;
    },
    worked() {
      tries = 0;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      timer = undefined;
      off();
    },
  };
}
