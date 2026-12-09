import { own, versionName, DUO_SIZES, SIZE_ORDER, mapSizes, representativeWebScreens, sizeOf, subjectKey, webTemplateGroups } from '@avec/protocol';
import { withWebFrames } from './model/web.ts';
import { useWebRuntime } from './store/web.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { askMineLane, checkoutFrames, foldNotes, CHECKOUT_FILTERS, compareWithBase, liveAmong, sharedCheckouts, whoOf, type CheckoutFilter } from './model/together.ts';
import { barTitle, firstProject, projectId, projectStorage, projectUrl, switcherProjects } from './model/projects.ts';
import { friendFirstLook, friendLevelChanged } from './model/friend.ts';
import { LocalHome } from './ui/account/LocalHome.tsx';
import { Logo } from './ui/Logo';
import { CanvasWaiting } from './ui/CanvasWaiting.tsx';
import { AgentFace } from './ui/AgentFace.tsx';
import { ConversationsPanel } from './ui/ConversationsPanel.tsx';
import { macOf } from './model/agentpresence.ts';
import { SharePane } from './ui/SharePane.tsx';
import { ShortcutSheet } from './ui/ShortcutSheet.tsx';
import { CompareSheet, type CompareMode } from './ui/CompareSheet.tsx';
import { Takes } from './ui/Takes.tsx';
import { iterationLine, iterationsOn, lastPicked, openIterations, pickedLine } from './model/takes.ts';
import { useRailMotion } from './ui/rail-morph.ts';
import { clampRailWidth, loadRailWidth, RAIL_DEFAULT, saveRailWidth } from './model/rail.ts';
import type { Anchor, Frame, Id, Rect, SelectedPick, Stroke, Thread, ViewMode } from '@avec/protocol';
import { frameLines } from './chrome.ts';
import { layouts, placeKey, VIEWS, type BuiltView, type Layout } from './layout/index.ts';
import { anchorStroke, INK, INK_WIDTH, inkOnFrame, placeStrokes, sameDrawing, strokeBox, strokesToShow, type InkPoint } from './model/ink.ts';
import { pictureProblem, placePicture } from './model/pictures.ts';
import { frameMatches, linkHash, parseLink, type CanvasLink } from './model/link.ts';
import { filterRows, needsYou, threadRows, type InboxFilter } from './model/inbox.ts';
import { outline as outlineOf, type OutlineRow } from './model/outline.ts';
import { emptySpaceHere, familiesById, familyOf, followInto, matchingFamilies, openedLayout, openThreadCounts, overviewLayout, presenceView, screenFamilies, stackWords } from './model/overview.ts';
import { loadPlace, savePlace, type Panels } from './model/place.ts';
import { changedSinceLook, createSeenStore } from './model/seen.ts';
import { framesWithOpenThreads, lastAgentReply, matchFrame, newId, placePins, threadsOf } from './model/threads.ts';
import { resendId, strokesLeft, type Pending } from './model/resend.ts';
import { useSelected } from './store/select.ts';
import type { HuddleState } from './huddle/huddle.ts';
import { compareFor, framesAsOf, stillsForReply, versionsOf, versionToShow } from './model/versions.ts';
import { visibleRegions } from './regions.ts';
import type { PinLook, PinView, Selection } from './selection.ts';
import type { CanvasStore } from './store/store.ts';
import { CommentsPanel } from './ui/CommentsPanel.tsx';
import { ChevronDown, CloseIcon, CommentsIcon, MoreDotsIcon, PeopleIcon, PhoneIcon, ShareIcon } from './ui/icons.tsx';
import { barChip, barParts, nextBarLevel } from './model/bar.ts';
import { BarChip } from './ui/BarChip.tsx';
import { Tooltip } from './ui/Tooltip.tsx';
import { BELOW_BARS, threadHome } from './ui/anchor-place.ts';
import { RoomApi, type Me, type Member, type Profile } from './auth/api.ts';
import { grantsOn, heldChangeForMe, heldLine, laneOffline, mayPrompt, newlyRaised, othersRunning, ownerName, personName, requestState, type Viewer } from './model/asks.ts';
import { freshPings, needsSeen, peopleInLog, pingWords } from './model/pings.ts';
import { agentName } from './model/threads.ts';
import { askedAuthors, commentsOf, isSeen, leastTrusted, SOMEONE, wordsOf, levelOn, mayChangeThread, mayRemoveMark, maySeeChat, ownsLane, pingsFor, type CanvasState, type RunWait } from '@avec/protocol';
import { browserDevice, trustedHere, untrustedLine } from './store/device-key.ts';
import { Faces, useFollow, useHuddlePeople, usePeerMarks, usePeople, usePresenceSend } from './ui/Presence.tsx';
import { colourFor, type Selected } from './model/presence.ts';
import { ChatField } from './ui/ChatField.tsx';
import { SharedSimPanel } from './ui/SharedSimPanel.tsx';
import { HoldCard } from './ui/HoldCard.tsx';
import { holdView } from './model/hold.ts';
import { cardKey, cardsToShow, holdInputFor } from './model/waiting.ts';
import { Huddle } from './huddle/huddle.ts';
import { canFloat, FaceCluster, FloatStrip, HuddleControls, openFloat, ScreenPips, type HuddleOptions } from './ui/HuddleUI.tsx';
import { whereIsLog } from './store/where.ts';
import { RoomGate } from './ui/account/Account.tsx';
import { Select } from './ui/Select.tsx';
import { PeoplePanel } from './ui/account/PeoplePanel.tsx';
import { Avatar, PeopleDirectory } from './ui/People.tsx';
import { directoryOf } from './model/people.ts';
import { checkEmail } from './auth/email-check.ts';
import { canOpenLive, firstSimPlace, type SimPlace } from './model/sim.ts';
import { keepStill, openInSim } from './store/sim.ts';
import { roomNow, SimPanel } from './ui/SimPanel.tsx';
import { Navigator } from './ui/Navigator.tsx';
import { Anchored, type PanelTarget } from './ui/Anchored.tsx';
import { DrawingComposer, drawingAnchor, Inspector, PlaceComposer } from './ui/Inspector.tsx';
import { MediaPanel } from './ui/MediaPanel.tsx';
import { Surface, type Compare, type Tool } from './ui/Surface.tsx';
import { pictureBox } from './model/tall.ts';
import { ListeningContext, type Listening } from './ui/listening.ts';
import { laneFolder, nobodyListening } from './model/threads.ts';
import { ThreadView } from './ui/ThreadView.tsx';
import { Versions } from './ui/Versions.tsx';
import { shortName } from './model/version-list.ts';
import { Tools } from './ui/ZoomControl.tsx';
import { ViewportController } from './viewport/controller.ts';
import { fitRect, toWorld, type Insets, type Point, type Viewport } from './viewport/math.ts';

/** The Avec version whose update notice its owner dismissed, on this browser. */
const UPDATE_DISMISSED = 'avec.update.dismissed';

const EMPTY: Layout = { view: 'grid', frames: [], groups: [], connectors: [], missing: [], bounds: { x: 0, y: 0, width: 0, height: 0 }, headroom: 0 };
const VIEW_IDS = VIEWS.map((v) => v.id);
/** The daemon's own name for this Mac's owner, on the Mac's own page. */
const LOCAL_ME = 'p_local';

type Filter = 'all' | 'changed' | 'open';

const narrowQuery = '(max-width: 640px)';
/** Up to this width the appearance and display choices sit in a row above the tools (see styles.css). */
const compactQuery = '(max-width: 1100px)';
function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = matchMedia(query);
      list.addEventListener('change', notify);
      return () => list.removeEventListener('change', notify);
    },
    () => matchMedia(query).matches,
  );
}
const useNarrow = () => useMedia(narrowQuery);

/** The time, to the half minute, for "4 min ago". */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const RESOLVED_KEY = 'avec.resolved.v1';
function loadShowResolved(storage: Pick<Storage, 'getItem'>): boolean {
  try {
    return storage.getItem(RESOLVED_KEY) === '1';
  } catch {
    return false;
  }
}

export function App({ store, controller }: { store: CanvasStore; controller: ViewportController }) {
  const { state, source, status, imageBase } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [requested, setRequested] = useState(() => projectId(location.search, location.hash));
  useEffect(() => {
    const change = () => setRequested(projectId(location.search, location.hash));
    window.addEventListener('hashchange', change);
    window.addEventListener('popstate', change);
    return () => { window.removeEventListener('hashchange', change); window.removeEventListener('popstate', change); };
  }, []);
  // A shared canvas opened with no project named: the viewer's own, then the default branch's (`firstProject`). Who is
  // looking is asked once; the choice is made when both are known and kept, so the canvas never switches under them.
  const [roomPerson, setRoomPerson] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (source !== 'room' || requested || roomPerson !== undefined) return;
    let gone = false;
    void new RoomApi().me().then((a) => { if (!gone) setRoomPerson(a.ok ? a.value.person.id : null); }, () => { if (!gone) setRoomPerson(null); });
    return () => { gone = true; };
  }, [source, requested, roomPerson]);
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const hasLanes = Object.keys(state.lanes).length > 0;
  useEffect(() => {
    if (source !== 'room' || requested || opened || roomPerson === undefined || !hasLanes) return;
    setOpened(firstProject(state.lanes, roomPerson, whereIsLog(location).canvasId)?.id);
  }, [source, requested, opened, roomPerson, hasLanes, state]);
  const laneId = requested ?? (source === 'daemon' ? undefined : source === 'room' ? opened : Object.values(state.lanes).find((l) => !l.retiredAt)?.id);
  const lane = laneId ? state.lanes[laneId] : undefined;
  const viewport = useMemo(() => source === 'fixture' ? controller : new ViewportController(), [controller, laneId, source]);
  useEffect(() => { if (lane) document.title = `${lane.title} · Avec`; else if (source !== 'room') document.title = 'Projects · Avec'; }, [lane?.title, source]);
  useEffect(() => {
    if (source !== 'daemon' || !laneId) return;
    // Retain the project even when selection changes clear the fragment.
    const url = new URL(location.href);
    url.searchParams.set('project', laneId);
    url.searchParams.set('local', '');
    history.replaceState(history.state, '', url);
  }, [laneId, source]);
  if (!lane && source !== 'fixture' && source !== 'room') return <LocalHome store={store} state={state} imageBase={imageBase} note={status === 'connecting' ? 'Connecting to Avec…' : requested ? 'This project is unavailable. Choose another project below.' : undefined} />;
  return <ProjectCanvas key={laneId ?? 'fixture'} store={store} controller={viewport} project={laneId} />;
}

