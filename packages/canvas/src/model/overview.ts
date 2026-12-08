// The overview: every screen of the app once, as its main state, with its other states and sub views stacked behind
// it. Pure. What belongs to one screen and what is main come from the screen map as the agent keeps it; nothing here
// is chosen by a person, so every viewer sees the same stacks.
//
// - A screen's sub views are the screens whose parent it is: `layout.parent` when the agent names one; for a web page,
//   the navigation's parent or the nearest page above it by path (never the home page, or everything would be one
//   stack); for the examples of one web template, the first example. Parents are followed to the top, cycle-safe.
// - The main state is the first still of the top screen in the grid's own order (the map's first state, light before
//   dark), this checkout's before another's in a repository's rows; a flow step only when the screen has no state.
import { screenSections, type Frame, type MapScreen, type ScreenMap, type Thread } from '@avec/protocol';
import { GRID, groupByScreen } from '../layout/grid.ts';
import { frameSize, placeKey, type Layout, type PlacedFrame, type PlacedGroup, type PlacedStack } from '../layout/types.ts';
import { matchFrame } from './threads.ts';

export interface ScreenFamily {
  /** The top screen's id: the family is named by it, in storage and in the URL. */
  id: string;
  title: string;
  /** The top screen first, then its sub views, in the grid's order. */
  screenIds: string[];
  /** Every still of the family, in the grid's order. */
  frames: Frame[];
  /** The still the collapsed stack shows. */
  main: Frame;
  /** Stills of the top screen, and sub views that have any. */
  states: number;
  views: number;
}

