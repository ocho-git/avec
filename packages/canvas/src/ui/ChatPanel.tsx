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
import { AgentMark, askAgent, levelWith } from './AgentFace.tsx';
import { BurstIcon, ChevronDown, MicIcon, PeopleIcon, ReturnIcon } from './icons.tsx';
import { useDictation } from './dictation.ts';
import { Avatar, useDirectory } from './People.tsx';
import { Select } from './Select.tsx';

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
  // What is said settles into the text, after what was typed.
  const dictation = useDictation((said) => setText((t) => (t && !/\s$/.test(t) ? `${t} ${said}` : `${t}${said}`)));
  const atEnd = useRef(true);
  const agent = lane.agent ?? 'claude';
  const name = agentName(agent);
  const presence = agentPresence(state, lane.id, listening, offline, now);
  const level = levelWith(state, lane, viewer);
  const mine = viewer.me === null || ownsLane(lane, viewer.me, viewer.here);
  const mayWake = level >= 3 && agent === 'claude';
  const onMac = mac === 'Your Mac' ? 'your Mac' : mac;
  // The conversation names people; their picture and colour are found by that name among the canvas's people.
  const people = useDirectory();
  const idOf = (who: string) => [...people].find(([, shown]) => shown.name === who)?.[0] ?? who;

  // Open while shown; closed when the panel goes.
  useEffect(() => {
    store.openChat(lane.id);
    return () => store.openChat(null);
  }, [store, lane.id]);

  // A Mac that is connected but never answers runs an Avec from before this panel. Say so, after a moment.
  const [slow, setSlow] = useState(false);
  const waiting = !view.loaded && !offline;
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(timer);
  }, [waiting, lane.id]);

  const items = view.laneId === lane.id ? view.items : [];
  const myName = viewer.me ? viewer.names.get(viewer.me) : undefined;
  const blocks = useMemo(() => chatBlocks(items, mine ? 'You' : owner, myName), [items, mine, owner, myName]);
  const pending = useMemo(() => stillPending(sent, items), [sent, items]);
  // What it waits for the Mac's owner to allow, oldest first. Only the owner can answer.
  const asks = Object.values(state.approvals).filter((a) => a.laneId === lane.id && !a.answer).sort((a, b) => a.at - b.at);

  // Stays at the newest line, unless someone scrolled up to read.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [blocks.length, pending.length, items.at(-1)?.id, asks.length]);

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
    dictation.stop();
    atEnd.current = true;
  };

  const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  // One line under the name: where it is.
  const line = (() => {
    switch (presence.kind) {
      case 'offline':
        return `${mac} is offline`;
      case 'working':
        return 'Working';
      case 'listening':
        return presence.until ? `Listening · woken until ${clock(presence.until)}` : `Listening on ${onMac}`;
      case 'waking':
        return `Waking on ${onMac}`;
      case 'away':
        return `Away · not open on ${onMac}`;
    }
  })();
  // Above the box, only when what you send will not be read at once.
  const footnote =
    presence.kind === 'offline' ? 'What you send waits until it is back.' : presence.kind === 'working' && pending.length > 0 ? `${name} is in the middle of a turn. What you sent goes next.` : presence.kind === 'away' && !mayWake ? `${name} reads this once ${owner} opens ${agentApp(agent)} in ${laneFolder(lane)}.` : null;

  return (
    <div className="dock-pane talk" aria-label={`${name}'s conversation`}>
      <section className="talk-top" aria-label={name}>
        <div className="talk-top-card">
          <span className="talk-avatar" data-presence={presence.kind} aria-hidden="true">
            <AgentMark />
          </span>
          <span className="share-who">
            <strong>{name}</strong>
            <span className="talk-line" data-presence={presence.kind}>
              {line}
            </span>
          </span>
          {presence.kind === 'away' && mayWake && (
            <button type="button" className="talk-wake" disabled={busy} onClick={() => void wake()} title={`Runs it on ${onMac} for 30 minutes. It can read and edit files and reply; no shell.`}>
              <BurstIcon />
              Wake
            </button>
          )}
        </div>
        {mine && shared && (
          // Who besides the owner may read it. Off: nobody, not even people who may prompt Claude.
          <Select
            label="Who can read this conversation"
            icon={<PeopleIcon />}
            value={state.chatShared[lane.id] ? 'shared' : 'owner'}
            onChange={(next) => void propose({ type: 'lane.chatShared', laneId: lane.id, shared: next === 'shared' })}
            options={[
              { value: 'owner', label: 'Only I can view and interact' },
              { value: 'shared', label: 'All editors can view and interact' },
            ]}
          />
        )}
      </section>

      <div
        ref={list}
        className="dock-body talk-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {/* A note in place of the history when there is none to show. What I sent shows whatever it says. */}
        {view.closed ? (
          <p className="talk-empty">{view.closed}</p>
        ) : !view.loaded && !offline ? (
          <p className="talk-empty">{slow ? `${mac} has not sent the conversation. It may need Avec restarted there: avec stop, then avec open in ${laneFolder(lane)}. What you send still reaches ${name}, and its reply shows in Comments.` : 'Loading'}</p>
        ) : blocks.length === 0 && pending.length === 0 ? (
          <p className="talk-empty">{offline ? `${mac} is offline.` : `Nothing yet. What you ask ${name} here, and what it says back, shows up here.`}</p>
        ) : null}
        {!view.closed && (
          <>
            {blocks.map((b) =>
              b.kind === 'person' ? (
                <div key={b.id} className="talk-person" data-other={b.who !== 'You' || undefined}>
                  {b.who !== 'You' && (
                    <span className="talk-who">
                      <Avatar id={idOf(b.who)} name={b.who} size={16} />
                      {b.who}
                    </span>
                  )}
                  <div className="talk-bubble">
                    <Text text={b.text} />
                  </div>
                </div>
              ) : b.kind === 'agent' ? (
                <div key={b.id} className="talk-agent">
                  <Text text={b.text} />
                </div>
              ) : (
                <Tools key={b.id} lines={b.lines} />
              ),
            )}
            {pending.map((p, i) => (
              <div key={`pending-${i}`} className="talk-person" data-pending>
                <div className="talk-bubble">
                  <Text text={p} />
                </div>
                <span className="talk-sent">{presence.kind === 'away' || presence.kind === 'offline' ? 'Waiting' : 'Sent'}</span>
              </div>
            ))}
            {asks.map((a) => (
              <Ask key={a.id} tool={a.tool} summary={a.summary} name={name} owner={owner} mine={mine} answer={(answer) => void propose({ type: 'approval.answered', requestId: a.id, answer })} />
            ))}
            {presence.kind === 'working' && asks.length === 0 && (
              <div className="talk-working" aria-label="Working">
                <span className="talk-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            )}
          </>
        )}
      </div>

      <footer className="talk-foot">
        {presence.kind === 'away' && presence.note && <p className="talk-note">{presence.note}</p>}
        {problem && (
          <p className="talk-note" role="alert">
            {problem}
          </p>
        )}
        {footnote && <p className="talk-status">{footnote}</p>}
        {dictation.problem && <p className="talk-note">{dictation.problem}</p>}
        {level >= 2 ? (
          <form className="talk-composer" data-listening={dictation.listening || undefined} onSubmit={(e) => void send(e)} onClick={(e) => (e.currentTarget.querySelector('textarea') as HTMLTextAreaElement | null)?.focus()}>
            <div className="talk-field">
              {/* Words still being heard show after the text, grey and slanted, until they settle into it. */}
              <div className="talk-mirror" aria-hidden="true">
                <span>{text}</span>
                {dictation.interim && <i>{`${text && !/\s$/.test(text) ? ' ' : ''}${dictation.interim}`}</i>}
                {'\u200b'}
              </div>
              <textarea
                className="talk-input"
                rows={1}
                maxLength={3900}
                placeholder={dictation.listening ? '' : `Reply to ${name}…`}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) void send(e);
                }}
              />
            </div>
            <button type="submit" className="talk-icon" disabled={busy || !text.trim()} aria-label="Send" title="Send  ↩">
              <ReturnIcon />
            </button>
            {dictation.supported && (
              <button
                type="button"
                className="talk-icon talk-mic"
                aria-pressed={dictation.listening}
                aria-label={dictation.listening ? 'Stop listening' : 'Speak'}
                title={dictation.listening ? 'Stop listening' : 'Speak'}
                onClick={(e) => {
                  e.stopPropagation();
                  if (dictation.listening) dictation.stop();
                  else dictation.start();
                }}
              >
                <MicIcon />
              </button>
            )}
          </form>
        ) : (
          <p className="talk-status">To ask {name} something, tag @{agent} in a comment. It goes to {owner} first.</p>
        )}
        {dictation.listening && (
          <div className="talk-meter" aria-hidden="true">
            {dictation.levels.map((l, i) => (
              <i key={i} style={{ height: `${Math.max(2, Math.round(l * 14))}px` }} />
            ))}
          </div>
        )}
      </footer>
    </div>
  );
}

