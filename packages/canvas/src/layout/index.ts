import { fullPageLayout } from './full-page.ts';
import type { ViewMode } from '@avec/protocol';
import { flowsLayout } from './flows.ts';
import { gridLayout } from './grid.ts';
import type { LayoutFn } from './types.ts';

export * from './types.ts';
export { gridLayout } from './grid.ts';
export { flowsLayout } from './flows.ts';

/** One layout per view. Map and Play are added here when they are built. */
export const layouts: Partial<Record<ViewMode, LayoutFn>> = {
  grid: gridLayout,
  full: fullPageLayout,
  flows: flowsLayout,
};

/** The views that can be picked, in the order the bar shows them. */
export const VIEWS = [
  { id: 'grid', title: 'Grid', key: 'G' },
  { id: 'full', title: 'Full page', key: 'H' },
  { id: 'flows', title: 'Flows', key: 'F' },
] as const satisfies readonly { id: ViewMode; title: string; key: string }[];

export type BuiltView = (typeof VIEWS)[number]['id'];
