// The Claude mod polls only for the chat explicitly connected to this checkout.
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';

export function nativeMessage(store: Store, lanes: Lanes, base: string, body: Record<string, unknown>): object {
  const lane = lanes.laneAt(String(body.cwd ?? ''));
  if (!lane) throw new Error('Open this project with avec setup first.');
  const session = String(body.session ?? '');
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(session)) throw new Error('Missing chat identity.');
  const key = `native:${lane.id}:claude`;
  const bound = store.meta(key);
  const action = body.action;
  if (action === 'hello' || action === 'connect') {
    if (bound && bound !== session && action !== 'connect') return { connected: false, note: 'Another chat is linked. Use /avec-connect here to switch.' };
    const work = lanes.work.get(lane.id, 'claude');
    if (bound && bound !== session && work && !lanes.work.finished(work, 'claude')) throw new Error('Finish or review the current canvas batch before switching chats.');
    store.setMeta(key, session);
    store.setMeta(`binding:${lane.id}:claude`, session);
    store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now()));
    lanes.nativeSeen(lane.id);
    return { connected: true, lane: lane.title };
  }
  if (bound !== session) return { connected: false };
  store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now()));
  lanes.nativeSeen(lane.id);
  if (action === 'pause') lanes.work.pause(lane.id, 'claude');
  if (action === 'resume') lanes.work.resume(lane.id, 'claude');
  if (action === 'start' || action === 'finish') {
    lanes.onHook({ managed: true, agent: 'claude', cwd: lane.repoRoot, session_id: session, hook_event_name: action === 'start' ? 'UserPromptSubmit' : 'Stop' });
  }
  if (action === 'ack') {
    const work = lanes.work.get(lane.id, 'claude');
    if (work && work.id === body.batch && work.sessionId === session) {
      for (const id of work.commentIds) if (!store.state.deliveredByAgent[`${id}:claude`]) store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: session }, { type: 'comment.delivered', commentId: id, sessionId: session });
      lanes.work.transition(lane.id, 'claude', work.id, 'queued');
    }
  }
  if (action !== 'poll') return { connected: true };
  const active = lanes.work.get(lane.id, 'claude');
  if (active?.phase === 'sending' && Date.now() - active.createdAt > 30_000) lanes.work.transition(lane.id, 'claude', active.id, 'review');
  const prepared = lanes.desktopComments(lane.id, base, 'claude');
  if (!prepared.comments.length || Date.now() - prepared.comments[0]!.createdAt < 500) return { connected: true };
  const batch = lanes.work.reserve(lane.id, 'claude', session, prepared.comments);
  return batch ? { connected: true, batch: batch.id, text: prepared.text } : { connected: true };
}
