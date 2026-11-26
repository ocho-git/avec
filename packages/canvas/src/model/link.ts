// Links to a screen or a thread on the canvas. Pure.
//
// The link lives in the address's fragment, as readable key=value pairs:
//   #lane=lane_ef17&screen=IncidentDetail&state=live
//   #lane=lane_ef17&screen=Menu&state=default&flow=toggle-filter&step=2&v=4
//   #lane=lane_ef17&thread=th_9281eca6
// A fragment never reaches a server, so the same form works on this Mac and, later, on the shared canvas:
// nothing in it is about the machine (no port, no repository path). `v` is there only for a version that is
// not the newest.
import type { Frame, FrameSubject, Id } from '@avec/protocol';

export type CanvasLink =
  | { kind: 'screen'; laneId?: Id; subject: FrameSubject; version?: number }
  | { kind: 'thread'; laneId?: Id; threadId: Id; version?: number };

export function linkHash(link: CanvasLink): string {
  const parts: [string, string][] = [];
  if (link.laneId) parts.push(['lane', link.laneId]);
  if (link.kind === 'thread') parts.push(['thread', link.threadId]);
  else {
    parts.push(['screen', link.subject.screenId]);
    if (link.subject.appearance) parts.push(['appearance', link.subject.appearance]);
    if (link.subject.stateId !== undefined) parts.push(['state', link.subject.stateId]);
    if (link.subject.flowId !== undefined) {
      parts.push(['flow', link.subject.flowId]);
      parts.push(['step', String((link.subject.stepIndex ?? 0) + 1)]);
    }
  }
  if (link.version !== undefined) parts.push(['v', String(link.version)]);
  // Readable: only what must be escaped is.
  return `#${parts.map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%2F/gi, '/')}`).join('&')}`;
}

/** Reads a link from an address's fragment. Null when it is not one of ours. */
export function parseLink(hash: string): CanvasLink | null {
  const text = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!text) return null;
  const params = new Map<string, string>();
  for (const pair of text.split('&')) {
    const at = pair.indexOf('=');
    if (at <= 0) continue;
    try {
      params.set(pair.slice(0, at), decodeURIComponent(pair.slice(at + 1)));
    } catch {
      return null;
    }
  }
  const laneId = params.get('lane') || undefined;
  const v = Number(params.get('v'));
  const version = Number.isInteger(v) && v > 0 ? v : undefined;
  const extra = { ...(laneId ? { laneId } : {}), ...(version ? { version } : {}) };
  const thread = params.get('thread');
  if (thread) return { kind: 'thread', threadId: thread, ...extra };
  const screenId = params.get('screen');
  if (!screenId) return null;
  const subject: FrameSubject = { screenId };
  const state = params.get('state');
  if (state) subject.stateId = state;
  const appearance = params.get('appearance');
  if (appearance === 'light' || appearance === 'dark') subject.appearance = appearance;
  const flow = params.get('flow');
  if (flow) {
    subject.flowId = flow;
    const step = Number(params.get('step'));
    subject.stepIndex = Number.isInteger(step) && step > 0 ? step - 1 : 0;
  }
  return { kind: 'screen', subject, ...extra };
}

/** Whether a still shows what a link names: the same screen, state, and flow step. */
export function frameMatches(subject: FrameSubject, frame: Frame): boolean {
  const s = frame.subject;
  return (s.appearance ?? 'light') === (subject.appearance ?? 'light') && s.screenId === subject.screenId && s.stateId === subject.stateId && s.flowId === subject.flowId && (s.stepIndex ?? 0) === (subject.stepIndex ?? 0);
}
