// The Claude mod polls only for the chat explicitly connected to this checkout.
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';

/** How long the linked chat may stay silent before a new chat may take its place. */
export const STALE_MS = 30_000;
const OTHER_CHAT = 'Another chat is linked to Avec here. Type /avec-connect to use this one.';

export function nativeMessage(store: Store, lanes: Lanes, base: string, body: Record<string, unknown>): object {
  const lane = lanes.laneAt(String(body.cwd ?? ''));
  if (!lane) throw new Error('Open this project with avec setup first.');
  const session = String(body.session ?? '');
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(session)) throw new Error('Missing chat identity.');
  const key = `native:${lane.id}:claude`;
  const bound = store.meta(key);
  const action = body.action;
  if (action === 'hello' || action === 'connect') {
    const work = lanes.work.get(lane.id, 'claude');
    const busy = !!work && !lanes.work.finished(work, 'claude');
    if (bound && bound !== session && action === 'hello') {
      // A new chat takes over from one that has gone quiet: it polls every 1.5 s while open.
      const seen = Number(store.meta(`native-seen:${lane.id}:claude`) ?? 0);
      if (busy || Date.now() - seen < STALE_MS) return { connected: false, note: OTHER_CHAT };
    }
    if (bound && bound !== session && busy) throw new Error('Finish or review the current canvas batch before switching chats.');
    store.setMeta(key, session);
    store.setMeta(`binding:${lane.id}:claude`, session);
    store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now()));
    lanes.nativeSeen(lane.id);
    return { connected: true, lane: lane.title };
  }
  if (bound !== session) return { connected: false };
  store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now()));
  lanes.nativeSeen(lane.id);
  // A submit whose ack was lost is confirmed by the mod's next call.
  if (typeof body.ack === 'string') confirm(store, lanes, lane.id, session, body.ack);
  if (action === 'pause') lanes.work.pause(lane.id, 'claude');
  if (action === 'resume') lanes.work.resume(lane.id, 'claude');
  if (action === 'start' || action === 'finish') {
    lanes.onHook({ managed: true, agent: 'claude', cwd: lane.repoRoot, session_id: session, hook_event_name: action === 'start' ? 'UserPromptSubmit' : 'Stop' });
  }
  if (action === 'ack') confirm(store, lanes, lane.id, session, body.batch);
  if (action !== 'poll') return { connected: true };
  const active = lanes.work.get(lane.id, 'claude');
  if (active?.phase === 'sending' && Date.now() - active.createdAt > 30_000) lanes.work.transition(lane.id, 'claude', active.id, 'review');
  const prepared = lanes.desktopComments(lane.id, base, 'claude');
  if (!prepared.comments.length || Date.now() - prepared.comments[0]!.createdAt < 500) return { connected: true };
  const batch = lanes.work.reserve(lane.id, 'claude', session, prepared.comments);
  return batch ? { connected: true, batch: batch.id, text: prepared.text } : { connected: true };
}

/** The mod submitted this batch: its comments are delivered now. A late confirmation also settles a batch sent for review. */
function confirm(store: Store, lanes: Lanes, laneId: string, session: string, batchId: unknown): void {
  const work = lanes.work.get(laneId, 'claude');
  if (!work || work.id !== batchId || work.sessionId !== session) return;
  for (const id of work.commentIds) if (!store.state.deliveredByAgent[`${id}:claude`]) store.append({ kind: 'agent', agent: 'claude', laneId, sessionId: session }, { type: 'comment.delivered', commentId: id, sessionId: session });
  if (work.phase === 'review') lanes.work.save(laneId, 'claude', { ...work, phase: 'queued' });
  else lanes.work.transition(laneId, 'claude', work.id, 'queued');
}

/**
 * The poll's answer, with a batch in it, never reached the mod (the connection closed first). Nothing was submitted,
 * so the batch is let go and its comments wait to be offered again.
 */
export function nativeUnsent(store: Store, lanes: Lanes, body: Record<string, unknown>, batchId: string): void {
  const lane = lanes.laneAt(String(body.cwd ?? ''));
  const work = lane && lanes.work.get(lane.id, 'claude');
  if (!lane || !work || work.id !== batchId || work.phase !== 'sending') return;
  if (work.commentIds.some((id) => store.state.deliveredByAgent[`${id}:claude`])) return;
  store.setMeta(`work:${lane.id}:claude`, '');
  store.append({ kind: 'system' }, { type: 'work.updated', laneId: lane.id, agent: 'claude', commentIds: work.commentIds, phase: 'queued' });
}
