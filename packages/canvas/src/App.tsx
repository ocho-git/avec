import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Frame, Id, Stroke, Thread } from '@avec/protocol';
import { frameLines } from './chrome.ts';
import { layouts, VIEWS, type BuiltView, type Layout } from './layout/index.ts';
import { anchorStroke, INK, INK_WIDTH, lastOwnStroke, placeStrokes, type InkPoint } from './model/ink.ts';
import { pictureProblem, placePicture } from './model/pictures.ts';
import { loadPlace, savePlace } from './model/place.ts';
import { changedSinceLook, createSeenStore } from './model/seen.ts';
import { agentState, framesWithOpenThreads, matchFrame, newId, placePins, threadsOf } from './model/threads.ts';
import { framesAsOf, versionsOf } from './model/versions.ts';
import { visibleRegions } from './regions.ts';
import type { PinLook, PinView, Selection } from './selection.ts';
import type { CanvasStore } from './store/store.ts';
import { ChevronDown } from './ui/icons.tsx';
import { Inspector, PlaceComposer } from './ui/Inspector.tsx';
import { MediaPanel } from './ui/MediaPanel.tsx';
import { Surface, type Compare, type Tool } from './ui/Surface.tsx';
import { ThreadView } from './ui/ThreadView.tsx';
import { Versions } from './ui/Versions.tsx';
import { Tools } from './ui/ZoomControl.tsx';
import type { ViewportController } from './viewport/controller.ts';
import { fitRect, toWorld, type Insets, type Point, type Viewport } from './viewport/math.ts';

const EMPTY: Layout = { view: 'grid', frames: [], groups: [], connectors: [], missing: [], bounds: { x: 0, y: 0, width: 0, height: 0 }, headroom: 0 };
const VIEW_IDS = VIEWS.map((v) => v.id);

type Filter = 'all' | 'changed' | 'open';

const narrowQuery = '(max-width: 640px)';
function useNarrow(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = matchMedia(narrowQuery);
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => matchMedia(narrowQuery).matches,
  );
}

/** The time, to the half minute, for "4 min ago". */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function lookOf(thread: Thread, state: Parameters<typeof agentState>[0]): PinLook {
  const s = agentState(state, thread.id);
  return s.kind === 'replied' ? s.status : s.kind;
}

