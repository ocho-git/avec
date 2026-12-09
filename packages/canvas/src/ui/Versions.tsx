// The lane's versions, as a tree: the work since the last commit on top, then each commit with the steps that went
// into it folded under it, by day. Type to filter by title, file or agent. Arrows move, Right and Left open and fold a
// commit, Enter shows the canvas as of a version, Escape closes. A row's changed files show in our tooltip on hover or
// keyboard focus. Groups are drawn 60 at a time, more as the list scrolls, so a lane with 500 versions stays quick.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { versionNames, type CanvasState, type Version } from '@avec/protocol';
import { timeAgo } from '../model/time.ts';
import { filesLabel } from '../model/versions.ts';
import { agentName } from '../model/threads.ts';
import { authorNames, dayLabel, filterGroups, shortName, versionGroups, versionTitle, type VersionGroup, type VersionRow } from '../model/version-list.ts';
import { ChevronDown } from './icons.tsx';
import { Tooltip } from './Tooltip.tsx';

interface VersionsProps {
  versions: readonly Version[];
  /** The version shown, or null for the newest. */
  picked: number | null;
  now: number;
  onPick(n: number | null): void;
  state: CanvasState;
  /** The lane's latest capture, as its Mac last said: which version it was for, and whether it was skipped or failed. */
  capture?: { versionId: string; phase: 'updating' | 'ready' | 'failed'; note?: string } | undefined;
  onClose?(): void;
}

const PAGE = 60;
const SKIPPED = /newer version/i;

