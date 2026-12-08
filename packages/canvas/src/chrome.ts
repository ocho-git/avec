// The words around a frame: its name, its state, where it comes from, which version it shows. Pure.
import type { Frame, ScreenMap } from '@avec/protocol';
import type { Who } from './model/together.ts';

export interface FrameLines {
  /** What sets this frame apart under its screen's name. */
  title: string;
  /** The state, or the flow and step. Empty when the title already says it. */
  state: string;
  /** `SpikePreviews.swift:41`, or how a flow step was reached. */
  source: string;
  /** The whole path, for a tooltip. */
  sourcePath: string;
  /** `v3` */
  version: string;
  /** In a repository's rows, whose variant this is, with its branch and how far it is from the base. */
  who?: Who;
}

/** How much of the chrome fits, from the frame's width on the page in pixels. */
export type Detail = 'full' | 'title' | 'none';

/** Page pixels the lines above a frame take, with the group's name over them. */
export const CHROME_HEIGHT = { full: 92, title: 90, none: 20 } as const;

/**
 * How much to say above a frame: as much as fits its width on the page and the room above it,
 * both in page pixels.
 */
export function detailFor(pagePixels: number, headroomPixels = Infinity): Detail {
  if (pagePixels >= 184 && headroomPixels >= CHROME_HEIGHT.full) return 'full';
  if (pagePixels >= 76 && headroomPixels >= CHROME_HEIGHT.title) return 'title';
  return 'none';
}

export function stateLabel(frame: Frame, map: ScreenMap | undefined): string {
  const s = frame.subject;
  if (s.flowId !== undefined) {
    const flow = map?.flows.find((f) => f.id === s.flowId);
    const step = (s.stepIndex ?? 0) + 1;
    return `${flow?.title ?? s.flowId} · ${flow ? `${step} of ${flow.steps.length}` : `step ${step}`}`;
  }
  if (s.stateId === undefined) return '';
  const screen = map?.screens.find((sc) => sc.id === s.screenId);
  return screen?.states.find((st) => st.id === s.stateId)?.title ?? s.stateId;
}

export function sourceLabel(frame: Frame, map: ScreenMap | undefined): { text: string; path: string } {
  if (frame.sourceFile) {
    const line = frame.sourceLine === undefined ? '' : `:${frame.sourceLine}`;
    const name = frame.sourceFile.slice(frame.sourceFile.lastIndexOf('/') + 1);
    return { text: `${name}${line}`, path: `${frame.sourceFile}${line}` };
  }
  const s = frame.subject;
  if (s.flowId !== undefined) {
    const tap = map?.flows.find((f) => f.id === s.flowId)?.steps[s.stepIndex ?? 0]?.tap;
    if (tap) return { text: `tap ${tap}`, path: `Reached by tapping ${tap}` };
  }
  return { text: '', path: '' };
}

/** `title` without a leading `prefix: `, when it has one. */
function strip(title: string, prefix: string | undefined): string {
  if (!prefix) return title;
  return title.toLowerCase().startsWith(`${prefix.toLowerCase()}: `) ? title.slice(prefix.length + 2).trim() : title;
}

/**
 * The lines above a frame. Titles often repeat what is already said around them ("Menu: Police hidden"
 * under Menu, "Save a place: Menu" in the Save a place row); that part is left off.
 * `inFlow`: the frame sits in its flow's row, which already says which flow and which step.
 */
/** `version`: the name of the frame's version (`versionName`, vX.y), when it is to be said. */
export function frameLines(frame: Frame, map: ScreenMap | undefined, version: string | undefined, screenTitle: string, inFlow = false): FrameLines {
  const s = frame.subject;
  const flowTitle = s.flowId !== undefined ? map?.flows.find((f) => f.id === s.flowId)?.title : undefined;
  const mapState = s.stateId !== undefined ? map?.screens.find((x) => x.id === s.screenId)?.states.find((x) => x.id === s.stateId)?.title : undefined;
  let title = strip(strip(frame.title.trim(), flowTitle), screenTitle);
  let state = inFlow && s.flowId !== undefined ? (mapState ?? '') : stateLabel(frame, map);
  // Under "Menu", a frame called "Menu" is named by its state instead of saying it twice.
  if (!inFlow && state && title.toLowerCase() === screenTitle.trim().toLowerCase()) {
    title = state;
    state = '';
  }
  if (state.toLowerCase() === title.toLowerCase()) state = '';
  const source = sourceLabel(frame, map);
  return {
    title,
    state: [state, frame.subject.appearance ? (frame.subject.appearance === 'dark' ? 'Dark' : 'Light') : ''].filter(Boolean).join(' · '),
    source: source.text,
    sourcePath: source.path,
    version: version ?? '',
  };
}

/** A still's name for a list: its screen, and its state or step, without saying either twice. */
export function stillName(frame: Frame, map: ScreenMap | undefined): string {
  const screen = map?.screens.find((x) => x.id === frame.subject.screenId)?.title ?? frame.subject.screenId;
  const { title } = frameLines(frame, map, undefined, screen, true);
  const step = frame.subject.flowId !== undefined ? map?.flows.find((f) => f.id === frame.subject.flowId)?.title : undefined;
  const rest = step ? `${step} · ${(frame.subject.stepIndex ?? 0) + 1}` : title;
  return rest && rest.toLowerCase() !== screen.toLowerCase() ? `${screen} · ${rest}` : screen;
}
