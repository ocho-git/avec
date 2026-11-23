// Who else is on this shared canvas and where they point. Beside the log, never in it: the room stores none of it.
// Kept out of the store's snapshot so 30 cursor moves a second never re-render the page; parts that draw people
// listen here and draw what they need.
import type { Presence } from '@avec/protocol';

export interface Peer {
  conn: string;
  person: { id: string; name: string };
  presence: Presence;
  /** When we last heard from them (performance.now()). */
  at: number;
}

/** `people`: someone came or went. `presence`: what someone shows changed. */
export type PresenceChange = 'people' | 'presence';

export class PresenceHub {
  readonly peers = new Map<string, Peer>();
  /** This connection's own name, as the room calls it. */
  you: string | null = null;
  readonly #listeners = new Set<(change: PresenceChange, conn?: string) => void>();
  #now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  subscribe(listener: (change: PresenceChange, conn?: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(change: PresenceChange, conn?: string): void {
    for (const l of this.#listeners) l(change, conn);
  }

  /** After hello: who is here (not where; they appear when they next move). */
  here(you: string, people: { conn: string; person: { id: string; name: string } }[]): void {
    this.you = you;
    this.peers.clear();
    for (const p of people) if (p.conn !== you) this.peers.set(p.conn, { conn: p.conn, person: p.person, presence: {}, at: this.#now() });
    this.#emit('people');
  }

  /** Someone moved, or arrived (an empty presence). */
  presence(conn: string, person: { id: string; name: string }, presence: Presence): void {
    if (conn === this.you) return;
    const known = this.peers.get(conn);
    this.peers.set(conn, { conn, person, presence, at: this.#now() });
    this.#emit(known ? 'presence' : 'people', conn);
  }

  left(conn: string): void {
    if (this.peers.delete(conn)) this.#emit('people', conn);
  }

  /** The connection dropped: nobody is known to be here until the room says again. */
  reset(): void {
    this.you = null;
    if (this.peers.size === 0) return;
    this.peers.clear();
    this.#emit('people');
  }

  /** One face per person: the connection heard from most recently stands for them. */
  people(): Peer[] {
    const byPerson = new Map<string, Peer>();
    for (const p of this.peers.values()) {
      const known = byPerson.get(p.person.id);
      if (!known || p.at > known.at) byPerson.set(p.person.id, p);
    }
    return [...byPerson.values()].sort((a, b) => a.person.name.localeCompare(b.person.name));
  }
}
