// The overview: every screen of the app once, as its main state, with its other states and sub views stacked behind
// it. Pure. What belongs to one screen and what is main come from the screen map as the agent keeps it; nothing here
// is chosen by a person, so every viewer sees the same stacks.
//
// - A screen's sub views are the screens whose parent it is: `layout.parent` when the agent names one; for a web page,
//   the navigation's parent or the nearest page above it by path (never the home page, or everything would be one
//   stack); for the examples of one web template, the first example. Parents are followed to the top, cycle-safe.
// - The main state is the first still of the top screen in the grid's own order (the map's first state, light before
//   dark), this checkout's before another's in a repository's rows; a flow step only when the screen has no state.
// - What a stack holds is counted in states: one state is one state whether it is drawn light and dark, at several
//   sizes or by several checkouts. Sub views are counted as screens.
import { screenSections, type ViewMode, type Frame, type MapScreen, type ScreenMap, type Thread } from '@avec/protocol';
import { GRID, groupByScreen } from '../layout/grid.ts';
import { frameSize, pictureSize, placeKey, type Layout, type PlacedFrame, type PlacedGroup, type PlacedStack } from '../layout/types.ts';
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
  /** States of the top screen (not counting appearances, sizes or checkouts), and sub views that have any still. */
  states: number;
  views: number;
  /** Different pictures in the whole stack, counted as states are: what decides how deep it is drawn. */
  pictures: number;
}

/** One state of one screen, whatever its appearance, size or checkout. A flow step that names no state is its own. */
export const stateKey = (f: Frame) => `${f.subject.screenId}|${f.subject.stateId ?? `flow:${f.subject.flowId}:${f.subject.stepIndex ?? 0}`}`;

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
        // A top screen with no stills of its own: the first sub view with stills stands for it, as its main still,
        // so it is not counted again as a sub view.
        states: new Set(own.map(stateKey)).size,
        views: members.length - 1,
        pictures: new Set(members.flatMap((g) => g.frames.map(stateKey))).size,
      };
    });
}

/** The family a screen belongs to, among those shown. */
export function familyOf(families: readonly ScreenFamily[], screenId: string | undefined): ScreenFamily | undefined {
  return screenId === undefined ? undefined : families.find((f) => f.screenIds.includes(screenId));
}

/** The families by id. */
export function familiesById(families: readonly ScreenFamily[]): Map<string, ScreenFamily> {
  return new Map(families.map((f) => [f.id, f]));
}

/** Open threads inside each family, by family id: the threads looked through once, by screen. */
export function openThreadCounts(families: readonly ScreenFamily[], threads: readonly Thread[]): Map<string, number> {
  const byScreen = new Map<string, Thread[]>();
  for (const t of threads) {
    if (t.status !== 'open' || t.anchor.place || t.anchor.screenId === undefined) continue;
    const list = byScreen.get(t.anchor.screenId);
    if (list) list.push(t);
    else byScreen.set(t.anchor.screenId, [t]);
  }
  const out = new Map<string, number>();
  for (const f of families) {
    let n = 0;
    for (const id of f.screenIds) for (const t of byScreen.get(id) ?? []) if (f.frames.some((x) => matchFrame(t.anchor, x))) n++;
    if (n) out.set(f.id, n);
  }
  return out;
}

/**
 * With a filter on (Changed, Open), the stacks with a still that matched; each shows a matching still on top, its
 * main one if that matched, else the first that did, so what the filter found is what is seen.
 */
export function matchingFamilies(families: readonly ScreenFamily[], shown: ReadonlySet<string>): ScreenFamily[] {
  const out: ScreenFamily[] = [];
  for (const f of families) {
    if (shown.has(f.main.id)) out.push(f);
    else {
      const hit = f.frames.find((x) => shown.has(x.id) && x.subject.flowId === undefined) ?? f.frames.find((x) => shown.has(x.id));
      if (hit) out.push({ ...f, main: hit });
    }
  }
  return out;
}

