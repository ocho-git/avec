import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CanvasState, ChatRequest } from '@avec/protocol';
import type { CanvasStore } from '../../store/store.ts';
import type { HoldAction } from '../../model/hold.ts';
import { cardKey, waitingOnOwner, type Waiting } from '../../model/waiting.ts';
import { WaitingList } from './Waiting.tsx';
import { localProjects } from '../../model/projects.ts';
import { localProjectCard, type ProjectCard, type SharedProjects } from '../../model/project-cards.ts';
import { Home } from './Home.tsx';
import { TrustedBrowsers } from './TrustedBrowsers.tsx';
import { DuplicateShares } from './DuplicateShares.tsx';

/** Same homepage as avec.dev. The daemon only reveals its linked room, never browser session credentials. */
export function LocalHome({ state, imageBase, note, store }: { state: CanvasState; imageBase: string; note?: string | undefined; store?: CanvasStore }) {
  const waiting = useWaiting(store, state, imageBase);
  const [shared, setShared] = useState<SharedProjects>({ home: 'https://avec.dev', projects: [] });
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden || abort.signal.aborted) return;
      pending = true;
      try {
        const response = await fetch(`${imageBase}/projects/shared`, { signal: abort.signal, cache: 'no-store' });
        if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
          const result = await response.json() as SharedProjects;
          if (!abort.signal.aborted) setShared(result);
        }
      } catch { /* Keep the last directory while the daemon reconnects. */ }
      finally { pending = false; }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 30_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      abort.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [imageBase]);
  const ownerPage = !!store?.ownerPage();
  const [stopping, setStopping] = useState<string | null>(null);
  const stop = useCallback(async (laneId: string) => {
    setStopping(laneId);
    try {
      await fetch(`${imageBase}/projects/${encodeURIComponent(laneId)}/share/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      setShared((now) => ({ ...now, projects: now.projects.filter((p) => p.project !== laneId) }));
    } catch { /* The next refresh says how it stands. */ } finally { setStopping(null); }
  }, [imageBase]);
  // Each local project says where it is shared, one line under its card; a share of no project here stays a card.
  const byProject = new Map(shared.projects.filter((p) => p.project).map((p) => [p.project!, p]));
  const projects = localProjects(state.lanes).map((lane) => {
    const card = localProjectCard(state, lane, location.search, imageBase);
    const to = byProject.get(lane.id);
    if (!to) return card;
    return { ...card, shared: { href: to.href, site: siteOf(to.href), connected: to.connected, ...(ownerPage && stopping !== lane.id ? { stop: () => stop(lane.id) } : {}) } };
  });
  const cover = projects.find((p) => p.cover)?.cover;
  const linked: ProjectCard[] = shared.projects.filter((p) => !p.project || !projects.some((c) => c.id === p.project)).map((project) => ({
    id: project.id, name: project.name, role: 'member', href: project.href,
    imageBase, detail: project.connected ? 'Shared · Linked to this Mac' : 'Shared · Reconnecting',
    // Local stills already mirrored to this linked room work without cross-site image cookies.
    ...(cover ? { cover } : {}),
  }));
  return <Home local={{ projects: [...projects, ...linked], sharedHome: shared.home, ...(note ? { note } : {}), ...(waiting ? { waiting } : {}), ...(ownerPage ? { side: <><DuplicateShares imageBase={imageBase} /><TrustedBrowsers state={state} imageBase={imageBase} /></> } : {}) }} />;
}

const LOCAL_ME = 'p_local';

/** A link's site as people say it: `avec.dev`. */
function siteOf(href: string): string {
  try { return new URL(href).host; } catch { return 'the shared canvas'; }
}
const NOTHING: Readonly<Record<string, 'silent' | 'restart'>> = {};

/** What waits on the owner across projects, with its answers: the Mac's own page only. */
function useWaiting(store: CanvasStore | undefined, state: CanvasState, imageBase: string) {
  const snapshot = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? noSnapshot);
  const owner = !!store && snapshot?.source === 'daemon' && store.ownerPage();
  const you = snapshot?.you ?? null;
  const laneIds = owner ? Object.values(state.lanes).filter((l) => !l.retiredAt).map((l) => l.id).sort().join(' ') : '';
  // Every project's chats, for the approvals they wait on.
  useEffect(() => {
    if (!store || !laneIds) return;
    store.openConversations(laneIds.split(' ').flatMap((laneId) => [{ laneId, agent: 'claude' as const }, { laneId, agent: 'codex' as const }]));
    return () => store.openConversations([]);
  }, [store, laneIds]);
  const views = useSyncExternalStore(store?.conversations.subscribe ?? noSubscribe, store?.conversations.get ?? noViews);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(timer); }, []);
  const answered = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState('');
  const items = useMemo((): Waiting[] => {
    if (!owner) return [];
    // As the lane's canvas reads it (App.tsx viewer): this Mac's owner is `p_local`, and also their shared self when shared.
    const names = new Map(you ? [[you.owner.id, you.owner.name], [LOCAL_ME, you.owner.name]] : []);
    const requests = new Map<string, readonly ChatRequest[]>();
    for (const [key, view] of views ?? []) if (view.status?.requests?.length) requests.set(key, view.status.requests);
    return waitingOnOwner({ state, viewer: { me: LOCAL_ME, here: you ? { host: you.host, owners: new Set([LOCAL_ME, you.owner.id]) } : {}, names }, now, answered: answered.current, requests, reporting: snapshot?.reporting ?? NOTHING });
  }, [owner, you, views, state, snapshot?.rev, snapshot?.reporting, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const doing = useCallback(async (key: string, work: () => Promise<string | undefined>) => {
    setBusy((b) => new Set([...b, key]));
    setProblem('');
    try { const why = await work(); if (why) setProblem(why); } finally { setBusy((b) => { const next = new Set(b); next.delete(key); return next; }); }
  }, []);
  const onHold = useCallback((item: Extract<Waiting, { kind: 'hold' }>, action: HoldAction) => void doing(item.key, async () => {
    const run = item.run;
    if (action === 'recheck') {
      const r = await fetch(`${imageBase}/runs/recheck`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ laneId: run.laneId }) }).catch(() => undefined);
      const body = (await r?.json().catch(() => ({}))) as { unread?: string | null; error?: string } | undefined;
      return !r?.ok ? body?.error ?? 'Avec did not answer. Try again in a moment.' : body?.unread ? 'Avec still can’t read the change.' : undefined;
    }
    const after = run.declinedAt !== undefined ? { after: run.declinedAt } : {};
    const result = await store!.propose(action === 'decline'
      ? { type: 'run.declined', laneId: run.laneId, versionId: run.versionId, card: run.at }
      : { type: 'run.allowed', laneId: run.laneId, versionId: run.versionId, card: run.at, ...(action === 'firstBuild' ? { firstBuild: true } : action === 'back' ? { back: true } : {}), ...after });
    if (result.ok && (action === 'build' || action === 'buildThis' || action === 'buildAfter' || action === 'back')) answered.current.add(cardKey(run));
    return result.ok ? undefined : result.reason;
  }), [doing, imageBase, store]);
  const onApproval = useCallback((item: Extract<Waiting, { kind: 'approval' }>, answer: 'allow' | 'deny') => void doing(item.key, async () => {
    const result = await store!.conversationCommand({ id: crypto.randomUUID(), target: { laneId: item.laneId, agent: item.agent }, action: 'answer', requestId: item.request.id, answer });
    return result.ok ? undefined : result.reason ?? 'The answer could not be sent.';
  }), [doing, store]);
  const onFix = useCallback((item: Extract<Waiting, { kind: 'silent' }>) => void doing(item.key, async () => {
    const r = await fetch(`${imageBase}/claude/fix`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ laneId: item.laneId }) }).catch(() => undefined);
    const body = (await r?.json().catch(() => ({}))) as { error?: string } | undefined;
    return r?.ok ? undefined : body?.error ?? 'The Avec plugin did not install. Run avec setup claude in a terminal to see why.';
  }), [doing, imageBase]);
  if (!items.length && !problem) return undefined;
  return (
    <>
      <WaitingList items={items} href={(laneId) => `/?local&project=${encodeURIComponent(laneId)}`} busy={busy} onHold={onHold} onApproval={onApproval} onFix={onFix} />
      {problem && <p className="waiting-problem" role="alert">{problem}</p>}
    </>
  );
}
const noSubscribe = () => () => {};
const noSnapshot = () => undefined;
const noViews = () => undefined;
