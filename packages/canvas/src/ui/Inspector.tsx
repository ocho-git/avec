import { useMemo, useRef, useState, type ReactNode } from 'react';
import { resendId, type Pending } from '../model/resend.ts';
import type { Anchor, CanvasState, Iteration, Lane, Op, Thread, ViewMode } from '@avec/protocol';
import type { FrameLines } from '../chrome.ts';
import type { PlacedFrame } from '../layout/index.ts';
import { agentState, agentStateLine, anchorFor, newId } from '../model/threads.ts';
import { changeLabel } from '../model/versions.ts';
import { cleanLabel, kindName, rectText, regionParts, type VisibleRegion } from '../regions.ts';
import type { ProposeResult } from '../store/source.ts';
import { Composer } from './Composer.tsx';
import { useListening } from './listening.ts';
import { requestLine } from '../model/asks.ts';
import { isOver, iterationLine } from '../model/takes.ts';
import { CloseIcon, LinkIcon, LiveIcon } from './icons.tsx';
import { CommentText } from './ThreadView.tsx';

interface InspectorProps {
  state: CanvasState;
  lane: Lane | undefined;
  placed: PlacedFrame;
  region: VisibleRegion | null;
  onRegion?(region: VisibleRegion): void;
  screenTitle: string;
  lines: FrameLines;
  /** Threads on this element, or on this frame's screen and state. */
  threads: readonly Thread[];
  onOpenThread(threadId: string): void;
  propose(op: Op): Promise<ProposeResult>;
  onClose(): void;
  /** Puts a link to this screen on the clipboard. */
  onCopyLink(): void;
  /** Opens this screen and state live in the simulator, when it can be. */
  onOpenLive?: (() => void) | undefined;
  /** Takes asked for on this screen, newest first. */
  iterations?: readonly Iteration[];
  /** Asks for this screen to be tried a few ways. Resolves with why not, or null. */
  onAskTakes?: ((prompt: string, count: number) => Promise<string | null>) | undefined;
  onOpenTakes?: (iterationId: string) => void;
  /** A variant in a repository's rows: compared with its row's base, as a wipe on the canvas or side by side. */
  against?: { label: string; wipe: boolean; onWipe(): void; onSideBySide(): void } | undefined;
}

/**
 * A comment on what is selected: an element on a still, or the still itself. Writing comes first; what the
 * element is (kind, identifier, label, frame) is folded away under Details.
 */
