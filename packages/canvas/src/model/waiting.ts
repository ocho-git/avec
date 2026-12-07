// What waits on a Mac's owner, across every project: changes held for their yes (first builds among them), a chat's
// tool waiting for approval, and a Claude chat that is not reporting. The hold card's own words come from hold.ts; the
// lane's canvas and the home page's list both build its input here. Pure, so each state can be tested and rendered.
import { laneOfTake, ownsLane, runDeclined, runOpen, takeById, type CanvasState, type ChatRequest, type Id, type Lane, type RunWait, type Turn } from '@avec/protocol';
import { holdView, type HoldInput, type HoldView } from './hold.ts';
import { personName, type Viewer } from './asks.ts';

/**
 * A yes this page gave to a change's card that its Mac has not carried out a while later. Only a card whose Mac said
 * it closes cards (`closes`) counts: such a Mac closes it once it builds, says it waits for a turn (`run.queued`), or
 * asks again. Cards answered before, or asked by an older Avec, read as answered.
 */
export function notTaken(run: RunWait, lane: { id: Id }, now: number, answered: ReadonlySet<string>): boolean {
  return !!run.closes && answered.has(cardKey(run)) && run.allowedAt !== undefined && !run.queuedTurn && run.by.id !== 'new-checkout' && run.laneId === lane.id && now - run.allowedAt > 20_000;
}
export const cardKey = (run: RunWait) => `${run.laneId}:${run.at}`;
/** "Anna", "Anna and Bo", "Anna, Bo and Cas". */
export const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** The turn a yes on this card waits for, while it really is the running one: its Mac said so (`run.queued`). */
export function queuedOn(state: CanvasState, run: RunWait): Turn | undefined {
  if (run.allowedAt === undefined || !run.queuedTurn) return undefined;
  const turn = state.turns[run.queuedTurn];
  return turn && turn.endedAt === undefined && state.running[turn.sessionId] === turn.id ? turn : undefined;
}

/** The project a card is about: its own lane, or the lane a take belongs to. */
export function laneOfRun(state: CanvasState, run: RunWait): Lane | undefined {
  return state.lanes[run.laneId] ?? state.lanes[laneOfTake(state, run.laneId) ?? ''];
}

/** The cards the viewer answers: open ones first, then said no to, queued behind a chat, or a yes not taken. */
export function cardsToShow(state: CanvasState, viewer: Pick<Viewer, 'me' | 'here'>, now: number, answered: ReadonlySet<string>): { run: RunWait; lane: Lane }[] {
  return Object.values(state.runs ?? {}).flatMap((run: RunWait) => {
    const lane = laneOfRun(state, run);
    if (!lane || !viewer.me || !ownsLane(lane, viewer.me, viewer.here)) return [];
    if (!runOpen(run) && !runDeclined(run) && !queuedOn(state, run) && !notTaken(run, lane, now, answered)) return [];
    return [{ run, lane }];
  }).sort((a, b) => Number(runDeclined(a.run)) - Number(runDeclined(b.run)));
}

export interface CardContext {
  names: ReadonlyMap<Id, string>;
  me: Id | null;
  now: number;
  answered: ReadonlySet<string>;
  /** "this Mac", "Bo’s Mac". */
  mac: string;
  mayRecheck: boolean;
  untrusted: string | null;
}

