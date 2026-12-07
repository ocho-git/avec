// One throw in a socket message or a timer logs and drops that one thing, instead of ending the daemon.
// What fails closed stays closed: a gate that throws has not said yes, so its change stays held.

/** `fn`, with a throw (or a rejected promise) logged and dropped. */
export function guarded<A extends unknown[]>(what: string, fn: (...args: A) => unknown): (...args: A) => void {
  const report = (error: unknown) => console.error(`${new Date().toISOString()} ${what} failed, dropped:`, error instanceof Error ? error.stack ?? error.message : error);
  return (...args: A) => {
    try {
      const result = fn(...args);
      if (result instanceof Promise) result.catch(report);
    } catch (error) {
      report(error);
    }
  };
}
