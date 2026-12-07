// A log as a real Mac writes it, forwarded to the room under the room's rules: nothing honest may be refused.
// The entries come from the daemon's own code (lanes, hooks, versions, the map, stills, comments from the Mac's
// page, the agent's replies, approvals), plus the shapes older Macs wrote that the room still has to take.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
import { SLICE_FIELDS, admit, apply, emptyState, forShare, fromHost, touches, type Actor, type LogEntry } from '@avec/protocol';
import { Approvals } from '../src/approvals.ts';
import { Stills } from '../src/capture/stills.ts';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const temp = (name: string) => { const dir = mkdtempSync(join(tmpdir(), `avec-forward-${name}-`)); dirs.push(dir); return dir; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();

/** The room's rules as they were before the review (d2e53cf), read from git; undefined when that commit is not here. */
async function oldRules(): Promise<{ fromHost: typeof fromHost; apply: typeof apply; emptyState: typeof emptyState } | undefined> {
  const top = sh(process.cwd(), 'git', 'rev-parse', '--show-toplevel');
  let files: string[];
  try {
    files = sh(top, 'git', 'ls-tree', '--name-only', 'd2e53cf', 'packages/protocol/src/').split('\n');
  } catch {
    return undefined;
  }
  const dir = temp('old-rules');
  for (const file of files) writeFileSync(join(dir, file.split('/').at(-1)!), execFileSync('git', ['show', `d2e53cf:${file}`], { cwd: top }));
  const share = (await import(join(dir, 'share.ts'))) as { fromHost: typeof fromHost };
  const state = (await import(join(dir, 'state.ts'))) as { apply: typeof apply; emptyState: typeof emptyState };
  return { fromHost: share.fromHost, apply: state.apply, emptyState: state.emptyState };
}

test('a log as a real Mac writes it goes through the room’s rules without one entry refused, as before the review', async (t) => {
  const repo = temp('repo');
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  sh(repo, 'git', 'config', 'user.email', 'test@localhost');
  sh(repo, 'git', 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'App.swift'), 'struct App {}\n');
  sh(repo, 'git', 'add', '-A');
  sh(repo, 'git', 'commit', '-q', '-m', 'First');
  const root = sh(repo, 'git', 'rev-parse', '--show-toplevel');
  const store = new Store(temp('home'));
  const lanes = new Lanes(store);
  const me: Actor = { kind: 'person', id: 'p_local', name: 'Jip' };
  lanes.here = { owners: new Set(['p_local']) };
  const lane = lanes.register(root, 'p_local');
  const hook = (event: string, session: string, extra: object = {}) => lanes.onHook({ hook_event_name: event, session_id: session, cwd: root, permission_mode: 'default', ...extra });

  // The map, then a turn that edits a file and makes a version.
  mkdirSync(join(root, '.avec'), { recursive: true });
  writeFileSync(join(root, '.avec', 'map.json'), JSON.stringify({ version: 1, app: { name: 'App', web: { origin: 'http://127.0.0.1:3000' } }, screens: [{ id: 'Home', title: 'Home', states: [{ id: 'default', title: 'Default' }] }], transitions: [{ from: 'Home', element: 'Home.next', to: 'Home' }], flows: [{ id: 'walk', title: 'Walk', steps: [{ screen: 'Home' }] }] }));
  lanes.syncMap(lane);
  hook('UserPromptSubmit', 's1');
  writeFileSync(join(root, 'App.swift'), 'struct App { let x = 1 }\n');
  hook('PostToolUse', 's1', { tool_name: 'Edit', tool_input: { file_path: join(root, 'App.swift') } });
  hook('Stop', 's1', { last_assistant_message: 'Added x.' });

  // Stills, as the capture code makes them: one plain, one tall with a pinned header, one of a web page.
  const versionId = store.state.laneVersions[lane.id]!.at(-1)!;
  const png = await sharp({ create: { width: 60, height: 120, channels: 3, background: '#808080' } }).png().toBuffer();
  const stills = new Stills(store, lane, versionId);
  stills.add({ subject: { screenId: 'Home', stateId: 'default' }, source: 'preview', title: 'Home', png, screen: { width: 20, height: 40 }, regions: [{ identifier: 'Home.next', label: 'Next', kind: 'Button', frame: { x: 1, y: 2, width: 10, height: 4 } }], sourceFile: 'App.swift' });
  stills.add({ subject: { screenId: 'Home', stateId: 'default', appearance: 'dark' }, source: 'preview', title: 'Home', png, screen: { width: 20, height: 20 }, regions: [], pinned: { top: 5, bottom: 0 } });
  stills.add({ subject: { screenId: 'Home' }, source: 'web', title: 'Home', png, screen: { width: 20, height: 40 }, regions: [], web: { path: '/', viewport: { width: 390, height: 844 } }, webCapture: { truncated: false, elementsVersion: 2 } });
  await stills.done();
  // A still from an old capture: its scale written as null. `apply` repairs it; the room must take it.
  store.append({ kind: 'system' }, { type: 'frame.captured', frame: { id: 'f_0123456789abcdef', laneId: lane.id, versionId, subject: { screenId: 'Old' }, source: 'preview', title: 'Old', image: { hash: 'a'.repeat(32), width: 60, height: 120, scale: null as unknown as number }, regions: [], capturedAt: 1 } });

  // A comment on the Mac's own page, the agent reads it and replies; an approval asked and answered.
  const opened = admit({ type: 'thread.opened', thread: { id: 'th_AbCdEfGhIjKlMnOp', anchor: { laneId: lane.id, screenId: 'Home', element: 'Home.next' }, status: 'open', createdAt: 0 }, comment: { id: 'c_AbCdEfGhIjKlMnOp', threadId: 'th_AbCdEfGhIjKlMnOp', author: me, text: '@claude bigger', mentions: [], createdAt: 0 } }, store.state, me);
  assert.equal(typeof opened, 'object');
  store.append(me, opened as never);
  hook('UserPromptSubmit', 's2');
  const read = (await lanes.context('th_AbCdEfGhIjKlMnOp', { agent: 'claude', sessionId: 's2' })) as { receipt: string };
  lanes.reply('th_AbCdEfGhIjKlMnOp', 'It is bigger now.', 'done', { agent: 'claude', sessionId: 's2', laneId: lane.id }, read.receipt);
  const approvals = new Approvals(store, lanes, { timeoutMs: 60_000 });
  const requestId = approvals.ask(lane.id, 's2', 'Bash', { command: 'make' });
  store.append(me, { type: 'approval.answered', requestId, answer: 'allow' });
  hook('Stop', 's2', { last_assistant_message: 'Done.' });
  approvals.stop();
  store.append(me, { type: 'grant.changed', host: 'host_mac0001', person: 'p_friend01', level: 2 });

  // Takes, as iterate.ts writes them; work and capture progress, as the queue and the capture code do.
  const asked = admit({ type: 'iteration.asked', iteration: { id: 'it_AbCdEfGhIjKlMnOp', laneId: lane.id, anchor: { screenId: 'Home', stateId: 'default' }, prompt: 'Try shapes', count: 2 } }, store.state, me, () => false, Date.now(), lanes.here);
  assert.equal(typeof asked, 'object');
  store.append(me, asked as never);
  const system: Actor = { kind: 'system' };
  store.append(system, { type: 'iteration.planned', iterationId: 'it_AbCdEfGhIjKlMnOp', fromVersionId: versionId, takes: [{ id: 'tk_0123456789abcdef', letter: 'A', direction: 'Round: a round one' }, { id: 'tk_fedcba9876543210', letter: 'B', direction: 'Square: a square one' }] });
  store.append(system, { type: 'take.updated', iterationId: 'it_AbCdEfGhIjKlMnOp', takeId: 'tk_0123456789abcdef', status: 'building' });
  store.append(system, { type: 'version.created', version: { id: 'v_take0123456789ab', laneId: 'tk_0123456789abcdef', n: 1, kind: 'turn', tree: 'abc', files: [{ path: 'App.swift', status: 'M', source: 'git' }], summary: 'Made it round.', createdAt: Date.now() } });
  const takeStills = new Stills(store, { ...lane, id: 'tk_0123456789abcdef' }, 'v_take0123456789ab', lane.id);
  takeStills.add({ subject: { screenId: 'Home', stateId: 'default' }, source: 'preview', title: 'Home', png, screen: { width: 20, height: 40 }, regions: [] });
  await takeStills.done();
  store.append(system, { type: 'take.updated', iterationId: 'it_AbCdEfGhIjKlMnOp', takeId: 'tk_0123456789abcdef', status: 'ready', note: 'Made it round.', versionId: 'v_take0123456789ab' });
  store.append(system, { type: 'take.updated', iterationId: 'it_AbCdEfGhIjKlMnOp', takeId: 'tk_fedcba9876543210', status: 'failed', note: 'Nothing changed.' });
  store.append(system, { type: 'iteration.ended', iterationId: 'it_AbCdEfGhIjKlMnOp', outcome: 'dropped' });
  store.append(system, { type: 'work.updated', laneId: lane.id, agent: 'claude', commentIds: ['c_AbCdEfGhIjKlMnOp'], phase: 'replied' });
  store.append(system, { type: 'capture.updated', laneId: lane.id, versionId, phase: 'updating' });
  store.append(system, { type: 'capture.updated', laneId: lane.id, versionId, phase: 'ready' });

  // Progress as an old log holds it, for the check of what each op touches.
  const progressEntries: LogEntry[] = [
    { seq: 0, at: 1, actor: system, op: { type: 'work.updated', laneId: lane.id, agent: 'claude', commentIds: [], phase: 'queued' } },
    { seq: 0, at: 1, actor: system, op: { type: 'capture.updated', laneId: lane.id, versionId, phase: 'ready' } },
    { seq: 0, at: 1, actor: me, op: { type: 'thread.seen', threadId: 'th_AbCdEfGhIjKlMnOp' } },
    { seq: 0, at: 1, actor: me, op: { type: 'stroke.added', stroke: { id: 'st_AbCdEfGhIjKlMnOp', anchor: { laneId: lane.id }, points: [[0, 0, 0.5]], color: '#000000', width: 2, author: me, createdAt: 1 } } },
    { seq: 0, at: 1, actor: system, op: { type: 'member.removed', personId: 'p_friend01' } },
  ];

  // Forwarded, every entry is taken.
  const owner = { kind: 'person', id: 'p_jip', name: 'Jip' } as const;
  const room = emptyState();
  const refused: string[] = [];
  let seq = 0;
  for (const entry of store.since(0)) {
    const shared = forShare(entry);
    if (!shared) continue;
    const taken = fromHost(shared, room, 'host_mac0001', owner);
    if (typeof taken === 'string') { refused.push(`${entry.op.type}: ${taken}`); continue; }
    apply(room, { ...taken, seq: ++seq } as LogEntry);
  }
  assert.deepEqual(refused, []);
  const kinds = new Set([...store.since(0)].map((e) => e.op.type));
  for (const kind of ['lane.registered', 'map.updated', 'turn.started', 'file.changed', 'version.created', 'frame.captured', 'thread.opened', 'comment.added', 'comment.delivered', 'approval.needed', 'approval.answered', 'turn.ended', 'grant.changed', 'iteration.asked', 'iteration.planned', 'take.updated', 'iteration.ended']) assert.ok(kinds.has(kind as never), `the log has a ${kind}`);
  // Progress stays out of the log: it is live state beside it.
  assert.ok(!kinds.has('work.updated') && !kinds.has('capture.updated'), 'no progress in the log');
  assert.equal(store.progress.captures[lane.id]?.phase, 'ready');
  assert.equal(store.progress.work[`${lane.id}:claude`]?.phase, 'replied');

  // Each entry changes only the parts of the state its op says it touches: what a page redraws on it is enough.
  const check = emptyState();
  for (const entry of [...store.since(0), ...progressEntries]) {
    const before = Object.fromEntries(Object.entries(check).map(([k, v]) => [k, JSON.stringify(v)]));
    apply(check, { ...entry, seq: check.seq + 1 });
    const allowed = new Set(['seq', ...touches(entry.op).flatMap((slice) => SLICE_FIELDS[slice])]);
    for (const [field, value] of Object.entries(check)) {
      if (JSON.stringify(value) !== before[field]) assert.ok(allowed.has(field), `${entry.op.type} changed ${field}, which it does not say it touches`);
    }
  }

  // The same log under the rules from before the review: they took the same entries, so nothing honest is lost.
  const old = await oldRules();
  if (!old) return void t.skip('d2e53cf is not in this checkout');
  const before = old.emptyState();
  // Ops added since then, which those rules never heard of.
  const newer = new Set(['version.measured']);
  const takenBefore: string[] = [], takenNow = [...store.since(0)].filter((e) => forShare(e) && !newer.has(e.op.type)).map((e) => `${e.seq} ${e.op.type}`);
  let n = 0;
  for (const entry of store.since(0)) {
    if (newer.has(entry.op.type)) continue;
    const shared = forShare(entry);
    if (!shared) continue;
    const taken = old.fromHost(shared, before, 'host_mac0001', owner);
    if (typeof taken === 'string') continue;
    old.apply(before, { ...taken, seq: ++n } as LogEntry);
    takenBefore.push(`${entry.seq} ${entry.op.type}`);
  }
  assert.deepEqual(takenNow, takenBefore, 'every entry the old rules took, the new ones take');
});

