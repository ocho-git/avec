import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { subjectKey, type CanvasState, type Id, type Rect } from '@avec/protocol';
import type { Layout } from '../layout/index.ts';
import { agentWalks, glide, nextPace, pace, TRAVEL, FADE, type Pace, type Places } from '../model/agentwalk.ts';
import { agentName } from '../model/threads.ts';
import type { PinView } from '../selection.ts';

/**
 * A new cursor waits this long, unseen, before it shows. A turn's start and the comment it was given arrive a moment
 * apart; without the wait the cursor would flash on the newest still before going to the comment.
 */
const HOLD = 600;

interface Motion {
  from: { x: number; y: number };
  to: { x: number; y: number };
  at: { x: number; y: number };
  /** When the move started, on the frame clock; 0 when resting. */
  t0: number;
}

/**
 * A lane's agent, drawn as a cursor while it works: from the comment it was given, to the stills its edits show
 * in, to the new stills. Lives in the layer that pans and zooms, like people's cursors. Moves are written straight
 * to the element's transform, one write per frame and only while moving; React renders when a stop is added or
 * the cursor goes on to the next one, a few times a minute.
 */
export function AgentCursors({ state, laneId, layout, pins }: { state: CanvasState; laneId: Id | undefined; layout: Layout; pins: readonly PinView[] }) {
  const places = useMemo<Places>(() => {
    const bySubject = new Map<string, Rect>();
    let newest: { subject: string; at: number } | undefined;
    for (const p of layout.frames) {
      const subject = subjectKey(p.frame.subject);
      if (!bySubject.has(subject)) bySubject.set(subject, { x: p.x, y: p.y, width: p.width, height: p.height });
      if (!newest || p.frame.capturedAt > newest.at) newest = { subject, at: p.frame.capturedAt };
    }
    return {
      pin: (threadId) => pins.find((p) => p.threadId === threadId),
      still: (subject) => bySubject.get(subject),
      newest: () => newest?.subject,
    };
  }, [layout, pins]);

  const [now, setNow] = useState(() => Date.now());
  const walks = laneId ? agentWalks(state, laneId, places, now) : [];

  const paces = useRef(new Map<Id, Pace>());
  const firstSeen = useRef(new Map<Id, number>());
  const motions = useRef(new Map<Id, Motion>());
  const els = useRef(new Map<Id, HTMLDivElement>());
  const frame = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const place = (id: Id, x: number, y: number) => {
    const el = els.current.get(id);
    if (el) el.style.transform = `translate(${x}px, ${y}px)`;
  };
  const step = (ts: number) => {
    let moving = false;
    for (const [id, m] of motions.current) {
      if (!m.t0) continue;
      const k = glide((ts - m.t0) / TRAVEL);
      m.at = { x: m.from.x + (m.to.x - m.from.x) * k, y: m.from.y + (m.to.y - m.from.y) * k };
      place(id, m.at.x, m.at.y);
      if (k >= 1) m.t0 = 0;
      else moving = true;
    }
    frame.current = moving ? requestAnimationFrame(step) : 0;
  };

  // After every render: where each cursor should be now, and when to look again.
  useLayoutEffect(() => {
    const t = Date.now();
    let wake = Infinity;
    const live = new Set<Id>();
    for (const w of walks) {
      live.add(w.turnId);
      const p = pace(paces.current.get(w.turnId), w.stops, w.startedAt, t);
      paces.current.set(w.turnId, p);
      const stop = w.stops[p.index]!;
      const m = motions.current.get(w.turnId);
      const seen = firstSeen.current.get(w.turnId) ?? t;
      firstSeen.current.set(w.turnId, seen);
      const held = t - seen < HOLD;
      const el = els.current.get(w.turnId);
      if (el) el.toggleAttribute('data-held', held);
      if (held) wake = Math.min(wake, seen + HOLD);
      if (!m || held) {
        motions.current.set(w.turnId, { from: stop, to: stop, at: { x: stop.x, y: stop.y }, t0: 0 });
        place(w.turnId, stop.x, stop.y);
      } else if (m.to.x !== stop.x || m.to.y !== stop.y) {
        m.from = { ...m.at };
        m.to = { x: stop.x, y: stop.y };
        m.t0 = performance.now();
        if (!frame.current) frame.current = requestAnimationFrame(step);
      } else if (!m.t0) {
        place(w.turnId, m.at.x, m.at.y); // A new element for the same cursor (the view changed).
      }
      const next = nextPace(p, w.stops);
      if (next !== undefined) wake = Math.min(wake, next);
      if (w.leaveAt !== undefined) wake = Math.min(wake, w.leaving ? w.leaveAt + FADE : w.leaveAt);
    }
    for (const id of [...paces.current.keys()]) {
      if (live.has(id)) continue;
      paces.current.delete(id);
      motions.current.delete(id);
      firstSeen.current.delete(id);
    }
    clearTimeout(timer.current);
    if (wake < Infinity) timer.current = setTimeout(() => setNow(Date.now()), Math.max(50, wake - t + 20));
  });

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      clearTimeout(timer.current);
    },
    [],
  );

  return (
    <>
      {walks.map((w) => (
        <div
          key={w.turnId}
          className="peer-cursor agent-cursor"
          data-agent={w.agent}
          data-leaving={w.leaving || undefined}
          ref={(el) => {
            if (el) els.current.set(w.turnId, el);
            else els.current.delete(w.turnId);
          }}
          aria-hidden="true"
        >
          <div className="peer-cursor-body">
            <svg className="peer-arrow" width="16" height="18" viewBox="0 0 16 18">
              <path d="M1.5 1.5l12 6.3-5.3 1.6-2.6 5.3z" fill="var(--c)" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
            <span className="peer-label">
              <span className="peer-name agent-name">
                {agentName(w.agent)}
                {w.working && <span className="agent-working" />}
              </span>
            </span>
          </div>
        </div>
      ))}
    </>
  );
}
