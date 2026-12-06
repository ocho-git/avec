// One-time codes for the links that sign a browser in. `avec open` asks for one with the owner key and prints a link
// that carries the code, never the key: a link that ends up in a transcript or the browser's history is spent or
// stale. A code is for one of two roles:
// - owner: the owner's own browser, which may do everything, approvals included.
// - viewer: the canvas in a pane Claude can drive (`/avec`). It shows the canvas and takes comments, and can answer
//   nothing on the owner's behalf: tool approvals are the owner's alone, and an agent must never be able to give one.
import { createHmac, randomBytes } from 'node:crypto';
import { PANE_PERSON } from '@avec/protocol';

/** How long a code stays good: long enough to click, short enough that a copy found later is useless. */
export const OPEN_CODE_MS = 60_000;
const MAX_CODES = 32;

export type OpenRole = 'owner' | 'viewer';
export const VIEW_COOKIE = 'avec_view';
/** What a viewer is told where only the owner may act. */
export const OWNER_ONLY = 'Answer this in your own browser.';

/** The viewer cookie's value: made from the owner key, so it never reveals it and changes with it. */
export const viewToken = (ownerKey: string): string => createHmac('sha256', ownerKey).update('avec view').digest('base64url');

export class OpenCodes {
  readonly #codes = new Map<string, { until: number; role: OpenRole }>();
  readonly #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }

  /** A new code, good once, for a minute. */
  make(role: OpenRole = 'owner'): string {
    this.#prune();
    // Many unspent codes means something is asking in a loop: the oldest go first.
    while (this.#codes.size >= MAX_CODES) this.#codes.delete(this.#codes.keys().next().value!);
    const code = randomBytes(16).toString('base64url');
    this.#codes.set(code, { until: this.#now() + OPEN_CODE_MS, role });
    return code;
  }

  /** The code's role once, if it is current; the code is spent either way. */
  take(code: string | null | undefined): OpenRole | undefined {
    if (!code || !/^[A-Za-z0-9_-]{22}$/.test(code)) return undefined;
    const found = this.#codes.get(code);
    this.#codes.delete(code);
    return found && found.until > this.#now() ? found.role : undefined;
  }

  #prune(): void {
    const now = this.#now();
    for (const [code, { until }] of this.#codes) if (until <= now) this.#codes.delete(code);
  }
}

/**
 * Requests a viewer may make: reading, the canvas's own line, and pictures for comments. Nothing of the simulator,
 * not even a read: reading it wakes it (`/sim`, `/projects/<id>/sim`, and everything under them).
 */
export function viewerMay(method: string | undefined, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return !/(^|\/)sim(\/|$)/.test(path);
  return method === 'POST' && path === '/images';
}

/**
 * Who a change from the pane is logged as: not the owner. The pane shows other people's comments, so a Claude that
 * follows text it sees there must not prompt an agent as the owner. With no grant of its own, its tags wait for the
 * owner's yes on the canvas, it is held from chats that act without asking, and it changes only threads it started.
 */
export const PANE_ACTOR = { kind: 'person' as const, id: PANE_PERSON, name: 'Claude’s pane', pane: true as const };

/** Changes a viewer may propose: comments, marks on the canvas, and what they have seen. Nothing that answers or grants. */
export const VIEWER_OPS = new Set(['thread.opened', 'comment.added', 'thread.seen', 'thread.resolved', 'thread.reopened', 'stroke.added', 'stroke.removed', 'media.added', 'media.removed']);