export function Versions({ versions, picked, now, onPick, state, capture, onClose }: VersionsProps) {
  const newest = versions[0];
  const shown = picked ?? newest?.n;
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [active, setActive] = useState<string | undefined>(undefined);
  // The row whose stills mark is under the pointer: its own tooltip, not the row's, is shown.
  const [onMark, setOnMark] = useState<string | undefined>(undefined);
  const scroller = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const more = useRef<HTMLDivElement>(null);

  const { groups, sameAs, own, longest } = useMemo(() => {
    const names = newest ? versionNames(state, newest.laneId) : new Map<string, { text: string; major: number; minor: number; sameAs?: string }>();
    const turns = versions.flatMap((v) => { const t = v.turnId ? state.turns[v.turnId] : undefined; return t ? [{ versionId: v.id, agent: t.agent ? agentName(t.agent) : 'The agent', session: t.sessionId }] : []; }).reverse();
    const authors = authorNames(turns);
    const rows: VersionRow[] = versions.map((v) => {
      const n = names.get(v.id);
      const author = authors.get(v.id);
      return { version: v, name: n?.text ?? `v${v.n}`, major: n?.major ?? v.n, minor: n?.minor ?? 0, title: versionTitle(v), ...(author ? { author } : {}) };
    });
    const own = new Set<string>();
    for (const frame of Object.values(state.frames)) own.add(frame.versionId);
    const sameAs = new Map<string, string>();
    for (const [id, n] of names) if (n.sameAs) sameAs.set(id, names.get(n.sameAs)?.text ?? '');
    const groups = versionGroups(rows);
    // A commit whose own words say nothing is described by every file it and its steps changed.
    for (const g of groups) if (g.head && g.steps.length) {
      const files = [...new Map([g.head.version, ...g.steps.map((s) => s.version)].flatMap((x) => x.files).map((f) => [f.path, f])).values()];
      g.head = { ...g.head, title: versionTitle(g.head.version, files) };
    }
    return { groups, sameAs, own, longest: Math.max(4, ...rows.map((r) => r.name.length)) };
  }, [versions, state, newest]);

  const shownGroup = groups.find((g) => g.head?.version.n === shown || g.steps.some((s) => s.version.n === shown))?.key;
  const filtered = useMemo(() => filterGroups(groups, query), [groups, query]);
  const isOpen = (g: VersionGroup) => !g.head || query.trim() !== '' || open.has(g.key) || g.key === shownGroup;
  const toggle = (key: string, to?: boolean) => setOpen((was) => { const next = new Set(was); if (to ?? !next.has(key)) next.add(key); else next.delete(key); return next; });

  // More groups as the end of the list comes into view.
  useEffect(() => {
    const end = more.current;
    if (!end) return;
    const seen = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setLimit((l) => l + PAGE); }, { root: scroller.current, rootMargin: '400px' });
    seen.observe(end);
    return () => seen.disconnect();
  }, [filtered.length, limit]);
  useEffect(() => setLimit(PAGE), [query]);

  // New versions arrive at the top: whoever has scrolled down keeps their place.
  const height = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (el.scrollTop > 0 && height.current && el.scrollHeight > height.current) el.scrollTop += el.scrollHeight - height.current;
    height.current = el.scrollHeight;
  }, [versions.length]);

  const pick = (v: Version) => onPick(v.n === newest?.n ? null : v.n);
  const items = () => [...(scroller.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])];
  const focus = (el: HTMLElement | undefined) => { if (el) { el.focus({ preventScroll: false }); setActive(el.dataset.id); } };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const here = list[at];
    const group = here?.dataset.group;
    const g = group ? filtered.find((x) => x.key === group) : undefined;
    const key = e.key;
    if (key === 'ArrowDown') focus(list[Math.min(list.length - 1, at + 1)]);
    else if (key === 'ArrowUp') focus(list[Math.max(0, at - 1)]);
    else if (key === 'Home') focus(list[0]);
    else if (key === 'End') focus(list[list.length - 1]);
    else if (key === 'ArrowRight' && here?.dataset.head && g?.steps.length) { if (!isOpen(g)) toggle(g.key, true); else focus(list[at + 1]); }
    else if (key === 'ArrowLeft' && g?.head) { if (here?.dataset.head && isOpen(g) && g.steps.length) toggle(g.key, false); else if (!here?.dataset.head) focus(list.find((x) => x.dataset.head && x.dataset.group === g.key)); }
    else if ((key === 'Enter' || key === ' ') && here) { const v = versions.find((x) => x.id === here.dataset.id); if (v) pick(v); }
    else if (key === 'Escape' && onClose) onClose();
    else if (key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && key !== ' ') { search.current?.focus(); return; }
    else return;
    e.preventDefault();
  };

  const tabTarget = active ?? versions.find((v) => v.n === shown)?.id ?? newest?.id;
  const shownGroups = filtered.slice(0, limit);
  let lastDay = '';

  const row = (r: VersionRow, g: VersionGroup, head: boolean): ReactNode => {
    const v = r.version;
    const files = head ? g.files : v.files.length;
    const viewed = v.n === shown;
    const same = sameAs.get(v.id);
    const cap = capture?.versionId === v.id ? (capture.phase === 'failed' ? 'failed' : capture.phase === 'updating' ? 'updating' : capture.note && SKIPPED.test(capture.note) ? 'skipped' : undefined) : undefined;
    const stills = own.has(v.id) ? 'own' : 'reused';
    // What the mark at the right says: the capture, when this version's failed or was skipped; else whose stills.
    const mark = cap === 'failed' ? 'failed' : cap === 'skipped' ? 'skipped' : stills;
    const markText = mark === 'failed' ? 'Capture failed' : mark === 'skipped' ? 'Capture skipped for a newer version'
      : mark === 'own' ? 'Has its own stills' : same ? `Shows the stills of ${same}` : 'Shows earlier stills';
    const steps = head && g.steps.length && !isOpen(g) ? g.steps.length : 0;
    const allFiles = head ? [...new Map([v, ...g.steps.map((s) => s.version)].flatMap((x) => x.files).map((f) => [f.path, f])).values()] : v.files;
    const tip = (
      <span className="vrow-tip">
        <span className="vrow-tip-mark">{markText}</span>
        {allFiles.length === 0 && <span>No files changed</span>}
        {allFiles.slice(0, 8).map((f) => <span key={f.path}>{f.path}</span>)}
        {allFiles.length > 8 && <span className="vrow-tip-more">and {allFiles.length - 8} more</span>}
      </span>
    );
    return (
      <Tooltip key={v.id} tip={tip} wide off={onMark === v.id}>
        <div
          role="treeitem"
          aria-level={head || !g.head ? 1 : 2}
          aria-selected={viewed}
          aria-expanded={head && g.steps.length ? isOpen(g) : undefined}
          aria-label={`${r.name}, ${r.title}`}
          tabIndex={v.id === tabTarget ? 0 : -1}
          className="vrow"
          data-id={v.id}
          data-group={g.key}
          data-head={head || undefined}
          data-step={!head || undefined}
          data-viewed={viewed || undefined}
          onClick={() => { setActive(v.id); pick(v); }}
          onFocus={() => setActive(v.id)}
        >
          <span className="vrow-fold" aria-hidden="true" data-open={head && g.steps.length ? isOpen(g) : undefined} onClick={(e) => { if (head && g.steps.length) { e.stopPropagation(); toggle(g.key); } }}>
            {head && g.steps.length > 0 && <ChevronDown />}
          </span>
          <span className="vrow-name">{head ? shortName(r.name) : r.name}</span>
          <span className="vrow-main">
            <span className="vrow-title">{r.title}</span>
            <span className="vrow-meta">
              <span>{timeAgo(v.createdAt, now)}</span>
              {r.author && <span>{r.author}</span>}
              {steps > 0 && <span>{steps === 1 ? '1 step' : `${steps} steps`}</span>}
              {v.id === newest?.id && <span className="vrow-latest">Latest</span>}
            </span>
            {(same || cap) && (
              <span className="vrow-notes">
                {same && <span>Shows the stills of {same}</span>}
                {cap === 'skipped' && <span>Capture skipped for a newer version</span>}
                {cap === 'failed' && <span data-bad>Capture failed</span>}
                {cap === 'updating' && <span>Capturing</span>}
              </span>
            )}
          </span>
          <span className="vrow-side">
            <span className="vrow-files">{files ? filesLabel(files) : '—'}</span>
            <Tooltip tip={markText}>
              <span className="vrow-stills" data-stills={mark} role="img" aria-label={markText} onPointerEnter={() => setOnMark(v.id)} onPointerLeave={() => setOnMark(undefined)}>
                {mark === 'failed' && <svg viewBox="0 0 8 8" aria-hidden="true"><path d="M1.5 1.5l5 5M6.5 1.5l-5 5" /></svg>}
              </span>
            </Tooltip>
          </span>
        </div>
      </Tooltip>
    );
  };

  return (
    <div className="dock-pane versions vlist" aria-label="Versions" style={{ ['--vname' as string]: `${longest + 0.5}ch` }}>
      <header className="dock-head">
        <div className="dock-title">
          <h2>Versions</h2>
          <p className="dock-sub">{versions.length === 1 ? 'One version' : `${versions.length} versions`}{groups.filter((g) => g.head).length > 1 ? ` · ${groups.filter((g) => g.head).length} commits` : ''}</p>
        </div>
      </header>
      <div className="vlist-tools">
        <input ref={search} className="vlist-filter" type="search" placeholder="Filter by title, file or agent" aria-label="Filter versions" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); focus(items()[0]); } else if (e.key === 'Escape' && !query && onClose) onClose(); }} />
        {picked !== null && (
          <button type="button" className="vlist-latest" onClick={() => { onPick(null); scroller.current?.scrollTo({ top: 0 }); }}>
            Latest
          </button>
        )}
      </div>
      <div className="dock-body vlist-scroll" ref={scroller}>
        {filtered.length === 0 ? (
          <p className="dock-empty">No version matches “{query.trim()}”.</p>
        ) : (
          <div role="tree" aria-label="Versions" onKeyDown={onKeyDown}>
            {shownGroups.map((g) => {
              const day = g.head ? dayLabel(g.head.version.createdAt, now) : '';
              const header = !g.head ? 'Since the last commit' : day !== lastDay ? day : undefined;
              if (g.head) lastDay = day;
              return (
                <Fragment key={g.key}>
                  {header && <div className="vlist-day" role="presentation">{header}</div>}
                  {g.head && row(g.head, g, true)}
                  {isOpen(g) && g.steps.length > 0 && (
                    <div role="group" className="vlist-steps" data-wip={!g.head || undefined}>
                      {g.steps.map((s) => row(s, g, false))}
                    </div>
                  )}
                </Fragment>
              );
            })}
            {filtered.length > limit && <div ref={more} className="vlist-more" aria-hidden="true" />}
          </div>
        )}
      </div>
    </div>
  );
}
