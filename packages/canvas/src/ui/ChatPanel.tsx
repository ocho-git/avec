// The lane's conversation with its agent, in the side panel: what people said to it, what it said, what it did,
// live as it happens, and a box to ask it something. Only for people who may see it (`maySeeChat`); the room and
// the Mac check that too. What is sent from here is a comment on the lane, so the usual rule decides whether it
// reaches the agent.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { ownsLane, type CanvasState, type Lane, type Op } from '@avec/protocol';
import { agentPresence, presenceLine, promptText } from '../model/agentpresence.ts';
import type { Viewer } from '../model/asks.ts';
import { chatBlocks, inline, paragraphs, stillPending } from '../model/chatview.ts';
import { agentName, laneFolder, agentApp } from '../model/threads.ts';
import type { CanvasStore } from '../store/store.ts';
import { askAgent, levelWith } from './AgentFace.tsx';
import { SendIcon } from './icons.tsx';

interface Props {
  store: CanvasStore;
  state: CanvasState;
  lane: Lane;
  listening: readonly string[] | 'all' | null;
  offline: boolean;
  viewer: Viewer;
  owner: string;
  mac: string;
  now: number;
  /** On a shared canvas: the owner can share the conversation from here. */
  shared: boolean;
  propose(op: Op): Promise<{ ok: true } | { ok: false; reason: string }>;
}

