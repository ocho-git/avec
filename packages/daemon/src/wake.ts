// Waking a lane's agent from the canvas, when nobody has it open on this Mac.
//
// Someone who may start processes on this Mac (level 3) asks; this Mac checks that itself, whatever the room
// says. While awake, the daemon stands in for an open session: the lane counts as listening, and whatever
// reaches the agent is run as one headless turn of the lane's own Claude session: that session itself when nothing
// has it open (so `claude --resume` at the Mac carries on from there), a fork of it when something does (so a
// window is never written to by two programs). After a while with nothing to do, it goes back to sleep.
//
// A turn is a normal session with the owner's own settings, in the normal permission mode (measured: `auto`
// went ahead with `rm -rf` outside the project and a POST to another server, since the prompt asked for them,
// and here the prompt is someone else's comment). Reading and editing the project, the Avec tools and read-only
// git just run; anything else is asked of the Mac's owner on the canvas (approvals.ts), who alone can allow it.
// Reading and editing are scoped to the lane's folder, never git's own files, keys or secrets. When the comments
// that woke the turn are from someone who may not start processes here, what a build runs is off limits too
// (`wakeRules`). Nor does their change build or serve on this Mac until someone who may start processes here
// says yes (runs.ts).
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { own, judgedAs, levelOn, ownsLane, type CanvasState, type Comment, type Here, type Id, type Lane, type LogEntry } from '@avec/protocol';
import { DEFAULT_CLAUDE_MODEL, spawnWith } from './iterate.ts';
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';

const system = { kind: 'system' } as const;

export const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin');

/** One headless turn: given the lane's folder, the session to resume (if any), a new session id and the prompt. */
/**
 * One headless turn: given the lane's folder, the session to resume (if any), a new session id and the prompt.
 * `restricted`: the turn acts on words of someone below level 3 on this Mac, so it may not touch build inputs.
 */
export type WakeRun = (run: { cwd: string; resume?: string; fork: boolean; sessionId: string; prompt: string; model?: string; restricted: boolean; nested?: string[] }) => Promise<void>;

export interface WakeOptions {
  /** How long the agent stays awake with nothing to do. */
  idleMs?: number;
  /** How long one turn may take. */
  turnMs?: number;
  /** Runs a turn. The default is Claude Code, headless, with the Avec plugin. Tests put a stand-in here. */
  run?: WakeRun;
  now?: () => number;
  /**
   * Called before a turn that acts on words of someone below level 3 here: their change may not run until someone
   * who may start processes here says yes (runs.ts).
   */
  hold?: (laneId: Id, by: { id: Id; name: string }, sessionId?: string) => void;
}

interface Awake {
  until: number;
  timer: NodeJS.Timeout;
  running: boolean;
  /** The session the last woken turn ran in: the next one resumes it. */
  session?: string;
}

export class Wakes {
  readonly store: Store;
  readonly lanes: Lanes;
  #options: Required<Omit<WakeOptions, 'run' | 'hold'>> & Pick<WakeOptions, 'hold'> & { run: WakeRun };
  #awake = new Map<Id, Awake>();

