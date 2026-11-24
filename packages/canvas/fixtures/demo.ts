// Makes the canvas on avec.dev's front page: a real stretch of the zwaailicht canvas, cleaned for showing to anyone.
// Run with `node fixtures/demo.ts` in packages/canvas, with the daemon running on this Mac (it serves the stills).
//
// Kept: the lane, its screen map, the versions where something real changed (test runs are left out), Jip's
// threads with Claude's replies, his drawings. Every screen's newest still, and the whole history of the screens the
// kept threads are about. Left out: other people's comments and names, turn summaries, wakes, grants, takes.
// Writes public/demo/log.json and public/demo/images/<hash> (a 640-pixel WebP of each still), which the build copies.
import { DatabaseSync } from 'node:sqlite';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { replay, type LogEntry } from '@avec/protocol';

const STORE = process.env.AVEC_HOME ?? join(homedir(), 'Library', 'Application Support', 'Avec');
const DAEMON = process.env.AVEC_DAEMON ?? 'http://127.0.0.1:4747';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'demo');

const LANE = 'lane_ef17cb9895aa4fc1';
/** Threads to keep, by the seq they were opened at: all Jip's, each a real request or idea. */
const THREAD_SEQS = [51, 52, 510, 511, 521, 700];
/** Who Jip was, under every id he signed in with. */
const JIP = { kind: 'person', id: 'p_jip', name: 'Jip' } as const;

type Json = Record<string, any>;
const db = new DatabaseSync(join(STORE, 'canvas.sqlite'), { readOnly: true });
const rows = db.prepare('select seq, at, actor, op from log order by seq').all() as { seq: number; at: number; actor: string; op: string }[];
const all = rows.map((r) => ({ seq: r.seq, at: r.at, actor: JSON.parse(r.actor) as Json, op: JSON.parse(r.op) as Json }));

// Versions: all but the test runs, each turn with what changed in plain words (its own summary was noise).
const versionOps = all.filter((e) => e.op.type === 'version.created' && e.op.version.laneId === LANE);
const keptVersions = new Map<string, Json>();
const summaries: Record<string, string> = {};
for (const e of versionOps) {
  const v = e.op.version;
  const s = v.summary as string;
  if (/^(Retake|Sharing test|Comment taken out)/.test(s)) continue;
  if (v.n >= 2 && v.n <= 6) {
    summaries[v.id] = [
      'Urgency strip in full colour, more room around it',
      'Prio 1 wraps, so its column is narrower',
      'Prio 1 moved to the trailing edge',
      'More padding inside the strip',
      'Description: up to three lines, scaled down a little',
    ][v.n - 2]!;
  } else if (v.n === 18) summaries[v.id] = 'More space above the urgency strip';
  else if (v.n === 19) summaries[v.id] = 'A clear button in the place search';
  else if (v.n === 20) summaries[v.id] = 'Amber alert: a larger icon above the title, centred';
  keptVersions.set(v.id, v);
}
// A dropped version is read as the kept one before it.
const nearest = new Map<string, string>();
{
  let last = '';
  for (const e of versionOps) {
    if (keptVersions.has(e.op.version.id)) last = e.op.version.id;
    nearest.set(e.op.version.id, last);
  }
}
const mapVersion = (id: string | undefined) => (id === undefined ? id : (nearest.get(id) ?? id));

// Threads and comments.
const threadIds = new Set(THREAD_SEQS.map((s) => all.find((e) => e.seq === s)!.op.thread.id as string));
const threadOf = (op: Json): string | undefined => op.thread?.id ?? op.comment?.threadId ?? op.threadId;
const keptComments = new Set<string>();
const keptStrokes = new Set<string>();
for (const e of all) {
  if (e.op.type === 'thread.opened' && threadIds.has(e.op.thread.id)) for (const s of e.op.thread.strokes ?? []) keptStrokes.add(s);
}

