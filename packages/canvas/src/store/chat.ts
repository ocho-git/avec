// A lane's conversation with its agent, as this page has it: which lane it asked for, and what came. Beside the
// log, never in it. Pure apart from its listeners.
import type { ChatItem } from '@avec/protocol';

export interface ChatView {
  laneId: string | null;
  items: readonly ChatItem[];
  /** Why it cannot be shown, when the room said so. */
  closed?: string;
  /** True once the history has arrived. */
  loaded: boolean;
}

/** At most this many items are kept on the page. */
const KEEP = 600;

export class ChatHub {
  #view: ChatView = { laneId: null, items: [], loaded: false };
  #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly get = (): ChatView => this.#view;

  #set(view: ChatView): void {
    this.#view = view;
    for (const l of this.#listeners) l();
  }

  /** The lane asked for, or null. */
  get want(): string | null {
    return this.#view.laneId;
  }

  open(laneId: string | null): void {
    if (laneId === this.#view.laneId) return;
    this.#set({ laneId, items: [], loaded: false });
  }

  /** What came for a lane. Ignored when it is not the one asked for. */
  receive(laneId: string, items: readonly ChatItem[], reset: boolean, closed?: string): void {
    if (laneId !== this.#view.laneId) return;
    const merged = mergeItems(reset ? [] : this.#view.items, items);
    this.#set({ laneId, items: merged.slice(-KEEP), loaded: true, ...(closed ? { closed } : {}) });
  }
}

export function mergeItems(previous: readonly ChatItem[], next: readonly ChatItem[]): ChatItem[] {
  const items = new Map(previous.map((i) => [i.id, i]));
  for (const item of next) items.set(item.id, item);
  return [...items.values()].slice(-KEEP);
}
