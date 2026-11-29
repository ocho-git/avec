// One-time codes for the owner link. `avec open` asks for one with the owner key and prints a link that carries the
// code, never the key: a link that ends up in an agent's transcript or the browser's history is spent or stale.
import { randomBytes } from 'node:crypto';

/** How long a code stays good: long enough to click, short enough that a copy found later is useless. */
export const OPEN_CODE_MS = 60_000;
const MAX_CODES = 32;

export class OpenCodes {
  readonly #codes = new Map<string, number>();
  readonly #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }

  /** A new code, good once, for a minute. */
  make(): string {
    this.#prune();
    // Many unspent codes means something is asking in a loop: the oldest go first.
    while (this.#codes.size >= MAX_CODES) this.#codes.delete(this.#codes.keys().next().value!);
    const code = randomBytes(16).toString('base64url');
    this.#codes.set(code, this.#now() + OPEN_CODE_MS);
    return code;
  }

  /** True once for a code that is current; the code is spent either way. */
  take(code: string | null | undefined): boolean {
    if (!code || !/^[A-Za-z0-9_-]{22}$/.test(code)) return false;
    const until = this.#codes.get(code);
    this.#codes.delete(code);
    return until !== undefined && until > this.#now();
  }

  #prune(): void {
    const now = this.#now();
    for (const [code, until] of this.#codes) if (until <= now) this.#codes.delete(code);
  }
}