// Frames: per subject, the newest one in a kept version; for the subjects of kept threads, every changed one.
const storySubjects = new Set<string>();
for (const e of all) if (e.op.type === 'thread.opened' && threadIds.has(e.op.thread.id) && e.op.thread.anchor.screenId) storySubjects.add(`${e.op.thread.anchor.screenId}/${e.op.thread.anchor.stateId}`);
const frames = all.filter((e) => e.op.type === 'frame.captured' && e.op.frame.laneId === LANE && keptVersions.has(e.op.frame.versionId));
const keyOf = (f: Json) => `${f.subject.screenId}/${f.subject.stateId}`;
const newest = new Map<string, number>();
for (const e of frames) newest.set(keyOf(e.op.frame), e.seq);
const keptFrames = new Set<number>();
const lastHash = new Map<string, string>();
for (const e of frames) {
  const key = keyOf(e.op.frame);
  const hash = e.op.frame.image.hash as string;
  const changed = lastHash.get(key) !== hash;
  lastHash.set(key, hash);
  if (newest.get(key) === e.seq || (storySubjects.has(key) && changed)) keptFrames.add(e.seq);
}

const out: LogEntry[] = [];
const push = (e: { at: number; actor: Json; op: Json }) => {
  const actor = e.actor.kind === 'person' ? JIP : e.actor.kind === 'agent' ? { kind: 'agent', agent: e.actor.agent, laneId: e.actor.laneId } : e.actor;
  out.push({ seq: out.length + 1, at: e.at, actor, op: e.op } as unknown as LogEntry);
};
const author = (c: Json) => (c.author?.kind === 'person' ? { ...c, author: JIP } : c);

for (const e of all) {
  const op = e.op;
  switch (op.type) {
    case 'lane.registered':
      if (op.lane.id === LANE) push({ ...e, op: { ...op, lane: { ...op.lane, repoRoot: '~/Developer/zwaailicht', owner: JIP.id } } });
      break;
    case 'map.updated':
      if (op.laneId === LANE) push({ ...e, op: { ...op, versionId: mapVersion(op.versionId) } });
      break;
    case 'version.created':
      if (keptVersions.has(op.version.id)) {
        const n = [...keptVersions.keys()].indexOf(op.version.id) + 1;
        push({ ...e, op: { ...op, version: { ...op.version, n, summary: summaries[op.version.id] || op.version.summary } } });
      }
      break;
    case 'frame.captured':
      if (keptFrames.has(e.seq)) push(e);
      break;
    case 'thread.opened':
      if (threadIds.has(op.thread.id)) {
        keptComments.add(op.comment.id);
        push({ ...e, op: { ...op, thread: { ...op.thread, versionId: mapVersion(op.thread.versionId) }, comment: author(op.comment) } });
      }
      break;
    case 'comment.added':
      if (threadIds.has(op.comment.threadId)) {
        keptComments.add(op.comment.id);
        push({ ...e, op: { ...op, comment: author(op.comment) } });
      }
      break;
    case 'comment.delivered':
      if (keptComments.has(op.commentId)) push(e);
      break;
    case 'thread.resolved':
    case 'thread.reopened':
      if (threadIds.has(threadOf(op)!)) push(e);
      break;
    case 'stroke.added':
      if (keptStrokes.has(op.stroke.id)) push(e);
      break;
    case 'stroke.removed':
      if (keptStrokes.has(op.strokeId)) push(e);
      break;
    default:
      // turn.*, file.changed, thread.seen, grants, wakes, takes, builds, the second lane: not shown.
      break;
  }
}

// It must replay as a canvas.
const state = replay(out);
console.log(`${out.length} entries, ${Object.keys(state.frames).length} stills, ${Object.keys(state.threads).length} threads, ${Object.keys(state.versions).length} versions`);

await rm(OUT, { recursive: true, force: true });
await mkdir(join(OUT, 'images'), { recursive: true });
await writeFile(join(OUT, 'log.json'), JSON.stringify(out));
const hashes = new Set(out.filter((e) => e.op.type === 'frame.captured').map((e) => (e.op as Json).frame.image.hash as string));
let bytes = 0;
for (const hash of hashes) {
  const response = await fetch(`${DAEMON}/images/${hash}?w=640`);
  if (!response.ok) throw new Error(`No still ${hash} from the daemon (${response.status}). Is it running?`);
  const data = new Uint8Array(await response.arrayBuffer());
  bytes += data.byteLength;
  await writeFile(join(OUT, 'images', hash), data);
}
console.log(`${hashes.size} images, ${(bytes / 1e6).toFixed(1)} MB, in ${OUT}`);
