// Asking the Mac's owner to allow something its agent wants to do, from the canvas.
//
// A woken agent runs headless: whatever its permissions do not allow yet comes here instead of a prompt on the
// screen (Claude Code's `--permission-prompt-tool`). It goes in the log as `approval.needed`; the canvas shows it to
// the owner, and nobody else; the room emails them if it stays unseen. Their answer comes back as
// `approval.answered`, which this Mac takes only from its owner, whatever the room says. With no answer in time,
// it is a no.
import { own, ownsLane, type Id, type LogEntry } from '@avec/protocol';
import { relative } from 'node:path';
import { newId } from './ids.ts';
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';

export type Answer = 'allow' | 'deny' | 'expired';

const system = { kind: 'system' } as const;

/** Hides what looks like a key, a token or a password, so a command can be shown on the canvas. */
export function mask(text: string): string {
  return text
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (_, k: string) => `${k} •••`)
    .replace(/\b(password|passwd|token|secret|api[_-]?key)(\s*[=:]\s*|\s+)("[^"]*"|'[^']*'|[^\s"']+)/gi, (_, k: string, sep: string) => `${k}${sep}•••`)
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, '•••');
}

/** What the agent wants to do, in one short text for the owner: the command, the file, the address. */
export function describe(tool: string, input: Record<string, unknown>, root: string): string {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const path = (p: unknown) => {
    const s = str(p);
    return s.startsWith(`${root}/`) ? relative(root, s) : s;
  };
  let text: string;
  switch (tool) {
    case 'Bash':
      text = str(input.command);
      break;
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'Read':
    case 'NotebookEdit':
      text = `${tool} ${path(input.file_path ?? input.notebook_path)}`;
      break;
    case 'WebFetch':
      text = `Open ${str(input.url)}`;
      break;
    case 'WebSearch':
      text = `Search the web for "${str(input.query)}"`;
      break;
    default:
      text = `${tool.replace(/^mcp__(plugin_)?/, '').replace(/__/g, ' ')} ${JSON.stringify(input)}`;
  }
  return mask(text.trim()).slice(0, 600);
}

interface Pending {
  laneId: Id;
  resolve: (answer: Answer) => void;
  timer: NodeJS.Timeout;
  answer?: Answer;
}

export class Approvals {
  readonly store: Store;
  readonly lanes: Lanes;
  #timeoutMs: number;
  #pending = new Map<Id, Pending>();
  #settled = new Map<Id, Promise<Answer>>();

  constructor(store: Store, lanes: Lanes, options: { timeoutMs?: number } = {}) {
    this.store = store;
    this.lanes = lanes;
    this.#timeoutMs = options.timeoutMs ?? 30 * 60_000;
    store.subscribe((entry) => this.#onEntry(entry));
  }

  /** Asks the owner. Returns the request's id at once; `answer(id)` waits for what they say. */
  ask(laneId: Id, sessionId: string, tool: string, input: Record<string, unknown>): Id {
    // Waiting on a permission is a sign of life: the turn is not swept as stale while it waits.
    this.lanes.touch(sessionId);
    const lane = own(this.store.state.lanes, laneId);
    const requestId = newId('ap');
    let resolve!: (answer: Answer) => void;
    const settled = new Promise<Answer>((r) => (resolve = r));
    const timer = setTimeout(() => {
      // Nobody answered: a no, said in the log so the canvas stops asking.
      if (!this.store.state.approvals[requestId]?.answer) this.store.append(system, { type: 'approval.answered', requestId, answer: 'expired' });
    }, this.#timeoutMs);
    timer.unref();
    this.#pending.set(requestId, { laneId, resolve, timer });
    this.#settled.set(requestId, settled);
    this.store.append(system, { type: 'approval.needed', laneId, sessionId, requestId, tool, summary: describe(tool, input, lane?.repoRoot ?? '') });
    return requestId;
  }

  /** The answer, once there is one, or undefined after `waitMs` (ask again). */
  async answer(requestId: Id, waitMs = 25_000): Promise<Answer | undefined> {
    const settled = this.#settled.get(requestId);
    if (!settled) {
      const known = this.store.state.approvals[requestId]?.answer;
      return known ?? 'expired';
    }
    let timer: NodeJS.Timeout | undefined;
    const later = new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), waitMs)));
    try {
      return await Promise.race([settled, later]);
    } finally {
      clearTimeout(timer);
    }
  }

  #onEntry(entry: LogEntry): void {
    const op = entry.op;
    if (op.type === 'member.removed' && entry.actor.kind === 'system') return this.#dropFor(op.personId, op.canvas);
    if (op.type !== 'approval.answered') return;
    const pending = this.#pending.get(op.requestId);
    if (!pending) return;
    const lane = own(this.store.state.lanes, pending.laneId);
    // Only the owner of this Mac lets its agent do something, checked here whatever the room said. `expired` is
    // this Mac's own word.
    const fromOwner = entry.actor.kind === 'person' && ownsLane(lane, entry.actor.id, this.lanes.here);
    const fromHere = entry.actor.kind === 'system' && op.answer === 'expired';
    if (!fromOwner && !fromHere) return;
    clearTimeout(pending.timer);
    this.#pending.delete(op.requestId);
    pending.resolve(op.answer);
    // Kept a little while for a poll that is on its way.
    setTimeout(() => this.#settled.delete(op.requestId), 60_000).unref();
  }

  /**
   * Someone was taken off the canvas: whatever their agent turns still ask of the owner ends as a no. A turn counts
   * as theirs when a comment of theirs was handed to its session.
   */
  #dropFor(personId: Id, canvas?: Id): void {
    const state = this.store.state;
    // Off one canvas only: its projects' turns alone (`member.removed` with its canvas).
    const onCanvas = (requestId: Id) => canvas === undefined || own(state.lanes, state.approvals[requestId]?.laneId ?? '')?.repo === canvas;
    const sessions = new Set(Object.entries(state.delivered).filter(([id]) => {
      const author = own(state.comments, id)?.author;
      return author?.kind === 'person' && author.id === personId;
    }).map(([, d]) => d.sessionId));
    for (const [requestId, pending] of [...this.#pending]) {
      if (!sessions.has(state.approvals[requestId]?.sessionId ?? '') || !onCanvas(requestId)) continue;
      clearTimeout(pending.timer);
      this.#pending.delete(requestId);
      pending.resolve('expired');
      if (!state.approvals[requestId]?.answer) this.store.append(system, { type: 'approval.answered', requestId, answer: 'expired' });
    }
  }

  /** Everything still asked of the owner ends as a no, as the daemon stops. */
  stop(): void {
    for (const [requestId, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.resolve('expired');
      this.store.append(system, { type: 'approval.answered', requestId, answer: 'expired' });
    }
    this.#pending.clear();
  }
}