function ProjectCanvas({ store, controller, project }: { store: CanvasStore; controller: ViewportController; project: string | undefined }) {
  const { state, rev, revs, source, status, imageBase, listening, online, you, shown, reporting, chatWords, stoppedSims } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [openingTitle] = useState(() => document.title.replace(/\s*· Avec$/, '') || 'Project');
  const [storage] = useState(() => projectStorage(`${location.pathname}:${project ?? 'fixture'}`));
  const [seen] = useState(() => createSeenStore(storage));
  const seenRev = useSyncExternalStore(seen.subscribe, seen.version);
  const [saved] = useState(() => loadPlace(VIEW_IDS, storage));
  const [view, setView] = useState<BuiltView>(saved.view as BuiltView);
  const display = view === 'full' ? 'full' : 'viewport';
  const [selection, setSelection] = useState<Selection | null>(null);
  const [asOf, setAsOf] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  // Stills shown as before and after, by frame id. Each one is turned on and off in its own header.
  const [comparing, setComparing] = useState<ReadonlySet<Id>>(() => new Set());
  const [tool, setTool] = useState<Tool>('select');
  const [ink, setInk] = useState<string>(saved.ink ?? INK[0].color);
  // Panels over the canvas, each toggled from the bar and by a key. All closed on a first visit.
  const [panels, setPanels] = useState<Panels>(saved.panels ?? { navigator: false, comments: false, versions: false });
  // A shared canvas's people: on the right, in place of the comments.
  // The right side holds one of: comments (a saved panel, with what needs me at its top), people, or sharing.
  const [side, setSide] = useState<'people' | 'share' | 'chat' | null>(null);
  const [chatAgent, setChatAgent] = useState<'claude' | 'codex'>('claude');
  // Only each conversation's status: what streams into an open conversation is drawn by its panel, not the canvas.
  const conversationViews = useSelected(store.conversations.subscribe, store.conversations.get, conversationStatuses, sameStatuses);
  // The shortcut sheet, and what was open when every panel was put away (to bring it back).
  const [helpOpen, setHelpOpen] = useState(false);
  /** The iteration whose takes are open over the canvas. */
  const [takesOpen, setTakesOpen] = useState<string | null>(null);
  const putAway = useRef<{ panels: Panels; side: 'people' | 'share' | 'chat' | null; sim: boolean } | null>(null);
  // How wide the right panel is: pulled by its left edge, kept in this browser.
  const [railPulled, setRailW] = useState(() => loadRailWidth(storage));
  const leftRail = useRef<HTMLElement>(null);
  const rightRail = useRef<HTMLElement>(null);
  // Where the left panel ends, and the page's width: the right panel never comes closer than the gap.
  const [leftEdge, setLeftEdge] = useState(0);
  const [pageW, setPageW] = useState(() => window.innerWidth);
  useEffect(() => {
    const el = leftRail.current;
    const read = () => {
      setPageW(window.innerWidth);
      setLeftEdge(el ? Math.round(el.getBoundingClientRect().right) : 0);
    };
    read();
    window.addEventListener('resize', read);
    const watch = el ? new ResizeObserver(read) : null;
    if (el) watch?.observe(el);
    return () => {
      window.removeEventListener('resize', read);
      watch?.disconnect();
    };
  }, []);
  const railW = clampRailWidth(railPulled, pageW, leftEdge);
  const gripRef = useRef<{ id: number; x: number; w: number } | null>(null);
  // While the panel's edge is in the hand, what sits beside it follows at once instead of easing.
  const [pulling, setPulling] = useState(false);
  // The simulator is the last tab of the right panel. Its saved place is from when it floated, and only its `open` is used.
  const [sim, setSim] = useState<SimPlace | undefined>(saved.sim);
  const peopleOpen = side === 'people';
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('all');
  // Resolved comments are out of sight (no pin, not in the list) unless this is on. Kept in this browser.
  const [showResolved, setShowResolvedNow] = useState(() => loadShowResolved(storage));
  const setShowResolved = useCallback((on: boolean) => {
    setShowResolvedNow(on);
    try {
      storage.setItem(RESOLVED_KEY, on ? '1' : '0');
    } catch {
      // Not kept: it holds for this page.
    }
  }, []);
  const [toast, setToast] = useState<{ text: string; tone?: 'error' } | null>(null);
  // Strokes sent and not yet back in the log, so a stroke never blinks out when the pen lifts.
  // The drawing being made: its strokes stay in this page until it is sent with what it is about.
  // Closing it without sending leaves no ink behind, because nothing was sent.
  const [draft, setDraft] = useState<{ strokes: Stroke[]; placedKey: string | null } | null>(null);
  const narrow = useNarrow();
  const compact = useMedia(compactQuery);
  const now = useNow();
  const propose = useCallback((op: Parameters<CanvasStore['propose']>[0]) => store.propose(op), [store]);

  // Every mounted canvas owns one project; URL changes remount its UI state.
  const lane = project ? state.lanes[project] : Object.values(state.lanes).find((l) => !l.retiredAt);
  const laneId = lane?.id;
  useEffect(() => {
    store.openConversations(laneId ? [{ laneId, agent: 'claude' }, { laneId, agent: 'codex' }] : []);
    return () => store.openConversations([]);
  }, [store, laneId]);
  const map = laneId ? state.maps[laneId] : undefined;
  /** The newest iteration still being built or waiting for a pick. */
  const activeTakes = openIterations(state, laneId)[0];
  const [appearance, setAppearance] = useState<'light' | 'dark' | 'both'>(() => { const a = storage.getItem('appearance'); return a === 'dark' || a === 'both' ? a : 'light'; });
  /** `own`: the project's own simulator, exact. A size by name, or `all` side by side (size previews, docs/FAST-CAPTURE.md). */
  const [deviceSize, setDeviceSize] = useState<string>(() => storage.getItem('device-size') ?? 'own');
  // The overview: each screen once, its other states and sub views stacked behind it (model/overview.ts). Kept in
  // this browser, per project, with the screen that was opened. Flows has no overview; the mode waits for Grid.
  const [overview, setOverview] = useState(() => storage.getItem('overview') === '1');
  const [opened, setOpened] = useState<string | null>(() => storage.getItem('overview-open') || null);
  // Set aside, for now, to show what a link points at that has no place on it (a note in empty space). Back with Esc.
  const [aside, setAside] = useState(false);
  const lens = overview && !aside && view !== 'flows';
  /** Where the overview was left when a stack opened, to come back to; and the stack to fan out from, or settle into. */
  const backTo = useRef(false);
  const [motion, setMotion] = useState<{ kind: 'open' | 'close'; key: string; rect?: Rect; sheets?: Rect[]; seq: number } | null>(null);
  /** The collapsed stack the keyboard is on (Tab, Shift-Tab), by its main still's place key. */
  const [stackFocus, setStackFocus] = useState<string | null>(null);

  // The state is changed in place, so `rev` is what says it changed, and `revs` which part: what depends on
  // threads only is not worked out again when a still arrives, and the layout not when a comment does.
  /* eslint-disable react-hooks/exhaustive-deps */
  const versions = useMemo(() => (laneId ? versionsOf(state, laneId) : []), [state, revs.versions, laneId]);
  const newest = versions[0]?.n;
  const picked = asOf !== null && newest !== undefined && asOf < newest ? asOf : null;
  const [webSnapshots, setWebSnapshots] = useState(false);
  const liveWeb = source === 'daemon' && picked === null && tool !== 'diff';
  const [webMode, setWebMode] = useState<'browse' | 'comment'>('browse');
  const [webSizes, setWebSizes] = useState<Record<string, { width: number; height: number }>>(() => { try { return JSON.parse(storage.getItem('web-sizes') ?? '{}'); } catch { return {}; } });
  const webRuntime = useWebRuntime(imageBase, laneId, source === 'daemon' && !!map?.app.web);
  const [webExamples, setWebExamples] = useState<Record<string,string>>(() => { try { return JSON.parse(storage.getItem(`web-examples:${laneId}`) ?? '{}'); } catch { return {}; } });
  const exampleGroups = useMemo(()=>[...webTemplateGroups(map).entries()], [map]);
  const chooseExample = useCallback((template:string,id:string)=>{
    setWebExamples(old=>{const next={...old,[template]:id};storage.setItem(`web-examples:${laneId}`,JSON.stringify(next));return next;});
    const screen=map?.screens.find(s=>s.id===id);
    for(const state of screen?.states ?? []) if(state.web) webRuntime.preview(id,state.id);
  },[laneId,map,webRuntime.preview]);
  const shownScreens = useMemo(()=>source !== 'daemon' ? new Set(map?.screens.map(s=>s.id)) : representativeWebScreens(map,webExamples,new Set(Object.values(state.threads).filter(t=>t.anchor.laneId===laneId && (t.status==='open' || selection?.kind==='thread' && selection.threadId===t.id)).flatMap(t=>t.anchor.screenId ? [t.anchor.screenId] : []))),[map,webExamples,state,revs.threads,laneId,selection,source]);
  const outlineMap = useMemo(()=>map ? {...map,screens:map.screens.filter(s=>shownScreens.has(s.id))} : map,[map,shownScreens]);
  /** The sizes this project has pictures at, smallest first, once any size preview exists; and the exact one's. */
  const { sizes, ownSize } = useMemo(() => {
    const stills = laneId ? framesAsOf(state, laneId, picked ?? undefined) : [];
    // The Duo is offered as soon as the map has it: choosing it is what boots its simulator.
    const duo = !!map?.app.devices?.some(g => g.family === 'duo');
    // Other sizes are drawn when someone chooses one, so the map's sizes are offered before any picture of them exists.
    const offered = map?.app.previewHost ? mapSizes(map).map(s => s.name) : [];
    if (!stills.some(f => f.subject.size) && !duo && !offered.length) return { sizes: [] as string[], ownSize: undefined };
    const names = new Set([...stills.flatMap(f => { const n = sizeOf(f); return n ? [n] : []; }), ...(duo ? DUO_SIZES : []), ...offered]);
    return { sizes: SIZE_ORDER.filter(n => names.has(n)), ownSize: stills.map(f => f.subject.size ? undefined : sizeOf(f)).find(Boolean) };
  }, [state, revs.frames, laneId, picked, map]);
  // A shared canvas: its room's API, for people and invites, and for saying why it would not open.
  const room = source === 'room';
  const roomApi = useMemo(() => new RoomApi(), []);
  const canvasId = useMemo(() => whereIsLog(location).canvasId, []);

  // Who is looking. On a shared canvas, the signed-in person (the room's /api/me) and nothing about any Mac; on a
  // Mac's own page, its owner ('p_local', the daemon's name for them) and, while it shares, which Mac this is.
  const [roomMe, setRoomMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const ready = status === 'ready';
  useEffect(() => {
    if (!room || !ready) return;
    void roomApi.me().then((a) => {
      if (!a.ok) return;
      setRoomMe(a.value);
      // Signed in before Avec kept checked emails: the page tells the room quietly, once (auth/email-check.ts).
      void checkEmail(a.value, { token: async () => (await import('./auth/firebase.ts')).freshIdToken(), send: (idToken) => roomApi.refreshEmail(idToken) });
    });
  }, [room, ready, roomApi]);
  // How each person shows up (name, username, picture), my own profile over mine so a save shows at once.
  const directory = useMemo(() => directoryOf(members, roomMe?.profile ?? null), [members, roomMe]);
  const profileSaved = useCallback((profile: Profile) => {
    setRoomMe((m) => (m ? { ...m, profile, person: { ...m.person, name: profile.name } } : m));
    setMembers((ms) => ms.map((x) => (x.id === profile.id ? { ...x, name: profile.name, username: profile.username, avatar: profile.avatar } : x)));
  }, []);
  const names = useMemo(() => new Map<string, string>([...directory].map(([id, d]) => [id, d.name])), [directory]);
  // A repository with other checkouts here: by screen, every checkout, or this one (model/together.ts).
  const checkouts = useMemo(() => sharedCheckouts(state, lane), [state, revs.lanes, lane]);
  const [checkoutFilter, setCheckoutFilter] = useState<CheckoutFilter>(() => { const v = storage.getItem('checkouts'); return v === 'all' || v === 'one' ? v : 'screens'; });
  // In a repository's rows: whose each variant is, its branch and how far from the base (model/together.ts).
  const who = useMemo(() => (picked === null && checkouts.length > 1 && checkoutFilter !== 'one' ? (f: Frame) => whoOf(state, f, (id) => personName(state, id, names)) : undefined), [state, revs.lanes, revs.versions, picked, checkouts, checkoutFilter, names]);
  // Fold on merge (slice 7): rows whose merged variant has left before the base caught up say so.
  const foldNoteMap = useMemo(() => (who && checkoutFilter === 'screens' ? foldNotes(state, lane) : undefined), [who, checkoutFilter, state, lane, revs.versions, revs.frames, revs.lanes]);
  // In a repository's rows, a variant is compared with its row's base (slice 5), not with its own version before.
  const againstBase = useMemo(() => (who ? (f: Frame) => compareWithBase(state, f, (id) => personName(state, id, names)) : undefined), [who, state, revs.frames, names]);
  // A variant shown beside its base, large, over the canvas; or as a wipe there.
  const [sideBySide, setSideBySide] = useState<{ frameId: Id; mode: CompareMode } | null>(null);
  const frames = useMemo(() => {
    if (!laneId || !lane) return [];
    // Rows of a repository show its newest stills; an older version of this checkout is this checkout's alone.
    const together = picked === null && checkouts.length > 1 ? checkoutFrames(state, lane, checkoutFilter) : undefined;
    let stills = together ?? framesAsOf(state, laneId, picked ?? undefined);
    const reference = selection?.kind === 'thread' ? state.frames[state.threads[selection.threadId]?.anchor.web?.referenceFrameId ?? ''] : undefined;
    if (reference && reference.laneId === laneId) stills = stills.map(f => f.subject.screenId === reference.subject.screenId && f.subject.stateId === reference.subject.stateId && (f.subject.appearance ?? 'light') === (reference.subject.appearance ?? 'light') && !f.subject.flowId ? reference : f);
    // This checkout's live pages, where its own stills are; other checkouts' stills stay stills (model/together.ts).
    const all = !liveWeb ? stills : !together ? withWebFrames(stills, map, lane, versions[0]?.id ?? '') : liveAmong(stills, laneId, withWebFrames(stills.filter((f) => f.laneId === laneId), map, lane, versions[0]?.id ?? ''));
    const sized = (f: Frame) => deviceSize === 'all' || (deviceSize === 'own' || !sizes.includes(deviceSize) ? !f.subject.size : (sizeOf(f) ?? deviceSize) === deviceSize);
    return all.filter(sized).filter(f => appearance === 'both' || (f.subject.appearance ?? 'light') === appearance).filter(f=>f.subject.flowId || !map?.screens.some(s=>s.id===f.subject.screenId && s.webTemplate) || shownScreens.has(f.subject.screenId)).map(f => f.web && webSizes[f.id] ? { ...f, viewport: webSizes[f.id]! } : f);
  }, [state, revs.frames, revs.threads, laneId, lane, picked, map, versions, webSizes, liveWeb, shownScreens, selection, appearance, deviceSize, sizes, checkouts, checkoutFilter, names, revs.lanes]);
  const threads = useMemo(() => (laneId ? threadsOf(state, laneId) : []), [state, revs.threads, laneId]);
  // Since this viewer's last visit. Looking at a frame now clears its dot, not its place in this list.
  const changed = useMemo(() => changedSinceLook(state, frames, seen.atOpen), [state, revs.frames, frames, seen]);
  const openFrames = useMemo(() => framesWithOpenThreads(threads, frames), [threads, frames]);
  // What is on screen is drawn first after a change: the daemon is told, a moment after the canvas settles.
  const inViewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sendInView = useCallback((shown: readonly Frame[]) => {
    clearTimeout(inViewTimer.current);
    if (!laneId) return;
    // The Duo chosen (or all sizes) asks for its pictures even before there are any.
    const duoAsked = (deviceSize === 'all' || deviceSize.startsWith('iPhone Duo')) && sizes.some(n => n.startsWith('iPhone Duo'));
    // The size chosen (every size, for all of them) is asked for even before there are pictures of it: the Mac draws
    // another size only when someone wants it.
    const chosen = deviceSize === 'all' ? sizes.filter(n => n !== ownSize && !n.startsWith('iPhone Duo')) : deviceSize !== 'own' && sizes.includes(deviceSize) && !deviceSize.startsWith('iPhone Duo') ? [deviceSize] : [];
    inViewTimer.current = setTimeout(() => {
      const keys = [...new Set([...shown.filter(f => f.laneId === laneId).map(f => subjectKey(f.subject)), ...(duoAsked ? [`screen:*@${deviceSize === 'all' ? DUO_SIZES[0] : deviceSize}`] : []), ...chosen.map(n => `screen:*@${n}`)])];
      lastInView.current = { laneId, keys };
      store.sendInView(laneId, keys);
    }, 250);
  }, [store, laneId, deviceSize, sizes, ownSize]);
  // Said again every few minutes while the page is open: the Mac forgets a page's view after ten quiet minutes.
  const lastInView = useRef<{ laneId: string; keys: string[] } | undefined>(undefined);
  useEffect(() => {
    const again = setInterval(() => { const last = lastInView.current; if (last) store.sendInView(last.laneId, last.keys); }, 4 * 60_000);
    return () => clearInterval(again);
  }, [store]);
  /* eslint-enable react-hooks/exhaustive-deps */

  // Another size shows its older picture, dimmed, until this version's is drawn: the project's own size of the same
  // screen is newer than it.
  const behind = useMemo(() => {
    const out = new Set<Id>();
    if (!laneId) return out;
    const n = (id: Id) => own(state.versions, id)?.n ?? 0;
    const ownAt = new Map<string, number>();
    for (const f of framesAsOf(state, laneId, picked ?? undefined)) if (!f.subject.size && !f.subject.flowId) ownAt.set(subjectKey(f.subject), n(f.versionId));
    for (const f of frames) {
      if (!f.subject.size || f.subject.size.startsWith('iPhone Duo')) continue;
      const own = ownAt.get(subjectKey({ ...f.subject, size: undefined }));
      if (own !== undefined && own > n(f.versionId)) out.add(f.id);
    }
    return out;
  }, [state, revs.frames, laneId, picked, frames]);

  // While "changed" is on, what it showed stays, even as it is looked at. New changes join it.
  const kept = useRef<Set<Id>>(new Set());
  if (filter !== 'changed') kept.current = new Set();
  for (const f of filter === 'changed' ? changed : []) kept.current.add(f.id);

  const families = useMemo(() => (lens ? screenFamilies(frames, map, laneId) : []), [lens, frames, map, laneId]);
  /** The stack that is open, while the overview is on; none shows the stacks themselves. */
  const familyIds = useMemo(() => familiesById(families), [families]);
  const family = lens && opened ? familyIds.get(opened) : undefined;
  // A stack remembered open whose screen has left the map is forgotten, so it does not open by itself when the screen
  // returns. (Stills still arriving are not a reason: the map is what says a screen is gone.)
  useEffect(() => {
    if (!lens || !opened || !map || familyIds.has(opened) || map.screens.some((s) => s.id === opened)) return;
    setOpened(null);
    storage.setItem('overview-open', '');
  }, [lens, opened, map, familyIds, storage]);
  const collapsed = lens && !family;
  /** The view our cursor and viewport are said in (model/overview.ts): none inside an open stack. */
  const sentView = presenceView(view, collapsed ? 'stacks' : family ? 'open' : null);
  const layout = useMemo(() => {
    if (!laneId) return EMPTY;
    const shown = filter === 'changed' ? frames.filter((f) => kept.current.has(f.id)) : filter === 'open' ? frames.filter((f) => openFrames.has(f.id)) : frames;
    if (lens) {
      const ids = new Set(shown.map((f) => f.id));
      // An open stack: only its stills, its states first and then each sub view (model/overview.ts).
      if (family) return openedLayout(family, shown, map, view === 'full');
      return overviewLayout(filter === 'all' ? families : matchingFamilies(families, ids), map);
    }
    return layouts[view]!({ frames: shown, map, known: frames });
  }, [laneId, frames, filter, changed, openFrames, map, view, display, lens, families, family]);
  const viewKey = `${laneId ?? ''}:${view}:${appearance}:${deviceSize}${lens ? `:overview${family ? `/${family.id}` : ''}` : ''}`;
  /** Open threads inside each collapsed stack, by its main still's place key. */
  const openByFamily = useMemo(() => openThreadCounts(families, threads), [families, threads]);
  const stackOpen = useMemo(() => {
    const out = new Map<string, number>();
    for (const s of layout.stacks ?? []) {
      const n = openByFamily.get(s.familyId);
      if (n) out.set(s.key, n);
    }
    return out;
  }, [layout, openByFamily]);

  const openThreadKey = selection?.kind === 'thread' ? selection.threadId : undefined;
  // Where pins go. How each one looks (unread or read) is settled further down, once what needs me is known.
  const basePins = useMemo<PinView[]>(() => {
    if (!laneId) return [];
    const places = placePins(threads.filter((t) => !t.anchor.place), layout.frames, (p) => visibleRegions(p.frame.regions, pictureBox(p), lane?.platform), state.strokes);
    // A resolved thread has no pin, unless they are switched on, or it is the one open in front of me.
    const shownPin = (t: Thread) => t.status !== 'resolved' || showResolved || t.id === openThreadKey;
    const out: PinView[] = [];
    for (const p of places) {
      const thread = state.threads[p.threadId]!;
      if (!shownPin(thread)) continue;
      out.push({ threadId: p.threadId, key: `${p.threadId}@${p.placedKey}`, x: p.x, y: p.y, stack: 0, detached: p.detached, look: 'read', resolved: thread.status === 'resolved', box: p.box });
    }
    // Notes in empty space belong to the view's own places, which the overview's stacks are not in.
    if (filter === 'all' && emptySpaceHere(layout)) {
      for (const t of threads) {
        if (t.anchor.place?.view !== view || !shownPin(t)) continue;
        out.push({ threadId: t.id, key: t.id, x: t.anchor.place.x, y: t.anchor.place.y, stack: 0, detached: false, look: 'read', resolved: t.status === 'resolved' });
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
  }, [laneId, threads, layout, state, revs.threads, revs.strokes, filter, lane?.platform, view, showResolved, openThreadKey]);

  /* eslint-disable react-hooks/exhaustive-deps */
  const strokes = useMemo(() => {
    const all = Object.values(state.strokes).filter((s) => s.anchor.laneId === laneId);
    const shown = strokesToShow(all, threads, selection?.kind === 'thread' ? selection.threadId : undefined);
    // The drawing being made, unless a stroke of it is already back from the log (just sent).
    for (const s of draft?.strokes ?? []) if (!state.strokes[s.id]) shown.push(s);
    return placeStrokes(!emptySpaceHere(layout) ? shown.filter((s) => !s.anchor.place) : shown, layout.frames, view);
  }, [state, revs.strokes, draft, laneId, layout, view, threads, selection]);
  const selectedStrokes = useMemo(() => new Set(selection?.kind === 'thread' ? (state.threads[selection.threadId]?.strokes ?? []) : []), [selection, state, revs.threads]);
  const draftStrokes = useMemo(() => new Set((draft?.strokes ?? []).map((s) => s.id)), [draft]);
  const media = useMemo(() => (lens ? [] : Object.values(state.media).filter((m) => m.laneId === laneId && m.place.view === view)), [state, revs.media, laneId, view, lens]);
  /* eslint-enable react-hooks/exhaustive-deps */


  // Page pixels kept clear when fitting: the bar (and the filter row on a phone), the lines above the first row,
  // and the panel when one is open (beside the canvas on a wide page, over its lower half on a phone).
  const panelOpen = selection !== null;
  // Page pixels the docked panels take: the left one (screens, or the versions) and the right one.
  // The right side holds one tab at a time: comments, what is for me, people, or the simulator.
  const rightTab: 'comments' | 'people' | 'share' | 'chat' | 'simulator' | null = side ?? (panels.comments ? 'comments' : sim?.open === true ? 'simulator' : null);
  // On a phone a panel covers the canvas: the overview's way back waits under it.
  const crumbsShown = !(narrow && (rightTab !== null || panels.navigator));
  const dock = useMemo(() => ({
    left: panels.navigator && !narrow ? 344 : 0,
    right: rightTab !== null && !narrow ? railW + 24 : 0,
    bottom: 0,
  }), [panels.navigator, narrow, rightTab, railW]);
  const insets = useMemo<Insets>(() => {
    const side = narrow ? 16 : 40;
    return {
      // And the "Showing v1.1" line, while an older version is shown.
      top: 12 + 68 + (picked !== null ? 44 : 0) + (family || (overview && aside) ? 44 : 0),
      right: side + dock.right + (panelOpen && !narrow ? 360 : 0),
      bottom: dock.bottom + (narrow ? (panelOpen ? Math.round(window.innerHeight * 0.55) : 72) : 40),
      left: side + dock.left,
    };
  }, [narrow, panelOpen, picked, dock, family, overview, aside]);

  const selectedFrame = selection?.kind === 'frame'
    ? (selection.key ? layout.frames.find((p) => p.key === selection.key) : undefined) ?? layout.frames.find((p) => p.frame.id === selection.frameId)
    : undefined;
  const selectedThread = selection?.kind === 'thread' ? state.threads[selection.threadId] : undefined;
  const selectedMedia = selection?.kind === 'media' ? state.media[selection.mediaId] : undefined;
  // What is selected goes to this Mac, by id, for the lane's chat's next prompt: "make this bigger" then resolves. The
  // Mac makes the words itself.
  const selectedPick = useMemo<SelectedPick | null>(() => {
    if (selectedThread) return { threadId: selectedThread.id };
    if (!selectedFrame || selection?.kind !== 'frame') return null;
    return { frameId: selectedFrame.frame.id, ...(selection.region ? { region: selection.region.index } : {}) };
  }, [selection, selectedFrame, selectedThread]);
  const pickKey = JSON.stringify(selectedPick);
  useEffect(() => {
    if (laneId && source === 'daemon') store.select(laneId, selectedPick);
  }, [laneId, pickKey, source]); // eslint-disable-line react-hooks/exhaustive-deps
  // A selection of something that is no longer there is dropped.
  useEffect(() => {
    if ((selection?.kind === 'frame' && !selectedFrame) || (selection?.kind === 'thread' && !selectedThread) || (selection?.kind === 'media' && !selectedMedia)) setSelection(null);
  }, [selection, selectedFrame, selectedThread, selectedMedia]);

  const compares = useMemo(() => {
    const out = new Map<Id, Compare>();
    // Diff: every still that changed, shown against the one before it, and in a repository's rows every variant
    // against its base. Otherwise only those turned on one by one.
    const ids: Iterable<Id> = tool === 'diff' ? layout.frames.filter((p) => p.frame.change || againstBase?.(p.frame)).map((p) => p.frame.id) : comparing;
    for (const id of ids) {
      const frame = state.frames[id];
      const base = frame ? againstBase?.(frame) : null;
      if (base) out.set(id, { frameId: id, before: base.before, label: base.label, after: base.after, marks: base.marks, note: base.unknown ? 'Not compared yet' : undefined });
      else {
        const c = frame ? compareFor(state, frame) : null;
        if (c) out.set(id, { frameId: id, ...c });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comparing, tool, layout, state, rev, againstBase]);
  // Choosing the cursor is leaving before and after: every still goes back to itself, also the ones turned on one by one.
  const chooseTool = useCallback((next: Tool) => {
    setTool(next);
    if (next === 'select') { comparedByThread.current = new Set(); setComparing((now) => (now.size ? new Set() : now)); }
  }, []);
  const toggleCompare = useCallback((frameId: Id, on?: boolean) => {
    setComparing((now) => {
      const next = new Set(now);
      if (on ?? !now.has(frameId)) next.add(frameId);
      else next.delete(frameId);
      return next;
    });
  }, []);

  // Opening a thread the agent answered shows the answer where the question was asked: the still it is pinned to,
  // as before and after, when that still changed in the reply's version. Once per still per thread, so turning
  // it off sticks; stills that arrive while the thread is open are turned on as they come.
  const autoCompared = useRef(new Set<string>());
  // The stills a thread turned on by itself: turned off again when that thread closes, so before and after never
  // stays on behind the cursor tool. One a person turned on themselves stays.
  const comparedByThread = useRef(new Set<Id>());
  useEffect(() => () => {
    const mine = comparedByThread.current;
    if (!mine.size) return;
    comparedByThread.current = new Set();
    setComparing((now) => { const next = new Set(now); for (const id of mine) next.delete(id); return next.size === now.size ? now : next; });
  }, [selectedThread?.id]);
  useEffect(() => {
    if (!selectedThread) return;
    const reply = lastAgentReply(state, selectedThread.id)?.reply;
    if (!reply) return;
    for (const id of stillsForReply(state, selectedThread.anchor, reply, layout.frames.map((p) => p.frame))) {
      const key = `${selectedThread.id}:${id}`;
      if (autoCompared.current.has(key)) continue;
      autoCompared.current.add(key);
      if (!comparing.has(id)) comparedByThread.current.add(id);
      toggleCompare(id, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedThread?.id, rev, layout, toggleCompare]);

  // Where this viewer is, kept for a reload: the view, the place in each view, the pen's colour.
  const place = useRef(saved);
  const remember = useCallback((patch: Partial<typeof saved>) => {
    place.current = { ...place.current, ...patch, viewports: { ...place.current.viewports, ...patch.viewports } };
    savePlace(place.current, storage);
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
    if (next?.kind === 'thread' && appearance !== 'both') { const a = state.threads[next.threadId]?.anchor.appearance ?? 'light'; setAppearance(a); storage.setItem('appearance', a); }
    if (next && next.kind !== 'place') setTool((on) => (on === 'diff' || on === 'inspect' ? on : 'select'));
  }, [seen, state, appearance, storage]);

  const fitAll = useCallback(() => controller.fit(layout.bounds, insets), [controller, layout, insets]);
  const onLooked = useCallback((ids: Id[]) => void seen.add(ids), [seen]);

  // A tool's hint shows for a moment when the tool is picked, then gets out of the way.
  const [hintShown, setHintShown] = useState<string | null>(null);
  useEffect(() => {
    if (tool === 'select' || tool === 'diff') return setHintShown(null);
    const text = tool === 'inspect' ? 'Click an element on a saved screen. Use its hierarchy to select a parent.' : tool === 'note' ? 'Click empty space to leave a note' : narrow ? 'Draw with one finger, then say what it is about' : 'Draw on a still, then say what it is about';
    setHintShown(text);
    const timer = setTimeout(() => setHintShown(null), 2600);
    return () => clearTimeout(timer);
  }, [tool, narrow]);

  const say = useCallback((text: string, tone?: 'error') => setToast({ text, ...(tone ? { tone } : {}) }), []);

  // The overview: open a stack, back to all of them, and the mode itself.
  // Into a stack, the keyboard goes to where you are, its name; back out, to the stack (see Surface).
  const crumbHere = useRef<HTMLSpanElement>(null);
  const openId = family?.id;
  useEffect(() => {
    if (openId) crumbHere.current?.focus({ preventScroll: true });
  }, [openId]);
  const openStack = useCallback((id: string, fan = false) => {
    // From where the stack is on the page, so its stills fan out from it.
    const placed = fan ? latestLayout.current.frames.find((p) => p.groupId === id) : undefined;
    if (placed) {
      const v = controller.viewport;
      const rect = { x: placed.x * v.k + v.x, y: placed.y * v.k + v.y, width: placed.width * v.k, height: placed.height * v.k };
      // Its sheets where they are drawn now (spread, if under the pointer): the next stills come out of them.
      const card = document.querySelector<HTMLElement>(`.frame[data-key="${CSS.escape(placed.key)}"]`);
      const surface = card?.closest<HTMLElement>('.surface')?.getBoundingClientRect();
      const sheets = card && surface ? [...card.querySelectorAll<HTMLElement>('.ov-sheet')].sort((a, b) => Number(a.dataset.n) - Number(b.dataset.n))
        .map((el) => { const r = el.getBoundingClientRect(); return { x: r.left - surface.left, y: r.top - surface.top, width: r.width, height: r.height }; }) : [];
      setMotion((m) => ({ kind: 'open', key: placed.key, rect, sheets, seq: (m?.seq ?? 0) + 1 }));
    }
    backTo.current = false;
    setOpened(id);
    setStackFocus(null);
    setSelection(null);
    storage.setItem('overview-open', id);
  }, [storage]);
  const closeStack = useCallback(() => {
    // The keyboard stays on the stack that was open, so Tab goes on from there.
    setStackFocus(family ? placeKey(family.main) : null);
    if (family) setMotion((m) => ({ kind: 'close', key: placeKey(family.main), seq: (m?.seq ?? 0) + 1 }));
    backTo.current = true;
    setOpened(null);
    setSelection(null);
    storage.setItem('overview-open', '');
  }, [storage, family]);
  const toggleOverview = useCallback(() => {
    const on = !lens;
    if (on && view === 'flows') switchView('grid');
    setOverview(on);
    setAside(false);
    backTo.current = false;
    setOpened(null);
    setStackFocus(null);
    setSelection(null);
    storage.setItem('overview', on ? '1' : '0');
    storage.setItem('overview-open', '');
  }, [lens, view, switchView, storage]);
  /** Back to the overview after a link set it aside. */
  const backToOverview = useCallback(() => {
    setAside(false);
    backTo.current = false;
    setSelection(null);
  }, []);
  /** The keyboard's stack, from stack to stack with the zoom kept: the canvas moves only when it is out of sight. */
  const focusStack = useCallback((key: string) => {
    setStackFocus(key);
    const next = latestLayout.current.frames.find((p) => p.key === key);
    if (!next) return;
    const v = controller.viewport, size = controller.viewSize;
    const left = next.x * v.k + v.x, top = next.y * v.k + v.y, right = left + next.width * v.k, bottom = top + next.height * v.k;
    if (left < insets.left || top < insets.top || right > size.width - insets.right || bottom > size.height - insets.bottom) {
      const cx = (insets.left + size.width - insets.right) / 2, cy = (insets.top + size.height - insets.bottom) / 2;
      controller.animateTo({ k: v.k, x: cx - (next.x + next.width / 2) * v.k, y: cy - (next.y + next.height / 2) * v.k });
    }
  }, [controller, insets]);
  const openStackAt = useCallback((key: string) => {
    const f = familyOf(families, latestLayout.current.frames.find((p) => p.key === key)?.frame.subject.screenId);
    if (f) openStack(f.id, true);
  }, [families, openStack]);
  /** On the collapsed overview a still opens its stack; a note in empty space has no place there. */
  const surfaceSelect = useCallback((next: Selection | null) => {
    if (collapsed && next?.kind === 'frame') {
      const still = layout.frames.find((p) => p.key === next.key)?.frame ?? state.frames[next.frameId];
      const f = familyOf(families, still?.subject.screenId);
      if (f) return openStack(f.id, true);
    }
    // The overview, collapsed or open, has no empty space of its own: notes there go in All screens.
    if (lens && next?.kind === 'place') {
      say('Switch to All screens to leave a note in empty space');
      return;
    }
    setStackFocus(null);
    select(next);
  }, [collapsed, lens, layout, state, families, openStack, say, select]);
  const askTakes = useCallback(async (screenId: string, stateId: string | undefined, prompt: string, count: number): Promise<string | null> => {
    if (!laneId) return 'There is no lane here.';
    const id = newId('it');
    const result = await propose({ type: 'iteration.asked', iteration: { id, laneId, anchor: { screenId, ...(stateId ? { stateId } : {}) }, prompt, count } });
    if (!result.ok) return result.reason;
    setTakesOpen(id);
    return null;
  }, [laneId, propose]);
  useEffect(() => {
    if (!toast) return;
    // Long enough to read: a short note goes quickly, a sentence or two stays.
    const timer = setTimeout(() => setToast(null), toast.tone === 'error' ? 6000 : Math.min(9000, Math.max(2400, toast.text.length * 55)));
    return () => clearTimeout(timer);
  }, [toast]);

  // The pen: every drawing is part of a comment. A finished stroke starts a drawing, or joins the one being
  // made when it is on the same still (or, in empty space, in the same view); the composer opens beside it.
  const onStroke = useCallback((points: InkPoint[]) => {
    if (!laneId || points.length === 0) return;
    const { anchor, points: local } = anchorStroke(points, latestLayout.current.frames, laneId, view);
    if (anchor.place && !emptySpaceHere(latestLayout.current)) {
      say('Draw on a screen, or switch to All screens to draw in empty space');
      return;
    }
    const stroke: Stroke = { id: newId('st'), anchor, points: local, color: ink, width: INK_WIDTH, author: { kind: 'system' }, createdAt: 0 };
    const placedKey = anchor.place ? null : latestLayout.current.frames.find((p) => inkOnFrame(anchor, p.frame) && points.some(([x, y]) => x >= p.x && x <= p.x + p.width && y >= p.y && y <= p.y + pictureBox(p).height))?.key ?? null;
    setDraft((now) => {
      if (!now) return { strokes: [stroke], placedKey };
      if (!sameDrawing(now.strokes[0]!.anchor, anchor)) {
        say('Send or close this drawing first');
        return now;
      }
      return { ...now, strokes: [...now.strokes, stroke] };
    });
    setSelection(null);
  }, [laneId, view, ink, say]);

  const undoId = draft?.strokes.at(-1)?.id;
  const undo = useCallback(() => {
    setDraft((now) => (now && now.strokes.length > 1 ? { ...now, strokes: now.strokes.slice(0, -1) } : null));
  }, []);

  /** The thread and comment ids of a drawing being sent, kept for a retry. */
  const drawingThread = useRef<Pending | null>(null);
  const drawingComment = useRef<Pending | null>(null);
  /** Sends the drawing: its strokes first, then the thread that names them. */
  const sendDrawing = useCallback(async (text: string): Promise<string | null> => {
    if (!draft || !laneId) return 'There is no drawing.';
    // A retry after a failure sends only the strokes not on the canvas yet, and the thread under the id it had.
    const ids: Id[] = draft.strokes.map((s) => s.id);
    for (const stroke of strokesLeft(store.getSnapshot().state, draft.strokes)) {
      const result = await propose({ type: 'stroke.added', stroke });
      if (!result.ok && !/reused id/i.test(result.reason)) return result.reason;
    }
    const first = draft.strokes[0]!.anchor;
    if (first.place && !emptySpaceHere(latestLayout.current)) return 'Switch to All screens to leave a note in empty space.';
    let anchor: Anchor;
    if (first.place) {
      // In empty space: the note sits at the drawing's top right, in this view.
      const box = strokeBox(draft.strokes)!;
      anchor = { laneId, place: { view, x: Math.round(box.x + box.width), y: Math.round(box.y) } };
    } else anchor = drawingAnchor(first);
    const threadId = (drawingThread.current = resendId(drawingThread.current, ids.join(' '), () => newId('th'))).id;
    const commentId = (drawingComment.current = resendId(drawingComment.current, ids.join(' '), () => newId('cm'))).id;
    const thread = { id: threadId, anchor, status: 'open' as const, strokes: ids, createdAt: 0 };
    const comment = { id: commentId, threadId, author: { kind: 'system' as const }, text, mentions: [], createdAt: 0 };
    const result = await propose({ type: 'thread.opened', thread, comment });
    if (!result.ok && !/reused id/i.test(result.reason)) return result.reason;
    drawingThread.current = null;
    drawingComment.current = null;
    const placedKey = draft.placedKey;
    setDraft(null);
    setSelection({ kind: 'thread', threadId: thread.id, ...(placedKey ? { key: `${thread.id}@${placedKey}` } : {}) });
    return null;
  }, [draft, laneId, view, propose]);

  /** A stored picture on the canvas, centred on a point, then selected. */
  const placeStored = useCallback(async (stored: { hash: string; width: number; height: number }, at: Point) => {
    if (!laneId) return;
    const { place: where, image } = placePicture(at, stored);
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
  }, [laneId, view, propose, say, select]);

  // Pictures: pasted at the middle of the view, dropped where they land.
  const addPictures = useCallback(async (files: File[], at: Point) => {
    if (!laneId) return;
    if (!emptySpaceHere(latestLayout.current)) {
      say('Switch to All screens to place a picture');
      return;
    }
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
      await placeStored(uploaded, { x: at.x + i * 32, y: at.y + i * 32 });
    }
  }, [laneId, store, say, placeStored]);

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
  // Arriving at a still: compare on, the canvas moved to it, and an open thread's panel beside it.
  const arrive = useCallback((placed: (typeof layout.frames)[number]) => {
    comparedByThread.current.add(placed.frame.id);
    toggleCompare(placed.frame.id, true);
    controller.animateTo(fitRect(placed, controller.viewSize, insets));
    setSelection((s) => (s?.kind === 'thread' ? { ...s, beside: placed.key } : s));
  }, [controller, insets, toggleCompare]);
  // A jump that needs another version first: done once that version is laid out.
  const going = useRef<Id | null>(null);
  const [goSeq, setGoSeq] = useState(0);
  const showCompare = useCallback((frame: Frame) => {
    if (frame.source === 'web') setWebSnapshots(true);
    const placed = layout.frames.find((p) => p.frame.id === frame.id);
    if (placed) return arrive(placed);
    // In a stack that is not open: open it, then arrive once it is laid out.
    const inStack = lens ? familyOf(families, frame.subject.screenId) : undefined;
    if (inStack && inStack.id !== family?.id && inStack.frames.some((f) => f.id === frame.id)) {
      going.current = frame.id;
      openStack(inStack.id);
      setGoSeq((n) => n + 1);
      return;
    }
    // Not on the canvas as it is: show the version the still belongs to (older or newer), with every still.
    const want = versionToShow(state, frame);
    if (want === undefined) {
      say('That screen is not on the canvas any more.');
      return;
    }
    going.current = frame.id;
    setAsOf(want);
    setFilter('all');
    setGoSeq((n) => n + 1);
  }, [layout, state, arrive, say]);
  useEffect(() => {
    const id = going.current;
    if (!id) return;
    going.current = null;
    const placed = layout.frames.find((p) => p.frame.id === id);
    if (placed) arrive(placed);
    else say('That screen is not on the canvas any more.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, goSeq]);
  // Links. The address bar follows what is selected (replacing the address, so clicks add no history), and a
  // link opened on a cold load or pasted into an open page goes to its screen or thread.
  const currentLink = useMemo<CanvasLink | null>(() => {
    const extra = { ...(laneId ? { laneId } : {}), ...(picked !== null ? { version: picked } : {}) };
    if (selection?.kind === 'thread') return { kind: 'thread', threadId: selection.threadId, ...extra };
    if (selection?.kind === 'frame' && selectedFrame) return { kind: 'screen', subject: selectedFrame.frame.subject, ...extra };
    return null;
  }, [selection, selectedFrame, laneId, picked]);
  const incoming = useRef<CanvasLink | null>(parseLink(location.hash));
  // From an approval email: open the agent's conversation, where its owner answers, signed in here.
  const approvalLink = useRef(/^#approval=/.test(location.hash));
  const [linkSeq, setLinkSeq] = useState(0);
  useEffect(() => {
    if (!approvalLink.current || !lane || status !== 'ready') return;
    approvalLink.current = false;
    setChatAgent('claude');
    setSide('chat');
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  }, [lane, status]);
  useEffect(() => {
    const onHash = () => {
      const link = parseLink(location.hash);
      if (!link) return;
      incoming.current = link;
      setLinkSeq((n) => n + 1);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  // The chat asked to show something here ("show me checkout"): followed like a link, on the lane this page shows.
  useEffect(() => {
    if (!shown || shown.laneId !== laneId) return;
    incoming.current = shown.threadId ? { kind: 'thread', laneId: shown.laneId, threadId: shown.threadId } : { kind: 'screen', laneId: shown.laneId, subject: { screenId: shown.screenId!, ...(shown.stateId ? { stateId: shown.stateId } : {}) } };
    setLinkSeq((n) => n + 1);
  }, [shown?.n]);
  useEffect(() => {
    if (incoming.current) return; // Not before an incoming link has been followed.
    const hash = currentLink ? linkHash(currentLink) : '';
    if (location.hash === hash || (!hash && !location.hash)) return;
    history.replaceState(history.state, '', `${location.pathname}${location.search}${hash}`);
  }, [currentLink]);
  useEffect(() => {
    const link = incoming.current;
    if (!link || !lane || status === 'connecting') return;
    if (frames.length === 0 && status !== 'failed') return;
    const done = (problem?: string) => {
      incoming.current = null;
      if (problem) say(problem);
    };
    if (link.laneId && link.laneId !== lane.id) return done('That link is for another lane.');
    // Its version first (an older one only), with every still showing.
    const want = link.version !== undefined && newest !== undefined && link.version < newest ? link.version : null;
    if (picked !== want || filter !== 'all') {
      setAsOf(want);
      setFilter('all');
      return;
    }
    const linkedAppearance = link.kind === 'screen' ? link.subject.appearance ?? 'light' : state.threads[link.threadId]?.anchor.appearance ?? 'light';
    if (appearance !== 'both' && appearance !== linkedAppearance) { setAppearance(linkedAppearance); storage.setItem('appearance', linkedAppearance); return; }
    // Room for the panel that will open beside the still.
    // (The insets count it already when a panel is open.)
    const room = { ...insets, right: insets.right + (narrow || panelOpen ? 0 : 360) };
    const linkedScreen = link.kind === 'screen' ? link.subject.screenId : state.threads[link.threadId]?.anchor.screenId;
    const hiddenExample = map?.screens.find(s=>s.id===linkedScreen && s.webTemplate && !shownScreens.has(s.id));
    if (hiddenExample?.webTemplate) { chooseExample(hiddenExample.webTemplate,hiddenExample.id); return; }
    // On the overview, the stack the link is about opens first; the link is followed once it is laid out.
    if (lens) {
      // A note in empty space has no place on the overview: it is set aside, and the link is followed without it.
      if (link.kind === 'thread' && state.threads[link.threadId]?.anchor.place) { setAside(true); return; }
      const target = familyOf(families, linkedScreen);
      if (target && target.id !== family?.id) { openStack(target.id); return; }
    }
    if (link.kind === 'screen') {
      const placed = layout.frames.find((p) => frameMatches(link.subject, p.frame));
      if (!placed) return done('That screen is not on the canvas any more.');
      setSelection({ kind: 'frame', frameId: placed.frame.id, key: placed.key, region: null });
      controller.animateTo(fitRect(placed, controller.viewSize, room));
      return done();
    }
    const thread = state.threads[link.threadId];
    if (!thread || thread.anchor.laneId !== lane.id) return done('That comment is not on this canvas.');
    const pin = basePins.find((p) => p.threadId === thread.id);
    setSelection({ kind: 'thread', threadId: thread.id, ...(pin ? { key: pin.key } : {}) });
    const at = pin ? pin.key.indexOf('@') : -1;
    const placed = pin && at >= 0 ? layout.frames.find((p) => p.key === pin.key.slice(at + 1)) : undefined;
    if (placed) controller.animateTo(fitRect(placed, controller.viewSize, room));
    else if (pin) controller.animateTo(fitRect({ x: pin.x - 200, y: pin.y - 200, width: 400, height: 400 }, controller.viewSize, room));
    return done();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkSeq, layout, lane, status, frames.length, picked, filter, newest, basePins, appearance]);

  /** Puts the link to what is selected on the clipboard. */
  const copyLink = useCallback(async () => {
    if (!currentLink) return;
    const url = `${location.origin}${location.pathname}${location.search}${linkHash(currentLink)}`;
    try {
      await navigator.clipboard.writeText(url);
      say('Link copied');
    } catch {
      // Without clipboard access (an older browser, a page not focused), the plain way.
      const field = document.createElement('textarea');
      field.value = url;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.append(field);
      field.select();
      const ok = document.execCommand('copy');
      field.remove();
      say(ok ? 'Link copied' : 'Could not copy the link', ok ? undefined : 'error');
    }
  }, [currentLink, say]);

  // The simulator panel: floats over everything, where this viewer left it. Only when talking to a daemon.
  // The simulator lives with the daemon on this Mac; a shared canvas (the room) has none yet.
  const simBase = source === 'daemon' && laneId && (lane?.platforms ?? [lane?.platform]).includes('ios') ? `${imageBase}/projects/${encodeURIComponent(laneId)}` : null;
  // On a shared canvas: the simulator of the lane's Mac, watched through the room, while that Mac is online.
  const sharedHost = source === 'room' && lane?.host && online?.includes(lane.host) ? lane.host : null;
  const canSim = (lane?.platforms ?? [lane?.platform]).includes('ios') && (simBase !== null || sharedHost !== null);
  const [opening, setOpening] = useState<string | null>(null);
  const [simPoke, setSimPoke] = useState(0);
  const showSim = useCallback((open: boolean) => {
    setSim((now) => {
      const next = now ? { ...now, open } : { ...firstSimPlace({ width: 402, height: 874 }, roomNow()), open };
      remember({ sim: next });
      return next;
    });
    // One tab at a time on the right.
    if (open) {
      setSide(null);
      setPanels((p) => {
        if (!p.comments && !(narrow && p.navigator)) return p;
        const next = { ...p, comments: false, versions: narrow ? false : p.versions, navigator: narrow ? false : p.navigator };
        remember({ panels: next });
        return next;
      });
    }
  }, [remember, narrow]);
  /** Opens a state's preview (or the app) live in the simulator and brings the panel forward. */
  const openLive = useCallback(async (what: { screenId: string; stateId?: string | undefined; appearance?: 'light' | 'dark' } | { app: true }, label: string) => {
    if (simBase === null) return;
    showSim(true);
    setOpening(`Opening ${label}`);
    const result = await openInSim(simBase, what);
    setOpening(null);
    setSimPoke((n) => n + 1);
    if (!result.ok) say(result.reason, 'error');
  }, [simBase, showSim, say]);
  /** What is on the simulator's screen now, kept as a picture in the middle of the view, selected. */
  const keepFromSim = useCallback(async () => {
    if (simBase === null) return;
    setOpening('Keeping what is on screen');
    const kept = await keepStill(simBase);
    setOpening(null);
    if (!kept.ok) {
      say(kept.reason, 'error');
      return;
    }
    const size = controller.viewSize;
    await placeStored(kept, toWorld(controller.viewport, { x: (size.width + insets.left - insets.right) / 2, y: (size.height + insets.top - insets.bottom) / 2 }));
  }, [simBase, say, controller, insets, placeStored]);
  const liveFor = useCallback((row: OutlineRow) => {
    const s = row.state;
    if (simBase === null || !s || !canOpenLive(map, s.screenId, s.stateId)) return null;
    const title = map?.screens.find((x) => x.id === s.screenId)?.title ?? s.screenId;
    return () => void openLive({ ...s, appearance: frames.find(f => f.id === row.frameId)?.subject.appearance }, `${title} · ${row.title}`);
  }, [simBase, map, openLive, frames]);

  // Panels. On a phone they are full-height sheets, one at a time, in place of whatever was selected.
  const togglePanel = useCallback((name: keyof Panels) => {
    setPanels((now) => {
      // The versions are a view of the left panel: asking for them opens it, and asking again goes back to the screens.
      const on = name === 'versions' ? !(now.navigator && now.versions) : !now[name];
      const next: Panels = narrow && on
        ? { navigator: name === 'navigator' || name === 'versions', comments: name === 'comments', versions: name === 'versions' }
        : name === 'versions'
          ? { ...now, navigator: on ? true : now.navigator, versions: on }
          : { ...now, [name]: on, ...(name === 'navigator' && !on ? { versions: false } : {}) };
      remember({ panels: next });
      if (on && (name === 'comments' || narrow)) setSide(null);
      if (on && ((name !== 'navigator' && name !== 'versions') || narrow)) showSim(false);
      return next;
    });
    if (narrow) setSelection(null);
  }, [narrow, remember, showSim]);
  const toggleSide = useCallback((which: 'people' | 'share' | 'chat') => {
    showSim(false);
    setSide((now) => {
      if (now !== which) setPanels((p) => (narrow ? { navigator: false, comments: false, versions: false } : { ...p, comments: false }));
      return now === which ? null : which;
    });
    if (narrow) setSelection(null);
  }, [narrow, showSim]);
  const togglePeople = useCallback(() => toggleSide('people'), [toggleSide]);
  /* eslint-disable react-hooks/exhaustive-deps */
  const outline = useMemo(() => outlineOf(state, outlineMap, frames, threads), [state, rev, outlineMap, frames, threads]);
  // Whether an agent picks up a comment in a lane now. The state is changed in place: `rev` says when.
  const viewer = useMemo<Viewer>(() => {
    const names = new Map<string, string>([...directory].map(([id, d]) => [id, d.name]));
    if (roomMe) names.set(roomMe.person.id, roomMe.profile?.name ?? roomMe.person.name);
    if (you) {
      names.set(you.owner.id, you.owner.name);
      names.set(LOCAL_ME, you.owner.name);
    }
    return {
      me: room ? (roomMe?.person.id ?? null) : source === 'daemon' ? LOCAL_ME : null,
      here: you ? { host: you.host, owners: new Set([LOCAL_ME, you.owner.id]) } : {},
      online: room ? online : null,
      names,
    };
  }, [room, roomMe, directory, you, online, source]);
  // Ask mine instead: on someone else's checkout, the viewer's own of the same project, the opened one first.
  const me = viewer.me;
  const askMine = selectedThread && me !== null ? askMineLane(state, selectedThread, (l) => ownsLane(l, me, viewer.here), lane?.id) : null;
  // Whose words those are: if they may not start processes on that checkout, asking guards it, as their comment would.
  // Every author back along the chain counts: the one with least say there is named.
  // As the Mac judges it (`wordsOf`): a comment written in Claude's pane is the pane's, not its person's.
  const askMineFirst = askMine && selectedThread ? commentsOf(state, selectedThread.id)[0] : undefined;
  const askMineLeast = askMine && selectedThread ? leastTrusted(state, askMine, askMineFirst?.author.kind === 'person' ? wordsOf(state, askMineFirst) : [SOMEONE, ...askedAuthors(state, selectedThread.id)], viewer.here) : undefined;
  const askMineGuardedBy = askMineLeast && askMineLeast.level < 3 ? (askMineLeast.id === SOMEONE.id ? 'Someone' : personName(state, askMineLeast.id, viewer.names)) : undefined;
  // A shared canvas's projects, every Mac's, named apart where two have the same title; and opening another.
  // The demo (the fixture) lists its branches the same way, so each of them can be opened there too.
  const switching = room || source === 'fixture';
  const projects = useMemo(() => switching ? switcherProjects(state.lanes, (id) => personName(state, id, viewer.names)) : [], [switching, state, rev, viewer]);
  const title = lane ? (switching ? barTitle(lane, state.lanes, (id) => personName(state, id, viewer.names)) : lane.title) : undefined;
  const openProject = useCallback((id: string) => {
    const url = new URL(location.href);
    url.searchParams.set('project', id);
    url.hash = '';
    history.pushState(history.state, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, []);
  // Whether the one looking owns the canvas: they may tidy anyone's threads and pictures.
  const canvasOwner = room ? roomMe?.canvases.some((c) => c.id === canvasId && c.role === 'owner') === true : !!you?.canvasOwner && viewer.here.owners?.has(you.canvasOwner) === true;
  const mayChange = useCallback((threadId: Id) => source === 'fixture' || (!!viewer.me && mayChangeThread(state, threadId, viewer.me, viewer.here, canvasOwner)), [source, viewer, state, canvasOwner]);
  const mayRemove = useCallback((author: Stroke['author'] | undefined) => source === 'fixture' || (!!viewer.me && mayRemoveMark(author, viewer.me, viewer.here, canvasOwner)), [source, viewer, canvasOwner]);
  // On the shared canvas, this browser's key: offered once, so its person can trust it on their Mac and sign answers.
  const [deviceId, setDeviceId] = useState<string | null>(null);
  useEffect(() => {
    if (!room || !ready || !roomMe) return;
    let gone = false;
    void browserDevice(roomMe.person.id).then((d) => {
      if (gone || !d) return;
      setDeviceId(d.id);
      if (!state.devices?.[d.id]) void store.propose({ type: 'device.offered', personId: roomMe.person.id, deviceId: d.id, publicKey: d.publicKey, name: d.name });
    });
    return () => void (gone = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, ready, roomMe, store]);
  const listeningNow = useMemo<Listening>(() => ({
    // A lane whose Mac is offline says that instead: it takes precedence over "nobody is listening".
    absent: (id) => !laneOffline(state.lanes[id], viewer) && nobodyListening(state, id, listening),
    folder: (id) => laneFolder(state.lanes[id]),
    desktop: (id) => { const status = conversationViews.get(`${id}:codex`)?.status; return status?.mode === 'attached' ? status : undefined; },
    request: (threadId) => requestState(state, threadId, viewer),
    askedFirst: (id) => (mayPrompt(state, state.lanes[id], viewer) ? null : ownerName(state, state.lanes[id], viewer)),
    macOffline: (id) => (laneOffline(state.lanes[id], viewer) ? ownerName(state, state.lanes[id], viewer) : null),
    viewer,
    // On a shared canvas, its members; on a Mac's own page, everyone it knows of: names it was told, and who wrote.
    people: members.length ? members : peopleInLog(state, viewer.names),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [state, rev, listening, viewer, members, conversationViews]);
  // On this Mac's own page: someone raised to prompt its agents (with Undo), and whose request is running here.
  const [raised, setRaised] = useState<{ person: string; name: string } | null>(null);
  const grantsBefore = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    if (source !== 'daemon' || !you || !ready) return;
    if (grantsBefore.current === null) {
      // What was already so when the page opened is not news.
      grantsBefore.current = grantsOn(state, you.host);
      return;
    }
    const fresh = newlyRaised(state, you.host, grantsBefore.current);
    grantsBefore.current = grantsOn(state, you.host);
    const person = fresh.at(-1);
    if (person) setRaised({ person, name: personName(state, person, viewer.names) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, ready, you, source]);
  // A friend on a shared canvas: on their first look (once per browser, once there is something to comment on), how to
  // start and what they can do at their level; later, only when the owner changes that level.
  // Per project: moving to another project with another level is not news.
  const friendLevel = useRef(new Map<string, number>());
  useEffect(() => {
    if (source !== 'room' || status !== 'ready' || !lane || viewer.me === null || ownsLane(lane, viewer.me, viewer.here)) return;
    const words = { owner: personName(state, lane.owner, viewer.names, 'The owner'), project: lane.title, ...(lane.agent ? { agent: lane.agent } : {}), level: levelOn(state, lane, viewer.me, viewer.here), coarse: matchMedia('(pointer: coarse)').matches };
    const before = friendLevel.current.get(lane.id);
    friendLevel.current.set(lane.id, words.level);
    if (before === undefined) {
      if (storage.getItem('hint:comment') === '1') return; // Told before: from here on, only changes are news.
      if (layout.frames.length === 0) return void friendLevel.current.delete(lane.id); // Nothing to comment on yet.
      storage.setItem('hint:comment', '1');
      return say(friendFirstLook(words));
    }
    const news = friendLevelChanged(words, before);
    if (news) say(news);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, status, lane, viewer, rev, layout.frames.length, say]);
  useEffect(() => {
    if (!raised) return;
    const t = setTimeout(() => setRaised(null), 15_000);
    return () => clearTimeout(t);
  }, [raised]);
  const undoRaise = useCallback(async () => {
    if (!raised || !you) return;
    setRaised(null);
    const result = await propose({ type: 'grant.changed', host: you.host, person: raised.person, level: 1 });
    if (!result.ok) say(result.reason, 'error');
  }, [raised, you, propose, say]);
  // The lane's last pick, with Undo while taking it back writes over nothing: the owner's own page only, and the Mac
  // checks it again on the yes, through the same restore as `avec picks restore`.
  const lastPick = source === 'daemon' && laneId && store.ownerPage() ? lastPicked(state, laneId) : undefined;
  const [undoable, setUndoable] = useState<string | null>(null);
  useEffect(() => {
    setUndoable(null);
    if (!lastPick || !laneId) return;
    let live = true;
    const look = () => void fetch(`${imageBase}/projects/${laneId}/picks/undo`).then((r) => (r.ok ? r.json() : {})).then((b: { pick?: { iterationId?: string } }) => { if (live) setUndoable(b.pick?.iterationId ?? null); }, () => {});
    look();
    const timer = setInterval(look, 5000);
    return () => { live = false; clearInterval(timer); };
  }, [lastPick?.id, laneId, imageBase]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownPick = lastPick && undoable === lastPick.id ? lastPick : undefined;
  const undoPick = useCallback(async () => {
    if (!shownPick || !laneId) return;
    const r = await fetch(`${imageBase}/projects/${laneId}/picks/undo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ iterationId: shownPick.id }) }).catch(() => undefined);
    const body = (await r?.json().catch(() => ({}))) as { error?: string } | undefined;
    if (!r?.ok) { say(body?.error ?? 'Avec did not answer. Nothing was changed.', 'error'); return; }
    setUndoable(null);
    say('The files that pick changed are back as they were.');
  }, [shownPick, laneId, imageBase, say]);
  const running = useMemo(() => (source === 'daemon' ? othersRunning(state, viewer) : []), [state, rev, source, viewer]);
  // Someone else's Mac holds this lane's change, with my request in it, for its owner's yes: the status, never the card.
  const heldNow = source === 'fixture' ? null : heldChangeForMe(state, lane, viewer);
  // A Claude chat at work in this project that never reports to Avec: its plugin is missing or broken. This Mac says
  // so to its owner's own pages only; Fix installs or updates the plugin, and the chat is then restarted to load it.
  const notReporting = source === 'daemon' && laneId ? reporting?.[laneId] : undefined;
  const [fixingClaude, setFixingClaude] = useState(false);
  // A hot reload stopped this project's preview host and its simulator will not start it again until it restarts:
  // the owner restarts it from here (Avec never restarts a project's own simulator by itself). Builds go on meanwhile.
  const simStopped = source === 'daemon' && !!laneId && !!stoppedSims?.[laneId];
  const [restartingSim, setRestartingSim] = useState(false);
  const restartSim = useCallback(async () => {
    if (!laneId) return;
    setRestartingSim(true);
    try {
      const r = await fetch(`${imageBase}/simulators/restart`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ laneId }) }).catch(() => undefined);
      const body = (await r?.json().catch(() => ({}))) as { error?: string } | undefined;
      if (!r?.ok) say(body?.error ?? 'Avec did not answer. The simulator was not restarted.', 'error');
    } finally {
      setRestartingSim(false);
    }
  }, [laneId, imageBase, say]);
  const fixClaude = useCallback(async () => {
    if (!laneId) return;
    setFixingClaude(true);
    try {
      const r = await fetch(`${imageBase}/claude/fix`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ laneId }) }).catch(() => undefined);
      const body = (await r?.json().catch(() => ({}))) as { error?: string } | undefined;
      if (!r?.ok) say(body?.error ?? 'The Avec plugin did not install. Run avec setup claude in a terminal to see why.', 'error');
    } finally {
      setFixingClaude(false);
    }
  }, [laneId, imageBase, say]);
  // Changes made for someone below level 3 on a Mac, waiting for the yes of that Mac's owner, who alone answers.
  // The cards this page said yes to, while it is open: only for those can it tell that a Mac never took the answer.
  const answered = useRef(new Set<string>());
  const runAsks = useMemo(() => cardsToShow(state, viewer, now, answered.current).map(({ run, lane }) => ({ run, lane, mine: true })), [state, rev, viewer, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const allowRun = useCallback(async (run: RunWait) => {
    const result = await propose({ type: 'run.allowed', laneId: run.laneId, versionId: run.versionId, card: run.at, ...(run.declinedAt !== undefined ? { after: run.declinedAt } : {}) });
    if (!result.ok) say(result.reason, 'error');
    else answered.current.add(cardKey(run));
  }, [propose, say]);
  // The worktree's first build alone, asked on the same card as someone's change: the change's own question stays.
  const allowFirstBuild = useCallback(async (run: RunWait) => {
    const result = await propose({ type: 'run.allowed', laneId: run.laneId, versionId: run.versionId, firstBuild: true, card: run.at, ...(run.declinedAt !== undefined ? { after: run.declinedAt } : {}) });
    if (!result.ok) say(result.reason, 'error');
  }, [propose, say]);
  // After a no, Back to normal: the owner fixed or reverted it by hand, and what is there now is theirs.
  const backToNormal = useCallback(async (run: RunWait) => {
    const result = await propose({ type: 'run.allowed', laneId: run.laneId, versionId: run.versionId, back: true, card: run.at, ...(run.declinedAt !== undefined ? { after: run.declinedAt } : {}) });
    if (!result.ok) say(result.reason, 'error');
    else answered.current.add(cardKey(run));
  }, [propose, say]);
  // Try again on a card Avec could not read: its Mac reads the change again. Never a yes.
  const recheckRun = useCallback(async (run: RunWait) => {
    const r = await fetch(`${imageBase}/runs/recheck`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ laneId: run.laneId }) }).catch(() => undefined);
    const body = (await r?.json().catch(() => ({}))) as { unread?: string | null; error?: string } | undefined;
    if (!r?.ok) say(body?.error ?? 'Avec did not answer. Try again in a moment.', 'error');
    else if (body?.unread) say('Avec still can’t read the change.');
  }, [imageBase, say]);
  // No: the change stays unbuilt, and whoever asked is told in their thread.
  const declineRun = useCallback(async (run: RunWait) => {
    const result = await propose({ type: 'run.declined', laneId: run.laneId, versionId: run.versionId, card: run.at });
    if (!result.ok) say(result.reason, 'error');
  }, [propose, say]);
  // On this Mac's own page: browsers offered on the shared canvas that this Mac does not trust yet.
  const [offers, setOffers] = useState<{ id: string; personId: string; name: string; code: string; owner: boolean }[]>([]);
  const [notNow, setNotNow] = useState<ReadonlySet<string>>(new Set());
  const offeredCount = Object.keys(state.devices ?? {}).length;
  useEffect(() => {
    if (source !== 'daemon' || !ready || !you) return;
    void fetch(`${imageBase}/devices`).then((r) => (r.ok ? r.json() : { devices: [] })).then((b: { devices?: { id: string; personId: string; name: string; code: string; owner: boolean; trusted: boolean }[] }) => {
      setOffers((b.devices ?? []).filter((d) => !d.trusted));
    }, () => undefined);
  }, [source, ready, you, imageBase, offeredCount]);
  // Trusting takes two clicks on this page: the first asks this Mac for a one-time token and shows the browser's
  // code, the second (the confirmation) sends the token back. The owner key alone cannot trust a browser.
  const [confirming, setConfirming] = useState<{ id: string; token: string; code: string } | null>(null);
  const askTrust = useCallback(async (id: string) => {
    const r = await fetch(`${imageBase}/devices/${id}/trust/ask`, { method: 'POST' }).catch(() => undefined);
    const b = r?.ok ? ((await r.json()) as { token?: string; device?: { code?: string } }) : undefined;
    if (!b?.token || !b.device?.code) return say('This browser could not be trusted from here. Open the canvas with `avec open`.', 'error');
    setConfirming({ id, token: b.token, code: b.device.code });
  }, [imageBase, say]);
  const trustDevice = useCallback(async (id: string, token: string) => {
    setConfirming(null);
    const r = await fetch(`${imageBase}/devices/${id}/trust`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) }).catch(() => undefined);
    if (!r?.ok) return say('This browser was not trusted. The confirmation is good for a minute; try again.', 'error');
    setOffers((list) => list.filter((d) => d.id !== id));
    say('Trusted. Answers from that browser now count on this Mac.');
  }, [imageBase, say]);
  const shownOffers = offers.filter((d) => !notNow.has(d.id));
  // On this Mac's own page: a newer Avec, until its owner dismisses that version.
  const [newerAvec, setNewerAvec] = useState<{ latest: string; notes?: string; notHere?: string } | null>(null);
  useEffect(() => {
    if (source !== 'daemon' || !ready) return;
    const look = () => void fetch(`${imageBase}/update`).then((r) => (r.ok ? r.json() : undefined)).then((u?: { available?: boolean; latest?: string; notes?: string; notHere?: boolean; arch?: string }) => {
      // Out, but not yet for this kind of Mac: said plainly, with nothing to run.
      if (!u?.latest || !(u.available || u.notHere)) return setNewerAvec(null);
      let dismissed: string | null = null;
      try { dismissed = localStorage.getItem(UPDATE_DISMISSED); } catch { /* Shown again next time. */ }
      setNewerAvec(dismissed === u.latest ? null : { latest: u.latest, ...(u.notes ? { notes: u.notes } : {}), ...(!u.available && u.notHere ? { notHere: u.arch === 'x64' ? 'Intel Macs' : 'this Mac' } : {}) });
    }, () => undefined);
    look();
    const hourly = setInterval(look, 3_600_000);
    return () => clearInterval(hourly);
  }, [source, ready, imageBase]);
  const dismissUpdate = useCallback(() => {
    if (newerAvec) try { localStorage.setItem(UPDATE_DISMISSED, newerAvec.latest); } catch { /* Only for this page. */ }
    setNewerAvec(null);
  }, [newerAvec]);

  // Other people on a shared canvas: what we send of ourselves, who is here, what they selected, following one.
  const hub = store.presence;
  const mySelected = useMemo<Selected | null>(() => {
    if (selection?.kind === 'frame') return { kind: 'frame', id: selection.frameId };
    if (selection?.kind === 'thread') return { kind: 'thread', id: selection.threadId };
    if (selection?.kind === 'media') return { kind: 'media', id: selection.mediaId };
    return null;
  }, [selection]);
  // The huddle (voice, faces, a shared screen). Off until Join. Whether I am in it goes out with my presence.
  const huddle = useMemo(() => new Huddle(), []);
  // Only the huddle's parts this page acts on: who is speaking changes many times a second and is drawn by the faces
  // and the controls themselves (LiveHuddle), never by a redraw of the whole canvas.
  const hs = useSelected(huddle.subscribe, huddle.getSnapshot, huddleView, sameHuddleView);
  const speakingSource = useMemo(() => ({ subscribe: huddle.subscribe, get: () => huddle.getSnapshot().speaking }), [huddle]);
  const { onCursor, setChat, cursorPage } = usePresenceSend({ store, controller, on: room && ready, view: sentView, selection: mySelected, inHuddle: hs.status === 'joined' });
  const huddlePeople = useHuddlePeople(hub);
  const inHuddleIds = useMemo(() => new Set(huddlePeople.map((p) => p.id)), [huddlePeople]);
  // Someone started a huddle while I am not in it: say so once, quietly, with a way in. No sound, no modal.
  const [huddleNotice, setHuddleNotice] = useState<string | null>(null);
  const wasHuddle = useRef(0);
  useEffect(() => {
    const before = wasHuddle.current;
    wasHuddle.current = huddlePeople.length;
    if (hs.status !== 'idle') return setHuddleNotice(null);
    if (huddlePeople.length === 0) return setHuddleNotice(null);
    if (before === 0) setHuddleNotice(huddlePeople[0]!.name);
  }, [huddlePeople, hs.status]);
  useEffect(() => {
    if (!huddleNotice) return;
    const t = setTimeout(() => setHuddleNotice(null), 20_000);
    return () => clearTimeout(t);
  }, [huddleNotice]);
  const people = usePeople(hub);
  // Everyone else on this canvas now. With nobody else here there is no one to huddle with, so no Huddle button.
  const others = useMemo(() => people.filter((p) => p.person.id !== viewer.me), [people, viewer.me]);
  const peerMarks = usePeerMarks(hub);
  // Into the space they are in: the stacks, or a built view (out of the overview). Someone inside an open stack says
  // no place, so there is nothing to follow until they come out.
  const onFollowView = useCallback((v: ViewMode) => {
    const into = followInto(v);
    if (into.overview) {
      if (!overview) toggleOverview();
      setOpened(null);
      setAside(false);
      return;
    }
    if (overview) toggleOverview();
    if ((VIEW_IDS as readonly string[]).includes(into.view)) switchView(into.view as BuiltView);
  }, [overview, toggleOverview, switchView]);
  const { following, follow: followPerson } = useFollow({ hub, controller, view: sentView, onView: onFollowView });
  const hereIds = useMemo(() => new Set(people.map((p) => p.person.id)), [people]);
  // Others change their name or picture too: the members list is asked again when someone arrives or leaves, and
  // when the People panel opens.
  const hereKey = [...hereIds].sort().join(',');
  useEffect(() => {
    if (!room || !ready) return;
    void roomApi.members(canvasId).then((a) => a.ok && setMembers(a.value.members));
  }, [room, ready, roomApi, canvasId, hereKey, peopleOpen]);
  const [chatAt, setChatAt] = useState<{ x: number; y: number } | null>(null);

  // The huddle: voice first, then faces, a shared screen, and a strip of faces outside the tab. Off until Join.
  useEffect(() => {
    // For looking at the huddle without a meeting while developing.
    const dev = (window as unknown as { __avec?: Record<string, unknown> }).__avec;
    if (import.meta.env.DEV && dev) dev.huddle = huddle;
  }, [huddle]);
  const [huddleOptions, setHuddleOptions] = useState<HuddleOptions>(() => {
    try {
      return { facesOnCursors: false, tint: false, ...(JSON.parse(localStorage.getItem('avec.huddle.v1') ?? '{}') as Partial<HuddleOptions>) };
    } catch {
      return { facesOnCursors: false, tint: false };
    }
  });
  useEffect(() => huddle.setFollow(!huddleOptions.keepStill), [huddle, huddleOptions.keepStill]);
  const chooseHuddleOptions = useCallback((o: HuddleOptions) => {
    setHuddleOptions(o);
    try {
      localStorage.setItem('avec.huddle.v1', JSON.stringify(o));
    } catch {
      // Kept for this page only.
    }
  }, []);
  useEffect(() => {
    if (hs.problem) say(hs.problem, 'error');
  }, [hs.problem, say]);
  useEffect(() => {
    if (!hs.notice) return;
    say(hs.notice);
    huddle.clearNotice();
  }, [hs.notice, say, huddle]);
  useEffect(() => {
    const go = () => void huddle.leave();
    window.addEventListener('pagehide', go);
    return () => window.removeEventListener('pagehide', go);
  }, [huddle]);
  const cursorFaces = useMemo(
    () => (hs.status === 'joined' && huddleOptions.facesOnCursors ? new Map(hs.faces) : undefined),
    [hs, huddleOptions.facesOnCursors],
  );
  const [floatAt, setFloatAt] = useState<HTMLElement | null>(null);
  const float = useCallback(async () => {
    const opened = await openFloat();
    if (!opened) return;
    setFloatAt(opened.body);
    opened.window.addEventListener('pagehide', () => setFloatAt(null));
  }, []);

  // What needs my attention: the protocol's pings for me (tagged, an agent replied, someone asks to use my Mac's
  // agent), so the list shows exactly what the room emails about. "Waiting on you" (M3) is folded into it.
  const meWho = useMemo(() => {
    if (!viewer.me) return null;
    // Once someone has a username, @ tags them by it.
    return { id: viewer.me, name: personName(state, viewer.me, viewer.names, you?.owner.name ?? ''), username: directory.get(viewer.me)?.username };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, state, rev, you, directory]);
  const myPings = useMemo(
    () => (meWho ? pingsFor(state, meWho, viewer.here).map((ping) => ({ ping, seen: isSeen(state, meWho.id, ping) })) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, rev, meWho, viewer],
  );
  // What needs me, by thread, shown at the top of Comments. Its count is the Comments tab's badge.
  // Approvals are not threads: they show on Claude's face and in its conversation, not in Comments.
  const needs = useMemo(() => needsYou(myPings.filter((p) => p.ping.kind !== 'approval')), [myPings]);
  const urgent = useMemo(() => [...needs.values()].some((p) => p.kind === 'asked'), [needs]);
  // Blue: something in the thread I have not read, or it needs me. Gray: read, still open.
  const pins = useMemo<PinView[]>(() => {
    const unread = (id: Id) => needs.has(id) || (state.threadComments[id] ?? []).some((c) => !seen.has(c));
    return basePins.map((p) => ({ ...p, look: (p.resolved || !unread(p.threadId) ? 'read' : 'unread') as PinLook }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basePins, needs, state, rev, seen, seenRev]);

  // Seen: a thread open in front of me, in a tab I can see, with something newer than my last look. Once per change.
  const seenSent = useRef(new Map<string, number>());
  const openThreadId = selection?.kind === 'thread' ? selection.threadId : null;
  useEffect(() => {
    if (!meWho || !openThreadId || !ready) return;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      const newest = needsSeen(state, meWho.id, openThreadId);
      if (newest === null || (seenSent.current.get(openThreadId) ?? 0) >= newest) return;
      seenSent.current.set(openThreadId, newest);
      void propose({ type: 'thread.seen', threadId: openThreadId });
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openThreadId, rev, meWho, ready, propose]);

  // The browser's own notifications: only for "asked" and "answered", only while the tab is hidden, one per ping.
  // Permission is asked the first time one would be shown, not on load. What was there when the page opened is not news.
  const met = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!meWho || !ready) return;
    const wanted = myPings.filter((p) => !p.seen && (p.ping.kind === 'asked' || p.ping.kind === 'answered' || p.ping.kind === 'approval')).map((p) => p.ping);
    if (met.current === null) {
      met.current = new Set();
      freshPings(wanted, met.current);
      return;
    }
    const fresh = freshPings(wanted, met.current);
    if (fresh.length === 0 || document.visibilityState !== 'hidden' || typeof Notification === 'undefined') return;
    const show = () => {
      for (const p of fresh) {
        const from = p.from.kind === 'person' ? p.from.name : p.from.kind === 'agent' ? agentName(p.from.agent) : 'Avec';
        const n = new Notification(`${from} ${pingWords(p.kind)}`, { body: p.text.split('\n')[0], tag: `avec-${p.commentId}` });
        n.onclick = () => {
          window.focus();
          // An approval is answered in the agent's conversation.
          if (p.kind === 'approval') { setChatAgent('claude'); setSide('chat'); }
          else follow({ kind: 'thread', threadId: p.threadId });
          n.close();
        };
      }
    };
    if (Notification.permission === 'granted') show();
    else if (Notification.permission === 'default') void Notification.requestPermission().then((answer) => answer === 'granted' && show());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myPings, meWho, ready]);
  const rows = useMemo(() => (laneId ? threadRows(state, laneId, seen, listening, viewer) : []), [state, rev, laneId, seenRev, listening, viewer]);
  /* eslint-enable react-hooks/exhaustive-deps */
  /* eslint-disable react-hooks/exhaustive-deps */
  const needed = useMemo(() => {
    const lanes = new Set([...needs.keys()].map((id) => state.threads[id]?.anchor.laneId).filter((l): l is Id => l !== undefined));
    return [...lanes].flatMap((l) => threadRows(state, l, seen, listening, viewer)).filter((r) => needs.has(r.threadId));
  }, [state, rev, needs, seenRev, listening, viewer]);
  /* eslint-enable react-hooks/exhaustive-deps */

  // An open thread is read: its comments, and those that arrive while it is open, are seen.
  useEffect(() => {
    if (selection?.kind !== 'thread') return;
    seen.add(state.threadComments[selection.threadId] ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, rev]);

  // Going somewhere from a panel is following a link: the same path selects, fits and opens beside the still.
  const follow = useCallback((link: CanvasLink) => {
    incoming.current = picked !== null ? { ...link, version: picked } : link;
    setLinkSeq((n) => n + 1);
  }, [picked]);
  const goToRow = useCallback((row: OutlineRow) => {
    const frame = row.frameId ? frames.find(f => f.id === row.frameId) : undefined;
    if (!frame) return;
    follow({ kind: 'screen', subject: frame.subject });
    if (narrow) setPanels((p) => ({ ...p, navigator: false }));
  }, [frames, follow, narrow]);
  const openThreadFromList = useCallback((threadId: Id) => {
    follow({ kind: 'thread', threadId });
    if (narrow) {
      setPanels((p) => ({ ...p, comments: false }));
      setSide(null);
    }
  }, [follow, narrow]);
  // A thread on another checkout (Ask mine instead's links): that checkout opens, at the thread, as from a link to it.
  const openThreadAnywhere = useCallback((threadId: Id, laneId?: Id) => {
    const other = laneId ?? state.threads[threadId]?.anchor.laneId;
    if (!other || other === lane?.id) return openThreadFromList(threadId);
    location.hash = linkHash({ kind: 'thread', laneId: other, threadId });
  }, [state, lane, openThreadFromList]);

  // Back from a jump to the still the thread is about.
  const backToThreadStill = useCallback(() => {
    if (selection?.kind !== 'thread') return;
    const pin = pins.find((p) => p.key === selection.key) ?? pins.find((p) => p.threadId === selection.threadId);
    const at = pin ? pin.key.indexOf('@') : -1;
    const placed = pin && at >= 0 ? layout.frames.find((p) => p.key === pin.key.slice(at + 1)) : undefined;
    setSelection({ kind: 'thread', threadId: selection.threadId, ...(selection.key ? { key: selection.key } : {}) });
    if (placed) controller.animateTo(fitRect(placed, controller.viewSize, insets));
  }, [selection, pins, layout, controller, insets]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      const typing = t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if (typing && e.code !== 'Escape') return;
      // Keys that belong to what has the focus (a button, a link) stay with it.
      // An open stack's name in the breadcrumb holds the focus for the page (it takes it on opening).
      const onPage = !(t instanceof HTMLElement) || t === document.body || !!t.closest('.surface, .ov-crumbs-here');
      // The simulator's screen has the keys while it has focus (it stops them itself; this is the second guard).
      if (t instanceof HTMLElement && t.closest('.sim-screen')) return;
      if (e.altKey) return;
      const command = e.metaKey || e.ctrlKey;
      if (command && e.code === 'KeyZ' && !e.shiftKey) {
        if (!undoId) return;
        undo();
        e.preventDefault();
        return;
      }
      // Share a screen in the huddle (the browser's own save is not wanted here).
      if (command && e.shiftKey && e.code === 'KeyS') {
        if (hs.status !== 'joined') return;
        void huddle.setSharing(!hs.sharing);
        e.preventDefault();
        return;
      }
      // With cmd or ctrl, only take the zoom keys, in place of the browser's own page zoom, and the panel keys.
      if (command && !['Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract', 'Slash', 'Backslash'].includes(e.code)) return;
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
        case 'BracketLeft':
          togglePanel('navigator');
          break;
        case 'BracketRight':
          togglePanel('comments');
          break;
        case 'KeyV':
          togglePanel('versions');
          break;
        case 'KeyG':
          switchView('grid');
          break;
        case 'KeyF':
          switchView('flows');
          break;
        case 'KeyO':
          toggleOverview();
          break;
        case 'KeyC': {
          // Before and after on the selected still; a variant in a repository's rows against its base. With Shift,
          // a variant beside its base.
          const variant = selectedFrame ? againstBase?.(selectedFrame.frame) : null;
          if (e.shiftKey) {
            if (!variant || !selectedFrame) return;
            setSideBySide({ frameId: selectedFrame.frame.id, mode: 'side' });
            break;
          }
          if (!selectedFrame || !(selectedFrame.frame.change || variant)) return;
          toggleCompare(selectedFrame.frame.id);
          break;
        }
        case 'KeyD':
          setTool('diff');
          break;
        case 'KeyN':
          setTool('note');
          break;
        case 'KeyP':
          setTool('pen');
          break;
        case 'Slash':
          // The list of shortcuts (cmd and /, or ?).
          if (command || e.shiftKey) {
            setHelpOpen((o) => !o);
            break;
          }
          // Cursor chat: a short line beside our cursor for the others on this canvas.
          if (!room || !cursorPage.current) return;
          setChatAt({ ...cursorPage.current });
          break;
        case 'KeyS':
          if (!canSim) return;
          showSim(!sim?.open);
          break;
        case 'Backslash': {
          // Every panel away, and back: the canvas alone.
          if (!command) return;
          if (e.shiftKey) {
            const was = putAway.current;
            if (!was) return;
            putAway.current = null;
            setPanels(was.panels);
            setSide(was.side);
            if (was.sim) showSim(true);
          } else {
            if (!panels.navigator && rightTab === null) return;
            putAway.current = { panels, side, sim: sim?.open === true };
            setPanels({ navigator: false, comments: false, versions: false });
            setSide(null);
            showSim(false);
          }
          break;
        }
        case 'Tab': {
          // The next still, or the one before; the focus stays where it was when it is on a control.
          if (command || !onPage || layout.frames.length === 0) return;
          const list = layout.frames;
          if (collapsed) {
            // From stack to stack, the zoom kept; the canvas moves only when the next one is out of sight.
            const at = list.findIndex((p) => p.key === stackFocus);
            const next = list[at < 0 ? (e.shiftKey ? list.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + list.length) % list.length]!;
            focusStack(next.key);
            break;
          }
          const at = selectedFrame ? list.findIndex((p) => p.key === selectedFrame.key) : -1;
          const next = list[(at + (e.shiftKey ? -1 : 1) + list.length) % list.length]!;
          select({ kind: 'frame', frameId: next.frame.id, key: next.key, region: null });
          controller.animateTo(fitRect(next, controller.viewSize, insets));
          break;
        }
        case 'Enter': {
          // On the overview, open the stack the keyboard is on.
          if (collapsed && stackFocus && !command && onPage) {
            const f = familyOf(families, layout.frames.find((p) => p.key === stackFocus)?.frame.subject.screenId);
            if (f) openStack(f.id, true);
            break;
          }
          // Write on the selected still.
          if (command || !onPage || !selectedFrame) return;
          const field = document.querySelector<HTMLTextAreaElement>('.anchor textarea');
          if (!field) return;
          field.focus();
          break;
        }
        case 'Period':
        case 'Comma': {
          // The next comment, or the one before, in the list as it is filtered.
          if (command) return;
          const list = filterRows(rows, inboxFilter, showResolved);
          if (list.length === 0) return;
          const at = selection?.kind === 'thread' ? list.findIndex((r) => r.threadId === selection.threadId) : -1;
          const dir = e.code === 'Period' ? 1 : -1;
          const next = list[at < 0 ? (dir > 0 ? 0 : list.length - 1) : (at + dir + list.length) % list.length]!;
          openThreadFromList(next.threadId);
          break;
        }
        case 'KeyR': {
          // Resolve the open comment; again to reopen it.
          if (command || !selectedThread || !mayChange(selectedThread.id)) return;
          void propose({ type: selectedThread.status === 'resolved' ? 'thread.reopened' : 'thread.resolved', threadId: selectedThread.id });
          break;
        }
        case 'KeyM':
          if (command || hs.status !== 'joined') return;
          void huddle.setMuted(!hs.muted);
          break;
        case 'KeyH':
          if (command || !room || hs.status === 'joining') return;
          if (hs.status === 'joined') void huddle.leave();
          else void huddle.join(roomApi, canvasId);
          break;
        case 'Backspace':
        case 'Delete':
          if (!selectedMedia || !mayRemove(selectedMedia.author)) return;
          void deleteMedia(selectedMedia.id);
          break;
        case 'Escape':
          if (helpOpen) {
            setHelpOpen(false);
            break;
          }
          if (sideBySide) {
            setSideBySide(null);
            break;
          }
          // The panel first (a thread closes and leaves its stills as they are), then before and after.
          if (draft) setDraft(null);
          else if (tool !== 'select') setTool('select');
          else if (selection) setSelection(null);
          else if (comparing.size) setComparing(new Set());
          // Then out of an open stack, back to the overview.
          else if (family) closeStack();
          else if (aside) backToOverview();
          else if (stackFocus) setStackFocus(null);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controller, fitAll, insets, selectedFrame, selectedMedia, selection, tool, draft, comparing, againstBase, sideBySide, switchView, collapsed, family, families, stackFocus, focusStack, toggleOverview, openStack, closeStack, aside, backToOverview, undo, undoId, deleteMedia, toggleCompare, simBase, sim, showSim, room, cursorPage, canSim, helpOpen, hs, huddle, roomApi, canvasId, layout, select, rows, inboxFilter, showResolved, openThreadFromList, selectedThread, propose, panels, side, rightTab, mayChange, mayRemove]);


  // What the open panel belongs to: it floats 20 px right of that (a still, a picture, a drawing, a spot), never
  // over it, and moves with it. The focus is what it is about, kept in view.
  const draftPlaced = draft && !draft.strokes[0]!.anchor.place
    ? (draft.placedKey ? layout.frames.find((p) => p.key === draft.placedKey) : undefined) ?? layout.frames.find((p) => inkOnFrame(draft.strokes[0]!.anchor, p.frame))
    : undefined;
  const panelTarget = useMemo<PanelTarget | null>(() => {
    const spot = (x: number, y: number): Rect => ({ x, y, width: 0, height: 0 });
    if (draft) {
      const box = strokeBox(draft.strokes)!;
      if (!draftPlaced) return { rect: box, focus: box, key: 'draft:place' };
      return { rect: draftPlaced, card: true, focus: { x: draftPlaced.x + box.x, y: draftPlaced.y + box.y, width: box.width, height: box.height }, key: `draft:${draftPlaced.key}` };
    }
    if (selection?.kind === 'thread' && selection.beside) {
      // After a jump from its list, the thread sits beside the still that was jumped to.
      const placed = layout.frames.find((p) => p.key === selection.beside);
      if (placed) return { rect: placed, card: true, focus: placed, key: `thread:${selection.threadId}:beside:${placed.key}` };
    }
    if (selection?.kind === 'thread') {
      const pin = pins.find((p) => p.key === selection.key) ?? pins.find((p) => p.threadId === selection.threadId);
      if (!pin) return null;
      const at = pin.key.indexOf('@');
      const placed = at >= 0 ? layout.frames.find((p) => p.key === pin.key.slice(at + 1)) : undefined;
      const focus = pin.box ?? { x: pin.x, y: pin.y - 18, width: 18, height: 18 };
      return { rect: placed ?? focus, ...(placed ? { card: true } : {}), focus, key: `thread:${pin.key}` };
    }
    if (selection?.kind === 'media' && selectedMedia) {
      const m = selectedMedia;
      const rect = { x: m.place.x, y: m.place.y, width: m.place.width, height: (m.place.width * m.image.height) / m.image.width };
      return { rect, focus: rect, key: `media:${m.id}` };
    }
    if (selection?.kind === 'place') return { rect: spot(selection.x, selection.y), focus: spot(selection.x, selection.y), key: `place:${selection.x}:${selection.y}` };
    if (selection?.kind === 'frame' && selectedFrame) {
      const r = selection.region?.rect;
      const focus = r ? { x: selectedFrame.x + r.x, y: selectedFrame.y + r.y, width: r.width, height: r.height } : selectedFrame;
      return { rect: selectedFrame, card: true, focus, key: `frame:${selectedFrame.key}:${selection.region?.index ?? ''}` };
    }
    return null;
  }, [draft, draftPlaced, selection, pins, layout, selectedMedia, selectedFrame]);
  // A thread with no place on the canvas, or no room beside an open panel, opens in the comments panel in place of
  // the list. Opened there once; the panel closed under it closes it.
  const laneCapture = lane ? state.captures?.[lane.id] : undefined;
  const threadInPanel = !!selectedThread && selection?.kind === 'thread' && threadHome({ pinned: panelTarget !== null, narrow, page: controller.viewSize.width, dock: dock.right }) === 'panel';
  const panelThread = useRef<string | null>(null);
  useEffect(() => {
    const id = threadInPanel ? selectedThread!.id : null;
    if (id && panelThread.current !== id) {
      setSide(null);
      showSim(false);
      setPanels((p) => (narrow ? { navigator: false, comments: true, versions: false } : { ...p, comments: true }));
    } else if (id && rightTab !== 'comments') setSelection(null);
    panelThread.current = id;
  }, [threadInPanel, selectedThread?.id, rightTab, narrow, showSim]);
  const drawingWhere = draftPlaced
    ? [map?.screens.find((x) => x.id === draftPlaced.frame.subject.screenId)?.title ?? draftPlaced.frame.subject.screenId, frameLines(draftPlaced.frame, map, undefined, '', true).state].filter(Boolean).join(' · ')
    : 'On the canvas';
  const screenTitle = selectedFrame
    ? (map?.screens.find((s) => s.id === selectedFrame.frame.subject.screenId)?.title ?? layout.groups.find((g) => g.id === selectedFrame.groupId)?.title ?? '')
    : '';
  const empty = frames.length === 0;
  const awaitingScreens = empty && room && !Object.values(state.frames).some(f => f.laneId === laneId);
  const leftOpen = !empty && panels.navigator;
  // The panels stay drawn open while they shrink shut, showing what they showed.
  const leftShown = useRailMotion(leftRail, leftOpen);
  const rightLast = useRef(rightTab);
  if (rightTab !== null) rightLast.current = rightTab;
  const rightShown = useRailMotion(rightRail, rightTab !== null);
  const rightNow = rightTab ?? (rightShown ? rightLast.current : null);
  // The top-right bar is one row at every width: it gives things up in a fixed order until it fits (see model/bar.ts).
  // Measured before paint, so a step never shows; anything that changes what it holds starts it from everything again.
  const rightHead = useRef<HTMLElement>(null);
  const [barLevel, setBarLevel] = useState(0);
  const [, setBarLook] = useState(0);
  const [leftTight, setLeftTight] = useState(false);
  const barKey = [rightNow, others.length, hs.status, canSim, room, !!lane, empty, narrow].join(':');
  useLayoutEffect(() => setBarLevel(0), [barKey]);
  // The page or the panel changing width (it opens and closes in steps): wider starts from everything again,
  // narrower only looks again.
  // Watched from when the panel is first drawn (the page may start without it), and again if it is drawn anew.
  const [barRail, setBarRail] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { if (rightRail.current !== barRail) setBarRail(rightRail.current); });
  useEffect(() => {
    const el = barRail;
    if (!el) return;
    let last = el.offsetWidth;
    const look = () => {
      const width = el.offsetWidth;
      if (width > last) setBarLevel(0);
      else setBarLook((n) => n + 1);
      last = width;
    };
    // The page itself: a bar sized to what it shows does not grow by itself, so it starts from everything.
    const page = () => setBarLevel(0);
    const observer = new ResizeObserver(look);
    observer.observe(el);
    addEventListener('resize', page);
    return () => { observer.disconnect(); removeEventListener('resize', page); };
  }, [barRail]);
  // What is in the row can grow without this page drawing again (faces arriving, a font loading): look again then.
  const barItems = useRef<ResizeObserver | null>(null);
  useEffect(() => () => barItems.current?.disconnect(), []);
  useLayoutEffect(() => {
    const el = rightHead.current;
    if (!el) return;
    barItems.current ??= new ResizeObserver(() => setBarLook((n) => n + 1));
    for (const c of el.querySelectorAll('.bar-panels > *, .rail-trail > *, .rail-people > *, .bar-agents > *')) barItems.current.observe(c);
    // Nothing in the row shrinks but the status line, so a row that does not fit shows as something past its end,
    // or as the trailing group running back over the panels' buttons.
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const end = box.right - (parseFloat(style.paddingRight) || 0);
    const start = el.querySelector('.bar-panels')?.getBoundingClientRect().right ?? box.left + (parseFloat(style.paddingLeft) || 0);
    let over = el.scrollWidth > el.clientWidth + 1;
    for (const c of el.querySelectorAll('.bar-panels > *')) if (c.getBoundingClientRect().right > end + 1) over = true;
    for (const c of el.querySelectorAll('.rail-trail > :not(.bar-note)')) {
      const r = c.getBoundingClientRect();
      if (r.left < start - 1 || r.right > end + 1) over = true;
    }
    const next = nextBarLevel(barLevel, over);
    if (next !== barLevel) return setBarLevel(next);
    // The left bar takes what this one leaves. Too little for both its name and its version, it keeps the name
    // (the version while an older one is shown).
    const right = rightRail.current?.offsetWidth ?? 0;
    const width = `${right}px`;
    if (document.documentElement.style.getPropertyValue('--bar-right-w') !== width) document.documentElement.style.setProperty('--bar-right-w', width);
    const tight = !!rightRail.current && innerWidth - 2 * 12 - 8 - right < 150;
    if (tight !== leftTight) setLeftTight(tight);
  });
  const bar = barParts(barLevel);
  const [barMore, setBarMore] = useState(false);
  useEffect(() => { if (bar.inMore.length === 0) setBarMore(false); }, [bar.inMore.length]);
  useEffect(() => {
    if (!barMore) return;
    const away = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('.bar-more'))) setBarMore(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setBarMore(false); };
    addEventListener('pointerdown', away);
    addEventListener('keydown', esc);
    return () => { removeEventListener('pointerdown', away); removeEventListener('keydown', esc); };
  }, [barMore]);
  // Joined, on a wide page, the huddle's controls are a row of their own under the tabs; otherwise the join button sits by the faces.
  const joinedWide = hs.status === 'joined' && !narrow;
  const huddleBar = room ? (
    <LiveHuddleControls
        huddle={huddle}
        options={huddleOptions}
        onJoin={() => void huddle.join(roomApi, canvasId)}
        onLeave={() => void huddle.leave()}
        onMute={(m) => void huddle.setMuted(m)}
        onCamera={(on) => void huddle.setCamera(on)}
        onShare={(on) => void huddle.setSharing(on)}
        onSameRoom={(on) => huddle.setSameRoom(on)}
        onOptions={chooseHuddleOptions}
        compact={narrow || !bar.huddleLabel}
        others={huddlePeople.map((p) => p.name)}
        onFloat={canFloat() ? () => void float() : undefined}
    />
  ) : null;
  const openCount = threads.filter((t) => t.status === 'open').length;
  const shownVersion = picked ?? newest;
  const toolHint = tool === 'note' && !selection ? 'Click empty space to leave a note' : tool === 'pen' ? (narrow ? 'Draw with one finger, then say what it is about' : 'Draw on a still, then say what it is about') : null;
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
        ['open', 'Open', openCount],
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
    <PeopleDirectory.Provider value={directory}>
    <ListeningContext.Provider value={listeningNow}>
    <div
      className="app"
      data-narrow={narrow || undefined}
      data-pulling={pulling || undefined}
      style={{ '--dock-left': `${dock.left}px`, '--dock-right': `${dock.right}px`, '--dock-bottom': `${dock.bottom}px`, '--rail-w-right': `${railW}px` } as React.CSSProperties}
    >
      <Surface
        who={who}
        foldNotes={foldNoteMap}
        onVisible={sendInView}
        localImages={source === 'daemon'}
        web={!collapsed && (liveWeb || display === 'full' && source === 'daemon' && picked === null && tool !== 'diff') && map?.app.web ? { ...webRuntime, savedOnly: webSnapshots || picked !== null || tool === 'inspect', enableLive: () => { setWebSnapshots(false); if (tool === 'inspect') { setTool('select'); setWebMode('browse'); } }, examples:exampleGroups, chooseExample, mode: tool === 'inspect' ? 'inspect' : tool === 'note' ? 'comment' : webMode, browse: () => setWebMode('browse'), resize: (id, width, height) => { setWebSizes(s => { const next = { ...s, [id]: { width, height } }; storage.setItem('web-sizes', JSON.stringify(next)); return next; }); }, pick: (placed, region) => { select({ kind: 'frame', frameId: placed.frame.id, key: placed.key, region }); } } : undefined}
        presence={hub}
        speaking={hs.status === 'joined' ? speakingSource : undefined}
        cursorFaces={cursorFaces}
        onCursor={room ? onCursor : undefined}
        peerMarks={room ? peerMarks : undefined}
        layout={layout}
        viewKey={viewKey}
        // The overview is fitted on the way in, and when a stack opens; back from one, it is where it was left.
        savedViewport={!lens || (collapsed && backTo.current) ? place.current.viewports[viewKey] : undefined}
        motion={motion}
        onRest={onRest}
        state={state}
        lane={lane}
        imageBase={imageBase}
        controller={controller}
        insets={insets}
        selection={selection}
        onSelect={surfaceSelect}
        stackOpen={stackOpen}
        stackFocus={collapsed ? stackFocus : null}
        onStackFocus={focusStack}
        onStackOpen={openStackAt}
        dockKey={`${dock.left}:${dock.right}:${dock.bottom}:${narrow ? 'phone' : 'wide'}`}
        pins={pins}
        strokes={strokes}
        media={media}
        compares={compares}
        behind={behind}
        tool={tool}
        inkColor={ink}
        onStroke={onStroke}
        selectedStrokes={selectedStrokes}
        draftStrokes={draftStrokes}
        onDropFiles={addPictures}
        onLooked={onLooked}
      />
      <aside ref={leftRail} className="dock rail rail-left" data-open={leftShown} aria-label="Canvas">
        <header className="rail-head" data-tight={leftTight ? (picked !== null ? 'version' : 'name') : undefined}>
          {room || source === 'daemon' ? (
            // The logo goes up a level to all projects, on the website and on this Mac alike.
            <a href={room ? '/' : projectUrl(location.search)} className="bar-logo-link" aria-label="Your projects" title="Your projects">
              <Logo />
            </a>
          ) : (
            <Logo />
          )}
          {empty ? (
            <span className="bar-title">{title ?? (source === 'room' ? openingTitle : 'Avec')}</span>
          ) : (
            <button type="button" className="bar-title bar-title-button" aria-expanded={panels.navigator} onClick={() => togglePanel('navigator')} title="Screens and flows  [">
              {title ?? 'Avec'}
            </button>
          )}
          {switching && projects.length > 1 && lane && <Select compact label="Project" className="bar-project" value={lane.id} options={projects} onChange={openProject} />}
          {checkouts.length > 1 && <Select label="Checkouts" className="bar-checkouts" value={checkoutFilter} options={CHECKOUT_FILTERS} onChange={(v) => { setCheckoutFilter(v); storage.setItem('checkouts', v); select(null); }} />}
          {lane && <span className="project-branch" title={lane.repoRoot}>{lane.branch}</span>}
          {shownVersion !== undefined && (
            <button type="button" className="bar-version" aria-expanded={leftOpen && panels.versions} onClick={() => togglePanel('versions')} data-past={picked !== null || undefined} title={picked !== null ? 'Versions  V · newer versions exist' : 'Versions  V'}>
              {shortName(versionName(state, versions.find((v) => v.n === shownVersion)) || `v${shownVersion}`)}
              {picked !== null && <span className="bar-version-newer" aria-label="Newer versions exist" />}
              <ChevronDown />
            </button>
          )}
        </header>
        {leftShown && (
          <>
            {lane && (
              <p className="rail-sub">
                <span className="rail-sub-branch">{lane.branch}</span>
                {laneOffline(lane, viewer) && <span className="bar-offline" title="Its last stills stay. Requests for its agent wait until it is back.">{ownerName(state, lane, viewer)}’s Mac is offline</span>}
              </p>
            )}
            {panels.versions ? (
              <Versions versions={versions} picked={picked} now={now} onPick={(n) => setAsOf(n)} state={state} capture={laneCapture} onClose={() => togglePanel('versions')} />
            ) : (
              <>
                <div className="rail-controls">
                  {views}
                  {filters}
                </div>
                <Navigator outline={outline} selectedFrameId={selectedFrame?.frame.id} onGo={goToRow} liveFor={liveFor} />
              </>
            )}
          </>
        )}
      </aside>
      <aside ref={rightRail} style={empty && !lane ? { visibility: 'hidden' } : undefined} className="dock rail rail-right" data-open={rightShown} data-closing={(rightShown && rightTab === null) || undefined} aria-label="Panels">
        {rightShown && !narrow && (
          <div
            className="rail-grip"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the panel"
            title="Drag to resize. Double-click to reset."
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              gripRef.current = { id: e.pointerId, x: e.clientX, w: railW };
              setPulling(true);
            }}
            onPointerMove={(e) => {
              const g = gripRef.current;
              if (!g || g.id !== e.pointerId) return;
              setRailW(clampRailWidth(g.w + (g.x - e.clientX), pageW, leftEdge));
            }}
            onPointerUp={(e) => {
              const g = gripRef.current;
              if (!g || g.id !== e.pointerId) return;
              gripRef.current = null;
              setPulling(false);
              saveRailWidth(railPulled, storage);
            }}
            onPointerCancel={() => {
              gripRef.current = null;
              setPulling(false);
            }}
            onDoubleClick={() => {
              setRailW(RAIL_DEFAULT);
              saveRailWidth(RAIL_DEFAULT, storage);
            }}
          />
        )}
        <header className="rail-head" ref={rightHead} data-tab={rightNow ?? undefined} data-level={barLevel || undefined}>
          {(!empty || (room && status === 'ready')) && (
            <div className="bar-panels" role="group" aria-label="Panels">
              {!empty && (
                <button type="button" className="icon-button bar-comments" aria-pressed={panels.comments} onClick={() => togglePanel('comments')} aria-label={needs.size ? `Comments, ${needs.size} for you` : 'Comments'} title="Comments  ]">
                  <CommentsIcon />
                  <span className="tab-label" aria-hidden="true"><span><span>Comments</span></span></span>
                  {needs.size > 0 && <span className="bar-badge" data-urgent={urgent || undefined}>{needs.size}</span>}
                </button>
              )}
              {canSim && (rightTab === 'simulator' || !bar.inMore.includes('simulator')) && (
                <button type="button" className="icon-button" data-chip="device" aria-pressed={rightTab === 'simulator'} onClick={() => showSim(!sim?.open)} aria-label="Simulator" title="Simulator, live  S">
                  <PhoneIcon />
                  <span className="tab-label" aria-hidden="true"><span><span>Simulator</span></span></span>
                </button>
              )}
              {room && (peopleOpen || !bar.inMore.includes('sharing')) && (
                <button type="button" className="icon-button" aria-pressed={peopleOpen} onClick={togglePeople} aria-label="Sharing" title="Sharing: who is on this canvas, and invites">
                  <PeopleIcon />
                  <span className="tab-label" aria-hidden="true"><span><span>Sharing</span></span></span>
                </button>
              )}
              {((canSim && rightTab !== 'simulator' && bar.inMore.includes('simulator')) || (room && !peopleOpen && bar.inMore.includes('sharing'))) && (
                <span className="bar-more">
                  <button type="button" className="icon-button" data-chip={bar.inMore.includes('simulator') ? 'more' : undefined} aria-expanded={barMore} onClick={() => setBarMore((m) => !m)} aria-label="More panels" title="More panels">
                    <MoreDotsIcon />
                  </button>
                  {barMore && (
                    <div className="bar-more-menu" role="menu">
                      {canSim && rightTab !== 'simulator' && bar.inMore.includes('simulator') && (
                        <button type="button" role="menuitem" className="bar-more-row" onClick={() => { setBarMore(false); showSim(!sim?.open); }}>
                          <PhoneIcon />
                          Simulator
                        </button>
                      )}
                      {room && !peopleOpen && bar.inMore.includes('sharing') && (
                        <button type="button" role="menuitem" className="bar-more-row" onClick={() => { setBarMore(false); togglePeople(); }}>
                          <PeopleIcon />
                          Sharing
                        </button>
                      )}
                    </div>
                  )}
                </span>
              )}
            </div>
          )}
          <div className="rail-trail">
            {lane && source !== 'fixture' && <div className="bar-agents" data-stacked={bar.stacked || undefined}>{(['claude', 'codex'] as const).map((agent) => (
              <AgentFace
                key={agent}
                state={state}
                lane={{ ...lane, agent }}
                listening={agent === 'claude' ? listening : []}
                {...(agent === 'claude' && source === 'daemon' && chatWords?.[lane.id] ? { chatWords: chatWords[lane.id] } : {})}
                {...(agent === 'codex' ? { presence: laneOffline(lane, viewer) ? { kind: 'offline' as const } : (conversationViews.get(`${lane.id}:codex`)?.status?.canStop || Object.values(state.turns).some((t) => t.laneId === lane.id && t.agent === 'codex' && state.running[t.sessionId] === t.id)) ? { kind: 'working' as const } : conversationViews.get(`${lane.id}:codex`)?.status?.mode === 'attached' ? { kind: 'linked' as const } : conversationViews.get(`${lane.id}:codex`)?.status?.connected ? { kind: 'listening' as const } : { kind: 'away' as const } } : {})}
                offline={laneOffline(lane, viewer)}
                viewer={viewer}
                owner={ownerName(state, lane, viewer)}
                mac={macOf(ownerName(state, lane, viewer), viewer.me !== null && ownsLane(lane, viewer.me, viewer.here))}
                now={now}
                propose={propose}
                onSent={() => {
                  // Its reply shows in Comments. A canvas with no stills yet has no Comments to show.
                  if (!empty && !panels.comments) togglePanel('comments');
                }}
                {...(viewer.me === null || maySeeChat(state, lane, viewer.me, viewer.here) ? { chat: { open: rightTab === 'chat' && chatAgent === agent, toggle: () => { if (rightTab === 'chat' && chatAgent !== agent) setChatAgent(agent); else { setChatAgent(agent); toggleSide('chat'); } } } } : {})}
                asks={agent === 'codex' ? conversationViews.get(`${lane.id}:codex`)?.status?.requests?.length : myPings.filter((p) => p.ping.kind === 'approval' && state.approvals[p.ping.commentId]?.laneId === lane.id).length}
              />
            ))}</div>}
            {room && (others.length > 0 || hs.status !== 'idle') && (
              <div className="rail-people">
              {!joinedWide && huddleBar}
              {!narrow &&  <LiveFaces huddle={huddle} inHuddle={inHuddleIds} people={others} max={bar.stacked ? 1 : 4} following={following?.personId ?? null} onFollow={(p) => followPerson(p ? { personId: p.person.id, name: p.person.name } : null)} />}
              </div>
            )}
            {!room && source === 'daemon' && (
              <button type="button" className="text-button rail-share" aria-pressed={side === 'share'} onClick={() => toggleSide('share')} title="Share this canvas with friends">
                <ShareIcon />
                Share
              </button>
            )}
          </div>
          {room && joinedWide && huddleOptions.facesOnCursors && <div className="rail-huddle">{huddleBar}</div>}
        </header>
        {/* What the canvas is doing, as one chip under the icon it is about: never in the bar's row. */}
        <BarChip
          head={rightHead}
          hidden={rightTab !== null}
          chip={barChip({
            connection: status === 'reconnecting' ? 'reconnecting' : status === 'failed' && source !== 'fixture' ? 'failed' : 'ok',
            sample: source === 'fixture' && !empty,
            ...(heldNow ? { held: { line: heldLine(heldNow.owner, heldNow.answer), answer: heldNow.answer } } : {}),
            ...(laneCapture ? { screens: { phase: laneCapture.phase, ...(laneCapture.note ? { note: laneCapture.note } : {}) } } : {}),
            ...(lane && source === 'daemon' && chatWords?.[lane.id] ? { chats: { claude: chatWords[lane.id] } } : {}),
          })}
        />
        {rightNow === 'people' && room && <PeoplePanel api={roomApi} canvasId={canvasId} state={state} rev={rev} propose={propose} here={hereIds} onProfile={profileSaved} />}
        {rightNow === 'share' && lane && <SharePane key={lane.id} base={imageBase} laneId={lane.id} name={lane.title} />}
        {rightNow === 'chat' && lane && (
          <ConversationsPanel
            agent={chatAgent}
            key={lane.id}
            store={store}
            state={state}
            lane={lane}
            listening={listening}
            offline={laneOffline(lane, viewer)}
            viewer={viewer}
            owner={ownerName(state, lane, viewer)}
            mac={macOf(ownerName(state, lane, viewer), viewer.me !== null && ownsLane(lane, viewer.me, viewer.here))}
            now={now}
            shared={room || you !== null}
            room={room}
            propose={propose}
          />
        )}
        {rightNow === 'comments' && !empty && (
          threadInPanel && selectedThread ? (
            <ThreadView
              state={state}
              thread={selectedThread}
              imageBase={imageBase}
              now={now}
              propose={propose}
              onClose={() => setSelection(null)}
              onList={() => setSelection(null)}
              onShowCompare={showCompare}
              comparing={comparing}
              onCopyLink={copyLink}
              mayChange={mayChange(selectedThread.id)}
              askMine={askMine}
              askMineGuardedBy={askMineGuardedBy}
              onOpenThread={openThreadAnywhere}
            />
          ) : <CommentsPanel rows={rows} needs={needs} needed={needed} filter={inboxFilter} onFilter={setInboxFilter} showResolved={showResolved} onShowResolved={setShowResolved} openThreadId={selection?.kind === 'thread' ? selection.threadId : undefined} now={now} onOpen={openThreadFromList} />
        )}
        {rightNow === 'simulator' && room && lane?.host && (
          <SharedSimPanel
            canvasId={canvasId}
            host={lane.host}
            online={sharedHost !== null}
            owner={ownerName(state, lane, viewer)}
            mayDrive={mayPrompt(state, lane, viewer) && viewer.me !== null}
          />
        )}
        {rightNow === 'simulator' && simBase !== null && (
          <SimPanel
            base={simBase}
            opening={opening}
            poke={simPoke}
            laneName={(id) => (id && id !== laneId ? state.lanes[id]?.title ?? null : null)}
            onBackToApp={() => void openLive({ app: true }, 'the app')}
            onKeep={() => void keepFromSim()}
          />
        )}
      </aside>

      {crumbsShown && overview && aside && view !== 'flows' && (
        <nav className="ov-crumbs" data-below={picked !== null || undefined} aria-label="Overview">
          <button type="button" onClick={backToOverview} title="Back to the overview  Esc">Overview</button>
          <span className="ov-crumbs-sep" aria-hidden="true">/</span>
          <span className="ov-crumbs-here" aria-current="page">All screens</span>
          <span className="ov-crumbs-count">for this note</span>
        </nav>
      )}
      {crumbsShown && family && (
        <nav className="ov-crumbs" data-below={picked !== null || undefined} aria-label="Overview">
          <button type="button" onClick={closeStack} title="Back to every screen  Esc">Overview</button>
          <span className="ov-crumbs-sep" aria-hidden="true">/</span>
          <span className="ov-crumbs-here" aria-current="page" tabIndex={-1} ref={crumbHere}>{family.title}</span>
          <span className="ov-crumbs-count">{stackWords(family)}</span>
        </nav>
      )}

      {picked !== null && newest !== undefined && (
        <div className="past">
          Showing {versionName(state, versions.find((v) => v.n === picked)) || `v${picked}`}
          <button type="button" onClick={() => setAsOf(null)}>Back to latest</button>
        </div>
      )}

      {awaitingScreens && !(narrow && rightTab !== null) && <CanvasWaiting status={status} online={online} unavailable={!!project && !lane && Object.keys(state.lanes).length > 0} />}
      {empty && !awaitingScreens && status !== 'connecting' && !(narrow && rightTab !== null) && (
        <div className="empty">
          <p className="empty-title">{status === 'failed' ? 'Nothing to show' : appearance === 'dark' ? 'No dark captures yet' : 'No stills yet'}</p>
          <p>
            {source === 'room' ? 'This appearance has no captures yet. Choose another appearance below.' : source === 'daemon'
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

      {lane && !(narrow && (panels.navigator || rightTab !== null)) && <Tools appearance={appearance} onAppearance={a => { setAppearance(a); storage.setItem('appearance', a); select(null); }} sizes={sizes} ownSize={ownSize} deviceSize={deviceSize} onDeviceSize={v => { setDeviceSize(v); storage.setItem('device-size', v); select(null); }} display={display} onDisplay={next => switchView(next === 'full' ? 'full' : 'grid')} overview={lens} onOverview={toggleOverview} controller={controller} onFit={fitAll} tool={tool} onTool={chooseTool} ink={ink} onInk={chooseInk} onUndo={undoId ? undo : undefined} />}
      {toast ? (
        <div className="hint" data-tone={toast.tone} role={toast.tone === 'error' ? 'alert' : 'status'}>{toast.text}</div>
      ) : hint ? (
        <div className="hint">{hint}</div>
      ) : null}

      {(
        <Anchored controller={controller} target={panelTarget} narrow={narrow} top={BELOW_BARS + (picked !== null ? 44 : 0)} reserve={{ right: dock.right, bottom: dock.bottom + (narrow ? 0 : compact ? 104 : 56) }}>
          {draft && lane ? (
            <DrawingComposer lane={lane} where={drawingWhere} count={draft.strokes.length} onSend={sendDrawing} onClose={() => setDraft(null)} />
          ) : selectedThread && !threadInPanel ? (
            <ThreadView
              state={state}
              thread={selectedThread}
              imageBase={imageBase}
              now={now}
              propose={propose}
              onClose={() => setSelection(null)}
              onShowCompare={showCompare}
              comparing={comparing}
              onBack={selection?.kind === 'thread' && selection.beside ? backToThreadStill : undefined}
              onCopyLink={copyLink}
              mayChange={mayChange(selectedThread.id)}
              askMine={askMine}
              askMineGuardedBy={askMineGuardedBy}
              onOpenThread={openThreadAnywhere}
            />
          ) : selectedMedia ? (
            <MediaPanel media={selectedMedia} now={now} onDelete={mayRemove(selectedMedia.author) ? () => void deleteMedia(selectedMedia.id) : undefined} onClose={() => setSelection(null)} />
          ) : selection?.kind === 'place' && lane ? (
            <PlaceComposer lane={lane} at={selection} view={view} propose={propose} onOpenThread={(id) => select({ kind: 'thread', threadId: id })} onClose={() => setSelection(null)} />
          ) : selectedFrame && selection?.kind === 'frame' ? (
            <Inspector
              onRegion={region => select({ kind: 'frame', frameId: selectedFrame.frame.id, key: selectedFrame.key, region })}
              state={state}
              lane={lane}
              placed={selectedFrame}
              region={selection.region}
              screenTitle={screenTitle}
              lines={frameLines(selectedFrame.frame, map, versionName(state, selectedFrame.frame.versionId), screenTitle)}
              threads={frameThreads}
              onOpenThread={(id) => select({ kind: 'thread', threadId: id })}
              propose={propose}
              onCopyLink={copyLink}
              onOpenLive={
                simBase !== null && canOpenLive(map, selectedFrame.frame.subject.screenId, selectedFrame.frame.subject.stateId)
                  ? () => void openLive({ screenId: selectedFrame.frame.subject.screenId, stateId: selectedFrame.frame.subject.stateId, appearance: selectedFrame.frame.subject.appearance }, [screenTitle, frameLines(selectedFrame.frame, map, undefined, screenTitle).title].filter((t, i, all) => t && all.indexOf(t) === i).join(' · '))
                  : undefined
              }
              onClose={() => setSelection(null)}
              iterations={laneId ? iterationsOn(state, laneId, selectedFrame.frame.subject.screenId) : []}
              onAskTakes={lane && !selectedFrame.frame.web ? (prompt, count) => askTakes(selectedFrame.frame.subject.screenId, selectedFrame.frame.subject.stateId, prompt, count) : undefined}
              onOpenTakes={setTakesOpen}
              against={againstBase?.(selectedFrame.frame) ? {
                label: againstBase(selectedFrame.frame)!.label,
                wipe: comparing.has(selectedFrame.frame.id),
                onWipe: () => toggleCompare(selectedFrame.frame.id),
                onSideBySide: () => setSideBySide({ frameId: selectedFrame.frame.id, mode: 'side' }),
              } : undefined}
            />
          ) : null}
        </Anchored>
      )}
      {(raised || shownPick || running.length > 0 || huddleNotice || newerAvec || (activeTakes && !takesOpen) || runAsks.length > 0 || shownOffers.length > 0 || !!notReporting || simStopped) && (
        <div className="mac-notices" role="status">
          {shownOffers.slice(0, 2).map((d) => {
            const sure = confirming?.id === d.id ? confirming : null;
            return (
              <div key={d.id} className="mac-notice">
                <span className="mac-notice-text">
                  {sure
                    ? <>Trust it only if that browser shows the code <span className="mac-notice-code">{sure.code}</span>.</>
                    : <>{d.owner ? 'Your browser' : `${personName(state, d.personId, viewer.names)}’s browser`} “{d.name}” wants to approve for this Mac. Its code is <span className="mac-notice-code">{d.code}</span>.</>}
                </span>
                {sure ? (
                  <>
                    <button type="button" className="text-button" onClick={() => setConfirming(null)}>Cancel</button>
                    <button type="button" className="text-button" data-strong onClick={() => void trustDevice(d.id, sure.token)}>Trust</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="text-button" data-strong onClick={() => void askTrust(d.id)}>
                      Trust this device
                    </button>
                    <Tooltip tip="Not now">
                      <button type="button" className="icon-button mac-notice-close" onClick={() => setNotNow((s) => new Set([...s, d.id]))} aria-label="Not now">
                        <CloseIcon />
                      </button>
                    </Tooltip>
                  </>
                )}
              </div>
            );
          })}
          {simStopped && (
            <div className="mac-notice">
              <span className="dot" data-kind="waiting" />
              <span className="mac-notice-text">The simulator stopped after a hot reload.</span>
              <button type="button" className="text-button" data-strong disabled={restartingSim} onClick={() => void restartSim()}>
                {restartingSim ? 'Restarting…' : 'Restart it'}
              </button>
            </div>
          )}
          {notReporting && (
            <div className="mac-notice" data-quiet={notReporting === 'restart' || undefined}>
              <span className="dot" data-kind="waiting" />
              <span className="mac-notice-text">{notReporting === 'restart' ? 'Restart this Claude chat to finish.' : 'Claude is not reporting from this project.'}</span>
              {notReporting === 'silent' && (
                <button type="button" className="text-button" data-strong disabled={fixingClaude} onClick={() => void fixClaude()}>
                  {fixingClaude ? 'Fixing…' : 'Fix'}
                </button>
              )}
            </div>
          )}
          {runAsks.slice(0, 2).map(({ run, lane, mine }) => {
            const mac = mine ? 'this Mac' : macOf(ownerName(state, lane, viewer), false);
            const view = holdView(holdInputFor(state, run, lane, {
              names: viewer.names, me: viewer.me, now, answered: answered.current, mac,
              mayRecheck: source === 'daemon' && store.ownerPage(),
              untrusted: room && !trustedHere(state, lane.host) ? untrustedLine(mine ? 'your Mac' : mac) : null,
            }));
            return (
              <HoldCard
                key={run.laneId}
                view={view}
                onAction={(action) => void (action === 'firstBuild' ? allowFirstBuild(run) : action === 'decline' ? declineRun(run) : action === 'back' ? backToNormal(run) : action === 'recheck' ? recheckRun(run) : allowRun(run))}
              />
            );
          })}
          {huddleNotice && (
            <div className="mac-notice">
              <span className="dot" data-kind="done" />
              <span>{huddlePeople.length > 1 ? `${huddleNotice} and ${huddlePeople.length - 1 === 1 ? huddlePeople.find((p) => p.name !== huddleNotice)?.name ?? 'someone' : `${huddlePeople.length - 1} others`} are in a huddle` : `${huddleNotice} started a huddle`}</span>
              <button type="button" className="text-button" data-strong onClick={() => { setHuddleNotice(null); void huddle.join(roomApi, canvasId); }}>
                Join
              </button>
              <Tooltip tip="Dismiss">
                <button type="button" className="icon-button mac-notice-close" onClick={() => setHuddleNotice(null)} aria-label="Dismiss">
                  <CloseIcon />
                </button>
              </Tooltip>
            </div>
          )}
          {activeTakes && !takesOpen && (
            <div className="mac-notice" data-quiet={activeTakes.status !== 'ready' || undefined}>
              <span className="dot" data-kind={activeTakes.status === 'ready' ? 'done' : 'working'} />
              <span className="mac-notice-text">
                {map?.screens.find((sc) => sc.id === activeTakes.anchor.screenId)?.title ?? activeTakes.anchor.screenId}: {iterationLine(activeTakes)}
              </span>
              <button type="button" className="text-button" data-strong onClick={() => setTakesOpen(activeTakes.id)}>
                Open
              </button>
            </div>
          )}
          {shownPick && (
            <div className="mac-notice" data-quiet>
              <span className="mac-notice-text">{pickedLine(shownPick, viewer.here.owners ?? new Set(), viewer.names)}</span>
              <button type="button" className="text-button" onClick={() => void undoPick()}>
                Undo
              </button>
            </div>
          )}
          {raised && (
            <div className="mac-notice">
              <span>{raised.name} may now prompt your agents</span>
              <button type="button" className="text-button" onClick={() => void undoRaise()}>
                Undo
              </button>
            </div>
          )}
          {newerAvec && (
            <div className="mac-notice" data-quiet>
              <span className="mac-notice-text">
                {newerAvec.notHere ? <>Avec {newerAvec.latest} is out, but not yet for {newerAvec.notHere}.</> : <>Avec {newerAvec.latest} is available. Run <code>avec update</code>.</>}
              </span>
              {newerAvec.notes && (
                <a className="text-button" href={newerAvec.notes} target="_blank" rel="noreferrer">
                  What’s new
                </a>
              )}
              <Tooltip tip="Dismiss">
                <button type="button" className="icon-button mac-notice-close" onClick={dismissUpdate} aria-label="Dismiss">
                  <CloseIcon />
                </button>
              </Tooltip>
            </div>
          )}
          {running.slice(0, 1).map(({ comment }) => (
            <div key={comment.id} className="mac-notice" data-quiet>
              <span className="dot" data-kind="working" />
              <span className="mac-notice-text">
                Running on this Mac: {personName(state, comment.author.kind === 'person' ? comment.author.id : '', viewer.names, comment.author.kind === 'person' ? comment.author.name : 'Someone')}’s request, “{comment.text.split('\n')[0]}”
              </span>
            </div>
          ))}
        </div>
      )}
      {following && (
        <>
          <div className="following-frame" style={{ '--c': colourFor(following.personId) } as React.CSSProperties} aria-hidden="true" />
          <div className="following" style={{ '--c': colourFor(following.personId) } as React.CSSProperties} role="status">
            <Avatar id={following.personId} name={following.name} size={28} />
            <span>Following {following.name}</span>
            <button type="button" className="text-button" onClick={() => followPerson(null)}>
              Stop
            </button>
          </div>
        </>
      )}
      {/* With the faces in the cluster, a shared screen is a tile there; the corner pictures are for faces on cursors. */}
      {takesOpen && state.iterations[takesOpen] && (
        <Takes state={state} iteration={state.iterations[takesOpen]} map={map} imageBase={imageBase} propose={propose} say={say} onClose={() => setTakesOpen(null)} />
      )}
      {helpOpen && <ShortcutSheet onClose={() => setHelpOpen(false)} room={room} />}
      {(() => {
        // A variant beside its base: only while it is still one (a still that comes to match its base closes it).
        const frame = sideBySide ? state.frames[sideBySide.frameId] : undefined;
        const against = frame ? againstBase?.(frame) : null;
        const variantLane = frame ? state.lanes[frame.laneId] : undefined;
        const baseOwner = against ? state.lanes[against.before.laneId]?.owner : undefined;
        if (!sideBySide || !frame || !against || !variantLane || !baseOwner) return null;
        const screen = map?.screens.find((s) => s.id === frame.subject.screenId)?.title ?? frame.title;
        const lines = frameLines(frame, map, versionName(state, frame.versionId), screen);
        return (
          <CompareSheet
            frame={frame}
            compare={against}
            title={[screen, lines.title !== screen ? lines.title : '', lines.state].filter(Boolean).join(' · ')}
            people={{ base: { id: baseOwner, name: personName(state, baseOwner, names) }, variant: { id: variantLane.owner, name: personName(state, variantLane.owner, names) } }}
            distance={who?.(frame)?.line ?? variantLane.branch}
            imageBase={imageBase}
            mode={sideBySide.mode}
            onMode={(mode) => setSideBySide({ frameId: frame.id, mode })}
            onClose={() => setSideBySide(null)}
          />
        );
      })()}
      {hs.status === 'joined' && huddleOptions.facesOnCursors && <LiveHuddle huddle={huddle}>{(hs) => <ScreenPips state={hs} onStop={() => void huddle.setSharing(false)} />}</LiveHuddle>}
      {hs.status === 'joined' && !huddleOptions.facesOnCursors && <LiveHuddle huddle={huddle}>{(hs) => <FaceCluster state={hs} tint={huddleOptions.tint} onReframe={() => huddle.reframe()} onStopSharing={() => void huddle.setSharing(false)} onMutePerson={(id, muted) => huddle.setPersonMuted(id, muted)} controls={{ muted: hs.muted, camera: hs.camera, sharing: hs.sharing, onMute: (m) => void huddle.setMuted(m), onCamera: (on) => void huddle.setCamera(on), onShare: (on) => void huddle.setSharing(on), onLeave: () => void huddle.leave(), state: hs, options: huddleOptions, onSameRoom: (on) => huddle.setSameRoom(on), onOptions: chooseHuddleOptions, onFloat: canFloat() ? () => void float() : undefined }} />}</LiveHuddle>}
      {hs.status === 'joined' && floatAt && <LiveHuddle huddle={huddle}>{(hs) => <FloatStrip target={floatAt} state={hs} onMute={(m) => void huddle.setMuted(m)} />}</LiveHuddle>}
      {chatAt && (
        <ChatField
          at={chatAt}
          onChange={setChat}
          onClose={() => {
            setChatAt(null);
          }}
        />
      )}
      {room && status === 'failed' && <RoomGate api={roomApi} canvasId={canvasId} />}
    </div>
    </ListeningContext.Provider>
    </PeopleDirectory.Provider>
  );
}

/** What the canvas itself needs of the huddle. */
interface HuddleView {
  status: HuddleState['status'];
  problem: string | null;
  notice: string | null;
  muted: boolean;
  sharing: boolean;
  /** Faces to draw on cursors, by person. */
  faces: [string, NonNullable<HuddleState['people'][number]['face']>][];
}
const huddleView = (h: HuddleState): HuddleView => ({
  status: h.status, problem: h.problem, notice: h.notice, muted: h.muted, sharing: h.sharing,
  faces: h.people.filter((p) => p.face && !p.self).map((p) => [p.personId, p.face!]),
});
const sameHuddleView = (a: HuddleView, b: HuddleView): boolean =>
  a.status === b.status && a.problem === b.problem && a.notice === b.notice && a.muted === b.muted && a.sharing === b.sharing
  && a.faces.length === b.faces.length && a.faces.every(([id, face], i) => b.faces[i]![0] === id && b.faces[i]![1] === face);

type HuddleSource = { subscribe: (l: () => void) => () => void; getSnapshot: () => HuddleState };

/** Whatever draws the whole huddle, redrawn by the huddle's own changes only. */
function LiveHuddle({ huddle, children }: { huddle: HuddleSource; children: (state: HuddleState) => React.ReactNode }) {
  return <>{children(useSyncExternalStore(huddle.subscribe, huddle.getSnapshot))}</>;
}

/** The huddle's controls, redrawn by the huddle's own changes only. */
function LiveHuddleControls({ huddle, ...props }: Omit<React.ComponentProps<typeof HuddleControls>, 'state'> & { huddle: { subscribe: (l: () => void) => () => void; getSnapshot: () => HuddleState } }) {
  const state = useSyncExternalStore(huddle.subscribe, huddle.getSnapshot);
  return <HuddleControls state={state} {...props} />;
}

/** The faces in the header, lit by who is speaking, redrawn by that alone. */
function LiveFaces({ huddle, ...props }: Omit<React.ComponentProps<typeof Faces>, 'speaking'> & { huddle: { subscribe: (l: () => void) => () => void; getSnapshot: () => HuddleState } }) {
  const speaking = useSyncExternalStore(huddle.subscribe, () => huddle.getSnapshot().speaking);
  return <Faces speaking={speaking} {...props} />;
}

/** Each conversation's status, by `lane:agent`, in the shape the canvas reads it. */
function conversationStatuses<V extends { status?: unknown }>(views: ReadonlyMap<string, V>): Map<string, { status: V['status'] }> {
  return new Map([...views].map(([key, view]) => [key, { status: view.status }]));
}
const sameStatuses = (a: Map<string, { status: unknown }>, b: Map<string, { status: unknown }>): boolean =>
  a.size === b.size && [...a].every(([key, v]) => JSON.stringify(v.status) === JSON.stringify(b.get(key)?.status));