/** What the hold card says for a card, as hold.ts reads it. */
export function holdInputFor(state: CanvasState, run: RunWait, lane: Lane, c: CardContext): HoldInput {
  const take = run.laneId !== lane.id ? takeById(state, run.laneId)?.take : undefined;
  // Everyone whose request is in the change: "Anna’s", "Anna and Bo’s".
  const names = [run.by, ...(run.others ?? [])].map((p) => personName(state, p.id, c.names, p.name));
  // One card for the repository: every worktree changed since, built together on a yes.
  const where = [lane.title, ...(run.also ?? []).map((a) => state.lanes[a.laneId]?.title ?? 'another worktree')];
  // A preview Avec did not start (the project's own dev server) keeps reloading edits: Avec cannot stop it.
  const web = state.maps[lane.id]?.app.web;
  // Today: the time alone. Before: with the day.
  const when = (t: number) => new Date(t).toLocaleString(undefined, { ...(new Date(t).toDateString() === new Date(c.now).toDateString() ? {} : { weekday: 'short' }), hour: 'numeric', minute: '2-digit' });
  const queued = queuedOn(state, run);
  return {
    kind: runDeclined(run) ? 'declined' : notTaken(run, lane, c.now, c.answered) ? 'notTaken' : queued ? 'queued' : 'waiting',
    whose: `${listed(names)}’s`,
    where: listed(where),
    mac: c.mac,
    ...(take ? { take: take.letter } : {}),
    ...(run.by.id === 'new-checkout' ? { newCheckout: run.by.name } : {}),
    ...(run.firstBuild && run.by.id !== 'new-checkout' ? { firstBuild: true } : {}),
    ...(run.mine ? { mine: true } : {}),
    ...(run.since !== undefined ? { asked: when(run.since) } : {}),
    ...(run.again ? { again: true } : {}),
    ...(run.unread ? { unread: run.unread } : {}),
    ...(c.mayRecheck ? { mayRecheck: true } : {}),
    ...(run.working && (runOpen(run) || runDeclined(run)) ? { working: true } : {}),
    ...(web && !web.command?.length ? { ownServer: true } : {}),
    untrusted: c.untrusted,
    ...(run.declinedBy !== undefined ? { declinedBy: run.declinedBy === c.me ? 'You' : personName(state, run.declinedBy, c.names) } : {}),
    ...(queued ? { agent: queued.agent === 'codex' ? 'codex' : 'claude' } : {}),
    ...(run.guarded ? { guarded: true, ...(run.changed?.length ? { changed: run.changed } : {}), ...(run.changedMore ? { changedMore: run.changedMore } : {}), ...(run.changes?.length ? { changes: run.changes, changeCount: run.changeCount ?? run.changes.length } : {}), ...(run.wide ? { wide: true } : {}), ...(run.ownServer ? { guardedOwnServer: true } : {}) } : {}),
  };
}

export type Waiting =
  | { kind: 'hold'; key: string; laneId: Id; project: string; run: RunWait; view: HoldView }
  | { kind: 'approval'; key: string; laneId: Id; project: string; agent: 'claude' | 'codex'; request: ChatRequest }
  | { kind: 'silent'; key: string; laneId: Id; project: string };

export interface WaitingInput {
  state: CanvasState;
  viewer: Pick<Viewer, 'me' | 'here' | 'names'>;
  now: number;
  answered: ReadonlySet<string>;
  /** Each chat's open requests, by `lane:agent`. */
  requests: ReadonlyMap<string, readonly ChatRequest[]>;
  /** Projects whose Claude chat works without reporting to Avec. */
  reporting: Readonly<Record<string, 'silent' | 'restart'>>;
}

/**
 * Everything waiting on the owner, across projects: what needs an answer first (held changes, approvals), then the
 * quiet cards (said no to, queued, not taken), then chats not reporting. Retired projects are left out.
 */
export function waitingOnOwner(input: WaitingInput): Waiting[] {
  const { state, viewer, now, answered } = input;
  const live = (lane: Lane | undefined): lane is Lane => !!lane && !lane.retiredAt && !!viewer.me && ownsLane(lane, viewer.me, viewer.here);
  const holds = cardsToShow(state, viewer, now, answered).filter(({ lane }) => live(lane)).map(({ run, lane }): Waiting => ({
    kind: 'hold', key: `hold:${cardKey(run)}`, laneId: lane.id, project: lane.title, run,
    view: holdView({ ...holdInputFor(state, run, lane, { names: viewer.names, me: viewer.me, now, answered, mac: 'this Mac', mayRecheck: true, untrusted: null }), shownAbove: lane.title }),
  }));
  const approvals: Waiting[] = [];
  for (const [key, requests] of input.requests) {
    const [laneId = '', agent] = key.split(':');
    const lane = state.lanes[laneId];
    if (!live(lane) || (agent !== 'claude' && agent !== 'codex')) continue;
    for (const request of requests) if (request.kind === 'approval') approvals.push({ kind: 'approval', key: `approval:${key}:${request.id}`, laneId, project: lane.title, agent, request });
  }
  const silent = Object.entries(input.reporting).filter(([laneId, why]) => why === 'silent' && live(state.lanes[laneId]))
    .map(([laneId]): Waiting => ({ kind: 'silent', key: `silent:${laneId}`, laneId, project: state.lanes[laneId]!.title }));
  const asking = holds.filter((h) => h.kind === 'hold' && !h.view.quiet);
  const quiet = holds.filter((h) => h.kind === 'hold' && h.view.quiet);
  return [...asking, ...approvals, ...quiet, ...silent];
}