  constructor(store: Store, lanes: Lanes, options: WakeOptions = {}) {
    this.store = store;
    this.lanes = lanes;
    // A turn may wait up to half an hour on the owner's answer, so it is given an hour.
    this.#options = { idleMs: 30 * 60_000, turnMs: 60 * 60_000, now: Date.now, run: claudeTurn, ...options };
    store.subscribe((entry) => this.#onEntry(entry));
  }

  /** Whether the lane's agent is awake because someone woke it. */
  isAwake(laneId: Id): boolean {
    return this.#awake.has(laneId);
  }

  #onEntry(entry: LogEntry): void {
    if (entry.op.type !== 'agent.wakeAsked') return;
    const laneId = entry.op.laneId;
    const lane = own(this.store.state.lanes, laneId);
    // Only lanes of this Mac.
    if (!lane || (lane.host !== undefined && lane.host !== this.lanes.here.host)) return;
    const who = entry.actor;
    if (who.kind !== 'person' || levelOn(this.store.state, lane, who.id, this.lanes.here) < 3) {
      this.#say(laneId, null, 'Only people who may start processes on this Mac can wake its agent.');
      return;
    }
    if ((entry.op.agent ?? lane.agent ?? 'claude') !== 'claude') return;
    // Someone has it open and idle: it already hears everything.
    if (this.lanes.sessionListening(laneId) && !this.#awake.has(laneId)) return;
    this.#stayAwake(laneId);
  }

  /** Awake (again) for the idle time from now. */
  #stayAwake(laneId: Id): void {
    const until = this.#options.now() + this.#options.idleMs;
    const known = this.#awake.get(laneId);
    if (known) clearTimeout(known.timer);
    const awake: Awake = known ?? { until, timer: undefined as unknown as NodeJS.Timeout, running: false };
    awake.until = until;
    awake.timer = setTimeout(() => this.sleep(laneId), this.#options.idleMs);
    awake.timer.unref();
    this.#awake.set(laneId, awake);
    this.#say(laneId, until);
    if (!known) this.lanes.standIn(laneId, (id) => void this.#turn(id));
  }

  /** Back to sleep: the lane stops listening, unless a session of its own is. */
  sleep(laneId: Id, note?: string): void {
    const awake = this.#awake.get(laneId);
    if (!awake) return;
    clearTimeout(awake.timer);
    this.#awake.delete(laneId);
    this.lanes.standIn(laneId, undefined);
    this.#say(laneId, null, note);
  }

  /** Puts everything to sleep, as the daemon stops. */
  stop(): void {
    for (const laneId of [...this.#awake.keys()]) this.sleep(laneId);
  }

  #say(laneId: Id, until: number | null, note?: string): void {
    this.store.append(system, { type: 'agent.awake', laneId, until, ...(note ? { note } : {}) });
  }

  /** Runs turns until nothing more is waiting. One at a time per lane. */
  async #turn(laneId: Id): Promise<void> {
    const awake = this.#awake.get(laneId);
    const lane = own(this.store.state.lanes, laneId);
    if (!awake || awake.running || !lane) return;
    awake.running = true;
    try {
      for (;;) {
        if (this.#awake.get(laneId) !== awake) return;
        const resume = awake.session ?? lastSession(this.store, laneId);
        // The session itself unless something has it open; a new one when there is none.
        const fork = !!resume && this.lanes.sessionOpen(resume);
        const sessionId = resume && !fork ? resume : randomUUID();
        const offered = this.lanes.offer(laneId, sessionId);
        if (!offered) return;
        const model = this.lanes.agentModel(laneId) ?? DEFAULT_CLAUDE_MODEL;
        const restricted = restrictedBy(this.store.state, lane, offered.comments, this.lanes.here);
        if (restricted) {
          // Before anything is edited: the preview stops, and what the turn changes waits for a yes to run.
          const author = offered.comments.find((c) => c.author.kind === 'person' && !ownsLane(lane, judgedAs(c.author)!, this.lanes.here) && levelOn(this.store.state, lane, judgedAs(c.author)!, this.lanes.here) < 3)?.author;
          if (author?.kind === 'person') this.#options.hold?.(laneId, { id: judgedAs(author)!, name: author.name }, sessionId);
        }
        try {
          await this.lanes.serial(laneId, () => this.#options.run({ cwd: lane.repoRoot, ...(resume ? { resume } : {}), fork, sessionId, prompt: offered.text, model, restricted, nested: nestedLanes(this.store.state, lane) }));
          offered.ack();
          awake.session = sessionId;
        } catch (error) {
          // What the turn did not show it had is offered again later.
          offered.nack();
          console.log(`${new Date().toISOString()} woken turn in ${lane.title} failed: ${error instanceof Error ? error.message : error}`);
          this.sleep(laneId, 'The woken turn failed on the Mac. Open Claude Code there to see why.');
          return;
        }
        this.#stayAwake(laneId);
      }
    } finally {
      awake.running = false;
    }
  }
}

/** The lane's newest Claude session, from the turns in the log. */
export function lastSession(store: Store, laneId: Id): string | undefined {
  let last: { at: number; sessionId: string } | undefined;
  for (const turn of Object.values(store.state.turns)) {
    if (turn.laneId === laneId && (turn.agent ?? 'claude') === 'claude' && (!last || turn.startedAt > last.at)) last = { at: turn.startedAt, sessionId: turn.sessionId };
  }
  return last?.sessionId;
}

/** Whether a woken turn acts on words of someone who may not start processes on this Mac: then it may not change what a build runs. */
export function restrictedBy(state: CanvasState, lane: Lane, comments: readonly Comment[], here: Here): boolean {
  return comments.some((c) => c.author.kind === 'person' && !ownsLane(lane, judgedAs(c.author)!, here) && levelOn(state, lane, judgedAs(c.author)!, here) < 3);
}

/**
 * What a woken turn may do without asking anyone. Everything else goes to the Mac's owner. Read-only shell commands
 * only: Claude Code checks each part of a compound command against these, so `git status && rm x` still asks.
 * Paths follow Claude Code's permission rules: `./` is the lane's folder (the turn's working directory), `**` any
 * depth below it, `~/` the home folder. An `Edit(...)` rule covers every tool that writes a file (Write, MultiEdit,
 * NotebookEdit), and a deny rule beats any allow rule.
 */
export const WAKE_ALLOWED = [
  'Read(./**)', 'Edit(./**)', 'TodoWrite',
  'mcp__plugin_avec_avec__read_comment_context', 'mcp__plugin_avec_avec__reply_to_comment', 'mcp__plugin_avec_avec__build_app',
  'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(ls:*)', 'Bash(pwd)',
];

const both = (path: string) => [`Read(${path})`, `Edit(${path})`];

/**
 * Never, for any woken turn: git's own files (its hooks run code), secrets, keys, and Avec's own files other than the
 * screen map (which the agent keeps up, as it always does).
 */
export const WAKE_DENIED = [
  ...both('./.git/**'), 'Edit(**/.git/**)',
  ...both('**/.env*'), ...both('**/.dev.vars'),
  ...both('**/.ssh/**'), ...both('~/.ssh/**'),
  'Edit(./.avec/*/**)', 'Edit(./.avec/.*)',
];

/**
 * Also never, when the turn acts on words of someone below level 3: what a build runs besides the app's own code.
 * Project files and build settings, package manifests and tool configs, scripts, and the screen map (which names
 * the commands a web lane runs).
 */
export const WAKE_DENIED_BUILD_INPUTS = [
  'Edit(./.avec/**)', 'Edit(**/.avec/**)',
  // Other checkouts inside this one: Claude's app puts worktrees here, and each may be a lane with its own map.
  'Edit(./.claude/worktrees/**)', 'Edit(**/.claude/**)',
  // Installed packages a build or a dev server runs: git ignores them, so they would not show in a version.
  'Edit(**/node_modules/**)', 'Edit(**/Pods/**)', 'Edit(**/.build/**)', 'Edit(**/DerivedData/**)', 'Edit(**/vendor/**)',
  'Edit(**/*.pbxproj)', 'Edit(**/*.xcconfig)', 'Edit(**/project.yml)', 'Edit(**/Package.swift)', 'Edit(**/Podfile)',
  'Edit(**/package.json)', 'Edit(**/*.config.*)',
  'Edit(**/*.sh)', 'Edit(**/Makefile)', 'Edit(**/scripts/**)',
];

/** The rule lists a woken turn runs with. */
export function wakeRules(restricted: boolean, nested: readonly string[] = []): { allowed: string[]; denied: string[] } {
  // Every lane whose folder is inside this one is off limits too: its map and build files are its own.
  const lanes = restricted ? nested.map((rel) => `Edit(./${rel}/**)`) : [];
  return { allowed: [...WAKE_ALLOWED], denied: [...WAKE_DENIED, ...(restricted ? WAKE_DENIED_BUILD_INPUTS : []), ...lanes] };
}

/** Claude Code, headless, in the lane's folder, with the Avec plugin so the turn becomes a version and replies reach the canvas. */
export const claudeTurn: WakeRun = async ({ cwd, resume, fork, sessionId, prompt, model, restricted, nested }) => {
  const rules = wakeRules(restricted, nested);
  const args = [
    '-p', '--output-format', 'json',
    ...(resume ? ['--resume', resume] : []),
    ...(fork ? ['--fork-session', '--session-id', sessionId] : resume ? [] : ['--session-id', sessionId]),
    // When the plugin is also installed in Claude Code, this copy replaces it by name for this turn: it is not
    // loaded twice (Claude Code's plugin docs, "Name conflicts").
    '--plugin-dir', PLUGIN_DIR,
    ...(model ? ['--model', model] : []),
    '--permission-mode', 'default',
    '--permission-prompt-tool', 'mcp__plugin_avec_avec__approve',
    '--allowedTools', ...rules.allowed,
    '--disallowedTools', ...rules.denied,
  ];
  // The approval tool may wait half an hour for the owner: Claude Code's own limit on a tool call is raised past it.
  await spawnWith('claude', args, cwd, prompt, { AVEC_WOKEN: '1', AVEC_SESSION: sessionId, MCP_TOOL_TIMEOUT: String(35 * 60_000) }, 60 * 60_000);
};

/** The folders, relative to `lane`'s, of the other lanes inside it (a worktree under `.claude/worktrees/`, say). */
export function nestedLanes(state: CanvasState, lane: Lane): string[] {
  return Object.values(state.lanes)
    .filter((other) => other.id !== lane.id && other.repoRoot.startsWith(`${lane.repoRoot}/`))
    .map((other) => other.repoRoot.slice(lane.repoRoot.length + 1));
}