/** How deep a collapsed stack is drawn, by the different pictures it holds: no sheet for one, one for two, two for more. */
export function stackDepth(pictures: number): 0 | 1 | 2 {
  return pictures > 2 ? 2 : pictures > 1 ? 1 : 0;
}

/**
 * The sheets behind a collapsed stack, in whole page pixels for the card's width on the page: each sheet is inset by
 * `dx` on both sides and drops `dy` below the one in front, so the insets are even and every edge lands on a pixel.
 * Its corner is the card's, scaled with its width, so the curves follow the card's. The CSS on `.frame[data-stack]`
 * works out the same steps (it rounds the same clamps); this is what they are, and what is tested.
 */
export function sheetSteps(cardWidth: number): { dx: number; dy: number } {
  // One step for both, so each sheet sits back along the same diagonal.
  const step = Math.round(Math.min(12, Math.max(4, cardWidth * 0.035)));
  return { dx: step, dy: step };
}

/** A sheet's corner: the card's, scaled with the sheet's width. */
export function sheetCorner(corner: number, cardWidth: number, inset: number): number {
  return cardWidth > 0 ? Math.max(0, corner * (cardWidth - 2 * inset) / cardWidth) : 0;
}

/** What a stack holds, in quiet words, the same beside its name and in the way back: "6 states · 2 sub views". Nothing for one state alone. */
export function stackWords(family: Pick<ScreenFamily, 'states' | 'views'>): string {
  if (family.states <= 1 && family.views === 0) return '';
  const parts = family.states ? [`${family.states} ${family.states === 1 ? 'state' : 'states'}`] : [];
  if (family.views) parts.push(`${family.views} sub ${family.views === 1 ? 'view' : 'views'}`);
  return parts.join(' · ');
}

/**
 * The overview's spacing, in points: even gaps between stacks, a little more between rows (each has its name above
 * it), more again between sections, and a band above each section for its name. An open stack's screens are a gap
 * apart, its rows a little more.
 */
