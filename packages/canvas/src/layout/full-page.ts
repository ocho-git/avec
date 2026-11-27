import { screenSections } from '@avec/protocol';
import { GRID, groupByScreen } from './grid.ts';
import { pictureSize, frameSize, type Layout, type LayoutFn } from './types.ts';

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
    for (const frame of group.frames) {
      const size = frame.image.hash ? pictureSize(frame) : frameSize(frame);
      if (shown.has(frame.id)) {
        layout.frames.push({ key: frame.id, frame, groupId: group.id, fullPage: true, x, y: 0, ...size });
        frameIds.push(frame.id);
      }
      x += Math.max(size.width, frame.web ? frame.viewport?.width ?? 0 : 0) + (frame.web ? GRID.webGap : GRID.frameGap);
      height = Math.max(height, size.height);
    }
    const width = x - start - (group.frames.some((f) => f.web) ? GRID.webGap : GRID.frameGap);
    if (frameIds.length) {
      layout.groups.push({ id: group.id, title: group.title, x: start, y: 0, width, height, frameIds });
      let heading = layout.sections!.find(s => s.id === sectionId);
      if (!heading) { heading = { id: sectionId, title: section?.title ?? 'Screens', x: start, y: -GRID.rowGap * 2, width: 0, height: 0 }; layout.sections!.push(heading); }
      heading.width = start + width - heading.x;
      heading.height = Math.max(heading.height, height + GRID.rowGap * 2);
    }
    x += GRID.groupGap - (group.frames.some((f) => f.web) ? GRID.webGap : GRID.frameGap);
  }
  if (layout.frames.length) {
    const left = Math.min(...layout.frames.map(f => f.x));
    layout.bounds = { x: left, y: -GRID.rowGap * 2, width: Math.max(...layout.frames.map(f => f.x + f.width)) - left, height: Math.max(...layout.frames.map(f => f.height)) + GRID.rowGap * 2 };
  }
  return layout;
};