/** Something the agent wants to do that only the Mac's owner can allow. */
function Ask({ tool, summary, name, owner, mine, answer }: { tool: string; summary: string; name: string; owner: string; mine: boolean; answer(answer: 'allow' | 'deny'): void }) {
  const [busy, setBusy] = useState(false);
  const verb = tool === 'Bash' ? 'run' : tool === 'WebFetch' || tool === 'WebSearch' ? 'look this up' : 'do this';
  return (
    <div className="talk-ask" role="group" aria-label={`${name} asks to ${verb}`}>
      <span className="talk-ask-title">{mine ? `${name} wants to ${verb}` : `${name} is waiting for ${owner} to allow this`}</span>
      <code className="talk-ask-what">{summary}</code>
      {mine ? (
        <div className="talk-ask-buttons">
          <button type="button" className="talk-ask-deny" disabled={busy} onClick={() => (setBusy(true), answer('deny'))}>
            Deny
          </button>
          <button type="button" className="talk-ask-allow" disabled={busy} onClick={() => (setBusy(true), answer('allow'))}>
            Allow
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Text({ text }: { text: string }) {
  return (
    <>
      {paragraphs(text).map((p, i) => (
        <p key={i} className="talk-text">
          {inline(p).map((part, j) =>
            part.t === 'code' ? <code key={j}>{part.s}</code> : part.t === 'bold' ? <strong key={j}>{part.s}</strong> : <Fragment key={j}>{part.s}</Fragment>,
          )}
        </p>
      ))}
    </>
  );
}

/** What the agent did in a row: one quiet line, open for the rest. */
function Tools({ lines }: { lines: string[] }) {
  const [open, setOpen] = useState(false);
  const last = lines.at(-1) ?? '';
  const summary = lines.length === 1 ? last : `${last} and ${lines.length - 1} more`;
  if (lines.length === 1) return <div className="talk-tools"><span className="talk-tool">{summary}</span></div>;
  return (
    <div className="talk-tools" data-open={open || undefined}>
      <button type="button" className="talk-tool talk-tool-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>{summary}</span>
        <ChevronDown />
      </button>
      {open && (
        <div className="talk-tool-list">
          {lines.map((l, i) => (
            <span key={i} className="talk-tool">
              {l}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