const OV = { gap: 200, row: 300, section: 420, head: 240, openRow: 280 };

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
  let ordered = [...sections.values()].sort((a, b) => a.order - b.order);
  // A section that is just one screen of the same name says nothing its stack does not: no name for it. If no section
  // has a name of its own, the stacks are one run, with no section bands at all.
  const named = (s: (typeof ordered)[number]) => !(s.families.length === 1 && s.families[0]!.title === s.title) && s.title !== '';
  if (!ordered.some(named)) ordered = [{ id: 'all', title: '', order: 0, families: ordered.flatMap((s) => s.families) }];
  const sized = families.map((f) => frameSize(f.main));
  const area = sized.reduce((sum, s) => sum + (s.width + OV.gap) * (s.height + OV.row), 0);
  // One width for the rows of stacks in every section, so a large section wraps as the whole does.
  // Wide enough that the whole comes out near a wide page's shape (16:10), for the most stacks at a readable size.
  const widest = Math.max(...sized.map((s) => s.width)), tallest = Math.max(...sized.map((s) => s.height));
  let rowWidth = Math.max(widest, Math.sqrt(area * GRID.aspect));
  if (ordered.length === 1) {
    let score = 0;
    for (let n = 1; n <= sized.length; n++) {
      const w = n * (widest + OV.gap) - OV.gap, h = Math.ceil(sized.length / n) * (tallest + OV.row);
      if (Math.min(1.6 / w, 1 / h) > score) { score = Math.min(1.6 / w, 1 / h); rowWidth = w; }
    }
  }
  const head = map !== undefined && ordered.some(named) ? OV.head : 0;
  // Each section on its own first, from its own top left.
  const measured = ordered.map((section) => {
    const items: { family: ScreenFamily; x: number; y: number; width: number; height: number }[] = [];
    let x = 0, y = head, rowHeight = 0;
    for (const family of section.families) {
      const size = frameSize(family.main);
      if (x > 0 && x + size.width > rowWidth) { x = 0; y += rowHeight + OV.row; rowHeight = 0; }
      items.push({ family, x, y, ...size });
      rowHeight = Math.max(rowHeight, size.height);
      x += size.width + OV.gap;
    }
    return { section, items, width: Math.max(...items.map((i) => i.x + i.width)), height: y + rowHeight };
  });
  // Then the sections side by side, wrapping like the stacks in them, so a few small ones share a row.
  const sectionArea = measured.reduce((sum, m) => sum + (m.width + OV.section) * (m.height + OV.section), 0);
  const width = Math.max(Math.max(...measured.map((m) => m.width)), Math.sqrt(sectionArea * GRID.aspect));
  let sx = 0, sy = 0, shelf = 0;
  for (const m of measured) {
    if (sx > 0 && sx + m.width > width) { sx = 0; sy += shelf + OV.section; shelf = 0; }
    for (const item of m.items) {
      const f = item.family, x = sx + item.x, y = sy + item.y;
      const placed: PlacedFrame = { key: placeKey(f.main), frame: f.main, groupId: f.id, x, y, width: item.width, height: item.height };
      layout.frames.push(placed);
      const group: PlacedGroup = { id: f.id, title: f.title, x, y, width: item.width, height: item.height, frameIds: [f.main.id] };
      layout.groups.push(group);
      layout.stacks.push({ key: placed.key, familyId: f.id, title: f.title, depth: stackDepth(f.pictures), words: stackWords(f), frames: f.frames });
    }
    if (head && named(m.section)) layout.sections!.push({ id: m.section.id, title: m.section.title, x: sx, y: sy, width: m.width, height: m.height });
    shelf = Math.max(shelf, m.height);
    sx += m.width + OV.section;
  }
  // Fitting shows the sections' outlines and names too, which reach past their stacks (see `.section-frame`).
  // Without sections, there is still each stack's name above it, and its sheets below.
  const edge = GRID.frameGap;
  const top = head ? 0 : -2 * GRID.frameGap;
  layout.bounds = { x: -edge, y: top, width: Math.max(...layout.frames.map((p) => p.x + p.width)) + 2 * edge, height: Math.max(...layout.frames.map((p) => p.y + p.height)) + edge - top };
  return layout;
}

/**
 * An open stack: only its stills, compactly. The top screen's states on the first rows, then its sub views below,
 * each under its name, side by side in the grid's order. A screen's rows wrap at about five phones, or two wide pages. With `full`, a
 * tall picture is shown at its whole height, as in Full page.
 */
