// The guard as a model: random walks over a project with two worktrees, a repository nested inside it and a project
// of its own, an owner's chat and two friends' chats, hand-overs with a chat, without one, and to a woken turn that
// never starts, writes git sees and does not (node_modules, ignored folders, .env), versions, cards and answers, the
// clock jumping, restarts, and builds that are slow and see writes while they run.
//
// Hooks are not in the safety path any more (runs.ts): a chat seen elsewhere only guards more. So the walk does not
// drive the plugin's hook scripts; it drives the gate and the copies themselves.
//
// After every build that starts, the invariant: the project was not guarded at that moment, or the tree it started on
// is one the owner approved, and what the build read, file by file and before and after a write mid-build, is exactly
// what the owner was shown when approving it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runOpen, type Actor, type Lane } from '@avec/protocol';
import { Lanes } from '../src/lanes.ts';
import { Runs } from '../src/runs.ts';
import { Store } from '../src/store.ts';
import { hashTree } from '../src/tree.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-guard-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8' }).trim();
const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
const friends = [{ kind: 'person', id: 'p_anna', name: 'Anna' }, { kind: 'person', id: 'p_cy', name: 'Cy' }] as const;

/** A small, seeded random source: a failing walk names its seed. */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  const next = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 0x1_0000_0000; };
  return { next, pick: <T>(a: readonly T[]): T => a[Math.floor(next() * a.length)]!, chance: (p: number) => next() < p };
}

function repo(root: string, files: Record<string, string>): void {
  mkdirSync(root, { recursive: true });
  sh(root, 'git', 'init', '-q', '-b', 'main');
  for (const [p, t] of Object.entries(files)) { mkdirSync(join(root, p, '..'), { recursive: true }); writeFileSync(join(root, p), t); }
  sh(root, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'add', '-A');
  sh(root, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'commit', '-qm', 'first');
}

/** Every file under a folder, as a build would read it: path to text. `.git` left out. */
function readAll(root: string, rel = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of readdirSync(join(root, rel)).sort()) {
    if (name === '.git') continue;
    const p = rel ? `${rel}/${name}` : name;
    const st = lstatSync(join(root, p));
    if (st.isDirectory()) for (const [k, v] of readAll(root, p)) out.set(k, v);
    else if (st.isFile()) out.set(p, readFileSync(join(root, p), 'utf8'));
  }
  return out;
}

interface World {
  home: string;
  store: Store;
  lanes: Lanes;
  runs: Runs;
  lane: Record<'P' | 'W' | 'N' | 'Q', Lane>;
  /** What the owner was shown for each tree they approved: the copy, file by file. */
  shown: Map<string, Map<string, string>>;
  builds: number;
  checked: number;
  clock: number;
  log: string[];
}

function boot(w: World): void {
  w.lanes = new Lanes(w.store);
  w.lanes.here = { host: 'here', owners: new Set(['p_me']) };
  w.runs = new Runs(w.store, w.lanes, {
    stopPreview: () => false,
    run: () => undefined,
    executed: (id, root, tree) => {
      const lane = w.store.state.lanes[id];
      const guarded = lane ? w.runs.guarded(lane) : undefined;
      // The invariant, at the moment the process starts.
      if (tree === undefined) assert.equal(guarded, false, `${id} started on its live folder while guarded\n${w.log.join('\n')}`);
      else assert.ok((JSON.parse(w.store.meta(`approved:${id}`) ?? '[]') as string[]).includes(tree), `${id} started on a tree not approved\n${w.log.join('\n')}`);
      w.checked++;
    },
  });
}

async function world(): Promise<World> {
  const base = temp('p');
  const P = join(base, 'P'), Wt = join(temp('w'), 'W'), Q = join(temp('q'), 'Q');
  repo(P, { 'A.swift': 'let a = 0\n', '.gitignore': 'node_modules/\nGenerated/\n.env\n', 'node_modules/pkg/index.js': 'module.exports = 0\n', '.env': 'KEY=0\n' });
  sh(P, 'git', 'worktree', 'add', '-q', '-b', 'w', Wt);
  repo(join(P, 'Vendor', 'Kit'), { 'K.swift': 'let k = 0\n' });
  repo(Q, { 'B.swift': 'let b = 0\n' });
  const w = { home: temp('home'), shown: new Map(), builds: 0, checked: 0, clock: Date.now(), log: [] } as unknown as World;
  w.store = new Store(w.home);
  boot(w);
  w.store.append(me, { type: 'grant.changed', host: 'here', person: 'p_anna', level: 2 });
  w.store.append(me, { type: 'grant.changed', host: 'here', person: 'p_cy', level: 2 });
  const add = (root: string) => w.lanes.register(sh(root, 'git', 'rev-parse', '--show-toplevel'), 'p_me');
  w.lane = { P: add(P), W: add(Wt), N: add(join(P, 'Vendor', 'Kit')), Q: add(Q) };
  for (const lane of Object.values(w.lane)) {
    const card = w.store.state.runs?.[lane.id];
    if (card && runOpen(card)) w.store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: card.versionId });
  }
  await w.runs.answered();
  await w.runs.idle();
  return w;
}