export function ChatPanel({ store, state, lane, listening, offline, viewer, owner, mac, now, shared, propose }: Props) {
  const view = useSyncExternalStore(store.chat.subscribe, store.chat.get);
  const [text, setText] = useState('');
  const [sent, setSent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const agent = lane.agent ?? 'claude';
  const name = agentName(agent);
  const presence = agentPresence(state, lane.id, listening, offline, now);
  const level = levelWith(state, lane, viewer);
  const mine = viewer.me === null || ownsLane(lane, viewer.me, viewer.here);
  const mayWake = level >= 3 && agent === 'claude';
  const onMac = mac === 'Your Mac' ? 'your Mac' : mac;

  // Open while shown; closed when the panel goes.
  useEffect(() => {
    store.openChat(lane.id);
    return () => store.openChat(null);
  }, [store, lane.id]);

  const items = view.laneId === lane.id ? view.items : [];
  const myName = viewer.me ? viewer.names.get(viewer.me) : undefined;
  const blocks = useMemo(() => chatBlocks(items, mine ? 'You' : owner, myName), [items, mine, owner, myName]);
  const pending = useMemo(() => stillPending(sent, items), [sent, items]);

  // Stays at the newest line, unless someone scrolled up to read.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [blocks.length, pending.length, items.at(-1)?.id]);

  const wake = async () => {
    setBusy(true);
    setProblem(null);
    const result = await propose({ type: 'agent.wakeAsked', laneId: lane.id });
    setBusy(false);
    if (!result.ok) setProblem(result.reason);
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setProblem(null);
    const result = await askAgent(propose, lane, body, presence.kind === 'away' && mayWake);
    setBusy(false);
    if ('problem' in result) return setProblem(result.problem);
    setSent((s) => [...s, promptText(body, agent)]);
    setText('');
    atEnd.current = true;
  };

  const status = (() => {
    switch (presence.kind) {
      case 'offline':
        return `${mac} is offline. What you send waits until it is back.`;
      case 'working':
        return 'Working. What you send goes next.';
      case 'listening':
        return presence.until ? `Woken from the canvas, until ${new Date(presence.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}.` : null;
      case 'waking':
        return `Asking ${onMac} to wake it.`;
      case 'away':
        return mayWake ? `Not open on ${onMac}.` : `Not open on ${onMac}. It reads this once ${owner} opens ${agentApp(agent)} in ${laneFolder(lane)}.`;
    }
  })();

  return (
    <div className="dock-pane chat" aria-label={`${name}'s conversation`}>
      <header className="dock-head chat-head">
        <h2>{name}</h2>
        <span className="chat-state" data-presence={presence.kind}>
          {presenceLine(presence, mac)}
        </span>
      </header>
      {mine && shared && (
        <button
          type="button"
          role="switch"
          className="switch chat-share"
          aria-checked={state.chatShared[lane.id] === true}
          onClick={() => void propose({ type: 'lane.chatShared', laneId: lane.id, shared: state.chatShared[lane.id] !== true })}
        >
          <span className="switch-track" aria-hidden="true" />
          {state.chatShared[lane.id] ? 'Shown to people who may prompt it' : 'Only you see this conversation'}
        </button>
      )}

      <div
        ref={list}
        className="dock-body chat-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {view.closed ? (
          <p className="chat-empty">{view.closed}</p>
        ) : !view.loaded && !offline ? (
          <p className="chat-empty">Loading</p>
        ) : blocks.length === 0 && pending.length === 0 ? (
          <p className="chat-empty">{offline ? `${mac} is offline.` : `Nothing yet. What you ask ${name} here, and what it says back, shows up here.`}</p>
        ) : (
          <>
            {blocks.map((b) =>
              b.kind === 'person' ? (
                <div key={b.id} className="chat-person" data-mine={(b.who === 'You') || undefined}>
                  <span className="chat-who">{b.who}</span>
                  <Text text={b.text} />
                </div>
              ) : b.kind === 'agent' ? (
                <div key={b.id} className="chat-agent">
                  <Text text={b.text} />
                </div>
              ) : (
                <Tools key={b.id} lines={b.lines} />
              ),
            )}
            {pending.map((p, i) => (
              <div key={`pending-${i}`} className="chat-person" data-mine data-pending>
                <span className="chat-who">You · {presence.kind === 'away' || presence.kind === 'offline' ? 'waiting' : 'sending'}</span>
                <Text text={p} />
              </div>
            ))}
          </>
        )}
      </div>

      <footer className="chat-foot">
        {status && <p className="chat-status">{status}</p>}
        {presence.kind === 'away' && presence.note && <p className="chat-note">{presence.note}</p>}
        {presence.kind === 'away' && mayWake && (
          <button type="button" className="chat-wake" disabled={busy} onClick={() => void wake()} title={`Runs it on ${onMac} for 30 minutes. It can read and edit files and reply; no shell.`}>
            Wake {name}
          </button>
        )}
        {level >= 2 ? (
          <form className="agent-card-ask chat-ask" onSubmit={(e) => void send(e)}>
            <textarea
              className="agent-card-input"
              rows={1}
              maxLength={3900}
              placeholder={`Ask ${name}…`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) void send(e);
              }}
            />
            <button type="submit" className="agent-card-send" disabled={busy || !text.trim()} aria-label="Send">
              <SendIcon />
            </button>
          </form>
        ) : (
          <p className="chat-status">To ask {name} something, tag @{agent} in a comment. It goes to {owner} first.</p>
        )}
        {problem && (
          <p className="chat-note" role="alert">
            {problem}
          </p>
        )}
      </footer>
    </div>
  );
}

function Text({ text }: { text: string }) {
  return (
    <>
      {paragraphs(text).map((p, i) => (
        <p key={i} className="chat-text">
          {inline(p).map((part, j) =>
            part.t === 'code' ? <code key={j}>{part.s}</code> : part.t === 'bold' ? <strong key={j}>{part.s}</strong> : <Fragment key={j}>{part.s}</Fragment>,
          )}
        </p>
      ))}
    </>
  );
}

/** What the agent did in a row: the last few, with the rest a tap away. */
function Tools({ lines }: { lines: string[] }) {
  const [all, setAll] = useState(false);
  const shown = all || lines.length <= 3 ? lines : lines.slice(-3);
  return (
    <div className="chat-tools">
      {!all && lines.length > 3 && (
        <button type="button" className="chat-more" onClick={() => setAll(true)}>
          {lines.length - 3} more
        </button>
      )}
      {shown.map((l, i) => (
        <span key={i} className="chat-tool">
          {l}
        </span>
      ))}
    </div>
  );
}
