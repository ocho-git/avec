import { screenSections } from '@avec/protocol';
import { GRID, groupByScreen } from './grid.ts';
import { pictureSize, frameSize, placeKey, type Layout, type LayoutFn } from './types.ts';

/** A top-aligned strip. Measure the full catalog so filtering does not move its neighbours. */
export const fullPageLayout: LayoutFn = ({ frames, known, map }) => {
  const universe = [...(known ?? frames)];
  const ids = new Set(universe.map(f => f.id));
  for (const frame of frames) if (!ids.has(frame.id)) universe.push(frame);
  const shown = new Set(frames.map(f => f.id));
  const sections = map ? screenSections(map) : [];
  const layout: Layout = { view: 'full', frames: [], groups: [], sections: [], connectors: [], missing: [], headroom: GRID.rowGap, bounds: { x: 0, y: 0, width: 0, height: 0 } };
  let x = 0;
  let previousSection = '';
  for (const group of groupByScreen(universe, map)) {
    const section = sections.find(s => s.screens.some(screen => screen.id === group.id));
    const sectionId = section?.id ?? 'other';
    if (x && previousSection !== sectionId) x += GRID.groupGap;
    previousSection = sectionId;
    const start = x;
    let height = 0;
    const frameIds: string[] = [];
    // Between a page's viewports the gap is the card's own room; between one state and the next it is wider.
    const rowOf = (f: (typeof group.frames)[number]) => (f.web ? JSON.stringify([f.web.path, f.web.ready ?? null, f.web.steps ?? null]) : '');
    let lastGap: number = GRID.frameGap;
    group.frames.forEach((frame, i) => {
      const size = frame.image.hash ? pictureSize(frame) : frameSize(frame);
      if (shown.has(frame.id)) {
        layout.frames.push({ key: placeKey(frame), frame, groupId: group.id, fullPage: true, x, y: 0, ...size });
        frameIds.push(frame.id);
      }
      const next = group.frames[i + 1];
      lastGap = !frame.web ? GRID.frameGap : next?.web && rowOf(next) === rowOf(frame) ? GRID.webGap : GRID.webRowGap;
      x += Math.max(size.width, frame.web ? frame.viewport?.width ?? 0 : 0) + lastGap;
      height = Math.max(height, size.height);
    });
    const width = x - start - lastGap;
    if (frameIds.length) {
      layout.groups.push({ id: group.id, title: group.title, x: start, y: 0, width, height, frameIds });
      let heading = layout.sections!.find(s => s.id === sectionId);
      if (!heading) { heading = { id: sectionId, title: section?.title ?? 'Screens', x: start, y: -GRID.rowGap * 2, width: 0, height: 0 }; layout.sections!.push(heading); }
      heading.width = start + width - heading.x;
      heading.height = Math.max(heading.height, height + GRID.rowGap * 2);
    }
    x += GRID.groupGap - lastGap;
  }
  if (layout.frames.length) {
    const left = Math.min(...layout.frames.map(f => f.x));
    layout.bounds = { x: left, y: -GRID.rowGap * 2, width: Math.max(...layout.frames.map(f => f.x + f.width)) - left, height: Math.max(...layout.frames.map(f => f.height)) + GRID.rowGap * 2 };
  }
  return layout;
};
