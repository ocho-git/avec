// The versions list, made legible: each version's title cleaned from what its agent said or its commit subject, its
// steps folded under the commit they went into, commits grouped by day, and a filter. Pure, so all of it is tested
// without a page. What an agent wrote is untrusted text: it is only ever stripped to plain words, never read as markup.
import type { ChangedFile, Version } from '@avec/protocol';

/** Inline markdown taken back to its words: links and images to their text, code, bold, italics, strikes, headings, lists, quotes. */
export function plainText(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w_])_(?!\s)([^_]+?)_(?!\w)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/[`*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// What says nothing on its own: commit hashes, and a note of where it was pushed or committed.
const HASH = /\b[0-9a-f]{7,40}\b/g;
const PUSHED = /\(?\b(?:committed(?: and pushed)?|pushed|merged)\b(?: (?:to|into|on|as))?[^.;)]*\)?/gi;

/** The words a summary has besides hashes and push notes; empty when that is all it is. */
function meaningful(text: string): string {
  return text.replace(PUSHED, ' ').replace(HASH, ' ').replace(/[()[\]{}:;,.\-–—·|]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The first sentence of a plain line. */
function firstSentence(text: string): string {
  const cut = /[.!?](?=\s+[A-Z(“"])/.exec(text);
  return (cut ? text.slice(0, cut.index + 1) : text).replace(/[:;,]\s*$/, '').trim();
}

const STATUS: Record<ChangedFile['status'], string> = { A: 'Added', M: 'Changed', D: 'Deleted', R: 'Renamed', T: 'Changed' };
const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** A title from the files a version changed: "Changed InboxView.swift", "3 files in Inbox", "5 files". */
export function filesTitle(files: readonly ChangedFile[]): string {
  if (files.length === 0) return 'No file changes';
  if (files.length === 1) return `${STATUS[files[0]!.status]} ${base(files[0]!.path)}`;
  const dirs = new Map<string, number>();
  for (const f of files) {
    const parts = f.path.split('/');
    const dir = parts.length > 1 ? parts[parts.length - 2]! : '';
    if (dir) dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
  }
  const [top, count] = [...dirs.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  return top && count * 2 >= files.length ? `${files.length} files in ${top}` : `${files.length} files`;
}

/**
 * What a version's row says: its cleaned summary, or what its files say when the summary says nothing. `files`: the
 * files to describe instead of its own (a commit's, with the steps that went into it).
 */
export function versionTitle(v: Pick<Version, 'summary' | 'files' | 'kind'>, files: readonly ChangedFile[] = v.files): string {
  const plain = plainText(v.summary.split('\n')[0] ?? '');
  const sentence = firstSentence(plain);
  if (meaningful(sentence).split(' ').filter((w) => /\p{L}{2,}/u.test(w)).length >= 2) return sentence;
  return filesTitle(files);
}

/** A version as the list shows it. */
export interface VersionRow {
  version: Version;
  /** `v12.3`. */
  name: string;
  major: number;
  minor: number;
  title: string;
  /** Who made it: the agent, told apart by chat when several worked on this lane. */
  author?: string;
}

/** A commit and the steps that went into it; or, at the top, the steps since the last commit (`head` absent). */
export interface VersionGroup {
  key: string;
  head?: VersionRow;
  /** Newest first. */
  steps: VersionRow[];
  /** Every file the commit and its steps changed, once each. */
  files: number;
}

/**
 * Versions grouped by commit. A step vX.y (y > 0) is work after commit vX and before the next, so it goes into
 * commit v(X+1).0; steps after the newest commit are the work in progress at the top. Newest first.
 */
export function versionGroups(rows: readonly VersionRow[]): VersionGroup[] {
  const heads = new Map<number, VersionGroup>();
  const wip: VersionGroup = { key: 'wip', steps: [], files: 0 };
  for (const r of rows) if (r.minor === 0) heads.set(r.major, { key: r.version.id, head: r, steps: [], files: 0 });
  for (const r of rows) if (r.minor > 0) (heads.get(r.major + 1) ?? wip).steps.push(r);
  const ordered = [...heads.values()].sort((a, b) => b.head!.major - a.head!.major);
  const all = wip.steps.length ? [wip, ...ordered] : ordered;
  for (const g of all) {
    const seen = new Set<string>();
    for (const r of [...(g.head ? [g.head] : []), ...g.steps]) for (const f of r.version.files) seen.add(f.path);
    g.files = seen.size;
    g.steps.sort((a, b) => b.version.n - a.version.n);
  }
  return all;
}

/** "Today", "Yesterday", or the date, as a quiet header over a day's commits. */
export function dayLabel(at: number, now: number): string {
  const day = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const d = new Date(at);
  return d.toLocaleDateString(undefined, { weekday: diff < 7 ? 'long' : undefined, day: 'numeric', month: 'long', year: d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
}

/** The groups that match a query on a version's name, title, author or a file it changed; a group keeps only its matching steps. */
export function filterGroups(groups: readonly VersionGroup[], query: string): VersionGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...groups];
  const hit = (r: VersionRow) => r.name.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || (r.author?.toLowerCase().includes(q) ?? false) || r.version.files.some((f) => f.path.toLowerCase().includes(q));
  const out: VersionGroup[] = [];
  for (const g of groups) {
    const steps = g.steps.filter(hit);
    if ((g.head && hit(g.head)) || steps.length) out.push({ ...g, steps });
  }
  return out;
}

/** The name in the top bar: "v111" for a commit itself, "v111.2" for a step after it. */
export function shortName(name: string): string {
  return name.replace(/\.0$/, '');
}

/** Agents told apart by chat: "Claude", or "Claude A", "Claude B" when more than one chat of theirs made versions here. */
export function authorNames(turns: readonly { versionId: string; agent: string; session: string }[]): Map<string, string> {
  const sessions = new Map<string, string[]>();
  for (const t of turns) {
    const list = sessions.get(t.agent) ?? [];
    if (!list.includes(t.session)) list.push(t.session);
    sessions.set(t.agent, list);
  }
  const out = new Map<string, string>();
  for (const t of turns) {
    const list = sessions.get(t.agent)!;
    out.set(t.versionId, list.length > 1 ? `${t.agent} ${String.fromCharCode(65 + (list.indexOf(t.session) % 26))}` : t.agent);
  }
  return out;
}
