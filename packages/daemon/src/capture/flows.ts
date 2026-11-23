// Walks the flows of a screen map in the simulator: one picture and one tree per step.
// A flow is stored as steps by element identifier, so it can be replayed here without the model.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  matchesElement, subjectKey, validateMap,
  type CanvasState, type ElementRegion, type Frame, type FrameSubject, type Id, type Lane, type MapFlow, type ScreenMap,
} from '@avec/protocol';
import { compareStills, statusBarPoints } from './diff.ts';
import { newId } from '../ids.ts';
import type { Store } from '../store.ts';
import { fingerprint } from './regions.ts';
import type { ScreenCapture, Simulator } from './simulator.ts';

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
}

/** Walks one flow from a fresh launch. Stops at the first step it cannot reach, and says why. */
export async function walkFlow(sim: Simulator, map: ScreenMap, flow: MapFlow): Promise<StepCapture[]> {
  if (!map.app.bundleId) throw new Error('The map needs "app.bundleId" before flows can be walked.');
  await sim.launch(map.app.bundleId, map.app.launch ?? {});
  const captures: StepCapture[] = [];
  let current = await sim.capture(1500);

  for (const [stepIndex, step] of flow.steps.entries()) {
    const screen = map.screens.find((s) => s.id === step.screen);
    const title = `${flow.title}: ${screen?.title ?? step.screen}`;
    const subject: FrameSubject = { screenId: step.screen, ...(step.state ? { stateId: step.state } : {}), flowId: flow.id, stepIndex };
    if (step.tap) {
      const pattern = step.tap;
      const target = pick(current.regions, pattern);
      if (!target) {
        captures.push({ ...current, subject, title, problem: `Nothing on screen matches "${pattern}".` });
        break;
      }
      const before = fingerprint(current.regions);
      await sim.tap(target.frame, current.screen);
      if (step.type) {
        await new Promise((resolve) => setTimeout(resolve, 600)); // Let the field take focus.
        await sim.type(step.type);
      }
      let next = await sim.capture();
      if (fingerprint(next.regions) === before && (await sim.repairInput())) {
        // The tap changed nothing and input had not been repaired yet: repair, relaunch and replay up to here.
        return walkFlow(sim, map, flow);
      }
      if (fingerprint(next.regions) === before) {
        captures.push({ ...next, subject, title, problem: `Tapping "${pattern}" changed nothing.` });
        break;
      }
      current = next;
    }
    captures.push({ ...current, subject, title });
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
export async function captureFlows(store: Store, lane: Lane, map: ScreenMap, sim: Simulator): Promise<{ frames: Id[]; problems: string[] }> {
  const versionId = store.state.laneVersions[lane.id]?.at(-1);
  if (!versionId) throw new Error('The lane has no version to attach stills to.');
  return sim.queue.run(async () => {
    await sim.ready();
    const frames: Id[] = [], problems: string[] = [];
    for (const flow of map.flows) {
      for (const step of await walkFlow(sim, map, flow)) {
        if (step.problem) problems.push(`Flow "${flow.id}", step ${(step.subject.stepIndex ?? 0) + 1}: ${step.problem}`);
        const frame: Frame = {
          id: newId('f'), laneId: lane.id, versionId, subject: step.subject, source: 'flow', title: step.title,
          image: { hash: store.putImage(step.png), width: step.png.readUInt32BE(16), height: step.png.readUInt32BE(20), scale: step.png.readUInt32BE(16) / step.screen.width },
          regions: step.regions,
          capturedAt: Date.now(),
        };
        const source = map.screens.find((s) => s.id === step.subject.screenId)?.source;
        if (source) frame.sourceFile = source;
        await markChange(store, frame);
        store.append({ kind: 'system' }, { type: 'frame.captured', frame });
        frames.push(frame.id);
      }
    }
    return { frames, problems };
  });
}

/** The newest still of the same subject from an earlier version of the lane, to compare against. */
export function previousFrame(state: CanvasState, frame: Frame): Frame | undefined {
  const key = subjectKey(frame.subject);
  const n = (id: Id) => state.versions[id]?.n ?? 0;
  return Object.values(state.frames)
    .filter((f) => f.laneId === frame.laneId && f.versionId !== frame.versionId && subjectKey(f.subject) === key && n(f.versionId) < n(frame.versionId))
    .sort((a, b) => n(b.versionId) - n(a.versionId) || b.capturedAt - a.capturedAt)[0];
}

/** Sets `frame.change` when the still differs from the same subject in the version before. */
export async function markChange(store: Store, frame: Frame): Promise<void> {
  const before = previousFrame(store.state, frame);
  if (!before || before.image.hash === frame.image.hash) return;
  const beforePath = store.imagePath(before.image.hash), afterPath = store.imagePath(frame.image.hash);
  if (!beforePath || !afterPath) return;
  const found = await compareStills(beforePath, afterPath, frame.image.scale, statusBarPoints);
  if (found.ratio > 0) frame.change = { fromFrameId: before.id, boxes: found.boxes, ratio: found.ratio };
}
