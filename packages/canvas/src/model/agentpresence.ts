// Where a lane's agent is, in one word, for its face in the bar and its card. Pure.
import type { AgentKind, CanvasState, Id } from '@avec/protocol';
import { laneTurnRunning } from './threads.ts';

export type AgentPresence =
  | { kind: 'linked' }
  /** Its Mac is not connected. Nothing reaches it until it is back. */
  | { kind: 'offline' }
  /** A turn is running. */
  | { kind: 'working' }
  /** Idle and listening: a tagged comment reaches it now. `until`: woken from the canvas, awake until then. */
  | { kind: 'listening'; until?: number }
  /** Someone asked to wake it; its Mac has not answered yet. */
  | { kind: 'waking' }
  /** Nobody has it open. `note`: why the last wake did not work, when it did not. */
  | { kind: 'away'; note?: string };

/** How long a wake may go unanswered before the face stops saying "Waking". */
export const WAKE_WAIT = 30_000;

/**
 * `listening`: lanes where an agent is listening, as the room or the daemon says; null when unknown (then it is
 * shown as listening, so nothing claims an absence nobody measured). `offline`: the lane's Mac is not connected.
 */
export function agentPresence(state: CanvasState, laneId: Id, listening: readonly string[] | 'all' | null, offline: boolean, now: number, agent: AgentKind = state.lanes[laneId]?.agent ?? 'claude'): AgentPresence {
  if (offline) return { kind: 'offline' };
  if (Object.values(state.turns).some((t) => t.laneId === laneId && (t.agent ?? 'claude') === agent && state.running[t.sessionId] === t.id)) return { kind: 'working' };
  const wake = state.wakes[laneId];
  if (listening === null || listening === 'all' || listening.includes(laneId)) {
    return wake?.until && wake.until > now ? { kind: 'listening', until: wake.until } : { kind: 'listening' };
  }
  // Asked, and the Mac has said nothing since: waking, for a while.
  if (wake?.askedAt && (wake.at === undefined || wake.at < wake.askedAt) && now - wake.askedAt < WAKE_WAIT) return { kind: 'waking' };
  return wake?.note && (wake.at ?? 0) >= (wake.askedAt ?? 0) ? { kind: 'away', note: wake.note } : { kind: 'away' };
}

/** "Your Mac" or "Jip’s Mac": the lane's Mac, from where I stand. */
export function macOf(owner: string, mine: boolean): string {
  return mine ? 'Your Mac' : `${owner}’s Mac`;
}

/** The presence in a few words, after the agent's name. `mac`: from `macOf`. */
export function presenceLine(p: AgentPresence, mac: string): string {
  switch (p.kind) {
    case 'linked':
      return 'Linked to Codex app';
    case 'offline':
      return `${mac} is offline`;
    case 'working':
      return 'Working';
    case 'listening':
      return 'Listening';
    case 'waking':
      return 'Waking';
    case 'away':
      return 'Away';
  }
}

/** The text sent to the agent from its card: tagged, so it reaches it, unless it already is. */
export function promptText(text: string, agent: string): string {
  const body = text.trim();
  return new RegExp(`(^|\\s)@${agent}\\b`, 'i').test(body) ? body : `@${agent} ${body}`;
}