const pathOf = (s: MapScreen) => s.states.find((t) => t.web)?.web?.path.split(/[?#]/)[0];

/** Each screen's parent, by id, from the map alone. */
export function screenParents(map: ScreenMap | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!map) return out;
  const ids = new Set(map.screens.map((s) => s.id));
  const paths = new Map<string, string>();
  for (const s of map.screens) { const p = pathOf(s); if (p && !paths.has(p)) paths.set(p, s.id); }
  const firstOfTemplate = new Map<string, string>();
  for (const s of map.screens) if (typeof s.webTemplate === 'string' && !firstOfTemplate.has(s.webTemplate)) firstOfTemplate.set(s.webTemplate, s.id);
  for (const s of map.screens) {
    let parent: string | undefined;
    if (s.layout?.parent && ids.has(s.layout.parent)) parent = s.layout.parent;
    else {
      const template = typeof s.webTemplate === 'string' ? firstOfTemplate.get(s.webTemplate) : undefined;
      const path = pathOf(s);
      if (template && template !== s.id) parent = template;
      else if (path && path !== '/') {
        const named = map.navigation?.parents?.[path];
        if (named && named !== '/' && paths.has(named)) parent = paths.get(named);
        for (let p = path.slice(0, path.lastIndexOf('/')); !parent && p.length > 0; p = p.slice(0, p.lastIndexOf('/'))) parent = paths.get(p);
      }
    }
    if (parent && parent !== s.id) out.set(s.id, parent);
  }
  return out;
}

/** The top of a screen's family. A cycle in the map leaves each screen in it on its own. */
export function familyRoot(parents: ReadonlyMap<string, string>, id: string): string {
  const seen = new Set([id]);
  let at = id;
  for (let up = parents.get(at); up !== undefined; up = parents.get(at)) {
    if (seen.has(up)) return id;
    seen.add(up);
    at = up;
  }
  return at;
}

/** The stills shown, as families, in the grid's order. `lane`: whose still is preferred as the main one. */
export function screenFamilies(frames: readonly Frame[], map: ScreenMap | undefined, lane?: string): ScreenFamily[] {
  const groups = groupByScreen(frames, map);
  const parents = screenParents(map);
  const rank = new Map(groups.map((g, i) => [g.id, i]));
  const byRoot = new Map<string, { groups: typeof groups; rank: number }>();
  for (const g of groups) {
    const root = familyRoot(parents, g.id);
    const at = byRoot.get(root);
    if (at) at.groups.push(g);
    else byRoot.set(root, { groups: [g], rank: rank.get(root) ?? rank.get(g.id)! });
  }
  const titles = new Map(map?.screens.map((s) => [s.id, s.title]) ?? []);
  return [...byRoot.entries()]
    .sort((a, b) => a[1].rank - b[1].rank)
    .map(([root, { groups: members }]) => {
      // The top screen first, then its sub views in the grid's order.
      members.sort((a, b) => Number(b.id === root) - Number(a.id === root) || rank.get(a.id)! - rank.get(b.id)!);
      const own = members[0]!.frames;
      const mine = (f: Frame) => lane === undefined || f.laneId === lane;
      const main = own.find((f) => mine(f) && f.subject.flowId === undefined) ?? own.find((f) => f.subject.flowId === undefined) ?? own.find(mine) ?? own[0]!;
      return {
        id: root,
        title: titles.get(root) ?? members[0]!.title,
        screenIds: members.map((g) => g.id),
        frames: members.flatMap((g) => g.frames),
        main,
        states: members[0]!.id === root ? own.length : 0,
        views: members.filter((g) => g.id !== root).length,
      };
    });
}

/** The family a screen belongs to, among those shown. */
export function familyOf(families: readonly ScreenFamily[], screenId: string | undefined): ScreenFamily | undefined {
  return screenId === undefined ? undefined : families.find((f) => f.screenIds.includes(screenId));
}

/** Open threads on any still of the family. */
export function openThreadsIn(family: ScreenFamily, threads: readonly Thread[]): number {
  let n = 0;
  for (const t of threads) if (t.status === 'open' && !t.anchor.place && t.anchor.screenId !== undefined && family.screenIds.includes(t.anchor.screenId) && family.frames.some((f) => matchFrame(t.anchor, f))) n++;
  return n;
}

/** What a collapsed stack says about itself, for its count and for people who cannot see it. */
export function stackWords(family: ScreenFamily): string {
  const parts = [`${family.states} ${family.states === 1 ? 'state' : 'states'}`];
  if (family.views) parts.push(`${family.views} sub ${family.views === 1 ? 'view' : 'views'}`);
  return parts.join(', ');
}

/**
 * The overview's places: sections in the grid's order, each a band for its name then rows of stacks, and the
 * sections side by side in rows of their own, so the whole is about twice as wide as it is tall. It depends on the
 * families alone, never on the page's size.
 */
export function overviewLayout(families: readonly ScreenFamily[], map: ScreenMap | undefined): Layout & { stacks: PlacedStack[] } {
  const layout: Layout & { stacks: PlacedStack[] } = { view: 'grid', lens: 'overview', frames: [], groups: [], sections: [], connectors: [], missing: [], bounds: { x: 0, y: 0, width: 0, height: 0 }, headroom: GRID.rowGap, stacks: [] };
  if (!families.length) return layout;
  // Sections as the grid has them; a family goes with its top screen.
  const sectionOf = new Map<string, { id: string; title: string; order: number }>();
  if (map) screenSections(map).forEach((s, order) => { for (const screen of s.screens) sectionOf.set(screen.id, { id: s.id, title: s.title, order }); });
  const other = { id: 'other', title: map ? 'Other screens' : '', order: Number.MAX_SAFE_INTEGER };
  const sections = new Map<string, { id: string; title: string; order: number; families: ScreenFamily[] }>();
  for (const f of families) {
    const s = sectionOf.get(f.id) ?? other;
    const at = sections.get(s.id);
    if (at) at.families.push(f);
    else sections.set(s.id, { ...s, families: [f] });
  }
  const ordered = [...sections.values()].sort((a, b) => a.order - b.order);
  const sized = families.map((f) => frameSize(f.main));
  const area = sized.reduce((sum, s) => sum + (s.width + GRID.groupGap) * (s.height + GRID.rowGap), 0);
  // One width for the rows of stacks in every section, so a large section wraps as the whole does.
  const rowWidth = Math.max(Math.max(...sized.map((s) => s.width)), Math.sqrt(area * GRID.aspect));
  const head = map !== undefined ? GRID.sectionHead : 0;
  // Each section on its own first, from its own top left.
  const measured = ordered.map((section) => {
    const items: { family: ScreenFamily; x: number; y: number; width: number; height: number }[] = [];
    let x = 0, y = head, rowHeight = 0;
    for (const family of section.families) {
      const size = frameSize(family.main);
      if (x > 0 && x + size.width > rowWidth) { x = 0; y += rowHeight + GRID.rowGap; rowHeight = 0; }
      items.push({ family, x, y, ...size });
      rowHeight = Math.max(rowHeight, size.height);
      x += size.width + GRID.groupGap;
    }
    return { section, items, width: Math.max(...items.map((i) => i.x + i.width)), height: y + rowHeight };
  });
  // Then the sections side by side, wrapping like the stacks in them, so a few small ones share a row.
  const sectionArea = measured.reduce((sum, m) => sum + (m.width + GRID.sectionColGap) * (m.height + GRID.sectionGap), 0);
  const width = Math.max(Math.max(...measured.map((m) => m.width)), Math.sqrt(sectionArea * GRID.aspect));
  let sx = 0, sy = 0, shelf = 0;
  for (const m of measured) {
    if (sx > 0 && sx + m.width > width) { sx = 0; sy += shelf + GRID.sectionGap; shelf = 0; }
    for (const item of m.items) {
      const f = item.family, x = sx + item.x, y = sy + item.y;
      const placed: PlacedFrame = { key: placeKey(f.main), frame: f.main, groupId: f.id, x, y, width: item.width, height: item.height };
      layout.frames.push(placed);
      const group: PlacedGroup = { id: f.id, title: f.title, x, y, width: item.width, height: item.height, frameIds: [f.main.id] };
      layout.groups.push(group);
      const count = f.frames.length;
      layout.stacks.push({ key: placed.key, familyId: f.id, depth: count > 2 ? 2 : count > 1 ? 1 : 0, count, words: stackWords(f), frames: f.frames });
    }
    if (head) layout.sections!.push({ id: m.section.id, title: m.section.title, x: sx, y: sy, width: m.width, height: m.height });
    shelf = Math.max(shelf, m.height);
    sx += m.width + GRID.sectionColGap;
  }
  // Fitting shows the sections' outlines and names too, which reach past their stacks (see `.section-frame`).
  const edge = head ? 2 * GRID.frameGap : 0;
  layout.bounds = { x: -edge, y: 0, width: Math.max(...layout.frames.map((p) => p.x + p.width)) + 2 * edge, height: Math.max(...layout.frames.map((p) => p.y + p.height)) + edge };
  return layout;
}

/**
 * A layout cut down to what it shows, so fitting and a first look go to the screen that was opened: its stills, with
 * room round them for their cards and, above, the screen's name.
 */
export function tightBounds(layout: Layout): Layout {
  if (!layout.frames.length) return layout;
  const items = [...layout.frames, ...layout.missing];
  const room = GRID.frameGap;
  const x = Math.min(...items.map((p) => p.x)) - room, y = Math.min(...items.map((p) => p.y)) - 2 * room;
  const width = Math.max(...items.map((p) => p.x + p.width)) + room - x, height = Math.max(...items.map((p) => p.y + p.height)) + room - y;
  return { ...layout, bounds: { x, y, width, height } };
}
