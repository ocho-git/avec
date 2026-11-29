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
import { admit, apply, emptyState, forShare, fromHost, type Actor, type LogEntry } from '@avec/protocol';
import { Approvals } from '../src/approvals.ts';
import { Stills } from '../src/capture/stills.ts';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const temp = (name: string) => { const dir = mkdtempSync(join(tmpdir(), `avec-forward-${name}-`)); dirs.push(dir); return dir; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();

test('a log as a real Mac writes it goes through the room’s rules without one entry refused', async () => {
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
  await lanes.context('th_AbCdEfGhIjKlMnOp', { agent: 'claude', sessionId: 's2' });
  lanes.reply('th_AbCdEfGhIjKlMnOp', 'It is bigger now.', 'done', { agent: 'claude', sessionId: 's2', laneId: lane.id });
  const approvals = new Approvals(store, lanes, { timeoutMs: 60_000 });
  const requestId = approvals.ask(lane.id, 's2', 'Bash', { command: 'make' });
  store.append(me, { type: 'approval.answered', requestId, answer: 'allow' });
  hook('Stop', 's2', { last_assistant_message: 'Done.' });
  approvals.stop();
  store.append(me, { type: 'grant.changed', host: 'host_mac0001', person: 'p_friend01', level: 2 });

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
  for (const kind of ['lane.registered', 'map.updated', 'turn.started', 'file.changed', 'version.created', 'frame.captured', 'thread.opened', 'comment.added', 'comment.delivered', 'approval.needed', 'approval.answered', 'turn.ended', 'grant.changed']) assert.ok(kinds.has(kind as never), `the log has a ${kind}`);
});
