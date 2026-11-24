// The lane's agent beside the people in the bar: whether it is there, and, from its card, a way to wake it (for
// people who may start processes on its Mac) and to ask it something (for people who may prompt it).
//
// Asking from here is a comment like any other, on the lane rather than on a screen: the same rule decides
// whether it reaches the agent, and its reply shows in Comments. Waking is a request to the lane's Mac, which
// checks again itself before anything runs there.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { levelOn, type CanvasState, type Lane, type Op } from '@avec/protocol';
import { agentPresence, presenceLine, promptText, type AgentPresence } from '../model/agentpresence.ts';
import { laneFolder, newId, agentName, agentApp } from '../model/threads.ts';
import type { Viewer } from '../model/asks.ts';
import { SendIcon } from './icons.tsx';

interface Props {
  state: CanvasState;
  lane: Lane;
  listening: readonly string[] | 'all' | null;
  offline: boolean;
  viewer: Viewer;
  /** The owner's name, for "once Jip opens it". */
  owner: string;
  /** "Your Mac" or "Jip’s Mac" (macOf). */
  mac: string;
  now: number;
  propose(op: Op): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** A prompt went out as this thread. */
  onSent(threadId: string): void;
}

export function AgentFace(props: Props) {
  const { state, lane, listening, offline, now } = props;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  // The card hangs below the face, outside the rail, which clips what overflows it.
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (r) setAt({ top: r.bottom + 10, right: Math.max(12, window.innerWidth - r.right - 8) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);
  const presence = agentPresence(state, lane.id, listening, offline, now);
  const name = agentName(lane.agent ?? 'claude');

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !card.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  return (
    <div className="agent-face-box" ref={box}>
      <button
        type="button"
        className="agent-face"
        data-presence={presence.kind}
        aria-expanded={open}
        aria-label={`${name}, ${presenceLine(presence, props.mac).toLowerCase()}`}
        title={`${name} · ${presenceLine(presence, props.mac)}`}
        onClick={() => setOpen((o) => !o)}
      >
        <AgentMark />
        <span className="agent-face-dot" aria-hidden="true" />
      </button>
      {open &&
        at &&
        createPortal(
          <div ref={card} className="agent-card-layer" style={{ top: at.top, right: at.right }}>
            <AgentCard {...props} presence={presence} name={name} onClose={() => setOpen(false)} />
          </div>,
          document.body,
        )}
    </div>
  );
}

function AgentCard({ state, lane, viewer, owner, mac, presence, name, propose, onSent, onClose }: Props & { presence: AgentPresence; name: string; onClose(): void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const agent = lane.agent ?? 'claude';
  // Nobody known (a sample canvas): say nothing extra and offer everything.
  const level = viewer.me === null ? 3 : levelOn(state, lane, viewer.me, viewer.here);
  const mayWake = level >= 3 && agent === 'claude';
  const asleep = presence.kind === 'away';
  const folder = laneFolder(lane);
  const onMac = mac === 'Your Mac' ? 'your Mac' : mac;
  const mine = mac === 'Your Mac';

  const wake = async () => {
    setBusy(true);
    setProblem(null);
    const result = await propose({ type: 'agent.wakeAsked', laneId: lane.id });
    setBusy(false);
    if (!result.ok) setProblem(result.reason);
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setProblem(null);
    const thread = { id: newId('th'), anchor: { laneId: lane.id }, status: 'open' as const, createdAt: 0 };
    const comment = { id: newId('cm'), threadId: thread.id, author: { kind: 'system' as const }, text: promptText(text, agent), mentions: [], createdAt: 0 };
    const result = await propose({ type: 'thread.opened', thread, comment });
    // Away, and allowed to: the prompt wakes it too.
    if (result.ok && asleep && mayWake) await propose({ type: 'agent.wakeAsked', laneId: lane.id });
    setBusy(false);
    if (!result.ok) return setProblem(result.reason);
    setText('');
    onSent(thread.id);
    onClose();
  };

  const status = (() => {
    switch (presence.kind) {
      case 'offline':
        return `${mac} is offline. What you send waits until it is back.`;
      case 'working':
        return 'Working on a turn now. What you send goes next.';
      case 'listening':
        return presence.until
          ? `Woken from the canvas. Listening on ${onMac} until ${new Date(presence.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}.`
          : `Open on ${onMac} and listening.`;
      case 'waking':
        return `Asking ${onMac} to wake it.`;
      case 'away':
        return mayWake || mine ? `Not open on ${onMac}.` : `Not open on ${onMac}. It gets what you send once ${owner} opens ${agentApp(agent)} in ${folder}.`;
    }
  })();

  return (
    <div className="agent-card" role="dialog" aria-label={name}>
      <div className="agent-card-head">
        <span className="agent-card-name">{name}</span>
        <span className="agent-card-state" data-presence={presence.kind}>
          {presenceLine(presence, mac)}
        </span>
      </div>
      <p className="agent-card-line">{status}</p>
      {presence.kind === 'away' && presence.note && <p className="agent-card-note">{presence.note}</p>}
      {asleep && mayWake && (
        <div className="agent-card-wake">
          <button type="button" className="agent-card-button" disabled={busy} onClick={() => void wake()}>
            Wake {name}
          </button>
          <span className="agent-card-fine">Runs it on {onMac} for 30 minutes. It can read and edit files and reply here; no shell.</span>
        </div>
      )}
      {level >= 2 ? (
        <form className="agent-card-ask" onSubmit={(e) => void send(e)}>
          <textarea
            className="agent-card-input"
            rows={2}
            maxLength={3900}
            placeholder={`Ask ${name}…`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) void send(e);
            }}
            // On a touch screen the keyboard would cover the card before its status is read.
            autoFocus={!window.matchMedia('(pointer: coarse)').matches}
          />
          <button type="submit" className="agent-card-send" disabled={busy || !text.trim()} aria-label="Send">
            <SendIcon />
          </button>
        </form>
      ) : (
        <p className="agent-card-fine">To ask {name} something, tag @{agent} in a comment. It goes to {owner} first.</p>
      )}
      {problem && (
        <p className="agent-card-note" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/** The agent's mark: a small asterisk of rays, in its own colour. */
function AgentMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
        <path d="M12 4v16M4 12h16M6.3 6.3l11.4 11.4M17.7 6.3 6.3 17.7" />
      </g>
    </svg>
  );
}
