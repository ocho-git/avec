// A view is a layout of the same frames. Grid and Flows are built; Map and Play will be other
// functions with this same shape, so the surface that draws them does not change.
import { subjectKey, type Frame, type Id, type Rect, type ScreenMap, type ViewMode } from '@avec/protocol';

export interface LayoutInput {
  /** The frames to show: the newest of every subject in the lane, perhaps filtered. */
  frames: readonly Frame[];
  map: ScreenMap | undefined;
  /**
   * Every frame there is, before any filter. A flow step that is not among these was never captured
   * and is shown as missing; one that is only filtered out leaves its place empty.
   */
  known?: readonly Frame[];
}

export interface PlacedFrame {
  /** Unique in the layout. A still can be placed more than once (a screen's states under each flow). */
  key: string;
  frame: Frame;
  groupId: string;
  /** Expand the saved picture without changing its captured viewport. */
  fullPage?: boolean;
  /** World units, which are points of the app's screens. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A named cluster of frames: a screen in Grid, a flow in Flows. */
export interface PlacedGroup {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  frameIds: Id[];
}

/** What leads from one flow step to the next: the identifier tapped, and text typed. Drawn between the two. */
export interface PlacedConnector {
  key: string;
  /** From the right edge of one step to the left edge of the next, at height `y`. */
  x: number;
  y: number;
  width: number;
  tap?: string;
  type?: string;
}

/** A flow step the walk could not reach: its place, with the screen it should have shown. */
export interface PlacedMissing {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  state?: string;
}

/** A screen collapsed on the overview: its main still is the placed frame with this key, the rest stacked behind it. */
export interface PlacedStack {
  key: string;
  familyId: string;
  /** Sheets drawn behind the main still: none for a screen with one still, then one, then two at most. */
  depth: 0 | 1 | 2;
  /** The screen's name, shown above the still. */
  title: string;
  /** What it holds, in words: "3 states · 2 sub views"; empty for one state alone. */
  words: string;
  /** Every still in the stack, for the faces of whose variants it holds. */
  frames: Frame[];
}

export interface Layout {
  view: ViewMode;
  /**
   * The overview's collapsed stacks are placed in a space of their own, not the view's: notes, pictures and drawings
   * in empty space, and other people's cursors in the view, are not shown on it.
   */
  lens?: 'overview';
  stacks?: PlacedStack[];
  frames: PlacedFrame[];
  groups: PlacedGroup[];
  sections?: { id:string; title:string; x:number; y:number; width:number; height:number }[];
  connectors: PlacedConnector[];
  missing: PlacedMissing[];
  /** Encloses every frame. Empty layouts have a zero rect. */
  bounds: Rect;
  /** World units left clear above every frame, for its lines and its group's name. */
  headroom: number;
}

/**
 * A layout reads nothing but its input: the same frames and map give the same positions for
 * everyone, on any screen size. Notes in empty space are stored as positions in a view's layout.
 */
export type LayoutFn = (input: LayoutInput) => Layout;

/**
 * Where a still sits, named by its project and screen rather than by the picture: when a newer picture of the same
 * screen comes (an exact still after its preview, the next version), the place keeps its key, so what is selected,
 * how far it is scrolled and the picture on screen until the new one is decoded all stay. A copy keeps its own key.
 */
export function placeKey(frame: Frame): string {
  const copy = frame.id.split('~')[1];
  return `${frame.laneId}/${subjectKey(frame.subject)}${copy ? `~${copy}` : ''}`;
}

/** Size of a frame on the canvas, in points. */
export function frameSize(frame: Frame): { width: number; height: number } {
  // A tall still (a whole scrolling screen) is laid out at the size of the device's screen.
  if (frame.viewport && frame.pinned) return { width: frame.viewport.width, height: frame.viewport.height };
  return pictureSize(frame);
}

/** Size of a frame's picture in points: taller than the frame for a tall still. */
export function pictureSize(frame: Frame): { width: number; height: number } {
  const scale = frame.image.scale > 0 ? frame.image.scale : 1;
  return { width: frame.image.width / scale, height: frame.image.height / scale };
}
