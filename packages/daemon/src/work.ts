// Persistent delivery state shared by native Claude and Codex chats. A transport ack is not a reply.
import type { AgentKind, Comment } from '@avec/protocol';
import type { Store } from './store.ts';
import { newId } from './ids.ts';

export interface WorkBatch {
  id: string; sessionId: string; commentIds: string[];
  phase: 'sending' | 'queued' | 'received' | 'paused' | 'review';
  createdAt: number;
}
export class WorkQueue {
  private store: Store;
  constructor(store: Store) { this.store = store; }
  get(lane: string, agent: AgentKind): WorkBatch | undefined {
    const value = this.store.meta(`work:${lane}:${agent}`);
    return value ? JSON.parse(value) : undefined;
  }
  save(lane: string, agent: AgentKind, batch: WorkBatch): void {
    this.store.setMeta(`work:${lane}:${agent}`, JSON.stringify(batch));
    this.store.append({ kind: 'system' }, { type: 'work.updated', laneId: lane, agent, commentIds: batch.commentIds, phase: batch.phase });
  }
  /** Keep one writer's canvas work active in a checkout. Native direct chat is outside this lock. */
  reserve(lane: string, agent: AgentKind, sessionId: string, comments: Comment[]): WorkBatch | undefined {
    if (Object.values(this.store.state.turns).some((t) => t.laneId === lane && (t.agent ?? 'claude') !== agent && this.store.state.running[t.sessionId] === t.id)) return undefined;
    for (const provider of ['claude', 'codex'] as const) {
      const current = this.get(lane, provider);
      if (current && !(provider !== agent && this.covered(current, provider)) && !this.finished(current, provider)) return undefined;
    }
    if (!comments.length) return undefined;
    const batch: WorkBatch = { id: newId('batch'), sessionId, commentIds: comments.map((c) => c.id), phase: 'sending', createdAt: Date.now() };
    this.save(lane, agent, batch);
    return batch;
  }
  finished(batch: WorkBatch, agent: AgentKind): boolean {
    if (batch.phase === 'paused' || batch.phase === 'review') return false;
    return this.covered(batch, agent);
  }
  covered(batch: WorkBatch, agent: AgentKind): boolean {
    const covered = new Set(Object.values(this.store.state.comments).filter((c) => c.author.kind === 'agent' && c.author.agent === agent).flatMap((c) => c.reply?.commentIds ?? []));
    return batch.commentIds.every((id) => covered.has(id));
  }
  transition(lane: string, agent: AgentKind, id: string, phase: WorkBatch['phase']): void {
    const batch = this.get(lane, agent);
    if (batch?.id === id && !(phase === 'queued' && ['received', 'paused', 'review'].includes(batch.phase))) this.save(lane, agent, { ...batch, phase });
  }
  received(lane: string, agent: AgentKind, sessionId: string | undefined, ids: string[]): void {
    const batch = this.get(lane, agent);
    if (batch && (!sessionId || batch.sessionId === sessionId) && batch.commentIds.some((id) => ids.includes(id)) && ['sending', 'queued'].includes(batch.phase)) this.transition(lane, agent, batch.id, 'received');
  }
  pause(lane: string, agent: AgentKind): void {
    const batch = this.get(lane, agent) ?? { id: newId('batch'), sessionId: '', commentIds: [], createdAt: Date.now(), phase: 'paused' as const };
    this.save(lane, agent, { ...batch, phase: 'paused' });
  }
  resume(lane: string, agent: AgentKind): void {
    const batch = this.get(lane, agent);
    if (!batch || !['paused', 'review', 'sending'].includes(batch.phase)) return;
    if (batch.commentIds.length && batch.commentIds.every((id) => !this.store.state.deliveredByAgent[`${id}:${agent}`])) {
      // Explicit owner review, not automatic recovery. A refused native submit can now be tried again.
      this.store.setMeta(`work:${lane}:${agent}`, '');
      this.store.append({ kind: 'system' }, { type: 'work.updated', laneId: lane, agent, commentIds: batch.commentIds, phase: 'queued' });
    } else this.transition(lane, agent, batch.id, 'received');
  }
  replied(lane: string, agent: AgentKind): void {
    const batch = this.get(lane, agent);
    if (batch && this.finished(batch, agent)) this.store.append({ kind: 'system' }, { type: 'work.updated', laneId: lane, agent, commentIds: batch.commentIds, phase: 'replied' });
  }
}