export function Inspector(props: InspectorProps) {
  const { state, lane, placed, region, screenTitle, lines, threads, onOpenThread, propose, onClose, onCopyLink, onOpenLive, iterations = [], onAskTakes, onOpenTakes, against } = props;
  const [asking, setAsking] = useState(false);
  const where = [screenTitle, lines.title !== screenTitle ? lines.title : '', lines.state].filter(Boolean).join(' · ');
  const change = changeLabel(placed.frame);
  // Only an element with our own identifier can carry a comment that survives a re-render.
  const pinnable = region === null || region.web !== undefined || region.identifier !== undefined;
  const ancestors: import('@avec/protocol').ElementRegion[] = [];
  let current = region;
  const visited = new Set<string>();
  while (current && ancestors.length < 20) {
    const parent = current.parent ? placed.frame.regions.find(r => r.identifier === current!.parent) : undefined;
    if (!parent?.identifier || visited.has(parent.identifier)) break;
    visited.add(parent.identifier); ancestors.unshift(parent); current = { ...parent, index: -1, rect: parent.frame };
  }
  const selectRegion = (r: import('@avec/protocol').ElementRegion) => {
    const web = region?.web ? { ...region.web, rect: { ...r.frame, x: r.frame.x - region.web.scroll.x, y: r.frame.y - region.web.scroll.y }, label: r.label } : undefined;
    props.onRegion?.({ ...r, index: placed.frame.regions.indexOf(r), frame: r.frame, rect: placed.fullPage || !web ? r.frame : web.rect, web });
  };
  const listening = useListening();
  const held = (threadId: string) => {
    const r = listening.request(threadId);
    return r ? requestLine(r) : null;
  };

  // Freeze at selection time; subsequent resizes or captures must not rewrite an open draft.
  const anchor = useMemo(() => {
    const base = anchorFor(placed.frame, region?.identifier);
    if (region?.web) return { ...base, web: region.web };
    if (!placed.frame.web) return base;
    const reference = state.frames[placed.frame.referenceFrameId ?? placed.frame.id];
    const viewport = reference?.web?.viewport ?? { width: placed.width, height: placed.height };
    return { ...base, web: { path: reference?.web?.path ?? placed.frame.web.path, mode: reference ? 'saved' as const : 'live' as const,
      ...(reference ? {referenceFrameId: reference.id} : {}), versionId: reference?.versionId ?? placed.frame.versionId,
      viewport: {...viewport}, scroll: {x:0,y:0}, rect: {x:0,y:0,...viewport} } };
  }, [placed.frame.id, region]);
  const pending = useRef<{ thread: Pending; comment: Pending } | null>(null);
  const send = async (text: string): Promise<string | null> => {
    // The same text sent again after a failure keeps its ids: if the first try got there, it is not opened twice.
    const key = `${placed.frame.id}\n${region?.identifier ?? ''}\n${text}`;
    const ids = (pending.current = { thread: resendId(pending.current?.thread ?? null, key, () => newId('th')), comment: resendId(pending.current?.comment ?? null, key, () => newId('cm')) });
    const thread = { id: ids.thread.id, anchor, status: 'open' as const, createdAt: 0 };
    const comment = { id: ids.comment.id, threadId: thread.id, author: { kind: 'system' as const }, text, mentions: [], createdAt: 0 };
    const result = await propose({ type: 'thread.opened', thread, comment });
    if (!result.ok && !/reused id/i.test(result.reason)) return result.reason;
    pending.current = null;
    onOpenThread(thread.id);
    return null;
  };

  return (
    <aside className="panel" aria-label={region ? 'Comment on an element' : 'Comment on a screen'}>
      <header className="panel-head">
        <div className="panel-title">
          <h2>{region ? <RegionName region={region} /> : where || placed.frame.title}</h2>
          <p className="panel-sub">
            {region?.web ? `${region.component && region.component !== regionParts(region).name ? `${region.component} · ` : ''}${region.web.path} · ${region.web.viewport.width} × ${region.web.viewport.height}` : region ? region.identifier ? <code>{region.identifier}</code> : 'No identifier of ours' : change ? change.text : 'Whole screen'}
          </p>
        </div>
        {onOpenLive && (
          <button type="button" className="icon-button" onClick={onOpenLive} aria-label="Open live" title="Open live in the simulator">
            <LiveIcon />
          </button>
        )}
        <button type="button" className="icon-button" onClick={onCopyLink} aria-label="Copy a link to this screen" title="Copy a link to this screen">
          <LinkIcon />
        </button>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </header>

      {against && !region && (
        <div className="panel-compare">
          <span className="panel-compare-label">Against {against.label}</span>
          <button type="button" className="text-button" data-on={against.wipe || undefined} aria-pressed={against.wipe} onClick={against.onWipe} title="Wipe against the base on the canvas (C)">
            Wipe
          </button>
          <button type="button" className="text-button" onClick={against.onSideBySide} title="Side by side with the base (Shift C)">
            Side by side
          </button>
        </div>
      )}

      {threads.length > 0 && (
        <ul className="thread-list">
          {threads.map((t) => {
            const first = state.comments[state.threadComments[t.id]?.[0] ?? ''];
            const s = agentState(state, t.id);
            const look = t.status === 'resolved' ? 'resolved' : s.kind === 'replied' ? s.status : s.kind;
            return (
              <li key={t.id}>
                <button type="button" onClick={() => onOpenThread(t.id)}>
                  <span className="dot" data-kind={look} />
                  <span className="thread-list-text">{first ? <CommentText text={first.text} /> : 'Thread'}</span>
                  <span className="thread-list-state">{t.status === 'resolved' ? 'Resolved' : held(t.id) ?? agentStateLine(s, listening.absent(t.anchor.laneId))}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {iterations.length > 0 && (
        <ul className="thread-list" aria-label="Takes">
          {iterations.map((it) => (
            <li key={it.id}>
              <button type="button" onClick={() => onOpenTakes?.(it.id)}>
                <span className="dot" data-kind={it.status === 'failed' ? 'not_done' : isOver(it) || it.status === 'ready' ? 'done' : 'working'} />
                <span className="thread-list-text">{it.takes.length || it.count} takes: {it.prompt}</span>
                <span className="thread-list-state">{isOver(it) ? iterationLine(it) : it.status === 'ready' ? 'Ready' : 'Working'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {asking && onAskTakes ? (
        <AskTakes onAsk={onAskTakes} onCancel={() => setAsking(false)} onDone={() => setAsking(false)} />
      ) : pinnable ? (
        <Composer
          draftKey={`new:${placed.frame.subject.screenId}:${placed.frame.subject.stateId ?? ''}:${region?.identifier ?? ''}`}
          placeholder={region ? 'Comment on this element' : 'Comment on this screen'}
          agent={lane?.agent}
          laneId={placed.frame.laneId}
          onSend={send}
          autoFocus
        />
      ) : (
        <p className="panel-note">This element has no identifier of ours, so a comment could not follow it. Comment on the screen, or ask the agent to give it one.</p>
      )}

      {!asking && onAskTakes && (
        <button type="button" className="text-button iterate-open" onClick={() => setAsking(true)} title="Have the agent build this screen a few ways, side by side">
          Try a few ways…
        </button>
      )}

      {!!ancestors.length && <nav className="element-parents" aria-label="Element hierarchy">{ancestors.map(r => <button key={r.identifier} onClick={() => selectRegion(r)} title={r.label || r.identifier}>{r.component || kindName(r.kind)}</button>)}<span>{region?.component || (region ? kindName(region.kind) : 'Page')}</span></nav>}
      <details className="details">
        <summary>Details</summary>
        {region ? (
          <dl>
            <Row name="Appearance">{placed.frame.subject.appearance ?? 'light'}</Row>
            {region.component && <Row name="Component">{region.component}</Row>}
            {region.classes && <Row name="Class"><code>{region.classes}</code></Row>}
            {region.source && <Row name="Source"><code>{region.source}</code></Row>}
            <Row name="Kind">{kindName(region.kind)}</Row>
            <Row name="Identifier">{region.identifier ? <code>{region.identifier}</code> : <span className="none">None</span>}</Row>
            {region.label && <Row name="Label">{cleanLabel(region.label)}</Row>}
            {region.value && <Row name="Value">{region.value}</Row>}
            <Row name="Frame">
              <code>{rectText(region.frame)}</code>
            </Row>
            <Row name="On">{where}</Row>
          </dl>
        ) : (
          <dl>
            <Row name="Screen">{screenTitle}</Row>
            {(lines.state || lines.title !== placed.frame.title) && <Row name="State">{lines.state || lines.title}</Row>}
            {lines.sourcePath && (
              <Row name="Source">
                <code>{lines.sourcePath}</code>
              </Row>
            )}
            {lines.version && <Row name="Version">{lines.version}</Row>}
            <Row name="Size">
              <code>
                {Math.round(placed.width)} × {Math.round(placed.height)} pt
              </code>
            </Row>
            <Row name="Elements">{placed.frame.regions.length === 0 ? <span className="none">None captured</span> : String(placed.frame.regions.length)}</Row>
          </dl>
        )}
      </details>
    </aside>
  );
}

/** A note in empty canvas space. */
export function PlaceComposer({ lane, at, view, propose, onOpenThread, onClose }: {
  lane: Lane;
  at: { x: number; y: number };
  view: ViewMode;
  propose(op: Op): Promise<ProposeResult>;
  onOpenThread(threadId: string): void;
  onClose(): void;
}) {
  const pending = useRef<{ thread: Pending; comment: Pending } | null>(null);
  const send = async (text: string): Promise<string | null> => {
    const key = `${lane.id}\n${Math.round(at.x)},${Math.round(at.y)}\n${text}`;
    const ids = (pending.current = { thread: resendId(pending.current?.thread ?? null, key, () => newId('th')), comment: resendId(pending.current?.comment ?? null, key, () => newId('cm')) });
    const thread = { id: ids.thread.id, anchor: { laneId: lane.id, place: { view, x: Math.round(at.x), y: Math.round(at.y) } }, status: 'open' as const, createdAt: 0 };
    const comment = { id: ids.comment.id, threadId: thread.id, author: { kind: 'system' as const }, text, mentions: [], createdAt: 0 };
    const result = await propose({ type: 'thread.opened', thread, comment });
    if (!result.ok && !/reused id/i.test(result.reason)) return result.reason;
    pending.current = null;
    onOpenThread(thread.id);
    return null;
  };
  return (
    <aside className="panel" aria-label="Note">
      <header className="panel-head">
        <div className="panel-title">
          <h2>Note</h2>
          <p className="panel-sub">On the canvas, in {view === 'flows' ? 'Flows' : 'Grid'} only</p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </header>
      <Composer draftKey={`place:${view}:${Math.round(at.x)}:${Math.round(at.y)}`} placeholder="Add a note" agent={lane.agent} laneId={lane.id} onSend={send} autoFocus />
    </aside>
  );
}

/** What a drawing is about: written beside it. Sending opens a thread that owns its strokes. */
export function DrawingComposer({ lane, where, count, onSend, onClose }: {
  lane: Lane;
  /** The still it is on, or "On the canvas". */
  where: string;
  count: number;
  onSend(text: string): Promise<string | null>;
  onClose(): void;
}) {
  return (
    <aside className="panel" aria-label="Drawing">
      <header className="panel-head">
        <div className="panel-title">
          <h2>{where}</h2>
          <p className="panel-sub">{count === 1 ? 'Drawing · 1 stroke' : `Drawing · ${count} strokes`}. Keep drawing to add to it.</p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Discard the drawing" title="Discard the drawing  Esc">
          <CloseIcon />
        </button>
      </header>
      <Composer draftKey="drawing" placeholder="Say what the drawing is about" agent={lane.agent} laneId={lane.id} onSend={onSend} />
    </aside>
  );
}

/** The anchor for a thread about a drawing on a still: the still's subject, with no element. */
export function drawingAnchor(stroke: Anchor): Anchor {
  const a: Anchor = { laneId: stroke.laneId, appearance: stroke.appearance };
  if (stroke.screenId !== undefined) a.screenId = stroke.screenId;
  if (stroke.stateId !== undefined) a.stateId = stroke.stateId;
  if (stroke.flowId !== undefined) {
    a.flowId = stroke.flowId;
    a.stepIndex = stroke.stepIndex ?? 0;
  }
  return a;
}

/** The kind of element as a small badge in front of its name: [Link] snowfox · Panama. */
function RegionName({ region }: { region: VisibleRegion }) {
  const { kind, name } = regionParts(region);
  return (
    <>
      {kind && <span className="kind-badge">{kind}</span>}
      {name || (!kind && 'Element')}
    </>
  );
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </>
  );
}

/** What to try, and how many takes. The agent writes one direction per take before it builds them. */
function AskTakes({ onAsk, onCancel, onDone }: { onAsk(prompt: string, count: number): Promise<string | null>; onCancel(): void; onDone(): void }) {
  const [text, setText] = useState('');
  const [count, setCount] = useState(3);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const trimmed = text.trim();
  const start = async () => {
    if (!trimmed || sending) return;
    setSending(true);
    const why = await onAsk(trimmed, count);
    setSending(false);
    if (why) setError(why);
    else onDone();
  };
  return (
    <form className="iterate-form composer" onSubmit={(e) => { e.preventDefault(); void start(); }}>
      <div className="composer-field">
        <textarea
          value={text}
          rows={3}
          placeholder="What should the takes try?"
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void start();
            }
            if (e.key === 'Escape') onCancel();
          }}
        />
      </div>
      <div className="iterate-row">
        <div className="segmented" role="radiogroup" aria-label="How many takes">
          {[2, 3, 4].map((n) => (
            <button key={n} type="button" role="radio" aria-checked={count === n} onClick={() => setCount(n)}>
              {n} takes
            </button>
          ))}
        </div>
        <span className="ask-buttons">
          <button type="button" className="text-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="text-button" data-strong disabled={!trimmed || sending}>
            Start
          </button>
        </span>
      </div>
      <p className="composer-hint" role={error ? 'alert' : undefined}>
        {error ?? 'Each take is built by its own agent run, in its own copy of the code.'}
      </p>
    </form>
  );
}
