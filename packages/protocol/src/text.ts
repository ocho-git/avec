// Rules about comment text: who a comment tags, and how long an agent's reply may be.
import type { AgentKind, Mention } from './records.ts';

const agents: readonly AgentKind[] = ['claude', 'codex'];

/**
 * The tags in a comment. A tag is `@name` at the start or after whitespace or an opening bracket,
 * so email addresses and text inside `code` do not count.
 */
export function parseMentions(text: string): Mention[] {
  const withoutCode = text.replace(/`[^`]*`/g, ' ');
  const found: Mention[] = [];
  const seen = new Set<string>();
  for (const match of withoutCode.matchAll(/(?<=^|[\s([{])@([a-z][a-z0-9_-]{0,38})\b/gi)) {
    const handle = match[1]!.toLowerCase();
    if (seen.has(handle)) continue;
    seen.add(handle);
    found.push(agents.includes(handle as AgentKind) ? { kind: 'agent', agent: handle as AgentKind } : { kind: 'person', handle });
  }
  return found;
}

/** A comment reaches an agent only when it tags one. Without a tag it is a note for people. */
export function taggedAgents(mentions: Mention[]): AgentKind[] {
  return mentions.flatMap((m) => (m.kind === 'agent' ? [m.agent] : []));
}

export const replyLimit = 140;

/**
 * An agent's reply is one line. Line breaks become spaces, and anything past the limit is cut at a word
 * with an ellipsis. The reply tool calls this, so the cap does not depend on the model keeping to it.
 */
export function capReply(text: string, limit: number = replyLimit): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if ([...line].length <= limit) return line;
  const cut = [...line].slice(0, limit - 1).join('');
  const atWord = cut.replace(/\s+\S*$/, '');
  return `${(atWord.length >= limit * 0.6 ? atWord : cut).trimEnd()}…`;
}

/**
 * Characters that change how text reads without showing: zero-width spaces and joiners, direction marks and overrides,
 * the byte-order mark, soft hyphens and fillers, and the tag characters and variation selectors a model decodes as
 * hidden text. Words with these can say one thing to a person and another to an agent. Emoji keep what they are made
 * of: the emoji variation selector right after an emoji or in a keycap (1️⃣), the joiner between two emoji (👨‍👩‍👧).
 */
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u180B-\u180F\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u3164\uFE00-\uFE0E\uFEFF\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]|(?<!\p{Extended_Pictographic}|[0-9#*])\uFE0F|(?<=[0-9#*])\uFE0F(?!\u20E3)|(?<!\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?)\u200D|\u200D(?!\p{Extended_Pictographic})/gu;

/**
 * The three subdivision flags (England, Scotland, Wales): the black flag, tag letters gbeng, gbsct or gbwls, then the
 * cancel tag. Only these stay whole; any other tag run, after a black flag too, is hidden text and goes.
 */
const FLAG_TAGS = /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/u;
const INVISIBLE_OR_FLAG = new RegExp(`(${FLAG_TAGS.source})|${INVISIBLE.source}`, 'gu');

/** The text without invisible formatting characters, and how many were taken out. */
export function withoutInvisible(text: string): { text: string; removed: number } {
  let removed = 0;
  const out = text.replace(INVISIBLE_OR_FLAG, (_found, flag?: string) => {
    if (flag) return flag;
    removed++;
    return '';
  });
  return { text: out, removed };
}
