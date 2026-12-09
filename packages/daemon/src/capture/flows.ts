import { withAppearance } from './appearance.ts';
// Walks the flows of a screen map in the simulator: one picture and one tree per step.
// A flow is stored as steps by element identifier, so it can be replayed here without the model.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { own,
  captureAppearances, matchesElement, subjectKey, validateMap,
  type ElementRegion, type FrameSubject, type Id, type Lane, type MapFlow, type ScreenMap,
} from '@avec/protocol';
import type { Store } from '../store.ts';
import { profile, type Ranges, type Records } from './coverage.ts';
import { fingerprint } from './regions.ts';
import type { ScreenCapture, Simulator } from './simulator.ts';
import { Stills } from './stills.ts';

export const mapPath = (root: string) => join(root, '.avec', 'map.json');

/** Reads and checks `.avec/map.json`. Returns the map, or the problems in plain words. */
export function readMap(root: string): { map: ScreenMap; text: string } | { problems: string[] } | undefined {
  const path = mapPath(root);
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { problems: [`.avec/map.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const problems = validateMap(parsed);
  return problems.length ? { problems } : { map: parsed as ScreenMap, text };
}

export interface StepCapture extends ScreenCapture {
  subject: FrameSubject;
  title: string;
  /** Set when the step could not be reached. The capture is then of wherever the walk got stuck. */
  problem?: string;
  /** The code that had run in the app by the time this step was on screen, when the build counts it. */
  ran?: { all: Ranges; ran: Ranges };
}

/** Walks one flow from a fresh launch. Stops at the first step it cannot reach, and says why. */
/** A flow's steps as walked; `stopped` when a newer version waited and the walk ended before its last step. */
export type Walked = StepCapture[] & { stopped?: true };

export async function walkFlow(sim: Simulator, map: ScreenMap, flow: MapFlow, coverage?: { app: string; root: string }, stop?: () => boolean): Promise<Walked> {
  if (!map.app.bundleId) throw new Error('The map needs "app.bundleId" before flows can be walked.');
  // One set of counters for the whole walk: a step is drawn by everything that ran on the way to it.
  const counters = coverage ? profile() : undefined;
  try {
    return await walk(sim, map, flow, coverage, counters, stop);
  } finally {
    counters?.done();
  }
}

async function walk(sim: Simulator, map: ScreenMap, flow: MapFlow, coverage: { app: string; root: string } | undefined, counters: ReturnType<typeof profile> | undefined, stop?: () => boolean): Promise<Walked> {
  await sim.launch(map.app.bundleId!, { ...(map.app.launch ?? {}), ...(counters ? { env: counters.env } : {}) });
  const ranSoFar = async () => (counters && coverage ? await counters.read(coverage.app, coverage.root) : undefined);
  const captures: StepCapture[] = [];
  let current = await sim.capture(1500);

  for (const [stepIndex, step] of flow.steps.entries()) {
    // A newer version waits: the walk goes no further, and none of it is filed (its flows are walked for that one).
    if (stepIndex > 0 && stop?.()) return Object.assign(captures, { stopped: true as const });
    const screen = map.screens.find((s) => s.id === step.screen);
    const title = `${flow.title}: ${screen?.title ?? step.screen}`;
    const subject: FrameSubject = { screenId: step.screen, ...(step.state ? { stateId: step.state } : {}), flowId: flow.id, stepIndex };
    if (step.tap) {
      const pattern = step.tap;
      let target = pick(current.regions, pattern);
      // Not on screen: it may be further down. Scroll a few times and look again.
      for (let scrolls = 0; !target && scrolls < 5; scrolls++) {
        const before = fingerprint(current.elements);
        await sim.scrollDown();
        current = await sim.capture(400);
        target = pick(current.regions, pattern);
        if (fingerprint(current.elements) === before) break; // Nothing moved: there is no further down.
      }
      if (!target) {
        const ran = await ranSoFar();
        captures.push({ ...current, subject, title, problem: `Nothing on screen matches "${pattern}".`, ...(ran ? { ran } : {}) });
        break;
      }
      const before = fingerprint(current.regions);
      await sim.tap(target.frame, current.screen);
      if (step.type) {
        await new Promise((resolve) => setTimeout(resolve, 600)); // Let the field take focus.
        await sim.type(step.type);
      }
      let next = await sim.capture();
      if (fingerprint(next.regions) === before && sim.mine() && (await sim.repairInput())) {
        // The tap changed nothing because the Device Hub had cut input since the boot: repaired, so serve-sim is attached
        // again (the repair stopped it) and the flow is replayed up to here.
        await sim.ready();
        return walkFlow(sim, map, flow, coverage, stop);
      }
      if (fingerprint(next.regions) === before) {
        const ran = await ranSoFar();
        captures.push({ ...next, subject, title, problem: `Tapping "${pattern}" changed nothing.`, ...(ran ? { ran } : {}) });
        break;
      }
      current = next;
    }
    const ran = await ranSoFar();
    captures.push({ ...current, subject, title, ...(ran ? { ran } : {}) });
  }
  return captures;
}

/** The first element, top to bottom, whose identifier matches. */
function pick(regions: ElementRegion[], pattern: string): ElementRegion | undefined {
  return regions
    .filter((r) => r.identifier && matchesElement(pattern, r.identifier))
    .sort((a, b) => a.frame.y - b.frame.y || a.frame.x - b.frame.x)[0];
}

/** Walks every flow and logs one frame per step, attached to the lane's newest version. */
export async function captureFlows(store: Store, lane: Lane, map: ScreenMap, sim: Simulator, coverage?: { records: Records; app: string }, capturedVersion?: Id, stop?: () => boolean): Promise<{ frames: Id[]; problems: string[] }> {
  const versionId = capturedVersion ?? store.state.laneVersions[lane.id]?.at(-1);
  if (!versionId) throw new Error('The lane has no version to attach stills to.');
  return sim.queue.run(async () => {
    await sim.ready();
    const problems: string[] = [];
    const stills = new Stills(store, lane, versionId);
    for (const appearance of captureAppearances(map)) await withAppearance(sim, appearance, async () => {
    for (const flow of map.flows) {
      if (stop?.()) break;
      let steps: Walked;
      try {
        steps = await walkFlow(sim, map, flow, coverage && { app: coverage.app, root: lane.repoRoot }, stop);
      } catch (error) {
        // One flow that cannot be walked does not take the others down with it.
        problems.push(`Flow "${flow.id}" could not be walked: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
        continue;
      }
      // Stopped for a newer version: half a flow is not filed as the whole (the canvas shows each step of a flow on its
      // own, so the row would mix two versions). The newer version's round walks it.
      if (steps.stopped) break;
      const tree = own(store.state.versions, versionId)?.tree;
      for (const [stepIndex, planned] of flow.steps.entries()) {
        // Keep what ran for each step. A step the walk never got to keeps what had run where the walk stopped:
        // it is tried again when that code changes, not at every change.
        const key = subjectKey({ screenId: planned.screen, flowId: flow.id, stepIndex, appearance });
        const reached = steps.find((s) => s.subject.stepIndex === stepIndex && !s.problem) ?? steps.find((s) => s.problem);
        if (coverage && tree && reached?.ran) coverage.records.put(key, tree, reached.ran);
        else coverage?.records.drop(key);
      }
      for (const step of steps) {
        if (step.problem) problems.push(`Flow "${flow.id}", step ${(step.subject.stepIndex ?? 0) + 1}: ${step.problem}`);
        const sourceFile = map.screens.find((s) => s.id === step.subject.screenId)?.source;
        stills.add({ subject: { ...step.subject, appearance }, source: 'flow', title: step.title, png: step.png, screen: step.screen, regions: step.regions, ...(sourceFile ? { sourceFile } : {}) });
      }
    }
    });
    const frames = await stills.done();
    return { frames, problems };
  });
}

