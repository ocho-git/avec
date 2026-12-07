// One level per person per Mac (CLAUDE.md: "per person, per machine"), whichever canvas they meet this Mac on.
//
// Each room names this Mac by a host of its own, and a level is a grant under a host (`grant.changed`). This Mac's
// own set is kept under `here.host` (`hostOf`). Whenever its owner sets a level, on the Mac's own page or signed in
// a room and taken by the room gate, it is written under every other name this Mac has: under `here.host` always, and
// under another room's name for someone that room has already shown here, so a room never learns of a person from
// another room. Someone who first writes in a room later is given their level there then.
import { isMyHost, type Actor, type Id, type LogEntry } from '@avec/protocol';
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';

export class Levels {
  readonly #store: Store;
  readonly #lanes: Lanes;
  #off: () => void;

  constructor(store: Store, lanes: Lanes) {
    this.#store = store;
    this.#lanes = lanes;
    this.#off = store.subscribe((entry) => this.#saw(entry));
    store.onCopied = (entry, canvas) => this.#arrived(entry, canvas);
  }

  stop(): void {
    this.#off();
    this.#store.onCopied = undefined;
  }

  /** The canvas whose room names this Mac `host`. */
  #canvasOf(host: Id): string | undefined {
    for (const [key, value] of this.#store.metaPrefixed('identity:')) {
      try { if ((JSON.parse(value) as { host?: string }).host === host) return key.slice('identity:'.length); } catch { /* Not readable. */ }
    }
    return undefined;
  }

  /** A level its owner set under one of this Mac's names: the same under the others. */
  #saw(entry: LogEntry): void {
    const { op, actor } = entry;
    if (op.type !== 'grant.changed' || actor.kind !== 'person') return;
    const here = this.#lanes.here;
    if (!isMyHost(here, op.host) || !here.owners?.has(actor.id)) return;
    // Only what holds: the newest grant under that name, by an owner (the log's own rule decides which is newest).
    const now = this.#store.state.grants[op.host]?.[op.person];
    if (!now || now.level !== op.level) return;
    for (const host of new Set([here.host, ...(here.hosts ?? [])])) {
      if (!host || host === op.host) continue;
      if (this.#store.state.grants[host]?.[op.person]?.level === op.level) continue;
      const canvas = host === here.host ? undefined : this.#canvasOf(host);
      if (host !== here.host && !(canvas && this.#store.seenIn(canvas, op.person))) continue;
      this.#write(actor, host, op.person, op.level);
    }
  }

  /** Someone wrote in a room: their level on this Mac, under that room's name, if it says something else there. */
  #arrived(entry: LogEntry, canvas: string): void {
    const person = entry.actor.kind === 'person' ? entry.actor.id : undefined;
    const here = this.#lanes.here;
    if (!person || here.owners?.has(person) || !here.host) return;
    const level = this.#store.state.grants[here.host]?.[person];
    const host = this.#lanes.identityIn(canvas)?.host;
    if (!level || !host || host === here.host || this.#store.state.grants[host]?.[person]?.level === level.level) return;
    const owner = [...(here.owners ?? [])].find((id) => id === level.by) ?? level.by;
    // After the entry that showed them is in the log: the level follows it, never comes before it.
    setImmediate(() => { try { this.#write({ kind: 'person', id: owner, name: this.#lanes.identityIn(canvas)?.owner.name ?? 'Owner' }, host, person, level.level); } catch { /* Closed meanwhile. */ } });
  }

  #write(by: Actor, host: Id, person: Id, level: 1 | 2 | 3): void {
    this.#store.append(by, { type: 'grant.changed', host, person, level });
  }
}
