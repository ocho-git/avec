// Private agent conversations travel beside the canvas log. Native thread ids, prompts and tool arguments
// never become canvas ops. Both the room and the hosting Mac validate the destination and the caller.
import { parseChatItems, type ChatItem } from './chat.ts';
import { levelOn, maySeeChat, ownsLane, type Here } from './permissions.ts';
import type { CanvasState } from './state.ts';

export type ChatAgent = 'claude' | 'codex';
export interface ChatTarget { laneId: string; agent: ChatAgent }
export const conversationKey = (t: ChatTarget): string => `${t.laneId}:${t.agent}`;
export interface ChatQuestion { id: string; header: string; question: string; options?: { label: string; description: string }[] }
export interface ChatRequest {
  id: string;
  kind: 'approval' | 'question';
  title: string;
  questions?: ChatQuestion[];
}
export interface ConversationStatus {
  phase: 'idle' | 'working' | 'queued' | 'waiting' | 'error' | 'offline';
  mode: 'managed' | 'attached';
  note?: string;
  model?: string;
  models?: { id: string; label: string }[];
  requests?: ChatRequest[];
  canStop?: boolean;
  connected?: boolean;
  desktopThreadId?: string;
  desktopTitle?: string;
}
export interface ConversationUpdate {
  target: ChatTarget;
  items: ChatItem[];
  reset?: boolean;
  status?: ConversationStatus;
  closed?: string;
}
export interface ConversationCommand {
  id: string;
  target: ChatTarget;
  action: 'send' | 'steer' | 'stop' | 'answer' | 'wake' | 'new' | 'link' | 'unlink' | 'retry' | 'pause' | 'resume';
  threadId?: string;
  text?: string;
  model?: string;
  requestId?: string;
  answer?: 'allow' | 'deny';
  answers?: Record<string, string[]>;
  /** Context is selected by id. No arbitrary local file path can arrive from a browser. */
  frameId?: string;
}
export type ConversationResult = { id: string; ok: boolean; reason?: string };

