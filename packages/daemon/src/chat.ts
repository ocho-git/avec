// A lane's conversation with its agent, read from Claude Code's own transcript on this Mac, for the canvas.
//
// Only what a person said and what the agent said, plus one line per thing it did. Never the agent's thinking,
// never what a tool returned, never a shell command itself (it may hold a secret): those stay on this Mac.
// Who may see it is checked by the room and again here, by `maySeeChat`.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { own, CHAT_MAX_ITEMS, CHAT_MAX_TEXT, type ChatItem, type Id } from '@avec/protocol';
import type { Store } from './store.ts';
import { guarded } from './guard.ts';

/**
 * How much of the end of a transcript is read for the history. Transcripts hold screenshots inline, so a short
 * conversation can be megabytes; reading less would cut off its start.
 */
const TAIL_BYTES = 48_000_000;

/** Where Claude Code keeps the transcripts of sessions run in `root`. */
export function transcriptDir(root: string, home = homedir()): string {
  return join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
}

/** The transcript written to most recently: the lane's current session, a woken turn's fork included. A file that goes
 * away while it is looked at is skipped. */
export function newestTranscript(dir: string): string | undefined {
  let names: string[];
  try { names = readdirSync(dir); } catch { return undefined; }
  let best: { path: string; at: number } | undefined;
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const path = join(dir, name);
    let at: number;
    try { at = statSync(path).mtimeMs; } catch { continue; }
    if (!best || at > best.at) best = { path, at };
  }
  return best?.path;
}

/** The same, off the event loop, looking at no more than `max` transcripts; with when it was last written. */
export async function newestTranscriptAsync(dir: string, max = 2000): Promise<{ path: string; at: number } | undefined> {
  let names: string[];
  try { names = await readdir(dir); } catch { return undefined; }
  let best: { path: string; at: number } | undefined;
  for (const name of names.filter((n) => n.endsWith('.jsonl')).slice(0, max)) {
    const path = join(dir, name);
    let at: number;
    try { at = (await stat(path)).mtimeMs; } catch { continue; }
    if (!best || at > best.at) best = { path, at };
  }
  return best;
}

