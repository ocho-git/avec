// What needs a person's attention. Worked out from the log alone, the same way by every canvas (which shows
// it) and by the room (which sends an email when it stays unseen).
import { asksIn, ownsLane, type Here } from './permissions.ts';
import type { Actor, Id, Time } from './records.ts';
import { commentsOf, type CanvasState } from './state.ts';

export interface Ping {
  /**
   * `tagged`: someone wrote @you. `answered`: an agent replied in a thread you wrote in.
   * `asked`: someone needs your say-so before their comment reaches your Mac's agent.
   * `approval`: your Mac's agent wants to do something only you can allow (`commentId` and `threadId` are the
   * request's id; it counts as seen once answered).
   */
  kind: 'tagged' | 'answered' | 'asked' | 'approval';
  commentId: Id;
  threadId: Id;
  at: Time;
  from: Actor;
  text: string;
}

/** The names a person can be tagged by: their first name, and their whole name run together. "Jip van der Velde" is @jip and @jipvandervelde. */
export function handlesOf(name: string): string[] {
  const words = name.toLowerCase().split(/\s+/).map((w) => w.replace(/[^a-z0-9_-]/g, '')).filter(Boolean);
  return [...new Set([words[0] ?? '', words.join('')])].filter((h) => /^[a-z][a-z0-9_-]*$/.test(h));
}

/** Everything in the log that is for this person, newest first, whether they have seen it or not. */
export function pingsFor(state: CanvasState, me: { id: Id; name: string; username?: string }, here: Here = {}): Ping[] {
  // A chosen username is what tags them. Without one: their first name, or their whole name run together.
  const handles = new Set(me.username ? [me.username.toLowerCase()] : handlesOf(me.name));
  const pings: Ping[] = [];
  for (const thread of Object.values(state.threads)) {
    let wroteHere = false;
    // Held for this person's say-so: the same rule the Mac delivers by, tagged or a follow-up in the agent's thread.
    const owns = ownsLane(state.lanes[thread.anchor.laneId], me.id, here);
    const asking = new Set(owns ? asksIn(state, thread.id, here).filter((a) => a.reach === 'waiting').map((a) => a.comment.id) : []);
    for (const comment of commentsOf(state, thread.id)) {
      const mine = comment.author.kind === 'person' && comment.author.id === me.id;
      const base = { commentId: comment.id, threadId: thread.id, at: comment.createdAt, from: comment.author, text: comment.text };
      if (mine) wroteHere = true;
      else if (comment.author.kind === 'agent' && comment.reply && wroteHere) pings.push({ kind: 'answered', ...base });
      else if (comment.author.kind === 'person') {
        if (comment.mentions.some((m) => m.kind === 'person' && handles.has(m.handle))) pings.push({ kind: 'tagged', ...base });
        if (asking.has(comment.id)) pings.push({ kind: 'asked', ...base });
      }
    }
  }
  for (const a of Object.values(state.approvals)) {
    const lane = state.lanes[a.laneId];
    if (!a.answer && ownsLane(lane, me.id, here)) pings.push({ kind: 'approval', commentId: a.id, threadId: a.id, at: a.at, from: { kind: 'agent', agent: lane?.agent ?? 'claude', laneId: a.laneId }, text: a.summary });
  }
  return pings.sort((a, b) => b.at - a.at);
}

/** Whether the person has looked at the thread since this was said. */
export function isSeen(state: CanvasState, personId: Id, ping: Ping): boolean {
  if (ping.kind === 'approval') return state.approvals[ping.commentId]?.answer !== undefined;
  return (state.seen[personId]?.[ping.threadId] ?? 0) >= ping.at;
}

export const unseenPings = (state: CanvasState, me: { id: Id; name: string; username?: string }, here: Here = {}): Ping[] => pingsFor(state, me, here).filter((ping) => !isSeen(state, me.id, ping));