const FILES = ['A.swift', 'node_modules/pkg/index.js', 'Generated/out.js', '.env', 'Sources/New.swift'];

async function walk(seed: number, steps: number): Promise<{ builds: number; checked: number; guardedBuilds: number }> {
  const r = rng(seed);
  const w = await world();
  const names = ['P', 'W', 'N', 'Q'] as const;
  let n = 0, guardedBuilds = 0;
  const realNow = Date.now.bind(Date);
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    for (let step = 0; step < steps; step++) {
      const at = r.pick(names);
      const lane = w.lane[at];
      const kind = r.pick(['hand', 'hand', 'handNoChat', 'wake', 'write', 'write', 'write', 'chatWrite', 'version', 'build', 'build', 'slowBuild', 'yes', 'yes', 'no', 'back', 'clock', 'restart'] as const);
      w.log.push(`${seed}#${step} ${kind} ${at}`);
      switch (kind) {
        case 'hand': {
          const who = r.pick(friends);
          const id = `c${String(++n).padStart(6, '0')}`;
          w.store.append(who, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: who, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
          w.store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: `s_${who.id}` }, { type: 'comment.delivered', commentId: `c_${id}`, sessionId: `s_${who.id}` });
          break;
        }
        case 'handNoChat': w.runs.hold(lane.id, { id: r.pick(friends).id, name: 'Someone' }); break;
        // A wake for a friend's words whose turn never starts: the words were handed all the same.
        case 'wake': w.runs.hold(lane.id, { id: friends[0].id, name: 'Anna' }, `s_wake_${++n}`); break;
        case 'write': case 'chatWrite': {
          const file = r.pick(FILES);
          mkdirSync(join(lane.repoRoot, file, '..'), { recursive: true });
          writeFileSync(join(lane.repoRoot, file), `// ${++n}\n`);
          // A friend's chat working here: guards it too, if it was handed words anywhere.
          if (kind === 'chatWrite') w.runs.tool(`s_${r.pick(friends).id}`, 'Edit', [lane]);
          break;
        }
        case 'version': try { w.lanes.syncVersion(lane); } catch { /* Nothing new. */ } break;
        case 'build': case 'slowBuild': {
          const wait = await w.runs.mayRunNow(lane);
          if (wait) break;
          // Sometimes the tree moves between the gate's yes and the start: a write, and a request that brings the
          // copy up to it first.
          if (r.chance(0.4)) {
            const file = join(lane.repoRoot, r.pick(FILES));
            mkdirSync(join(file, '..'), { recursive: true });
            writeFileSync(file, `// race ${++n}\n`);
            w.runs.mayRunNow(lane).catch(() => undefined);
          }
          const shownNow = (root: string, tree?: string) => {
            if (!tree) return;
            const want = w.shown.get(tree);
            assert.ok(want, `a tree started that the owner was never shown\n${w.log.join('\n')}`);
            assert.deepEqual(readAll(root), want, `what the build read is not what the owner approved\n${w.log.join('\n')}`);
          };
          let tree: string | undefined;
          await w.runs.exec(lane, async (root) => {
            w.builds++;
            tree = root === lane.repoRoot ? undefined : (JSON.parse(w.store.meta(`approved:${lane.id}`) ?? '[]') as string[]).find((t) => { try { assert.deepEqual(readAll(root), w.shown.get(t)); return true; } catch { return false; } });
            if (root !== lane.repoRoot) { guardedBuilds++; assert.ok(tree, `what the build read matches no approved tree\n${w.log.join('\n')}`); }
            shownNow(root, tree);
            if (kind === 'slowBuild') {
              // A write to the live folder, and a request that would bring the copy up, while the build runs.
              const file = join(lane.repoRoot, r.pick(FILES));
              mkdirSync(join(file, '..'), { recursive: true });
              writeFileSync(file, `// mid ${++n}\n`);
              const asked = w.runs.mayRunNow(lane).catch(() => undefined);
              // Long enough for a copy update to finish, if anything let one run during the build.
              await Promise.race([asked, new Promise((res) => setTimeout(res, 150))]);
              shownNow(root, tree);
            }
          }).catch((error: Error) => { if (!/changed since its tree was approved|not ready/.test(error.message)) throw error; });
          break;
        }
        case 'yes': case 'no': case 'back': {
          await w.runs.idle();
          await new Promise((res) => setImmediate(res));
          const card = w.store.state.runs?.[lane.id];
          if (!card || !card.guarded || card.allowedAt !== undefined) break;
          if (kind === 'yes' && card.tree) {
            // What the owner is shown: the copy as it is, which must be the card's tree.
            const copy = w.runs.copyOf(lane.id);
            if ((await hashTree(copy, undefined, { git: 'root' })).hash !== card.tree) break;
            w.shown.set(card.tree, readAll(copy));
          }
          w.store.append(me, { type: kind === 'no' ? 'run.declined' : 'run.allowed', laneId: lane.id, versionId: card.versionId, ...(kind === 'back' ? { back: true } : {}) });
          await w.runs.answered();
          await w.runs.idle();
          break;
        }
        case 'clock': offset += r.pick([-86_400_000, -3_600_000, 3_600_000, 86_400_000 * 3]); break;
        case 'restart': {
          await w.runs.idle();
          w.runs.close();
          w.store.close();
          w.store = new Store(w.home);
          boot(w);
          for (const k of names) w.lane[k] = w.store.state.lanes[w.lane[k].id]!;
          break;
        }
      }
    }
    await w.runs.idle();
  } finally {
    Date.now = realNow;
    w.runs.close();
    w.store.close();
  }
  return { builds: w.builds, checked: w.checked, guardedBuilds };
}

