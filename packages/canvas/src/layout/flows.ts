// Flows: one row per flow, its steps left to right, and under each step the preview states of
// that step's screen, so a flow reads end to end with its states below it. Pure.
import type { Frame, MapFlow, ScreenMap } from '@avec/protocol';
import { frameSize, type Layout, type LayoutFn, type PlacedFrame, type PlacedGroup } from './types.ts';

export const FLOWS = {
  /** Between steps. Holds what was tapped. */
  stepGap: 184,
  /** Between a step and the states under it, and between those states. Holds each frame's lines. */
  stateGap: 200,
  /** Between rows. Holds the flow's title. */
  rowGap: 380,
  /** Between the screens of the last row. */
  screenGap: 264,
  /** Height on a step where what was tapped is drawn, from its top. */
  connectorY: 96,
} as const;

export const OTHER_SCREENS = '~screens';

/** The size most stills have, for a step that has none. */
function usualSize(frames: readonly Frame[]): { width: number; height: number } {
  const counts = new Map<string, { size: { width: number; height: number }; n: number }>();
  for (const f of frames) {
    const size = frameSize(f);
    const key = `${size.width}x${size.height}`;
    const c = counts.get(key);
    if (c) c.n++;
    else counts.set(key, { size, n: 1 });
  }
  let best = { size: { width: 402, height: 874 }, n: 0 };
  for (const c of counts.values()) if (c.n > best.n) best = c;
  return best.size;
}

/** A screen's preview states, in map order, then the ones the map does not name. */
function statesOf(screenId: string, frames: readonly Frame[], map: ScreenMap | undefined): Frame[] {
  const order = map?.screens.find((s) => s.id === screenId)?.states.map((s) => s.id) ?? [];
  const rank = (f: Frame) => {
    const i = order.indexOf(f.subject.stateId ?? '');
    return i < 0 ? order.length : i;
  };
  return frames
    .filter((f) => f.subject.flowId === undefined && f.subject.screenId === screenId)
    .sort((a, b) => rank(a) - rank(b) || (a.subject.stateId ?? '').localeCompare(b.subject.stateId ?? ''));
}

/** The flows to lay out: the map's, in order, then flows the frames name that the map does not, as bare steps. */
function flowsOf(frames: readonly Frame[], map: ScreenMap | undefined): MapFlow[] {
  const flows: MapFlow[] = [...(map?.flows ?? [])];
  const named = new Set(flows.map((f) => f.id));
  const extra = new Map<string, Frame[]>();
  for (const f of frames) {
    const id = f.subject.flowId;
    if (id === undefined || named.has(id)) continue;
    (extra.get(id) ?? extra.set(id, []).get(id)!).push(f);
  }
  for (const id of [...extra.keys()].sort()) {
    const steps = extra.get(id)!.sort((a, b) => (a.subject.stepIndex ?? 0) - (b.subject.stepIndex ?? 0));
    const count = (steps.at(-1)?.subject.stepIndex ?? 0) + 1;
    flows.push({
      id,
      title: id,
      steps: Array.from({ length: count }, (_, i) => ({ screen: steps.find((s) => (s.subject.stepIndex ?? 0) === i)?.subject.screenId ?? '' })),
    });
  }
  return flows;
}

