// A lane's conversation, shaped for the side panel. Pure.
import type { ChatItem } from '@avec/protocol';

export type ChatBlock =
  | { kind: 'person'; id: string; who: string; text: string; at: number }
  | { kind: 'agent'; id: string; text: string; at: number }
  /** What the agent did in a row, between things it said. */
  | { kind: 'tools'; id: string; lines: string[]; at: number };

/**
 * Items into blocks: what people said (the owner by name), what the agent said, and its actions grouped.
 * `me`: my name, so what I wrote on the canvas reads as "You".
 */
export function chatBlocks(items: readonly ChatItem[], owner: string, me?: string): ChatBlock[] {
  const out: ChatBlock[] = [];
  for (const item of items) {
    if (item.kind === 'tool') {
      const last = out.at(-1);
      if (last?.kind === 'tools') last.lines.push(item.text);
      else out.push({ kind: 'tools', id: item.id, lines: [item.text], at: item.at });
    } else if (item.kind === 'agent') out.push({ kind: 'agent', id: item.id, text: item.text, at: item.at });
    else out.push({ kind: 'person', id: item.id, who: item.kind === 'owner' ? owner : item.who && item.who === me ? 'You' : (item.who ?? 'Someone'), text: item.text, at: item.at });
  }
  return out;
}

/** What I sent from here that the conversation does not show yet. Shown greyed until it does. */
export function stillPending(sent: readonly string[], items: readonly ChatItem[]): string[] {
  const said = items.filter((i) => i.kind === 'comment').map((i) => i.text.trim());
  const left: string[] = [];
  const used = new Set<number>();
  for (const text of sent) {
    const k = said.findIndex((s, n) => !used.has(n) && s === text.trim());
    if (k < 0) left.push(text);
    else used.add(k);
  }
  return left;
}

export type Inline = { t: 'text' | 'code' | 'bold'; s: string };

/** The little formatting agents use in a line: `code` and **bold**. Everything else stays as written. */
export function inline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ t: 'text', s: text.slice(last, m.index) });
    out.push(m[1] !== undefined ? { t: 'code', s: m[1] } : { t: 'bold', s: m[2]! });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ t: 'text', s: text.slice(last) });
  return out;
}

/** Paragraphs, split on blank lines. */
export function paragraphs(text: string): string[] {
  return text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}
