// Grid: every current frame, grouped by screen in the order of the map. Pure.
// Within a screen: its states in map order, then the flow steps that land on it, in flow order.
import type { Frame, ScreenMap } from '@avec/protocol';
import { subjectKey } from '@avec/protocol';
import { frameSize, type Layout, type LayoutFn, type PlacedFrame, type PlacedGroup } from './types.ts';

export const GRID = {
  /** Between frames of one screen. */
  frameGap: 56,
  /** Between screens on a row. */
  groupGap: 168,
  /** Between rows. Holds the screen name and the frame's own lines. */
  rowGap: 248,
  /** Width over height the whole grid aims for. */
  aspect: 2,
} as const;

export const OTHER_GROUP = '~other';

interface Group {
  id: string;
  title: string;
  frames: Frame[];
}

/** Sort key of a frame inside its screen. */
function orderInScreen(frame: Frame, map: ScreenMap | undefined): [number, number, number, string] {
  const s = frame.subject;
  if (s.flowId !== undefined) {
    const flow = map?.flows.findIndex((f) => f.id === s.flowId) ?? -1;
    return [1, flow < 0 ? Number.MAX_SAFE_INTEGER : flow, s.stepIndex ?? 0, subjectKey(s)];
  }
  const states = map?.screens.find((screen) => screen.id === s.screenId)?.states ?? [];
  const state = states.findIndex((st) => st.id === s.stateId);
  return [0, state < 0 ? Number.MAX_SAFE_INTEGER : state, 0, subjectKey(s)];
}

function compare(a: readonly (number | string)[], b: readonly (number | string)[]): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Frames per screen, screens in map order, then screens the map does not know, by id. */
export function groupByScreen(frames: readonly Frame[], map: ScreenMap | undefined): Group[] {
  const byScreen = new Map<string, Frame[]>();
  for (const frame of frames) {
    const list = byScreen.get(frame.subject.screenId);
    if (list) list.push(frame);
    else byScreen.set(frame.subject.screenId, [frame]);
  }
  const groups: Group[] = [];
  for (const screen of map?.screens ?? []) {
    const list = byScreen.get(screen.id);
    if (!list) continue;
    groups.push({ id: screen.id, title: screen.title, frames: list });
    byScreen.delete(screen.id);
  }
  for (const id of [...byScreen.keys()].sort()) {
    groups.push({ id, title: id, frames: byScreen.get(id)! });
  }
  for (const group of groups) {
    const keyed = group.frames.map((frame) => ({ frame, key: orderInScreen(frame, map) }));
    keyed.sort((a, b) => compare(a.key, b.key));
    group.frames = keyed.map((k) => k.frame);
  }
  return groups;
}

export const gridLayout: LayoutFn = ({ frames, map }) => {
  const groups = groupByScreen(frames, map);
  const layout: Layout = { view: 'grid', frames: [], groups: [], connectors: [], missing: [], bounds: { x: 0, y: 0, width: 0, height: 0 }, headroom: GRID.rowGap };
  if (groups.length === 0) return layout;

  // Measure each screen's group as one unbreakable run of frames.
  const sized = groups.map((group) => {
    const sizes = group.frames.map(frameSize);
    const width = sizes.reduce((sum, s) => sum + s.width, 0) + GRID.frameGap * (sizes.length - 1);
    const height = Math.max(...sizes.map((s) => s.height));
    return { group, sizes, width, height };
  });

  // Pick a row width that makes the whole grid roughly `aspect` wide for its height.
  const area = sized.reduce((sum, g) => sum + (g.width + GRID.groupGap) * (g.height + GRID.rowGap), 0);
  const widest = Math.max(...sized.map((g) => g.width));
  const rowWidth = Math.max(widest, Math.sqrt(area * GRID.aspect));

  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let right = 0;
  for (const g of sized) {
    if (x > 0 && x + g.width > rowWidth) {
      x = 0;
      y += rowHeight + GRID.rowGap;
      rowHeight = 0;
    }
    const placed: PlacedGroup = { id: g.group.id, title: g.group.title, x, y, width: g.width, height: g.height, frameIds: [] };
    let fx = x;
    g.group.frames.forEach((frame, i) => {
      const size = g.sizes[i]!;
      const pf: PlacedFrame = { key: frame.id, frame, groupId: g.group.id, x: fx, y, width: size.width, height: size.height };
      layout.frames.push(pf);
      placed.frameIds.push(frame.id);
      fx += size.width + GRID.frameGap;
    });
    layout.groups.push(placed);
    right = Math.max(right, x + g.width);
    rowHeight = Math.max(rowHeight, g.height);
    x += g.width + GRID.groupGap;
  }
  layout.bounds = { x: 0, y: 0, width: right, height: y + rowHeight };
  return layout;
};
