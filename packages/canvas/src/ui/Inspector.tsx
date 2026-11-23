import type { ReactNode } from 'react';
import type { CanvasState, Lane, Op, Thread, ViewMode } from '@avec/protocol';
import type { FrameLines } from '../chrome.ts';
import type { PlacedFrame } from '../layout/index.ts';
import { agentState, agentStateLine, anchorFor, newId } from '../model/threads.ts';
import { changeLabel } from '../model/versions.ts';
import { kindName, rectText, regionTitle, type VisibleRegion } from '../regions.ts';
import type { ProposeResult } from '../store/source.ts';
import { Composer } from './Composer.tsx';
import { CloseIcon, CompareIcon } from './icons.tsx';
import { CommentText } from './ThreadView.tsx';

interface InspectorProps {
  state: CanvasState;
  lane: Lane | undefined;
  placed: PlacedFrame;
  region: VisibleRegion | null;
  screenTitle: string;
  lines: FrameLines;
  /** Threads on this element, or on this frame's screen and state. */
  threads: readonly Thread[];
  comparing: boolean;
  /** The version label of the frame it would be compared with, when there is one. */
  compareLabel: string | null;
  onCompare(on: boolean): void;
  onOpenThread(threadId: string): void;
  propose(op: Op): Promise<ProposeResult>;
  onClose(): void;
}

/** What is selected, in words, and the comments on it: an element on a still, or the still itself. */
export function Inspector(props: InspectorProps) {
  const { state, lane, placed, region, screenTitle, lines, threads, comparing, compareLabel, onCompare, onOpenThread, propose, onClose } = props;
  const where = [screenTitle, lines.title !== screenTitle ? lines.title : '', lines.state].filter(Boolean).join(' · ');
  const change = changeLabel(placed.frame);
  // Only an element with our own identifier can carry a comment that survives a re-render.
  const pinnable = region === null || region.identifier !== undefined;

  const send = async (text: string): Promise<string | null> => {
    const anchor = anchorFor(placed.frame, region?.identifier);
    const thread = { id: newId('th'), anchor, status: 'open' as const, createdAt: 0 };
    const comment = { id: newId('cm'), threadId: thread.id, author: { kind: 'system' as const }, text, mentions: [], createdAt: 0 };
    const result = await propose({ type: 'thread.opened', thread, comment });
    if (!result.ok) return result.reason;
    onOpenThread(thread.id);
    return null;
  };

  return (
    <aside className="panel" aria-label={region ? 'Element' : 'Frame'}>
      <header className="panel-head">
        <div className="panel-title">
          <h2>{region ? regionTitle(region) : placed.frame.title}</h2>
          {!region && change && <p className="panel-sub" data-kind={change.kind}>{change.text}</p>}
        </div>
        {!region && compareLabel && (
          <button type="button" className="text-button" data-on={comparing || undefined} onClick={() => onCompare(!comparing)} title="Compare with the version before">
            <CompareIcon />
            {comparing ? 'Comparing' : `Compare with ${compareLabel}`}
          </button>
        )}
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </header>
      {region ? (
        <dl>
          <Row name="Kind">{kindName(region.kind)}</Row>
          <Row name="Identifier">{region.identifier ? <code>{region.identifier}</code> : <span className="none">None</span>}</Row>
          {region.label && <Row name="Label">{region.label}</Row>}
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
                  <span className="thread-list-state">{t.status === 'resolved' ? 'Resolved' : agentStateLine(s)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {pinnable ? (
        <Composer
          draftKey={`new:${placed.frame.subject.screenId}:${placed.frame.subject.stateId ?? ''}:${region?.identifier ?? ''}`}
          placeholder={region ? 'Comment on this element' : 'Comment on this screen'}
          agent={lane?.agent}
          onSend={send}
          autoFocus
        />
      ) : (
        <p className="panel-note">This element has no identifier of ours, so a comment could not follow it. Comment on the screen, or ask the agent to give it one.</p>
      )}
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
  const send = async (text: string): Promise<string | null> => {
    const thread = { id: newId('th'), anchor: { laneId: lane.id, place: { view, x: Math.round(at.x), y: Math.round(at.y) } }, status: 'open' as const, createdAt: 0 };
    const comment = { id: newId('cm'), threadId: thread.id, author: { kind: 'system' as const }, text, mentions: [], createdAt: 0 };
    const result = await propose({ type: 'thread.opened', thread, comment });
    if (!result.ok) return result.reason;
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
      <Composer draftKey={`place:${view}:${Math.round(at.x)}:${Math.round(at.y)}`} placeholder="Add a note" agent={lane.agent} onSend={send} autoFocus />
    </aside>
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
