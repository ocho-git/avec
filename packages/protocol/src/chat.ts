// A lane's conversation with its agent, as the canvas shows it beside the stills. Read from the agent's own
// transcript on the lane's Mac and passed on live to the people allowed to see it. Never in the log: it reaches
// only them, and nothing of it is kept in the room.

/** One line of the conversation. */
export interface ChatItem {
  /** Stable across reads of the same transcript. */
  id: string;
  at: number;
  /**
   * `owner`: typed by the Mac's owner in the agent's own window. `comment`: from the canvas (`who` wrote it).
   * `agent`: what the agent said. `tool`: one line for something the agent did ("Edited Views/Pill.swift").
   */
  kind: 'owner' | 'comment' | 'agent' | 'tool';
  who?: string;
  text: string;
  status?: 'queued' | 'streaming' | 'complete' | 'failed';
}

const kinds: readonly string[] = ['owner', 'comment', 'agent', 'tool'];

/** At most this many items in one message, each at most this long. */
export const CHAT_MAX_ITEMS = 300;
export const CHAT_MAX_TEXT = 8000;

/** Keeps only what an item may hold. Null when it is not one. */
export function parseChatItem(input: unknown): ChatItem | null {
  if (typeof input !== 'object' || input === null) return null;
  const o = input as Record<string, unknown>;
  if (typeof o.id !== 'string' || o.id.length > 200 || typeof o.at !== 'number' || !Number.isFinite(o.at) || !kinds.includes(String(o.kind)) || typeof o.text !== 'string') return null;
  return {
    id: o.id, at: o.at, kind: o.kind as ChatItem['kind'], text: o.text.slice(0, CHAT_MAX_TEXT),
    ...(typeof o.who === 'string' && o.who ? { who: o.who.slice(0, 120) } : {}),
    ...(['queued', 'streaming', 'complete', 'failed'].includes(String(o.status)) ? { status: o.status as ChatItem['status'] } : {}),
  };
}

export function parseChatItems(input: unknown): ChatItem[] | null {
  if (!Array.isArray(input) || input.length > CHAT_MAX_ITEMS) return null;
  const items = input.map(parseChatItem);
  return items.every((i): i is ChatItem => i !== null) ? items : null;
}
