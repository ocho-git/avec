// What needs a person's attention, as the canvas shows it. Pure. Which pings exist is the protocol's
// (`pingsFor`, `unseenPings`, `isSeen`, `handlesOf`), so the canvas shows exactly what the room emails about.
import { commentsOf, handlesOf, type CanvasState, type Id, type Ping } from '@avec/protocol';

/** What a ping says after the name of who it is from. */
export function pingWords(kind: Ping['kind']): string {
  return kind === 'tagged' ? 'tagged you' : kind === 'answered' ? 'replied' : kind === 'approval' ? 'wants to do something only you can allow' : 'is waiting for you to allow this';
}

/**
 * When a thread open in front of someone has something newer than their last look: the time of the newest thing in
 * it (to propose `thread.seen` once for it), else null.
 */
export function needsSeen(state: CanvasState, personId: Id, threadId: Id): number | null {
  const comments = commentsOf(state, threadId);
  if (comments.length === 0) return null;
  const newest = Math.max(...comments.map((c) => c.createdAt));
  return (state.seen[personId]?.[threadId] ?? 0) >= newest ? null : newest;
}

/** Pings not met before on this page: the ones to tell the browser about. Marks them met. */
export function freshPings(pings: readonly Ping[], met: Set<string>): Ping[] {
  const out: Ping[] = [];
  for (const p of pings) {
    const key = `${p.kind}:${p.commentId}`;
    if (met.has(key)) continue;
    met.add(key);
    out.push(p);
  }
  return out;
}

/** The @word being typed just before the caret, if any: where it starts and what is typed so far. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(?:^|[\s([{])@([a-z0-9_-]{0,38})$/i.exec(text.slice(0, caret));
  if (!m) return null;
  return { start: caret - m[1]!.length - 1, query: m[1]!.toLowerCase() };
}

export interface MentionOption {
  /** What is written: their username, else the first handle of their name. */
  handle: string;
  label: string;
  agent: boolean;
  /** The person, for their picture. */
  id?: Id;
}

/**
 * Who can be tagged for what is typed: agents first, then people on the canvas (not me). Someone with a username
 * is tagged by it (that is all that reaches them), and found by it or by their name; without one, by their name.
 */
export function mentionOptions(query: string, people: readonly { id: Id; name: string; username?: string }[], meId: Id | null, agents: readonly string[] = ['claude']): MentionOption[] {
  const out: MentionOption[] = [];
  for (const a of agents) if (a.startsWith(query)) out.push({ handle: a, label: a === 'claude' ? 'Claude' : a, agent: true });
  for (const p of people) {
    if (p.id === meId) continue;
    const named = handlesOf(p.name);
    const username = p.username?.toLowerCase();
    const found = [...(username ? [username] : []), ...named];
    if (found.length === 0 || !found.some((h) => h.startsWith(query))) continue;
    const handle = username ?? named[0]!;
    // One row per handle: a tag reaches everyone it names, so two people of one name are one choice.
    if (out.some((o) => o.handle === handle)) continue;
    out.push({ handle, label: p.name, agent: false, id: p.id });
  }
  return out.slice(0, 6);
}

/** Writes a picked tag in place of the @word being typed. Returns the new text and where the caret goes. */
export function insertMention(text: string, at: { start: number; query: string }, handle: string): { text: string; caret: number } {
  const before = text.slice(0, at.start);
  const after = text.slice(at.start + 1 + at.query.length).replace(/^\S*/, '');
  const inserted = `@${handle} `;
  return { text: before + inserted + after.replace(/^ /, ''), caret: before.length + inserted.length };
}

/** Everyone a page knows of without a members list: names it was told, and every person who wrote in the log. */
export function peopleInLog(state: CanvasState, names: ReadonlyMap<Id, string>): { id: Id; name: string }[] {
  const out = new Map<Id, string>(names);
  for (const c of Object.values(state.comments)) if (c.author.kind === 'person' && !out.has(c.author.id)) out.set(c.author.id, c.author.name);
  return [...out].map(([id, name]) => ({ id, name }));
}
