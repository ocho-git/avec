// "Claude is not reporting": a Claude chat is at work in a project of this Mac (its transcript is being written) but
// Avec has never heard from it, so the plugin is missing or broken there. The owner's own canvas says so, with a Fix
// that does what `avec setup claude` does (install or update the plugin); after it, the chat has to be restarted to
// load the plugin, so the notice says that until the chat's hooks arrive.
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import type { Id, Lane } from '@avec/protocol';
import { newestTranscript, transcriptDir } from './chat.ts';
import type { Store } from './store.ts';

export type ReportingState = 'silent' | 'restart';

/** A transcript written to this recently counts as a chat at work. */
export const ACTIVE_MS = 3 * 60_000;

export class Reporting {
  readonly #store: Store;
  readonly #lanes: () => Lane[];
  readonly #heard: (sessionId: string) => boolean;
  readonly #home: string | undefined;
  /** Lanes whose Fix ran, at when: their chat still has to be restarted. */
  readonly #fixed = new Map<Id, number>();
  #now = new Map<Id, ReportingState>();

  constructor(store: Store, lanes: () => Lane[], heard: (sessionId: string) => boolean, home?: string) {
    this.#store = store;
    this.#lanes = lanes;
    this.#heard = heard;
    this.#home = home;
  }

  /** The chat at work in a lane's folder that Avec has never heard from, if there is one. */
  silentChat(lane: Lane, now = Date.now()): string | undefined {
    const file = newestTranscript(transcriptDir(lane.repoRoot, this.#home));
    if (!file) return undefined;
    let at: number;
    try { at = statSync(file).mtimeMs; } catch { return undefined; }
    if (now - at > ACTIVE_MS) return undefined;
    const session = basename(file, '.jsonl');
    const turns = Object.values(this.#store.state.turns).some((t) => t.sessionId === session);
    return turns || this.#heard(session) ? undefined : session;
  }

  /** Every lane's state now; the lanes whose state changed since the last look, with their new state (null: fine). */
  check(now = Date.now()): Map<Id, ReportingState | null> {
    const next = new Map<Id, ReportingState>();
    for (const lane of this.#lanes()) {
      if (lane.retiredAt) continue;
      if (this.silentChat(lane, now)) next.set(lane.id, this.#fixed.has(lane.id) ? 'restart' : 'silent');
      else this.#fixed.delete(lane.id);
    }
    const changed = new Map<Id, ReportingState | null>();
    for (const [id, state] of next) if (this.#now.get(id) !== state) changed.set(id, state);
    for (const id of this.#now.keys()) if (!next.has(id)) changed.set(id, null);
    this.#now = next;
    return changed;
  }

  /** What each lane says now, for a page that just opened. */
  current(): Map<Id, ReportingState> {
    return new Map(this.#now);
  }

  /** The Fix ran for a lane: from now on its notice asks for a restart of the chat, until it reports. */
  fixed(laneId: Id): void {
    this.#fixed.set(laneId, Date.now());
  }
}
