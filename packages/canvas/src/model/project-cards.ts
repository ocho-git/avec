import type { CanvasState, Lane } from '@avec/protocol';
import type { CanvasCard } from '../auth/api.ts';
import { framesAsOf } from './versions.ts';
import { projectUrl, worktreeLanes } from './projects.ts';

export interface ProjectCard extends CanvasCard {
  href: string;
  imageBase: string;
  detail?: string;
  local?: boolean;
  platform?: 'ios' | 'web';
  /** The project's worktrees on this Mac, by branch, newest first, each opening its own canvas: shown under it, never
   * as projects of their own. */
  branches?: { branch: string; href: string }[];
  /** Where this project of this Mac is shared: its canvas, and a way to stop, for the Mac's owner. */
  shared?: { href: string; site: string; connected: boolean; stop?: () => Promise<void> };
}
export interface SharedProjects {
  home: string;
  /** One per shared project, by the project it shares (`project`) when the Mac says. */
  projects: { id: string; name: string; href: string; connected: boolean; project?: string }[];
}
export function localProjectCard(state: CanvasState, lane: Lane, search: string, imageBase: string): ProjectCard {
  // A website's card shows its home page, as wide as it was captured; anything else, the newest picture.
  const home = (f: { web?: { path: string; viewport: { width: number } } }) => (f.web?.path === '/' ? f.web.viewport.width : 0);
  const frame = framesAsOf(state, lane.id).sort((a, b) => home(b) - home(a) || b.capturedAt - a.capturedAt)[0];
  const version = state.versions[state.laneVersions[lane.id]?.at(-1) ?? ''];
  const screen = frame && state.maps[lane.id]?.screens.find((s) => s.id === frame.subject.screenId);
  return {
    id: lane.id, name: lane.title, role: 'owner', href: projectUrl(search, lane.id), imageBase,
    local: true, platform: lane.platform, detail: `On this Mac · ${lane.branch}`, activeAt: version?.createdAt ?? lane.createdAt,
    ...(worktreeLanes(state.lanes, lane.id).length ? { branches: worktreeLanes(state.lanes, lane.id).map((w) => ({ branch: w.branch, href: projectUrl(search, w.id) })) } : {}),
    ...(frame ? { cover: { ...frame.image, ...(frame.viewport ? { viewport: frame.viewport } : {}), lane: lane.title, title: screen?.title ?? frame.subject.screenId } } : {}),
  };
}
