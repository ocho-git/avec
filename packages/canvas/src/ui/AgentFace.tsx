// The lane's agent beside the people in the bar: whether it is there, and, from its card, a way to wake it (for
// people who may start processes on its Mac) and to ask it something (for people who may prompt it).
//
// Asking from here is a comment like any other, on the lane rather than on a screen: the same rule decides
// whether it reaches the agent, and its reply shows in Comments. Waking is a request to the lane's Mac, which
// checks again itself before anything runs there.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { chatStatusLine, levelOn, type CanvasState, type Lane, type Op } from '@avec/protocol';
import { agentPresence, presenceLine, promptText, type AgentPresence } from '../model/agentpresence.ts';
import { laneFolder, newId, agentName, agentApp } from '../model/threads.ts';
import type { Viewer } from '../model/asks.ts';
import { SendIcon } from './icons.tsx';

interface Props {
  presence?: AgentPresence;
  /** On this Mac's own page, a linked Claude chat's status line words (status-words.ts). */
  chatWords?: readonly string[];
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
  /** When I may see the conversation: the face opens it in the side panel instead of the card. */
  chat?: { open: boolean; toggle(): void };
  /** How many things it waits for me to allow (I own its Mac). */
  asks?: number;
}

/** What I may do with a lane's agent: 1 comment, 2 prompt it, 3 also wake it. Nobody known (a sample): everything. */
export function levelWith(state: CanvasState, lane: Lane, viewer: Viewer): number {
  return viewer.me === null ? 3 : levelOn(state, lane, viewer.me, viewer.here);
}

/**
 * Asks the lane's agent something: a comment on the lane, tagged, so the usual rule decides whether it reaches it.
 * `wake`: also ask its Mac to wake it. Returns the thread, or why not.
 */
export async function askAgent(propose: Props['propose'], lane: Lane, text: string, wake: boolean): Promise<{ threadId: string } | { problem: string }> {
  const agent = lane.agent ?? 'claude';
  const thread = { id: newId('th'), anchor: { laneId: lane.id }, status: 'open' as const, createdAt: 0 };
  const comment = { id: newId('cm'), threadId: thread.id, author: { kind: 'system' as const }, text: promptText(text, agent), mentions: [], createdAt: 0 };
  const result = await propose({ type: 'thread.opened', thread, comment });
  if (!result.ok) return { problem: result.reason };
  if (wake) await propose({ type: 'agent.wakeAsked', laneId: lane.id, ...(agent === 'claude' || agent === 'codex' ? { agent } : {}) });
  return { threadId: thread.id };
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
  const presence = props.presence ?? agentPresence(state, lane.id, listening, offline, now, lane.agent ?? 'claude');
  const name = agentName(lane.agent ?? 'claude');
  // A linked Claude chat on this Mac: the very words of its status line in the chat.
  const line = props.chatWords && presence.kind !== 'offline' ? chatStatusLine(props.chatWords) : presenceLine(presence, props.mac);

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
        data-agent={lane.agent ?? 'claude'}
        data-presence={presence.kind}
        {...(props.chat ? { 'aria-pressed': props.chat.open } : { 'aria-expanded': open })}
        aria-label={`${name}, ${line.toLowerCase()}${props.asks ? `, ${props.asks} waiting for you to allow` : ''}`}
        title={`${name} · ${line}`}
        onClick={() => (props.chat ? props.chat.toggle() : setOpen((o) => !o))}
      >
        <AgentMark agent={lane.agent} />
        <span className="agent-face-dot" aria-hidden="true" />
        {(props.asks ?? 0) > 0 && <span className="agent-face-asks">{props.asks}</span>}
      </button>
      {open &&
        at &&
        createPortal(
          <div ref={card} className="agent-card-layer" style={{ top: at.top, right: at.right }}>
            <AgentCard {...props} presence={presence} name={name} line={line} onClose={() => setOpen(false)} />
          </div>,
          document.body,
        )}
    </div>
  );
}

function AgentCard({ state, lane, viewer, owner, mac, presence, name, line, propose, onSent, onClose }: Props & { presence: AgentPresence; name: string; line: string; onClose(): void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const agent = lane.agent ?? 'claude';
  const level = levelWith(state, lane, viewer);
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
    const result = await askAgent(propose, lane, text, asleep && mayWake);
    setBusy(false);
    if ('problem' in result) return setProblem(result.problem);
    setText('');
    onSent(result.threadId);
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
          {line}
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

/** The agent's mark: Claude's own symbol, in the colour the face gives it. */
export function AgentMark({ agent = 'claude' }: { agent?: string }) {
  if (agent === 'codex') return <svg className="agent-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 6 6 6-6 6m8 0h6" /></svg>;
  return (
    <svg className="agent-mark" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">
      <path d="m19.6 66.5 19.7-11 .3-1-.3-.5h-1l-3.3-.2-11.2-.3L14 53l-9.5-.5-2.4-.5L0 49l.2-1.5 2-1.3 2.9.2 6.3.5 9.5.6 6.9.4L38 49.1h1.6l.2-.7-.5-.4-.4-.4L29 41l-10.6-7-5.6-4.1-3-2-1.5-2-.6-4.2 2.7-3 3.7.3.9.2 3.7 2.9 8 6.1L37 36l1.5 1.2.6-.4.1-.3-.7-1.1L33 25l-6-10.4-2.7-4.3-.7-2.6c-.3-1-.4-2-.4-3l3-4.2L28 0l4.2.6L33.8 2l2.6 6 4.1 9.3L47 29.9l2 3.8 1 3.4.3 1h.7v-.5l.5-7.2 1-8.7 1-11.2.3-3.2 1.6-3.8 3-2L61 2.6l2 2.9-.3 1.8-1.1 7.7L59 27.1l-1.5 8.2h.9l1-1.1 4.1-5.4 6.9-8.6 3-3.5L77 13l2.3-1.8h4.3l3.1 4.7-1.4 4.9-4.4 5.6-3.7 4.7-5.3 7.1-3.2 5.7.3.4h.7l12-2.6 6.4-1.1 7.6-1.3 3.5 1.6.4 1.6-1.4 3.4-8.2 2-9.6 2-14.3 3.3-.2.1.2.3 6.4.6 2.8.2h6.8l12.6 1 3.3 2 1.9 2.7-.3 2-5.1 2.6-6.8-1.6-16-3.8-5.4-1.3h-.8v.4l4.6 4.5 8.3 7.5L89 80.1l.5 2.4-1.3 2-1.4-.2-9.2-7-3.6-3-8-6.8h-.5v.7l1.8 2.7 9.8 14.7.5 4.5-.7 1.4-2.6 1-2.7-.6-5.8-8-6-9-4.7-8.2-.5.4-2.9 30.2-1.3 1.5-3 1.2-2.5-2-1.4-3 1.4-6.2 1.6-8 1.3-6.4 1.2-7.9.7-2.6v-.2H49L43 72l-9 12.3-7.2 7.6-1.7.7-3-1.5.3-2.8L24 86l10-12.8 6-7.9 4-4.6-.1-.5h-.3L17.2 77.4l-4.7.6-2-2 .2-3 1-1 8-5.5Z" />
    </svg>
  );
}
