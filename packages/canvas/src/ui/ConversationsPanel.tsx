import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { conversationKey, ownsLane, type ConversationCommand, type ConversationStatus, type ChatRequest } from '@avec/protocol';
import { ChatPanel, Text, type ChatPanelProps } from './ChatPanel.tsx';
import { AgentMark, levelWith } from './AgentFace.tsx';
import { Select } from './Select.tsx';
import { ChatComposer } from './ChatComposer.tsx';
import { useDictation } from './dictation.ts';
import { PeopleIcon } from './icons.tsx';

export function ConversationsPanel({ agent, ...props }: ChatPanelProps & { agent: 'claude' | 'codex' }) {
  const views = useSyncExternalStore(props.store.conversations.subscribe, props.store.conversations.get);
  const claude = views.get(`${props.lane.id}:claude`)?.status;
  return <div className="conversations-panel">
    <div className="conversation-slot" hidden={agent !== 'claude'}>{claude?.mode === 'attached' ? <NativePanel {...props} agent="claude" status={claude} /> : <ChatPanel {...props} active={agent === 'claude'} lane={{ ...props.lane, agent: 'claude' }} />}</div>
    <div className="conversation-slot" hidden={agent !== 'codex'}><CodexPanel {...props} active={agent === 'codex'} /></div>
  </div>;
}

