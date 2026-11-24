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
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { levelOn, type Id, type LogEntry } from '@avec/protocol';
import { DEFAULT_CLAUDE_MODEL, spawnWith } from './iterate.ts';
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';

const system = { kind: 'system' } as const;

export const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin');

/** One headless turn: given the lane's folder, the session to resume (if any), a new session id and the prompt. */
export type WakeRun = (run: { cwd: string; resume?: string; fork: boolean; sessionId: string; prompt: string; model?: string }) => Promise<void>;

export interface WakeOptions {
  /** How long the agent stays awake with nothing to do. */
  idleMs?: number;
  /** How long one turn may take. */
  turnMs?: number;
  /** Runs a turn. The default is Claude Code, headless, with the Avec plugin. Tests put a stand-in here. */
  run?: WakeRun;
  now?: () => number;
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
  #options: Required<Omit<WakeOptions, 'run'>> & { run: WakeRun };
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
    const lane = this.store.state.lanes[laneId];
    // Only lanes of this Mac.
    if (!lane || (lane.host !== undefined && lane.host !== this.lanes.here.host)) return;
    const who = entry.actor;
    if (who.kind !== 'person' || levelOn(this.store.state, lane, who.id, this.lanes.here) < 3) {
      this.#say(laneId, null, 'Only people who may start processes on this Mac can wake its agent.');
      return;
    }
    if ((lane.agent ?? 'claude') !== 'claude') {
      this.#say(laneId, null, 'Only Claude can be woken from the canvas for now.');
      return;
    }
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
    const lane = this.store.state.lanes[laneId];
    if (!awake || awake.running || !lane) return;
    awake.running = true;
    try {
      for (;;) {
        if (this.#awake.get(laneId) !== awake) return;
        const resume = awake.session ?? lastSession(this.store, laneId);
        // The session itself unless something has it open; a new one when there is none.
        const fork = !!resume && this.lanes.sessionOpen(resume);
        const sessionId = resume && !fork ? resume : randomUUID();
        const prompt = this.lanes.handOver(laneId, sessionId);
        if (!prompt) return;
        const model = this.lanes.agentModel(laneId) ?? DEFAULT_CLAUDE_MODEL;
        try {
          await this.#options.run({ cwd: lane.repoRoot, ...(resume ? { resume } : {}), fork, sessionId, prompt, model });
          awake.session = sessionId;
        } catch (error) {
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
    if (turn.laneId === laneId && (!last || turn.startedAt > last.at)) last = { at: turn.startedAt, sessionId: turn.sessionId };
  }
  return last?.sessionId;
}

/** Claude Code, headless, in the lane's folder, with the Avec plugin so the turn becomes a version and replies reach the canvas. */
/**
 * What a woken turn may do without asking anyone. Everything else goes to the Mac's owner. Read-only shell commands
 * only: Claude Code checks each part of a compound command against these, so `git status && rm x` still asks.
 */
export const WAKE_ALLOWED = [
  'Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'TodoWrite',
  'mcp__plugin_avec_avec__read_comment_context', 'mcp__plugin_avec_avec__reply_to_comment', 'mcp__plugin_avec_avec__build_app',
  'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(ls:*)', 'Bash(pwd)',
];

/** Claude Code, headless, in the lane's folder, with the Avec plugin so the turn becomes a version and replies reach the canvas. */
export const claudeTurn: WakeRun = async ({ cwd, resume, fork, sessionId, prompt, model }) => {
  const args = [
    '-p', '--output-format', 'json',
    ...(resume ? ['--resume', resume] : []),
    ...(fork ? ['--fork-session', '--session-id', sessionId] : resume ? [] : ['--session-id', sessionId]),
    '--plugin-dir', PLUGIN_DIR,
    ...(model ? ['--model', model] : []),
    '--permission-mode', 'default',
    '--permission-prompt-tool', 'mcp__plugin_avec_avec__approve',
    '--allowedTools', ...WAKE_ALLOWED,
  ];
  // The approval tool may wait half an hour for the owner: Claude Code's own limit on a tool call is raised past it.
  await spawnWith('claude', args, cwd, prompt, { AVEC_WOKEN: '1', AVEC_SESSION: sessionId, MCP_TOOL_TIMEOUT: String(35 * 60_000) }, 60 * 60_000);
};
