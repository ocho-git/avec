// Iterations on the canvas: which stills to set side by side, and what to say about where things stand. Pure.
import { subjectKey, type CanvasState, type Frame, type Id, type Iteration, type ScreenMap, type Take } from '@avec/protocol';
import { framesAsOf } from './versions.ts';

/** One subject across the takes: the lane's still as the takes started, and each take's. */
export interface TakeRow {
  key: string;
  title: string;
  original: Frame | undefined;
  /** Per take, in order: its own still, or none when the take did not touch this subject (it looks like the original). */
  takes: (Frame | undefined)[];
  /** Whether any take's still differs from the original. */
  changed: boolean;
}

/** A screen's iterations, newest first. */
export function iterationsOn(state: CanvasState, laneId: Id, screenId: string): Iteration[] {
  return Object.values(state.iterations)
    .filter((it) => it.laneId === laneId && it.anchor.screenId === screenId)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Iterations that are still open (not picked, dropped or failed), newest first. */
export function openIterations(state: CanvasState, laneId: Id | undefined): Iteration[] {
  return Object.values(state.iterations)
    .filter((it) => it.laneId === laneId && (it.status === 'planning' || it.status === 'running' || it.status === 'ready'))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** The newest iteration in the lane that ended with a pick. */
export function lastPicked(state: CanvasState, laneId: Id | undefined): Iteration | undefined {
  let last: Iteration | undefined;
  for (const it of Object.values(state.iterations)) {
    if (it.laneId === laneId && it.status === 'picked' && (it.endedAt ?? it.createdAt) >= (last?.endedAt ?? last?.createdAt ?? -Infinity)) last = it;
  }
  return last;
}

/** The pick's quiet line: "Picked take B" when the owner asked for the takes, "Picked Anna’s take B" when someone else did. */
export function pickedLine(it: Iteration, owners: ReadonlySet<Id>, names: ReadonlyMap<Id, string>): string {
  const letter = it.takes.find((t) => t.id === it.picked)?.letter;
  const take = letter ? `take ${letter}` : 'a take';
  if (it.author.kind !== 'person' || owners.has(it.author.id)) return `Picked ${take}`;
  return `Picked ${names.get(it.author.id) ?? it.author.name}’s ${take}`;
}

export function isOver(it: Iteration): boolean {
  return it.status === 'picked' || it.status === 'dropped' || it.status === 'failed';
}

/**
 * The rows to compare: the screen asked about first, in the map's order of its states, then every other subject a
 * take changed. A subject no take changed is left out, except on the screen asked about.
 */
export function takeRows(state: CanvasState, it: Iteration, map: ScreenMap | undefined): TakeRow[] {
  const from = state.versions[it.fromVersionId ?? ''];
  const originals = new Map(framesAsOf(state, it.laneId, from?.n).map((f) => [subjectKey(f.subject), f]));
  const perTake = it.takes.map((t) => new Map(Object.values(state.current[t.id] ?? {}).map((id) => state.frames[id]).filter((f): f is Frame => !!f).map((f) => [subjectKey(f.subject), f])));
  const keys = new Set<string>();
  for (const [key, f] of originals) if (f.subject.screenId === it.anchor.screenId && f.source === 'preview') keys.add(key);
  for (const m of perTake) for (const [key, f] of m) if (f.subject.screenId === it.anchor.screenId || f.change) keys.add(key);
  const order = (key: string): [number, number, number] => {
    const f = originals.get(key) ?? perTake.map((m) => m.get(key)).find(Boolean);
    const screenIndex = map?.screens.findIndex((s) => s.id === f?.subject.screenId) ?? -1;
    const stateIndex = map?.screens[screenIndex]?.states.findIndex((s) => s.id === f?.subject.stateId) ?? -1;
    const asked = f?.subject.screenId === it.anchor.screenId;
    const askedState = asked && f?.subject.stateId === it.anchor.stateId;
    return [askedState ? 0 : asked ? 1 : 2, screenIndex < 0 ? 999 : screenIndex, stateIndex < 0 ? 999 : stateIndex];
  };
  return [...keys]
    .sort((a, b) => {
      const x = order(a), y = order(b);
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (a < b ? -1 : 1);
    })
    .map((key) => {
      const original = originals.get(key);
      const takes = perTake.map((m) => m.get(key));
      const any = original ?? takes.find(Boolean);
      const screen = map?.screens.find((s) => s.id === any?.subject.screenId);
      const stateTitle = screen?.states.find((s) => s.id === any?.subject.stateId)?.title;
      return {
        key,
        title: [screen?.title ?? any?.title ?? key, screen && screen.states.length > 1 ? stateTitle : undefined].filter(Boolean).join(' · '),
        original,
        takes,
        changed: takes.some((f) => f && (f.change || (original && f.image.hash !== original.image.hash))),
      };
    });
}

/** Where an iteration stands, in one line. */
export function iterationLine(it: Iteration): string {
  const building = it.takes.filter((t) => t.status === 'waiting' || t.status === 'building').length;
  const capturing = it.takes.filter((t) => t.status === 'capturing').length;
  const ready = it.takes.filter((t) => t.status === 'ready').length;
  switch (it.status) {
    case 'planning':
      return `Writing ${it.count} directions…`;
    case 'running':
      if (it.picking !== undefined) return 'Bringing it in…';
      if (building) return `Building ${building === it.takes.length ? 'the takes' : `${building} of ${it.takes.length} takes`}…`;
      if (capturing) return 'Taking stills…';
      return 'Almost there…';
    case 'ready':
      if (it.picking !== undefined) return it.picking === null ? 'Letting them go…' : 'Bringing it in…';
      return ready ? (ready === it.takes.length ? 'Ready. Pick one to bring it into the lane.' : `${ready} of ${it.takes.length} ready. Pick one to bring it into the lane.`) : 'No take came out.';
    case 'picked': {
      const take = it.takes.find((t) => t.id === it.picked);
      return take ? `Picked ${take.letter}` : 'Picked';
    }
    case 'dropped':
      return 'None picked';
    case 'failed':
      return it.note ?? 'Failed';
  }
}

/** What a take is doing, in a word or two; its note, once it has one worth showing. */
export function takeStatus(take: Take): string {
  switch (take.status) {
    case 'waiting':
      return 'Waiting';
    case 'building':
      return 'Building…';
    case 'capturing':
      return 'Taking stills…';
    case 'ready':
      return take.note ?? 'Ready';
    case 'failed':
      return take.note ?? 'Failed';
  }
}