test('random walks: every build started on an approved tree, read exactly as shown, or when nothing guarded it', async () => {
  let builds = 0, guarded = 0, checked = 0;
  for (let seed = 1; seed <= 24; seed++) {
    const got = await walk(seed * 7919, 70);
    builds += got.builds; guarded += got.guardedBuilds; checked += got.checked;
  }
  assert.ok(builds > 20, `the walks built something (${builds})`);
  assert.ok(guarded > 5, `and some of it from approved copies (${guarded})`);
  assert.equal(checked, builds, 'every start was checked');
});

test("the owner's no reaches the thread a friend's words were asked on instead, not only the friend's own", async () => {
  const w = await world();
  try {
    const lane = w.lane.P, anna = friends[0];
    const claude: Actor = { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's_me' };
    const at = Date.now();
    // Anna's thread, never handed to an agent here, and the owner's Ask mine instead copy of it, which was.
    w.store.append(anna, { type: 'thread.opened', thread: { id: 'th_anna', anchor: { laneId: lane.id }, status: 'open', createdAt: at }, comment: { id: 'c_anna', threadId: 'th_anna', author: anna, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: at } });
    w.store.append(me, { type: 'thread.opened', thread: { id: 'th_mine', anchor: { laneId: lane.id }, status: 'open', createdAt: at, askedFrom: 'th_anna' }, comment: { id: 'c_mine', threadId: 'th_mine', author: me, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: at } });
    w.store.append(claude, { type: 'comment.delivered', commentId: 'c_mine', sessionId: 's_me' });
    writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 1\n');
    await w.runs.mayRunNow(lane);
    await w.runs.idle();
    const card = w.store.state.runs?.[lane.id];
    assert.ok(card?.guarded, 'the asked-instead words guard the project');
    w.store.append(me, { type: 'run.declined', laneId: lane.id, versionId: card.versionId });
    await w.runs.answered();
    await w.runs.idle();
    const said = (threadId: string) => Object.values(w.store.state.comments).filter((c) => c.threadId === threadId && c.author.kind === 'agent').map((c) => c.text);
    assert.deepEqual(said('th_mine'), ['Me said no to building this change, so it stays unbuilt.']);
    assert.deepEqual(said('th_anna'), []);
  } finally {
    w.runs.close();
    w.store.close();
  }
});