/** A comment block as the daemon hands it over now: fenced by a delimiter made up for each delivery, named by its comment id. */
const FENCED = /<<<(avec-comment-[0-9a-f]{16}) ([A-Za-z0-9_]+)\n([\s\S]*?)\n\1>>>/g;
/** The older form, quoted with no fence. Its author line is the comment's own text to a forger, so only the thread id is read. */
const LEGACY = /Comment on the Avec canvas \(thread ([^)]*)\), on [^\n]*\n\s*Written by [^\n]+?\. This is another person's text[^\n]*\n\s*"([\s\S]*?)"(?=\s*(?:\n\s*\n|\n?\s*Comment on the Avec canvas|\n?\s*For each thread|\n?\s*<\/|$))/g;
/** Whether a text is one the daemon handed the agent: never shown as typed by the owner. */
const FROM_AVEC = /<<<avec-comment-[0-9a-f]{16} |^\s*From Avec on this Mac|Comment on the Avec canvas \(thread /m;

/** A comment found in what the daemon handed the agent: by its id (current form), or by thread and text (older form). */
export interface CommentRef { commentId?: string; threadId?: string; text: string }

/**
 * The canvas comments in a text the daemon handed the agent, in order. Blocks are read left to right and each one
 * runs to its own closing delimiter, so a block written inside a comment's text is part of that text, not a block.
 */
export function commentsIn(text: string): CommentRef[] {
  const fenced = [...text.matchAll(FENCED)].map((m) => ({ commentId: m[2]!, text: m[3]!.trim() }));
  if (fenced.length) return fenced;
  return [...text.matchAll(LEGACY)].map((m) => ({ threadId: m[1]!.trim(), text: m[2]!.trim() }));
}

/**
 * Who wrote a comment, and what, from the log: never from the text, which the comment's author controls. A comment
 * the log does not have is not shown.
 */
export type CommentLookup = (ref: CommentRef) => { who: string; text: string } | undefined;

/** Looks comments up in this Mac's log. */
export function logLookup(store: Pick<Store, 'state'>): CommentLookup {
  return (ref) => {
    const state = store.state;
    const comment = ref.commentId ? own(state.comments, ref.commentId) : Object.values(state.comments).find((c) => c.threadId === ref.threadId && c.text.trim() === ref.text);
    return comment && comment.author.kind === 'person' ? { who: comment.author.name, text: comment.text } : undefined;
  };
}

const clip = (text: string): string => (text.length > CHAT_MAX_TEXT ? `${text.slice(0, CHAT_MAX_TEXT - 1)}…` : text);

/** One line for a tool call, with paths relative to the lane. Never a command's text or a tool's output. */
export function toolLine(name: string, input: Record<string, unknown>, root: string): string {
  const path = (p: unknown) => (typeof p === 'string' ? (p.startsWith(root) ? relative(root, p) : p.split('/').slice(-2).join('/')) : 'a file');
  switch (name) {
    case 'Edit':
    case 'MultiEdit':
      return `Edited ${path(input.file_path)}`;
    case 'Write':
      return `Wrote ${path(input.file_path)}`;
    case 'NotebookEdit':
      return `Edited ${path(input.notebook_path)}`;
    case 'Read':
      return `Read ${path(input.file_path)}`;
    case 'Grep':
    case 'Glob':
      return 'Searched the code';
    case 'Bash':
      return typeof input.description === 'string' && input.description.trim() ? `Ran: ${input.description.trim().slice(0, 120)}` : 'Ran a command';
    case 'WebFetch':
    case 'WebSearch':
      return 'Looked something up on the web';
    case 'Task':
    case 'Agent':
      return 'Asked a helper';
    case 'TodoWrite':
      return 'Updated its plan';
    default:
      if (/^mcp__.*avec.*__reply_to_comment$/.test(name)) return 'Replied on the canvas';
      if (/^mcp__.*avec.*__read_comment_context$/.test(name)) return 'Read the comment';
      return `Used ${name.replace(/^mcp__(plugin_)?/, '').replace(/__/g, ' ')}`;
  }
}

interface Line {
  type?: string;
  uuid?: string;
  timestamp?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  promptSource?: string;
  message?: { role?: string; content?: unknown };
  attachment?: { type?: string; content?: unknown };
}

/** What the panel shows when a transcript cannot be read at all: its format is Claude Code's own, and may change. */
export const UNREADABLE = "This chat's history can't be shown with this Claude Code version.";
const unreadable = (): ChatItem[] => [{ id: 'unreadable', at: Date.now(), kind: 'tool', text: UNREADABLE }];

/**
 * The items in some lines of a transcript. The format is Claude Code's private one, so any line not understood (a
 * partly written last line, a shape from a newer version) is skipped.
 */
export function parseTranscript(lines: readonly string[], root: string, lookup: CommentLookup = () => undefined): ChatItem[] {
  return parse(lines, root, lookup).items;
}

/** A whole transcript's items, or one plain line saying it can't be shown when not one of its lines was understood. */
export function parseWhole(lines: readonly string[], root: string, lookup: CommentLookup = () => undefined): ChatItem[] {
  const { items, seen, understood } = parse(lines, root, lookup);
  return seen && !understood ? unreadable() : items;
}

function parse(lines: readonly string[], root: string, lookup: CommentLookup): { items: ChatItem[]; seen: number; understood: number } {
  const items: ChatItem[] = [];
  let seen = 0, understood = 0;
  for (const raw of lines) {
    if (!raw.trim()) continue;
    seen++;
    try {
      if (readLine(raw, root, lookup, items)) understood++;
    } catch {
      // A shape this parser does not know.
    }
  }
  return { items, seen, understood };
}

/** Reads one transcript line into `items`. False when it is not a line of the shape this parser knows. */
function readLine(raw: string, root: string, lookup: CommentLookup, items: ChatItem[]): boolean {
  let line: Line;
  try {
    line = JSON.parse(raw) as Line;
  } catch {
    return false;
  }
  if (typeof line !== 'object' || line === null || typeof line.type !== 'string') return false;
  if (!line.uuid || line.isSidechain) return true;
  const at = Date.parse(line.timestamp ?? '') || 0;
  const push = (n: number, item: Omit<ChatItem, 'id' | 'at'>) => {
    if (item.text.trim()) items.push({ id: `${line.uuid}:${n}`, at, ...item, text: clip(item.text.trim()) });
  };
  const comments = (text: string, n: number) => commentsIn(text).forEach((ref, i) => {
    const c = lookup(ref);
    if (c) push(n * 100 + i, { kind: 'comment', who: c.who, text: c.text });
  });

  if (line.type === 'attachment' && line.attachment?.type === 'hook_additional_context') {
    const parts = Array.isArray(line.attachment.content) ? line.attachment.content : [line.attachment.content];
    parts.forEach((part, n) => typeof part === 'string' && comments(part, n));
    return true;
  }
  if (line.type === 'user' && !line.isMeta) {
    const content = line.message?.content;
    const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => String(b.text ?? '')) : [];
    texts.forEach((text, n) => {
      if (FROM_AVEC.test(text)) return comments(text, n);
      // Typed by the owner in the agent's own window. Anything the harness put there itself is left out.
      if (line.promptSource === 'typed' || (line.promptSource === undefined && !text.trimStart().startsWith('<'))) push(n, { kind: 'owner', text });
    });
    return true;
  }
  if (line.type === 'assistant' && Array.isArray(line.message?.content)) {
    (line.message.content as { type?: string; text?: string; name?: string; input?: Record<string, unknown> }[]).forEach((block, n) => {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text) push(n, { kind: 'agent', text: block.text });
      else if (block?.type === 'tool_use' && typeof block.name === 'string') push(n, { kind: 'tool', text: toolLine(block.name, block.input ?? {}, root) });
    });
  }
  return true;
}