export function openedLayout(family: ScreenFamily, shown: readonly Frame[], map: ScreenMap | undefined, full = false): Layout {
  const ids = new Set(shown.map((f) => f.id));
  const layout: Layout = { view: full ? 'full' : 'grid', lens: 'overview', frames: [], groups: [], connectors: [], missing: [], bounds: { x: 0, y: 0, width: 0, height: 0 }, headroom: GRID.rowGap };
  const titles = new Map(map?.screens.map((s) => [s.id, s.title]) ?? []);
  const sizeOf = (f: Frame) => (full && f.image.hash ? pictureSize(f) : frameSize(f));
  const visible = family.frames.filter((f) => ids.has(f.id));
  if (!visible.length) return layout;
  const widest = Math.max(...visible.map((f) => sizeOf(f).width));
  const rowWidth = Math.max(2400, widest * 2 + GRID.frameGap);
  // Each screen's stills as a block of its own, wrapping inside it.
  const blocks = family.screenIds.flatMap((screenId) => {
    const frames = visible.filter((f) => f.subject.screenId === screenId);
    if (!frames.length) return [];
    const cells: { frame: Frame; x: number; y: number; width: number; height: number }[] = [];
    let x = 0, y = 0, rowHeight = 0, width = 0;
    for (const frame of frames) {
      const size = sizeOf(frame);
      if (x > 0 && x + size.width > rowWidth) { x = 0; y += rowHeight + GRID.stackGap; rowHeight = 0; }
      cells.push({ frame, x, y, ...size });
      width = Math.max(width, x + size.width);
      rowHeight = Math.max(rowHeight, size.height);
      x += size.width + GRID.frameGap;
    }
    return [{ screenId, cells, width, height: y + rowHeight }];
  });
  // The top screen's states on their own first row; its sub views below, side by side in reading order, wrapping
  // where the whole stack comes out closest to a wide page's shape, so it fits the screen at the largest size.
  const [top, ...rest] = blocks;
  const pack = (shelfWidth: number) => {
    const at: { x: number; y: number }[] = [];
    let y = top ? top.height + OV.openRow : 0, sx = 0, shelf = 0, width = top?.width ?? 0;
    for (const b of rest) {
      if (sx > 0 && sx + b.width > shelfWidth) { sx = 0; y += shelf + OV.openRow; shelf = 0; }
      at.push({ x: sx, y });
      width = Math.max(width, sx + b.width);
      shelf = Math.max(shelf, b.height);
      sx += b.width + OV.gap;
    }
    return { at, width, height: y + shelf };
  };
  let best = pack(0);
  let sum = -OV.gap;
  for (const b of rest) {
    sum += b.width + OV.gap;
    const next = pack(sum);
    // The scale it fits a 16:10 page at, from its width and height.
    if (Math.min(1.6 / next.width, 1 / next.height) > Math.min(1.6 / best.width, 1 / best.height)) best = next;
  }
  const place = (b: (typeof blocks)[number], bx: number, by: number) => {
    const group: PlacedGroup = { id: b.screenId, title: titles.get(b.screenId) ?? b.screenId, x: bx, y: by, width: b.width, height: b.height, frameIds: [] };
    for (const c of b.cells) {
      layout.frames.push({ key: placeKey(c.frame), frame: c.frame, groupId: b.screenId, ...(full ? { fullPage: true } : {}), x: bx + c.x, y: by + c.y, width: c.width, height: c.height });
      group.frameIds.push(c.frame.id);
    }
    layout.groups.push(group);
  };
  if (top) place(top, 0, 0);
  rest.forEach((b, n) => place(b, best.at[n]!.x, best.at[n]!.y));
  const y = best.height + OV.openRow;
  // Room round the stills for their cards and, above, the screen's name, so fitting shows them whole.
  const room = GRID.frameGap;
  const width = Math.max(...layout.groups.map((g) => g.x + g.width));
  layout.bounds = { x: -room, y: -2 * room, width: width + 2 * room, height: y - OV.openRow + 3 * room };
  return layout;
}

/**
 * Empty space on the overview: notes, drawings and pictures there belong to a view's own places, which neither the
 * stacks nor an open stack are in. So, on the overview, they are not shown and cannot be made or moved; comments on
 * stills work as always.
 */
export function emptySpaceHere(layout: Pick<Layout, 'lens'>): boolean {
  return layout.lens === undefined;
}

/**
 * The view named with our cursor and viewport, so the others place them in the same layout. The stacks are a space of
 * their own, said with the Map view's name, which no built view uses. Each open stack is a space of its own too, and
 * there is no name to tell one from another that the room and older pages would take: inside one, null, and no
 * cursor or viewport is sent at all.
 */
export function presenceView(view: ViewMode, overview: 'stacks' | 'open' | null): ViewMode | null {
  return overview === 'stacks' ? 'map' : overview === 'open' ? null : view;
}

/** Following someone into the view they say: the stacks, or a built view (which leaves the overview). */
export function followInto(theirs: ViewMode): { overview: true } | { overview: false; view: ViewMode } {
  return theirs === 'map' ? { overview: true } : { overview: false, view: theirs };
}