export function App({ store, controller }: { store: CanvasStore; controller: ViewportController }) {
  const { state, rev, source, status, imageBase } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [seen] = useState(() => createSeenStore());
  const seenRev = useSyncExternalStore(seen.subscribe, seen.version);
  const [saved] = useState(() => loadPlace(VIEW_IDS));
  const [view, setView] = useState<BuiltView>(saved.view as BuiltView);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [asOf, setAsOf] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [sheet, setSheet] = useState<'versions' | null>(null);
  const [compareId, setCompareId] = useState<Id | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [ink, setInk] = useState<string>(saved.ink ?? INK[0].color);
  const [toast, setToast] = useState<{ text: string; tone?: 'error' } | null>(null);
  // Strokes sent and not yet back in the log, so a stroke never blinks out when the pen lifts.
  const [pending, setPending] = useState<Stroke[]>([]);
  // Your own strokes, oldest first, for undo. This page's only.
  const mine = useRef<Id[]>([]);
  const erasing = useRef(new Set<Id>());
  const narrow = useNarrow();
  const now = useNow();
  const propose = useCallback((op: Parameters<CanvasStore['propose']>[0]) => store.propose(op), [store]);

  // One lane for now. A lane switcher comes with worktrees as lanes.
  const lane = Object.values(state.lanes)[0];
  const laneId = lane?.id;
  const map = laneId ? state.maps[laneId] : undefined;
  const viewKey = `${laneId ?? ''}:${view}`;

  // The state is changed in place, so `rev` is what says it changed.
  /* eslint-disable react-hooks/exhaustive-deps */
  const versions = useMemo(() => (laneId ? versionsOf(state, laneId) : []), [state, rev, laneId]);
  const newest = versions[0]?.n;
  const picked = asOf !== null && newest !== undefined && asOf < newest ? asOf : null;
  const frames = useMemo(() => (laneId ? framesAsOf(state, laneId, picked ?? undefined) : []), [state, rev, laneId, picked]);
  const threads = useMemo(() => (laneId ? threadsOf(state, laneId) : []), [state, rev, laneId]);
  // Since this viewer's last visit. Looking at a frame now clears its dot, not its place in this list.
  const changed = useMemo(() => changedSinceLook(state, frames, seen.atOpen), [state, rev, frames, seen]);
  const openFrames = useMemo(() => framesWithOpenThreads(threads, frames), [threads, frames]);
  /* eslint-enable react-hooks/exhaustive-deps */

  // While "changed" is on, what it showed stays, even as it is looked at. New changes join it.
  const kept = useRef<Set<Id>>(new Set());
  if (filter !== 'changed') kept.current = new Set();
  for (const f of filter === 'changed' ? changed : []) kept.current.add(f.id);

  const layout = useMemo(() => {
    if (!laneId) return EMPTY;
    const shown = filter === 'changed' ? frames.filter((f) => kept.current.has(f.id)) : filter === 'open' ? frames.filter((f) => openFrames.has(f.id)) : frames;
    return layouts[view]!({ frames: shown, map, known: frames });
  }, [laneId, frames, filter, changed, openFrames, map, view]);

  const pins = useMemo<PinView[]>(() => {
    if (!laneId) return [];
    const places = placePins(threads.filter((t) => !t.anchor.place), layout.frames, (p) => visibleRegions(p.frame.regions, p, lane?.platform));
    const out: PinView[] = places.map((p) => {
      const thread = state.threads[p.threadId]!;
      return { threadId: p.threadId, key: `${p.threadId}@${p.placedKey}`, x: p.x, y: p.y, stack: 0, detached: p.detached, look: lookOf(thread, state), resolved: thread.status === 'resolved', box: p.box };
    });
    if (filter === 'all') {
      for (const t of threads) {
        if (t.anchor.place?.view !== view) continue;
        out.push({ threadId: t.id, key: t.id, x: t.anchor.place.x, y: t.anchor.place.y, stack: 0, detached: false, look: lookOf(t, state), resolved: t.status === 'resolved' });
      }
    }
    // Pins on one spot sit side by side; open ones first.
    out.sort((a, b) => Number(a.resolved) - Number(b.resolved));
    const spots = new Map<string, number>();
    for (const pin of out) {
      const key = `${Math.round(pin.x)}:${Math.round(pin.y)}`;
      pin.stack = spots.get(key) ?? 0;
      spots.set(key, pin.stack + 1);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laneId, threads, layout, state, rev, filter, lane?.platform, view]);

  /* eslint-disable react-hooks/exhaustive-deps */
  const strokes = useMemo(() => {
    const all = Object.values(state.strokes).filter((s) => s.anchor.laneId === laneId);
    for (const s of pending) if (!state.strokes[s.id]) all.push(s);
    return placeStrokes(all, layout.frames, view);
  }, [state, rev, pending, laneId, layout, view]);
  const media = useMemo(() => Object.values(state.media).filter((m) => m.laneId === laneId && m.place.view === view), [state, rev, laneId, view]);
  /* eslint-enable react-hooks/exhaustive-deps */

  const unseen = useMemo(() => new Set(layout.frames.filter((p) => !seen.has(p.frame.id)).map((p) => p.frame.id)), [layout, seen, seenRev]);

  // Page pixels kept clear when fitting: the bar (and the filter row on a phone), the lines above the first row,
  // and the panel when one is open (beside the canvas on a wide page, over its lower half on a phone).
  const panelOpen = sheet !== null || selection !== null;
  const insets = useMemo<Insets>(() => {
    const side = narrow ? 16 : 40;
    return {
      top: 44 + (narrow ? 44 : 0) + 68,
      right: side + (panelOpen && !narrow ? 360 : 0),
      bottom: narrow ? (panelOpen ? Math.round(window.innerHeight * 0.55) : 72) : 40,
      left: side,
    };
  }, [narrow, panelOpen]);

  const selectedFrame = selection?.kind === 'frame'
    ? (selection.key ? layout.frames.find((p) => p.key === selection.key) : undefined) ?? layout.frames.find((p) => p.frame.id === selection.frameId)
    : undefined;
  const selectedThread = selection?.kind === 'thread' ? state.threads[selection.threadId] : undefined;
  const selectedMedia = selection?.kind === 'media' ? state.media[selection.mediaId] : undefined;
  // A selection of something that is no longer there is dropped.
  useEffect(() => {
    if ((selection?.kind === 'frame' && !selectedFrame) || (selection?.kind === 'thread' && !selectedThread) || (selection?.kind === 'media' && !selectedMedia)) setSelection(null);
  }, [selection, selectedFrame, selectedThread, selectedMedia]);

  const compareFrame = compareId ? layout.frames.find((p) => p.frame.id === compareId) : undefined;
  const compareBefore = compareFrame?.frame.change ? state.frames[compareFrame.frame.change.fromFrameId] : undefined;
  const compare: Compare | null = compareFrame && compareBefore
    ? { frameId: compareFrame.frame.id, before: compareBefore, label: `v${state.versions[compareBefore.versionId]?.n ?? '?'}` }
    : null;
  useEffect(() => {
    if (compareId && !compare) setCompareId(null);
  }, [compareId, compare]);

  // Where this viewer is, kept for a reload: the view, the place in each view, the pen's colour.
  const place = useRef(saved);
  const remember = useCallback((patch: Partial<typeof saved>) => {
    place.current = { ...place.current, ...patch, viewports: { ...place.current.viewports, ...patch.viewports } };
    savePlace(place.current);
  }, []);
  const onRest = useCallback((v: Viewport) => remember({ viewports: { [viewKey]: v } }), [remember, viewKey]);
  const switchView = useCallback((next: BuiltView) => {
    setView(next);
    setSelection(null);
    remember({ view: next });
  }, [remember]);
  const chooseInk = useCallback((color: string) => {
    setInk(color);
    remember({ ink: color });
  }, [remember]);

  const select = useCallback((next: Selection | null) => {
    setSelection(next);
    if (next?.kind === 'frame') seen.add([next.frameId]);
    if (next && next.kind !== 'place') setTool('select');
    if (next) setSheet(null);
  }, [seen]);

  const fitAll = useCallback(() => controller.fit(layout.bounds, insets), [controller, layout, insets]);
  const onLooked = useCallback((ids: Id[]) => void seen.add(ids), [seen]);

  // A tool's hint shows for a moment when the tool is picked, then gets out of the way.
  const [hintShown, setHintShown] = useState<string | null>(null);
  useEffect(() => {
    if (tool === 'select') return setHintShown(null);
    const text = tool === 'note' ? 'Click empty space to leave a note' : tool === 'pen' ? (narrow ? 'Draw with one finger; two fingers move the canvas' : 'Draw on a still or in empty space') : 'Touch a stroke to remove it';
    setHintShown(text);
    const timer = setTimeout(() => setHintShown(null), 2600);
    return () => clearTimeout(timer);
  }, [tool, narrow]);

  const say = useCallback((text: string, tone?: 'error') => setToast({ text, ...(tone ? { tone } : {}) }), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.tone === 'error' ? 6000 : 2400);
    return () => clearTimeout(timer);
  }, [toast]);

  // The pen.
  const onStroke = useCallback(async (points: InkPoint[]) => {
    if (!laneId || points.length === 0) return;
    const { anchor, points: local } = anchorStroke(points, latestLayout.current.frames, laneId, view);
    const stroke: Stroke = { id: newId('st'), anchor, points: local, color: ink, width: INK_WIDTH, author: { kind: 'system' }, createdAt: 0 };
    setPending((list) => [...list, stroke]);
    const result = await propose({ type: 'stroke.added', stroke });
    setPending((list) => list.filter((s) => s.id !== stroke.id));
    if (result.ok) mine.current.push(stroke.id);
    else say(result.reason, 'error');
  }, [laneId, view, ink, propose, say]);

  const remove = useCallback(async (ids: Id[]) => {
    for (const id of ids) {
      if (erasing.current.has(id)) continue;
      erasing.current.add(id);
      const result = await propose({ type: 'stroke.removed', strokeId: id });
      erasing.current.delete(id);
      if (!result.ok && state.strokes[id]) say(result.reason, 'error');
    }
  }, [propose, say, state]);

  const undoId = lastOwnStroke(mine.current, (id) => !!state.strokes[id] && !erasing.current.has(id));
  const undo = useCallback(() => {
    const id = lastOwnStroke(mine.current, (s) => !!store.getSnapshot().state.strokes[s] && !erasing.current.has(s));
    if (id) void remove([id]);
  }, [remove, store]);

  // Pictures: pasted at the middle of the view, dropped where they land.
  const addPictures = useCallback(async (files: File[], at: Point) => {
    if (!laneId) return;
    for (const [i, file] of files.entries()) {
      const problem = pictureProblem(file);
      if (problem) {
        say(problem, 'error');
        continue;
      }
      say('Adding picture');
      const uploaded = await store.upload(file);
      if (!uploaded.ok) {
        say(uploaded.reason, 'error');
        continue;
      }
      const spot = { x: at.x + i * 32, y: at.y + i * 32 };
      const { place: where, image } = placePicture(spot, uploaded);
      const id = newId('md');
      const result = await propose({
        type: 'media.added',
        media: { id, laneId, place: { view, ...where }, image, author: { kind: 'system' }, createdAt: 0 },
      });
      if (!result.ok) say(result.reason, 'error');
      else {
        setToast(null);
        select({ kind: 'media', mediaId: id });
      }
    }
  }, [laneId, view, store, propose, say, select]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))) return;
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      const size = controller.viewSize;
      void addPictures(files, toWorld(controller.viewport, { x: size.width / 2, y: size.height / 2 }));
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addPictures, controller]);

  const deleteMedia = useCallback(async (id: Id) => {
    const result = await propose({ type: 'media.removed', mediaId: id });
    if (!result.ok) say(result.reason, 'error');
    else setSelection(null);
  }, [propose, say]);

  /** Shows a frame on the canvas as a wipe against the version before: from a reply's proof. */
  const latestLayout = useRef(layout);
  latestLayout.current = layout;
  const showCompare = useCallback((frame: Frame) => {
    const inView = layout.frames.find((p) => p.frame.id === frame.id);
    if (!inView) {
      setAsOf(null);
      setFilter('all');
    }
    setCompareId(frame.id);
    // Once laid out, move to it.
    requestAnimationFrame(() => {
      const placed = latestLayout.current.frames.find((p) => p.frame.id === frame.id);
      if (placed) controller.animateTo(fitRect(placed, controller.viewSize, insets));
    });
  }, [layout, controller, insets]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      const typing = t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if (typing && e.code !== 'Escape') return;
      if (e.altKey) return;
      const command = e.metaKey || e.ctrlKey;
      if (command && e.code === 'KeyZ' && !e.shiftKey) {
        if (!undoId) return;
        undo();
        e.preventDefault();
        return;
      }
      // With cmd or ctrl, only take the zoom keys, in place of the browser's own page zoom.
      if (command && !['Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract'].includes(e.code)) return;
      const step = e.shiftKey ? 400 : 80;
      switch (e.code) {
        case 'Digit1':
          fitAll();
          break;
        case 'Digit0':
          controller.zoomToActual();
          break;
        case 'Digit2':
          if (selectedFrame) controller.animateTo(fitRect(selectedFrame, controller.viewSize, insets));
          break;
        case 'Equal':
        case 'NumpadAdd':
          controller.stepZoom(1.5);
          break;
        case 'Minus':
        case 'NumpadSubtract':
          controller.stepZoom(1 / 1.5);
          break;
        case 'ArrowLeft':
          controller.panBy(step, 0);
          break;
        case 'ArrowRight':
          controller.panBy(-step, 0);
          break;
        case 'ArrowUp':
          controller.panBy(0, step);
          break;
        case 'ArrowDown':
          controller.panBy(0, -step);
          break;
        case 'KeyG':
          switchView('grid');
          break;
        case 'KeyF':
          switchView('flows');
          break;
        case 'KeyN':
          setTool((on) => (on === 'note' ? 'select' : 'note'));
          break;
        case 'KeyP':
          setTool((on) => (on === 'pen' ? 'select' : 'pen'));
          break;
        case 'KeyE':
          setTool((on) => (on === 'eraser' ? 'select' : 'eraser'));
          break;
        case 'Backspace':
        case 'Delete':
          if (!selectedMedia) return;
          void deleteMedia(selectedMedia.id);
          break;
        case 'Escape':
          if (sheet) setSheet(null);
          else if (tool !== 'select') setTool('select');
          else if (compareId) setCompareId(null);
          else setSelection(null);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controller, fitAll, insets, selectedFrame, selectedMedia, sheet, tool, compareId, switchView, undo, undoId, deleteMedia]);

  const screenTitle = selectedFrame
    ? (map?.screens.find((s) => s.id === selectedFrame.frame.subject.screenId)?.title ?? layout.groups.find((g) => g.id === selectedFrame.groupId)?.title ?? '')
    : '';
  const empty = frames.length === 0;
  const openCount = threads.filter((t) => t.status === 'open').length;
  const shownVersion = picked ?? newest;
  const toolHint = tool === 'note' && !selection ? 'Click empty space to leave a note' : tool === 'pen' ? (narrow ? 'Draw with one finger; two fingers move the canvas' : 'Draw on a still or in empty space') : tool === 'eraser' ? 'Touch a stroke to remove it' : null;
  const hint = hintShown === toolHint ? toolHint : null;

  const frameThreads = selectedFrame && selection?.kind === 'frame'
    ? threads.filter((t) => {
      if (!matchFrame(t.anchor, selectedFrame.frame)) return false;
      return selection.region ? t.anchor.element !== undefined && t.anchor.element === selection.region.identifier : true;
    })
    : [];

  const filters = (
    <div className="segmented" role="radiogroup" aria-label="Show">
      {([
        ['all', 'All', null],
        ['changed', 'Changed', changed.length],
        ['open', 'Open comments', openCount],
      ] as const).map(([value, label, count]) => (
        <button key={value} type="button" role="radio" aria-checked={filter === value} onClick={() => setFilter(value)}>
          {label}
          {count ? <span className="count">{count}</span> : null}
        </button>
      ))}
    </div>
  );

  const views = (
    <div className="segmented views" role="radiogroup" aria-label="View">
      {VIEWS.map((v) => (
        <button key={v.id} type="button" role="radio" aria-checked={view === v.id} onClick={() => switchView(v.id)} title={`${v.title}  ${v.key}`}>
          {v.title}
        </button>
      ))}
    </div>
  );

  return (
    <div className="app" data-narrow={narrow || undefined}>
      <Surface
        layout={layout}
        viewKey={viewKey}
        savedViewport={saved.viewports[viewKey]}
        onRest={onRest}
        state={state}
        lane={lane}
        imageBase={imageBase}
        controller={controller}
        insets={insets}
        selection={selection}
        onSelect={select}
        pins={pins}
        strokes={strokes}
        media={media}
        compare={compare}
        unseen={unseen}
        tool={tool}
        inkColor={ink}
        onStroke={onStroke}
        onErase={remove}
        onDropFiles={addPictures}
        onLooked={onLooked}
      />
      <header className="bar">
        <div className="bar-lane">
          <span className="bar-title">{lane?.title ?? 'Avec'}</span>
          {lane && !narrow && <span className="bar-branch">{lane.branch}</span>}
          {shownVersion !== undefined && (
            <button type="button" className="bar-version" aria-expanded={sheet === 'versions'} onClick={() => setSheet(sheet === 'versions' ? null : 'versions')} data-past={picked !== null || undefined}>
              v{shownVersion}
              <ChevronDown />
            </button>
          )}
        </div>
        {!narrow && !empty && (
          <div className="bar-middle">
            {views}
            {filters}
          </div>
        )}
        <div className="bar-note" role="status">
          {narrow && !empty ? views : status === 'reconnecting' ? 'Reconnecting' : status === 'failed' && source === 'daemon' ? 'Not connected' : source === 'fixture' && !empty ? 'Sample stills' : ''}
        </div>
      </header>
      {narrow && !empty && <div className="filter-row">{filters}</div>}

      {picked !== null && newest !== undefined && (
        <div className="past">
          Showing v{picked} of {newest}
          <button type="button" onClick={() => setAsOf(null)}>Back to latest</button>
        </div>
      )}

      {empty && status !== 'connecting' && (
        <div className="empty">
          <p className="empty-title">{status === 'failed' ? 'Nothing to show' : 'No stills yet'}</p>
          <p>
            {source === 'daemon'
              ? status === 'failed' ? 'The Avec daemon on this Mac did not answer. Start it with avec in a checkout.' : 'Stills appear here after the agent’s next turn.'
              : 'There is no fixture. Run npm run fixture -w @avec/canvas, then reload.'}
          </p>
        </div>
      )}
      {!empty && layout.frames.length === 0 && layout.missing.length === 0 && (
        <div className="empty quiet">
          <p>{filter === 'changed' ? 'Nothing has changed since you last looked.' : 'No open comments.'}</p>
          <p>
            <button type="button" className="link" onClick={() => setFilter('all')}>Show all</button>
          </p>
        </div>
      )}

      {!empty && <Tools controller={controller} onFit={fitAll} tool={tool} onTool={setTool} ink={ink} onInk={chooseInk} onUndo={undoId ? undo : undefined} />}
      {toast ? (
        <div className="hint" data-tone={toast.tone} role={toast.tone === 'error' ? 'alert' : 'status'}>{toast.text}</div>
      ) : hint ? (
        <div className="hint">{hint}</div>
      ) : null}

      {sheet === 'versions' ? (
        <Versions versions={versions} picked={picked} now={now} onPick={(n) => setAsOf(n)} onClose={() => setSheet(null)} />
      ) : selectedThread ? (
        <ThreadView
          state={state}
          thread={selectedThread}
          imageBase={imageBase}
          now={now}
          propose={propose}
          onClose={() => setSelection(null)}
          onShowCompare={showCompare}
        />
      ) : selectedMedia ? (
        <MediaPanel media={selectedMedia} now={now} onDelete={() => void deleteMedia(selectedMedia.id)} onClose={() => setSelection(null)} />
      ) : selection?.kind === 'place' && lane ? (
        <PlaceComposer lane={lane} at={selection} view={view} propose={propose} onOpenThread={(id) => select({ kind: 'thread', threadId: id })} onClose={() => setSelection(null)} />
      ) : selectedFrame && selection?.kind === 'frame' ? (
        <Inspector
          state={state}
          lane={lane}
          placed={selectedFrame}
          region={selection.region}
          screenTitle={screenTitle}
          lines={frameLines(selectedFrame.frame, map, state.versions[selectedFrame.frame.versionId], screenTitle)}
          threads={frameThreads}
          comparing={compareId === selectedFrame.frame.id}
          compareLabel={(() => {
            const before = selectedFrame.frame.change ? state.frames[selectedFrame.frame.change.fromFrameId] : undefined;
            return before ? `v${state.versions[before.versionId]?.n ?? '?'}` : null;
          })()}
          onCompare={(on) => setCompareId(on ? selectedFrame.frame.id : null)}
          onOpenThread={(id) => select({ kind: 'thread', threadId: id })}
          propose={propose}
          onClose={() => setSelection(null)}
        />
      ) : null}
    </div>
  );
}