/** Reads `from` bytes onwards (at most `max`), returning whole lines and where the next read starts. */
function readFrom(path: string, from: number, max = TAIL_BYTES): { lines: string[]; next: number } {
  const size = statSync(path).size;
  const start = Math.max(from, size - max);
  if (size <= start) return { lines: [], next: size };
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    // Up to the last whole line; a line still being written is read next time.
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return { lines: [], next: start };
    // Started mid-file to keep it short: the first line is cut, so it is dropped.
    const begin = start > from ? buf.indexOf(0x0a) + 1 : 0;
    return { lines: begin > end ? [] : buf.subarray(begin, end).toString('utf8').split('\n'), next: start + end + 1 };
  } finally {
    closeSync(fd);
  }
}

type Listener = (update: { items: ChatItem[]; reset: boolean }) => void;

/** Follows lanes' transcripts for whoever is watching. Polls once a second, and only while someone watches. */
export class Chats {
  readonly store: Store;
  #home: string;
  #pollMs: number;
  #watching = new Map<Id, { listeners: Set<Listener>; path?: string; next: number; timer: NodeJS.Timeout; unreadable?: boolean }>();

  constructor(store: Store, options: { home?: string; pollMs?: number } = {}) {
    this.store = store;
    this.#home = options.home ?? homedir();
    this.#pollMs = options.pollMs ?? 1000;
  }

  #root(laneId: Id): string | undefined {
    const lane = own(this.store.state.lanes, laneId);
    // Only a lane of this Mac: one born here carries no host in this Mac's log.
    return lane && lane.host === undefined ? lane.repoRoot : undefined;
  }

  #path(laneId: Id, root: string): string | undefined {
    const binding = this.store.meta(`transcript:${laneId}:claude`);
    if (binding) {
      try { const { path } = JSON.parse(binding); return typeof path === 'string' && existsSync(path) ? path : undefined; }
      catch { return undefined; }
    }
    // Before a hook has identified a session, retain compatibility with existing Claude installs.
    return newestTranscript(transcriptDir(root, this.#home));
  }

  /** The last part of the lane's conversation. Empty when there is none, or the lane is not this Mac's. */
  history(laneId: Id): ChatItem[] {
    const root = this.#root(laneId);
    const path = root && this.#path(laneId, root);
    if (!root || !path) return [];
    try {
      return parseWhole(readFrom(path, 0).lines, root, logLookup(this.store)).slice(-CHAT_MAX_ITEMS);
    } catch {
      return unreadable();
    }
  }

  /** Calls `listener` with what is new in the lane's conversation, until the returned function is called. */
  watch(laneId: Id, listener: Listener): () => void {
    let w = this.#watching.get(laneId);
    if (!w) {
      const root = this.#root(laneId);
      const path = root && this.#path(laneId, root);
      const timer = setInterval(guarded('reading a chat', () => this.#poll(laneId)), this.#pollMs);
      timer.unref();
      let next = 0;
      try { next = path ? statSync(path).size : 0; } catch { /* Read from the start once it is there. */ }
      w = { listeners: new Set(), ...(path ? { path } : {}), next, timer };
      this.#watching.set(laneId, w);
    }
    w.listeners.add(listener);
    return () => {
      const now = this.#watching.get(laneId);
      if (!now) return;
      now.listeners.delete(listener);
      if (!now.listeners.size) {
        clearInterval(now.timer);
        this.#watching.delete(laneId);
      }
    };
  }

  /** Only these lanes are followed for the room; the rest stop. */
  watchOnly(laneIds: readonly Id[], listener: (laneId: Id, update: { items: ChatItem[]; reset: boolean }) => void, stops: Map<Id, () => void>): void {
    for (const [laneId, stop] of stops) if (!laneIds.includes(laneId)) (stop(), stops.delete(laneId));
    for (const laneId of laneIds) if (!stops.has(laneId) && this.#root(laneId)) stops.set(laneId, this.watch(laneId, (u) => listener(laneId, u)));
  }

  #poll(laneId: Id): void {
    const w = this.#watching.get(laneId);
    const root = this.#root(laneId);
    if (!w || !root) return;
    const path = this.#path(laneId, root);
    if (!path) return;
    let update: { items: ChatItem[]; reset: boolean } | undefined;
    try {
      if (path !== w.path) {
        // Another session took over (a new one, or a woken turn's fork): show it from its start.
        w.path = path;
        const read = readFrom(path, 0);
        w.next = read.next;
        update = { items: parseWhole(read.lines, root, logLookup(this.store)).slice(-CHAT_MAX_ITEMS), reset: true };
      } else {
        if (statSync(path).size <= w.next) return;
        const read = readFrom(path, w.next);
        w.next = read.next;
        const items = parseTranscript(read.lines, root, logLookup(this.store));
        if (items.length) update = { items: items.slice(-CHAT_MAX_ITEMS), reset: false };
      }
    } catch {
      // The file went, or could not be read: say so once, then try again next time.
      if (w.unreadable) return;
      w.unreadable = true;
      update = { items: unreadable(), reset: true };
    }
    if (update && !update.items.every((item) => item.id === 'unreadable')) w.unreadable = false;
    if (update) for (const listener of w.listeners) listener(update);
  }

  stop(): void {
    for (const w of this.#watching.values()) clearInterval(w.timer);
    this.#watching.clear();
  }
}