test('mixed versions: a new Mac and an old room, an old page and a new room', async () => {
  const top = sh(process.cwd(), 'git', 'rev-parse', '--show-toplevel');
  let files: string[];
  try { files = sh(top, 'git', 'ls-tree', '--name-only', 'd2e53cf', 'packages/protocol/src/').split('\n'); } catch { return; }
  const dir = temp('old-wire');
  for (const file of files) writeFileSync(join(dir, file.split('/').at(-1)!), execFileSync('git', ['show', `d2e53cf:${file}`], { cwd: top }));
  const old = (await import(join(dir, 'wire.ts'))) as { parseClientMessage(raw: string): unknown; parseServerMessage(raw: string): { t: string } | null };
  // A new Mac's progress, to an old room: not understood, so ignored, never an error.
  assert.equal(old.parseClientMessage(JSON.stringify({ t: 'progress', progress: { work: {}, captures: {} } })), null);
  // A new room to an old page: progress and the new welcome fields are passed over, entries read as before.
  assert.equal(old.parseServerMessage(JSON.stringify({ t: 'progress', progress: { work: {}, captures: {} } })), null);
  const welcome = old.parseServerMessage(JSON.stringify({ t: 'welcome', canvasId: 'c', head: 3, logId: 'L', person: 'p_a', pong: true }));
  assert.equal(welcome?.t, 'welcome');
  const entries = old.parseServerMessage(JSON.stringify({ t: 'entries', entries: [{ seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'thread.seen', threadId: 'th_x' } }] }));
  assert.equal(entries?.t, 'entries');
  // A forwarded reply that names refusals is still a reply an old Mac reads.
  assert.equal(old.parseServerMessage(JSON.stringify({ t: 'forwarded', upTo: 3, refused: [{ seq: 2, reason: 'x' }] }))?.t, 'forwarded');
});
