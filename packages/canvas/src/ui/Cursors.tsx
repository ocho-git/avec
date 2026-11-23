import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ViewMode } from '@avec/protocol';
import { colourFor, ease } from '../model/presence.ts';
import type { PresenceHub } from '../store/presence.ts';
import { TrackVideo } from './HuddleUI.tsx';
import { useDirectory } from './People.tsx';

/** Seconds without news before a cursor fades. */
const STALE_MS = 5000;

interface Shown {
  conn: string;
  personId: string;
  name: string;
  colour: string;
  chat: string | undefined;
}

/**
 * Other people's cursors, in the view they are in, inside the layer that pans and zooms (so a cursor sits on the
 * same thing for everyone), page-sized like pins. Moves are eased toward each update by direct style changes, in a
 * loop that runs only while something is moving; React renders only when someone comes, goes, or says something.
 */
export function Cursors({ hub, view, speaking, faces }: { hub: PresenceHub; view: ViewMode; speaking?: ReadonlySet<string> | undefined; faces?: ReadonlyMap<string, MediaStreamTrack> | undefined }) {
  const dir = useDirectory();
  const [shown, setShown] = useState<Shown[]>([]);
  const els = useRef(new Map<string, HTMLDivElement>());
  const at = useRef(new Map<string, { x: number; y: number }>());
  const frame = useRef(0);
  const last = useRef(0);
  const staleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let key = '';
    const list = (): Shown[] =>
      [...hub.peers.values()]
        .filter((p) => p.presence.cursor?.view === view)
        .map((p) => ({ conn: p.conn, personId: p.person.id, name: p.person.name, colour: colourFor(p.person.id), chat: p.presence.chat }));

    const place = (conn: string, x: number, y: number) => {
      const el = els.current.get(conn);
      if (el) el.style.transform = `translate(${x}px, ${y}px)`;
    };

    const markStale = () => {
      const now = performance.now();
      let next = Infinity;
      for (const p of hub.peers.values()) {
        const el = els.current.get(p.conn);
        if (!el) continue;
        const age = now - p.at;
        if (age >= STALE_MS) el.dataset.stale = '';
        else {
          delete el.dataset.stale;
          next = Math.min(next, STALE_MS - age);
        }
      }
      clearTimeout(staleTimer.current);
      if (next < Infinity) staleTimer.current = setTimeout(markStale, next + 20);
    };

    const step = (now: number) => {
      const dt = last.current ? Math.min(64, now - last.current) : 16;
      last.current = now;
      let moving = false;
      for (const p of hub.peers.values()) {
        const target = p.presence.cursor;
        if (!target || target.view !== view) continue;
        const was = at.current.get(p.conn);
        if (!was) {
          at.current.set(p.conn, { x: target.x, y: target.y });
          place(p.conn, target.x, target.y);
          continue;
        }
        const x = ease(was.x, target.x, dt);
        const y = ease(was.y, target.y, dt);
        if (x !== was.x || y !== was.y) {
          was.x = x;
          was.y = y;
          place(p.conn, x, y);
        }
        if (x !== target.x || y !== target.y) moving = true;
      }
      frame.current = moving ? requestAnimationFrame(step) : 0;
      if (!moving) last.current = 0;
    };
    const kick = () => {
      if (!frame.current) frame.current = requestAnimationFrame(step);
    };

    const refresh = () => {
      const next = list();
      const nextKey = JSON.stringify(next);
      if (nextKey !== key) {
        key = nextKey;
        // Someone gone from this view starts again where they next appear.
        for (const conn of [...at.current.keys()]) if (!next.some((s) => s.conn === conn)) at.current.delete(conn);
        setShown(next);
      }
      kick();
      markStale();
    };
    refresh();
    const stop = hub.subscribe(refresh);
    return () => {
      stop();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      clearTimeout(staleTimer.current);
    };
  }, [hub, view]);

  // A cursor drawn for the first time goes straight to where it is.
  useEffect(() => {
    for (const s of shown) {
      const p = at.current.get(s.conn);
      const el = els.current.get(s.conn);
      if (p && el && !el.style.transform) el.style.transform = `translate(${p.x}px, ${p.y}px)`;
    }
  }, [shown]);

  return (
    <>
      {shown.map((s) => (
        <div
          key={s.conn}
          className="peer-cursor"
          data-speaking={speaking?.has(s.personId) || undefined}
          style={{ '--c': s.colour } as CSSProperties}
          ref={(el) => {
            if (el) els.current.set(s.conn, el);
            else els.current.delete(s.conn);
          }}
          aria-hidden="true"
        >
          <div className="peer-cursor-body">
            <svg className="peer-arrow" width="16" height="18" viewBox="0 0 16 18">
              <path d="M1.5 1.5l12 6.3-5.3 1.6-2.6 5.3z" fill="var(--c)" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
            <span className="peer-label">
              {faces?.get(s.personId) && (
                <span className="peer-face">
                  <TrackVideo track={faces.get(s.personId)!} />
                </span>
              )}
              <span className="peer-name">{dir.get(s.personId)?.name || s.name}</span>
              {s.chat && <span className="peer-chat">{s.chat}</span>}
            </span>
          </div>
        </div>
      ))}
    </>
  );
}
