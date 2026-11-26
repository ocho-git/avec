import { conversationKey, type ChatTarget, type ConversationUpdate } from '@avec/protocol';
import { mergeItems } from './chat.ts';

export class ConversationHub {
  #views: ReadonlyMap<string, ConversationUpdate> = new Map();
  #listeners = new Set<() => void>();
  targets: ChatTarget[] = [];
  readonly get = () => this.#views;
  readonly subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  receive(update: ConversationUpdate): void {
    const key = conversationKey(update.target);
    if (!this.targets.some((t) => conversationKey(t) === key)) return;
    const old = this.#views.get(key);
    this.#views = new Map(this.#views).set(key, { ...old, ...update, closed: update.closed, status: update.closed ? undefined : update.status ?? old?.status, items: mergeItems(update.reset ? [] : old?.items ?? [], update.items) });
    for (const l of this.#listeners) l();
  }
  reset(): void { this.#views = new Map(); for (const l of this.#listeners) l(); }
}
