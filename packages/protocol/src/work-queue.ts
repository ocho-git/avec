/** Bounded work, lower priorities first. Aborted waiting work never starts. */
export class WorkQueue {
  private active = 0;
  private waiting: { priority: number; start(): void }[] = [];
  private readonly concurrency: number;
  constructor(concurrency: number) { this.concurrency = concurrency; }

  run<T>(work: () => Promise<T>, priority = 0, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const abort = () => {
        const at = this.waiting.indexOf(job);
        if (at >= 0) { this.waiting.splice(at, 1); reject(signal?.reason); }
      };
      const job = { priority, start: () => {
        signal?.removeEventListener('abort', abort);
        this.active++;
        Promise.resolve().then(work).then(resolve, reject).finally(() => { this.active--; this.drain(); });
      } };
      signal?.addEventListener('abort', abort, { once: true });
      this.waiting.push(job);
      queueMicrotask(() => this.drain());
    });
  }

  private drain(): void {
    this.waiting.sort((a, b) => a.priority - b.priority);
    while (this.active < this.concurrency && this.waiting.length) this.waiting.shift()!.start();
  }
}