export const flowsLayout: LayoutFn = ({ frames, map, known }) => {
  const layout: Layout = { view: 'flows', frames: [], groups: [], connectors: [], missing: [], bounds: { x: 0, y: 0, width: 0, height: 0 }, headroom: FLOWS.stateGap };
  const all = known ?? frames;
  if (all.length === 0 && frames.length === 0) return layout;
  const usual = usualSize(all.length ? all : frames);
  const screenTitle = (id: string) => map?.screens.find((s) => s.id === id)?.title ?? id;
  const stateTitle = (screen: string, state?: string) =>
    state === undefined ? undefined : (map?.screens.find((s) => s.id === screen)?.states.find((s) => s.id === state)?.title ?? state);

  let y = 0;
  let right = 0;
  const inFlows = new Set<string>();

  for (const appearance of [...new Set(all.map(f => f.subject.appearance ?? 'light'))].sort().reverse()) for (const flow of flowsOf(all, map)) {
    const suffix = appearance === 'dark' ? '@dark' : '';
    const themed = frames.filter(f => (f.subject.appearance ?? 'light') === appearance);
    const group: PlacedGroup = { id: `flow:${flow.id}${suffix}`, title: flow.title + (appearance === 'dark' ? ' · Dark' : ''), x: 0, y, width: 0, height: 0, frameIds: [] };
    const stacked = new Set<string>();
    let bottom = y;
    let x = 0;
    let shown = false;
    flow.steps.forEach((step, i) => {
      if (step.screen) inFlows.add(step.screen);
      const atStep = (list: readonly Frame[]) => list.find((f) => (f.subject.appearance ?? 'light') === appearance && f.subject.flowId === flow.id && (f.subject.stepIndex ?? 0) === i);
      const frame = atStep(frames);
      const size = frame ? frameSize(frame) : usual;
      if (i > 0) {
        layout.connectors.push({
          key: `${flow.id}${suffix}#${i}`,
          x: x - FLOWS.stepGap,
          y: y + FLOWS.connectorY,
          width: FLOWS.stepGap,
          ...(step.tap ? { tap: step.tap } : {}),
          ...(step.type ? { type: step.type } : {}),
        });
      }
      if (frame) {
        const placed: PlacedFrame = { key: `${flow.id}${suffix}#${i}`, frame, groupId: group.id, x, y, width: size.width, height: size.height };
        layout.frames.push(placed);
        group.frameIds.push(frame.id);
        shown = true;
      } else if (!atStep(all)) {
        // Never captured: the walk stopped before it. Its place says which screen it should have been.
        const missing = { key: `${flow.id}${suffix}#${i}`, x, y, width: usual.width, height: usual.height, title: screenTitle(step.screen) };
        const state = stateTitle(step.screen, step.state);
        layout.missing.push(state ? { ...missing, state } : missing);
        shown = true;
      }
      bottom = Math.max(bottom, y + size.height);

      // The screen's states, under the first step of this flow that shows it.
      if (step.screen && !stacked.has(step.screen)) {
        stacked.add(step.screen);
        let sy = y + size.height + FLOWS.stateGap;
        for (const state of statesOf(step.screen, themed, map)) {
          const s = frameSize(state);
          layout.frames.push({ key: `${flow.id}${suffix}#${i}/${state.id}`, frame: state, groupId: group.id, x, y: sy, width: s.width, height: s.height });
          group.frameIds.push(state.id);
          bottom = Math.max(bottom, sy + s.height);
          sy += s.height + FLOWS.stateGap;
          shown = true;
        }
      }
      x += size.width + FLOWS.stepGap;
    });
    if (!shown) {
      // Nothing of this flow passed the filter: leave the row out, and what it drew.
      layout.connectors = layout.connectors.filter((c) => !c.key.startsWith(`${flow.id}${suffix}#`));
      continue;
    }
    group.width = x - FLOWS.stepGap;
    group.height = bottom - y;
    layout.groups.push(group);
    right = Math.max(right, group.width);
    y = bottom + FLOWS.rowGap;
  }

  // Screens in no flow: one group each, in map order, wrapped to the width of the flows above.
  const order = [...(map?.screens.map((s) => s.id) ?? [])];
  for (const f of frames) if (!order.includes(f.subject.screenId)) order.push(f.subject.screenId);
  const rest = order.filter((id) => !inFlows.has(id)).map((id) => ({ id, states: statesOf(id, frames, map) })).filter((s) => s.states.length > 0);
  if (rest.length) {
    const wrap = Math.max(right, (usual.width + FLOWS.screenGap) * 4 - FLOWS.screenGap);
    let x = 0;
    let rowBottom = y;
    for (const screen of rest) {
      const width = Math.max(...screen.states.map((s) => frameSize(s).width));
      if (x > 0 && x + width > wrap) {
        x = 0;
        y = rowBottom + FLOWS.rowGap;
      }
      const group: PlacedGroup = { id: `${OTHER_SCREENS}:${screen.id}`, title: screenTitle(screen.id), x, y, width, height: 0, frameIds: [] };
      let sy = y;
      for (const state of screen.states) {
        const s = frameSize(state);
        layout.frames.push({ key: `${OTHER_SCREENS}/${state.id}`, frame: state, groupId: group.id, x, y: sy, width: s.width, height: s.height });
        group.frameIds.push(state.id);
        sy += s.height + FLOWS.stateGap;
      }
      group.height = sy - FLOWS.stateGap - y;
      layout.groups.push(group);
      rowBottom = Math.max(rowBottom, y + group.height);
      right = Math.max(right, x + width);
      x += width + FLOWS.screenGap;
    }
    y = rowBottom + FLOWS.rowGap;
  }

  const bottom = Math.max(0, y - FLOWS.rowGap);
  layout.bounds = { x: 0, y: 0, width: right, height: bottom };
  return layout;
};
