// The Navigator: the lane as an outline from its screen map. Screens with their states, then flows with their
// steps, each carrying what moved: changed, open comments, waiting on the agent. Pure.
import { screenSections } from '@avec/protocol';
import type { CanvasState, Frame, Id, ScreenMap, Thread } from '@avec/protocol';
import { agentState, matchFrame } from './threads.ts';

export interface OutlineRow {
  key: string;
  kind: 'screen' | 'state' | 'flow' | 'step';
  title: string;
  section?: string;
  /** For a step: its screen and state. */
  sub?: string;
  /** For a state: which one, whether or not it has a still yet. */
  state?: { screenId: string; stateId: string };
  /** The still a press goes to. A screen or flow row goes to its first still. */
  frameId?: Id;
  /** A state with no still yet, or a step the walk did not reach. */
  missing?: boolean;
  /** Changed in the version shown (a preview); re-captured (a flow step). */
  changed?: boolean;
  recaptured?: boolean;
  /** Open threads on it. */
  comments: number;
  /** An agent was asked here and has not answered yet. */
  waiting: boolean;
}

export interface Outline {
  screens: OutlineRow[];
  flows: OutlineRow[];
}

function marks(frame: Frame | undefined, threads: readonly Thread[], state: CanvasState): Pick<OutlineRow, 'changed' | 'recaptured' | 'comments' | 'waiting'> {
  if (!frame) return { comments: 0, waiting: false };
  let comments = 0;
  let waiting = false;
  for (const t of threads) {
    if (t.status !== 'open') continue;
    const m = matchFrame(t.anchor, frame);
    if (!m) continue;
    if (m === 'loose' && !(t.anchor.element !== undefined && frame.regions.some((r) => r.identifier === t.anchor.element))) continue;
    comments++;
    const s = agentState(state, t.id).kind;
    if (s === 'waiting' || s === 'working') waiting = true;
  }
  const out: Pick<OutlineRow, 'changed' | 'recaptured' | 'comments' | 'waiting'> = { comments, waiting };
  if (frame.change) {
    if (frame.source === 'flow') out.recaptured = true;
    else out.changed = true;
  }
  return out;
}

/** The outline of a lane, as of the frames given (the canvas's version). */
export function outline(state: CanvasState, map: ScreenMap | undefined, frames: readonly Frame[], threads: readonly Thread[]): Outline {
  const previews = frames.filter((f) => f.subject.flowId === undefined);
  const screens: OutlineRow[] = [];
  const sections = map ? screenSections(map) : [];
  const labels = new Map(sections.flatMap(s=>s.screens.map(screen=>[screen.id,s.title] as const)));
  const order = sections.flatMap(s=>s.screens);
  for (const f of previews) if (!order.some((s) => s.id === f.subject.screenId)) order.push({ id: f.subject.screenId, title: f.subject.screenId, states: [] });

  for (const screen of order) {
    const stateIds = screen.states.map((s) => s.id);
    for (const f of previews) if (f.subject.screenId === screen.id && f.subject.stateId !== undefined && !stateIds.includes(f.subject.stateId)) stateIds.push(f.subject.stateId);
    const children: OutlineRow[] = stateIds.flatMap((stateId) => {
      const variants = previews.filter(f => f.subject.screenId === screen.id && f.subject.stateId === stateId);
      const appearances = variants.length ? [...new Set(variants.map(f => f.subject.appearance ?? 'light'))].sort().reverse() : ['light'];
      return appearances.map(appearance => {
      const frame = previews.find((f) => f.subject.screenId === screen.id && f.subject.stateId === stateId && (f.subject.appearance ?? 'light') === appearance);
      const row: OutlineRow = {
        key: `state:${screen.id}/${stateId}${appearance === 'dark' ? '@dark' : ''}`,
        kind: 'state',
        title: (screen.states.find((s) => s.id === stateId)?.title ?? stateId) + (appearances.length > 1 ? ` · ${appearance === 'dark' ? 'Dark' : 'Light'}` : ''),
        state: { screenId: screen.id, stateId },
        ...marks(frame, threads, state),
      };
      if (frame) row.frameId = frame.id;
      else row.missing = true;
      return row;
      });
    });
    // A screen without states in the map, but with a still of no state.
    const bare = previews.find((f) => f.subject.screenId === screen.id && f.subject.stateId === undefined);
    if (children.length === 0 && !bare) continue;
    const first = children.find((c) => c.frameId)?.frameId ?? bare?.id;
    const head: OutlineRow = {
      key: `screen:${screen.id}`,
      kind: 'screen',
      section: labels.get(screen.id) ?? 'Other screens',
      title: screen.title,
      comments: children.reduce((n, c) => n + c.comments, 0) + (bare ? marks(bare, threads, state).comments : 0),
      waiting: children.some((c) => c.waiting),
    };
    if (first) head.frameId = first;
    if (children.some((c) => c.changed)) head.changed = true;
    screens.push(head, ...children);
  }

  const flows: OutlineRow[] = [];
  for (const flow of map?.flows ?? []) {
    const steps: OutlineRow[] = flow.steps.map((step, i) => {
      const frame = frames.find((f) => f.subject.flowId === flow.id && (f.subject.stepIndex ?? 0) === i);
      const screen = map?.screens.find((s) => s.id === step.screen);
      const stateTitle = step.state ? screen?.states.find((s) => s.id === step.state)?.title : undefined;
      const row: OutlineRow = {
        key: `step:${flow.id}#${i}`,
        kind: 'step',
        title: `${i + 1}  ${screen?.title ?? step.screen}`,
        ...marks(frame, threads, state),
      };
      if (stateTitle) row.sub = stateTitle;
      if (frame) row.frameId = frame.id;
      else row.missing = true;
      return row;
    });
    const head: OutlineRow = {
      key: `flow:${flow.id}`,
      kind: 'flow',
      title: flow.title,
      comments: steps.reduce((n, s) => n + s.comments, 0),
      waiting: steps.some((s) => s.waiting),
    };
    const first = steps.find((s) => s.frameId)?.frameId;
    if (first) head.frameId = first;
    flows.push(head, ...steps);
  }
  return { screens, flows };
}

/** Rows whose words contain the query, with the screen or flow they sit under. Case and accents do not matter. */
export function filterOutline(rows: readonly OutlineRow[], query: string): OutlineRow[] {
  const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const q = fold(query.trim());
  if (!q) return [...rows];
  const out: OutlineRow[] = [];
  let head: OutlineRow | null = null;
  let headMatched = false;
  let headPushed = false;
  for (const row of rows) {
    const text = fold(`${row.title} ${row.sub ?? ''} ${row.section ?? ''}`);
    if (row.kind === 'screen' || row.kind === 'flow') {
      head = row;
      headMatched = text.includes(q);
      headPushed = false;
      if (headMatched) {
        out.push(row);
        headPushed = true;
      }
      continue;
    }
    // Every child of a matching head; otherwise only the children that match, under their head.
    if (!headMatched && !text.includes(q)) continue;
    if (head && !headPushed) {
      out.push(head);
      headPushed = true;
    }
    out.push(row);
  }
  return out;
}