const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const short = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
export function parseChatTarget(v: unknown): ChatTarget | null {
  return object(v) && short(v.laneId, 64) && (v.agent === 'claude' || v.agent === 'codex') ? { laneId: v.laneId, agent: v.agent } : null;
}
export function parseChatTargets(v: unknown): ChatTarget[] | null {
  if (!Array.isArray(v) || v.length > 4) return null;
  const targets = v.map(parseChatTarget);
  return targets.every((t): t is ChatTarget => t !== null) ? [...new Map(targets.map((t) => [conversationKey(t), t])).values()] : null;
}
export function parseConversationCommand(v: unknown): ConversationCommand | null {
  if (!object(v) || !short(v.id, 64) || !/^[\w-]+$/.test(v.id)) return null;
  const target = parseChatTarget(v.target);
  if (!target || !['send', 'steer', 'stop', 'answer', 'wake', 'new', 'link', 'unlink', 'retry', 'pause', 'resume'].includes(String(v.action))) return null;
  const action = v.action as ConversationCommand['action'];
  if (action === 'link' && (typeof v.threadId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v.threadId))) return null;
  if ((action === 'send' || action === 'steer') && (!short(v.text, 32_000) || !v.text.trim())) return null;
  if (action === 'answer' && !short(v.requestId)) return null;
  let answers: Record<string, string[]> | undefined;
  if (v.answers !== undefined) {
    if (!object(v.answers) || Object.keys(v.answers).length > 10) return null;
    answers = {};
    for (const [k, value] of Object.entries(v.answers)) {
      if (!short(k) || !Array.isArray(value) || value.length > 10 || !value.every((x) => typeof x === 'string' && x.length <= 4000)) return null;
      Object.defineProperty(answers, k, { value, enumerable: true });
    }
  }
  return { id: v.id, target, action,
    ...(short(v.threadId, 36) ? { threadId: v.threadId } : {}),
    ...(typeof v.text === 'string' ? { text: v.text.trim() } : {}),
    ...(short(v.model) ? { model: v.model } : {}),
    ...(short(v.requestId) ? { requestId: v.requestId } : {}),
    ...(v.answer === 'allow' || v.answer === 'deny' ? { answer: v.answer } : {}),
    ...(answers ? { answers } : {}), ...(short(v.frameId) ? { frameId: v.frameId } : {}),
  };
}
export function parseConversationUpdate(v: unknown): ConversationUpdate | null {
  if (!object(v)) return null;
  const target = parseChatTarget(v.target), items = parseChatItems(v.items);
  if (!target || !items) return null;
  let status: ConversationStatus | undefined;
  if (object(v.status)) {
    const s = v.status;
    if (!['idle', 'working', 'queued', 'waiting', 'error', 'offline'].includes(String(s.phase)) || !['managed', 'attached'].includes(String(s.mode))) return null;
    const requests: ChatRequest[] = [];
    if (Array.isArray(s.requests)) for (const r of s.requests.slice(0, 20)) {
      if (!object(r) || !short(r.id) || !short(r.title, 2000) || (r.kind !== 'approval' && r.kind !== 'question')) return null;
      const questions: ChatQuestion[] = [];
      if (Array.isArray(r.questions)) for (const q of r.questions.slice(0, 10)) {
        if (!object(q) || !short(q.id) || !short(q.question, 4000)) return null;
        const options = Array.isArray(q.options) ? q.options.filter((o) => object(o) && short(o.label, 1000) && typeof o.description === 'string').slice(0, 10).map((o) => ({ label: String(o.label), description: String(o.description).slice(0, 2000) })) : undefined;
        questions.push({ id: q.id, header: typeof q.header === 'string' ? q.header.slice(0, 100) : '', question: q.question, ...(options ? { options } : {}) });
      }
      requests.push({ id: r.id, kind: r.kind, title: r.title, ...(questions.length ? { questions } : {}) });
    }
    status = { phase: s.phase as ConversationStatus['phase'], mode: s.mode as ConversationStatus['mode'], requests,
      ...(typeof s.note === 'string' ? { note: s.note.slice(0, 2000) } : {}), ...(short(s.model) ? { model: s.model } : {}),
      ...(Array.isArray(s.models) ? { models: s.models.filter((m) => object(m) && short(m.id) && short(m.label)).slice(0, 100).map((m) => ({ id: String(m.id), label: String(m.label) })) } : {}),
      canStop: s.canStop === true, connected: s.connected === true,
      ...(typeof s.desktopThreadId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s.desktopThreadId) ? { desktopThreadId: s.desktopThreadId } : {}),
      ...(short(s.desktopTitle) ? { desktopTitle: s.desktopTitle } : {}),
    };
  }
  return { target, items, ...(v.reset === true ? { reset: true } : {}), ...(status ? { status } : {}), ...(typeof v.closed === 'string' ? { closed: v.closed.slice(0, 1000) } : {}) };
}

/** Action-independent gate; the Mac additionally checks whether a process must start and who owns an approval. */
export function mayUseConversation(state: CanvasState, command: ConversationCommand, person: string, here: Here = {}): string | undefined {
  const lane = state.lanes[command.target.laneId];
  if (!lane) return 'There is no such lane.';
  if (['link', 'unlink', 'retry', 'pause', 'resume'].includes(command.action) && !ownsLane(lane, person, here)) return 'Only the owner can change desktop delivery.';
  if (!maySeeChat(state, lane, person, here)) return 'This conversation is private. Its owner can share it with editors.';
  if (levelOn(state, lane, person, here) < 2) return 'Ask the owner to let you prompt agents on this Mac.';
  if ((command.action === 'wake' || command.action === 'new') && levelOn(state, lane, person, here) < 3) return 'Only people who may start processes can start a conversation.';
  if (command.action === 'answer' && command.answer && !ownsLane(lane, person, here)) return 'Only the owner of this Mac can approve tool use.';
  return undefined;
}