function CodexPanel({ active = true, store, lane, state, viewer, offline, owner, shared, propose }: ChatPanelProps) {
  const target = useMemo(() => ({ laneId: lane.id, agent: 'codex' as const }), [lane.id]);
  const views = useSyncExternalStore(store.conversations.subscribe, store.conversations.get);
  const view = views.get(conversationKey(target));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [linking, setLinking] = useState(false);
  const [chatLink, setChatLink] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const dictation = useDictation((said) => setText((t) => (t && !/\s$/.test(t) ? `${t} ${said}` : `${t}${said}`)));
  useEffect(() => { if (!active) dictation.stop(); }, [active, dictation.stop]);
  const mine = viewer.me === null || ownsLane(lane, viewer.me, viewer.here);
  const level = levelWith(state, lane, viewer);
  const status = view?.status;
  const attached = status?.mode === 'attached';
  const requests = status?.requests ?? [];
  const working = status?.phase === 'working' || status?.phase === 'waiting';
  useLayoutEffect(() => {
    if (list.current && atEnd.current) list.current.scrollTop = list.current.scrollHeight;
  }, [view]);
  const command = async (action: ConversationCommand['action'], extra: Partial<ConversationCommand> = {}) => {
    setBusy(true); setError('');
    const result = await store.conversationCommand({ id: crypto.randomUUID(), target, action, ...extra });
    setBusy(false);
    if (!result.ok) setError(result.reason ?? 'The request could not be sent.');
    return result.ok;
  };
  const send = async (action: 'send' | 'steer') => {
    if (!text.trim() || busy) return;
    if (await command(action, { text })) { setText(''); dictation.stop(); atEnd.current = true; }
  };
  if (attached) return <NativePanel {...{ store, lane, state, viewer, offline }} agent="codex" status={status} />;
  return <section className="dock-pane talk" aria-label="Codex's conversation">
    <section className="talk-top" aria-label="Codex">
      <div className="talk-top-card">
        <span className="talk-avatar" data-agent="codex" data-presence={offline ? 'offline' : working ? 'working' : status?.connected ? 'listening' : 'away'} aria-hidden="true"><AgentMark agent="codex" /></span>
        <span className="share-who"><strong>Codex</strong><span className="talk-line" role="status">{offline ? 'Mac offline' : status?.phase === 'error' ? 'Needs attention' : attached ? 'Linked to Codex app' : status?.phase === 'waiting' ? 'Waiting for an answer' : status?.phase === 'working' ? 'Working' : status?.phase === 'queued' ? 'Queued' : status?.connected ? 'Listening on this Mac' : 'Ready to start on this Mac'}</span></span>
        {attached && status.desktopThreadId ? <a className="talk-wake" href={`codex://threads/${status.desktopThreadId}`}>Open in Codex</a> : status?.canStop && level >= 2 ? <button type="button" className="talk-wake" disabled={busy || offline} onClick={() => void command('stop')}>Stop</button> : level >= 3 && !!view?.items.length && <button type="button" className="talk-wake" disabled={busy || offline} onClick={() => void command('new')} title="Start a fresh Codex conversation">New chat</button>}
      </div>
      {mine && <div className="codex-link">
        {attached ? <button type="button" className="text-button" disabled={busy || offline} onClick={() => void command('unlink')}>Use sidebar chat instead</button> : <button type="button" className="text-button" disabled={busy || offline} aria-expanded={linking} onClick={() => setLinking(!linking)}>Link Codex chat</button>}
        {linking && !attached && <form onSubmit={(e) => { e.preventDefault(); const threadId = chatLink.trim().replace(/^codex:\/\/threads\//, '').replace(/\/$/, ''); if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(threadId)) { setError('Paste a Codex chat ID or its codex://threads/ link.'); return; } void command('link', { threadId }).then((ok) => { if (ok) { setLinking(false); setChatLink(''); } }); }}>
          <label htmlFor="codex-chat-link">Codex chat link or ID</label>
          <input id="codex-chat-link" value={chatLink} onChange={(e) => setChatLink(e.target.value)} placeholder="codex://threads/…" autoComplete="off" required />
          <p className="talk-note">Choose a chat opened in this lane’s project. New @codex comments will go there.</p>
          <button className="talk-wake" type="submit" disabled={busy || offline || !chatLink.trim()}>Link chat</button>
        </form>}
      </div>}
      {mine && shared && <Select icon={<PeopleIcon />} label="Who can read this conversation" value={state.chatShared[lane.id] ? 'shared' : 'owner'} onChange={(v) => void propose({ type: 'lane.chatShared', laneId: lane.id, shared: v === 'shared' })} options={[{ value: 'owner', label: 'Only I can view and interact' }, { value: 'shared', label: 'All editors can view and interact' }]} />}
    </section>
    <div ref={list} className="dock-body talk-list" onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
      {view?.closed ? <p className="talk-empty">{view.closed}</p> : <>
        {!view?.items.length && <p className="talk-empty">{attached ? `Continue in “${status.desktopTitle || 'Codex chat'}” in the Codex app. Tag @codex on the canvas to send a request; its reply will appear on the comment.` : 'Nothing yet. What you ask Codex here, and what it says back, shows up here.'}</p>}
        {view?.items.map((item) => <div key={item.id} className={item.kind === 'owner' || item.kind === 'comment' ? 'talk-person' : item.kind === 'tool' ? 'codex-tool' : 'talk-agent'} data-pending={item.status === 'queued' || undefined}>
          {item.who && item.who !== (viewer.me ? viewer.names.get(viewer.me) : owner) && <span className="talk-who">{item.who}</span>}
          <div className={item.kind === 'owner' || item.kind === 'comment' ? 'talk-bubble' : undefined}><Text text={item.text} /></div>
          {item.status === 'queued' && <span className="talk-sent">Queued</span>}
          {item.status === 'failed' && <span className="talk-sent">Not completed · review before retrying</span>}
        </div>)}
        {requests.map((request) => <Request key={request.id} request={request} mine={mine} owner={owner} disabled={busy || offline} answer={(extra) => command('answer', { requestId: request.id, ...extra })} />)}
        {working && requests.length === 0 && <div className="talk-working" aria-label="Codex is working"><span className="talk-dots" aria-hidden="true"><i /><i /><i /></span></div>}
      </>}
    </div>
    <footer className="talk-foot">
      {status?.note && <p className="talk-note">{status.note}</p>}
      {attached && mine && status.phase === 'error' && <button type="button" className="text-button" disabled={busy || offline} onClick={() => void command('retry')}>Retry after checking Codex</button>}
      {error && <p className="talk-note" role="alert">{error}</p>}
      {level >= 2 && !view?.closed && !attached && <>
        {working && <div className="talk-status codex-turn-actions"><span>What you send goes next.</span><button type="button" className="talk-icon" disabled={busy || offline || !text.trim()} onClick={() => void send('steer')}>Steer</button></div>}
        {dictation.problem && <p className="talk-note">{dictation.problem}</p>}
        <ChatComposer name="Codex" text={text} onChange={setText} busy={busy} disabled={offline} maxLength={32000} dictation={dictation} onSubmit={(e) => { e.preventDefault(); void send('send'); }} />
      </>}
    </footer>
  </section>;
}

function Request({ request, mine, owner, disabled, answer }: { request: ChatRequest; mine: boolean; owner: string; disabled: boolean; answer(extra: Partial<ConversationCommand>): Promise<boolean> }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  return <form className="codex-request" onSubmit={(e) => { e.preventDefault(); void answer({ answers: Object.fromEntries((request.questions ?? []).map((q) => [q.id, [answers[q.id] ?? '']])) }); }}>
    <strong>{request.title}</strong>
    {request.kind === 'approval' ? mine ? <div className="codex-request-actions"><button type="button" disabled={disabled} onClick={() => void answer({ answer: 'deny' })}>Deny</button><button type="button" disabled={disabled} onClick={() => void answer({ answer: 'allow' })}>Allow once</button></div> : <p>Waiting for {owner} to approve.</p> : <>
      {request.questions?.map((q) => <label key={q.id}>{q.question}{q.options && <select aria-label={`${q.header || q.question} options`} value={answers[q.id] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}><option value="">Choose an answer…</option>{q.options.map((o) => <option key={o.label} value={o.label}>{o.label} — {o.description}</option>)}</select>}<input aria-label={q.question} required maxLength={4000} placeholder="Your answer" value={answers[q.id] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} /></label>)}
      <button disabled={disabled} type="submit">Reply</button>
    </>}
  </form>;
}


function NativePanel({ agent, status, store, lane, state, viewer, offline }: Pick<ChatPanelProps, 'store' | 'lane' | 'state' | 'viewer' | 'offline'> & { agent: 'claude' | 'codex'; status: ConversationStatus }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const name = agent === 'codex' ? 'Codex' : 'Claude';
  const mine = viewer.me === null || ownsLane(lane, viewer.me, viewer.here);
  const work = state.work?.[`${lane.id}:${agent}`];
  const paused = work?.phase === 'paused';
  const capture = state.captures?.[lane.id];
  const command = async (action: ConversationCommand['action']) => {
    setBusy(true); setError('');
    const result = await store.conversationCommand({ id: crypto.randomUUID(), target: { laneId: lane.id, agent }, action });
    setBusy(false); if (!result.ok) setError(result.reason ?? 'Could not update delivery.');
  };
  return <section className="dock-pane talk" aria-label={`${name}'s conversation`}>
    <section className="talk-top"><div className="talk-top-card">
      <span className="talk-avatar" data-agent={agent} aria-hidden="true"><AgentMark agent={agent} /></span>
      <span className="share-who"><strong>{name}</strong><span className="talk-line">{offline ? 'Mac offline' : paused ? 'Canvas delivery paused' : `Linked to ${name} chat`}</span></span>
      {agent === 'codex' && status.desktopThreadId && <a className="talk-wake" href={`codex://threads/${status.desktopThreadId}`}>Open in Codex</a>}
    </div></section>
    <div className="talk-scroll"><p className="talk-empty">Continue in {status.desktopTitle ? `“${status.desktopTitle}”` : `your ${name} chat`}. Tag @{agent} on the canvas to send feedback. Keep using the same chat for planning and private context.</p></div>
    <footer className="talk-foot">
      <p className="talk-note" role="status">{status.note}</p>
      {capture && <p className="talk-note">{capture.phase === 'updating' ? 'Updating screens…' : capture.phase === 'failed' ? 'Screen refresh failed. Older screens remain visible.' : 'Screens ready to review.'}</p>}
      {mine && <button className="text-button" disabled={busy || offline} onClick={() => void command(paused ? 'resume' : 'pause')}>{paused ? 'Resume canvas feedback' : 'Pause canvas feedback'}</button>}
      {mine && agent === 'claude' && status.phase === 'error' && <button className="text-button" disabled={busy || offline} onClick={() => void command('resume')}>Resume after checking Claude</button>}
      {mine && agent === 'codex' && status.phase === 'error' && <button className="text-button" disabled={busy || offline} onClick={() => void command('retry')}>Retry after checking Codex</button>}
      {mine && agent === 'codex' && <button className="text-button" disabled={busy || offline} onClick={() => void command('unlink')}>Use sidebar chat instead</button>}
      {error && <p className="talk-note" role="alert">{error}</p>}
    </footer>
  </section>;
}
