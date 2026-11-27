// Turns the spike captures into a fixture: a log the canvas replays, and a folder of images
// named by the hash of their bytes. Run with `npm run fixture -w @avec/canvas`.
//
// Sources (git-ignored, written by spike 3):
//   spikes/3-ios-flow/out/flow/flow.json + step-N.png   one walked flow, with the element tree per step
//   spikes/3-ios-flow/out/previews-2/*.png + .json       one still per #Preview, with name, file and line
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  replay, validateMap,
  type ElementRegion, type Frame, type Lane, type LogEntry, type Op, type Rect, type ScreenMap, type StoredImage, type Version,
} from '@avec/protocol';
import { thumbnailWidths } from '@avec/protocol';
import { clipToScreen } from '../src/regions.ts';
import { hashOf, IMAGE_DIR, LOG_FILE, OUT_DIR, pngSize, readImage } from './store.ts';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FLOW_DIR = join(repo, 'spikes/3-ios-flow/out/flow');
const PREVIEW_DIR = join(repo, 'spikes/3-ios-flow/out/previews-2');

const exists = (path: string) => stat(path).then(() => true, () => false);

if (process.argv.includes('--if-missing') && (await exists(LOG_FILE))) process.exit(0);

if (!(await exists(join(FLOW_DIR, 'flow.json'))) || !(await exists(PREVIEW_DIR))) {
  console.log('No spike captures found in spikes/3-ios-flow/out, so no fixture was written. The canvas will open empty.');
  process.exit(0);
}

interface FlowStep {
  n: number;
  name: string;
  action: string;
  image: string;
  screen: Rect;
  elements: { type: string; label: string | null; id: string | null; value: string | null; frame: Rect }[];
}
interface FlowFile {
  capturedAt: string;
  steps: FlowStep[];
}
interface PreviewSidecar {
  display_name: string;
  /** The Swift file ID, e.g. `Zwaailicht/SpikePreviews.swift`. */
  group: string;
  context: { preview: { line: number } };
}

const LANE = 'zwaailicht';
const VERSION = 'zwaailicht-v1';
const FLOW = 'browse-nearby';
/** iOS simulator stills are three pixels per point. */
const SCALE = 3;

// The map the agent would keep in `.avec/map.json`, written by hand for the spike's nine stills.
const map: ScreenMap = {
  version: 1,
  app: { name: 'Zwaailicht', project: 'ios/Zwaailicht.xcodeproj', scheme: 'Zwaailicht' },
  screens: [
    { id: 'NearbySheet', title: 'Nearby', source: 'ios/Zwaailicht/Views/NearbySheet.swift', states: [{ id: 'default', title: 'Default' }] },
    { id: 'IncidentDetail', title: 'Incident detail', states: [{ id: 'default', title: 'Default', preview: { file: 'Zwaailicht/SpikePreviews.swift', name: 'Incident detail' } }] },
    { id: 'Menu', title: 'Menu', states: [{ id: 'default', title: 'Default', preview: { file: 'Zwaailicht/SpikePreviews.swift', name: 'Menu' } }] },
    { id: 'VehicleTile', title: 'Vehicle tile', states: [{ id: 'default', title: 'Default', preview: { file: 'Zwaailicht/SpikePreviews.swift', name: 'Vehicle tile' } }] },
    { id: 'AlertRow', title: 'Alert row', states: [{ id: 'default', title: 'Default', preview: { file: 'Zwaailicht/SpikePreviews.swift', name: 'Alert row' } }] },
    { id: 'GlassCheck', title: 'Glass check', states: [{ id: 'default', title: 'Default', preview: { file: 'Zwaailicht/SpikePreviews.swift', name: 'Glass check' } }] },
  ],
  transitions: [
    { from: 'NearbySheet', element: 'NearbySheet.incidentRow.*', to: 'IncidentDetail' },
    { from: 'IncidentDetail', element: 'SheetHeader.backButton', to: 'NearbySheet' },
    { from: 'NearbySheet', element: 'NearbySheet.menuButton', to: 'Menu' },
  ],
  flows: [
    {
      id: FLOW,
      title: 'Browse nearby',
      steps: [
        { screen: 'NearbySheet' },
        { screen: 'IncidentDetail', tap: 'NearbySheet.incidentRow.*' },
        { screen: 'NearbySheet', tap: 'SheetHeader.backButton' },
        { screen: 'Menu', tap: 'NearbySheet.menuButton' },
      ],
    },
  ],
};
const problems = validateMap(map);
if (problems.length) throw new Error(`The fixture map is not valid: ${problems.join(' ')}`);

await mkdir(IMAGE_DIR, { recursive: true });

/** Stores an image under its hash and returns its record. */
async function store(path: string): Promise<StoredImage> {
  const bytes = await readFile(path);
  const hash = hashOf(bytes);
  const target = join(IMAGE_DIR, `${hash}.png`);
  if (!(await exists(target))) await copyFile(path, target);
  // Make the scaled copies now, so the first look at the canvas does not wait for them.
  await Promise.all(thumbnailWidths.map((w) => readImage(hash, w)));
  return { hash, ...pngSize(bytes), scale: SCALE };
}

const flow = JSON.parse(await readFile(join(FLOW_DIR, 'flow.json'), 'utf8')) as FlowFile;
const capturedAt = Date.parse(flow.capturedAt);
const frames: Frame[] = [];

// One frame per #Preview. The sidecar has no element tree (accessibility was off), so no regions.
const sidecars = (await readdir(PREVIEW_DIR)).filter((name) => name.endsWith('.json')).sort();
for (const name of sidecars) {
  const sidecar = JSON.parse(await readFile(join(PREVIEW_DIR, name), 'utf8')) as PreviewSidecar;
  const screen = map.screens.find((s) => s.states.some((st) => st.preview?.name === sidecar.display_name && st.preview.file === sidecar.group));
  const state = screen?.states.find((st) => st.preview?.name === sidecar.display_name);
  if (!screen || !state) {
    console.log(`Skipped the preview "${sidecar.display_name}": the map has no state for it.`);
    continue;
  }
  frames.push({
    id: `${VERSION}/screen:${screen.id}/${state.id}`,
    laneId: LANE,
    versionId: VERSION,
    subject: { screenId: screen.id, stateId: state.id },
    source: 'preview',
    title: sidecar.display_name,
    image: await store(join(PREVIEW_DIR, name.replace(/\.json$/, '.png'))),
    regions: [],
    sourceFile: sidecar.group,
    sourceLine: sidecar.context.preview.line,
    capturedAt,
  });
}

// One frame per flow step, with every element that shows on the screen, clipped to it.
for (const step of flow.steps) {
  const mapStep = map.flows[0]!.steps[step.n];
  if (!mapStep) throw new Error(`Flow step ${step.n} is not in the fixture map.`);
  const size = { width: step.screen.width, height: step.screen.height };
  const regions: ElementRegion[] = [];
  for (const el of step.elements) {
    const frame = clipToScreen(el.frame, size);
    if (!frame) continue;
    const region: ElementRegion = { kind: el.type, frame };
    if (el.id) region.identifier = el.id;
    if (el.label) region.label = el.label;
    if (el.value) region.value = el.value;
    regions.push(region);
  }
  const screen = map.screens.find((s) => s.id === mapStep.screen);
  const frame: Frame = {
    id: `${VERSION}/flow:${FLOW}#${step.n}`,
    laneId: LANE,
    versionId: VERSION,
    subject: { screenId: mapStep.screen, flowId: FLOW, stepIndex: step.n },
    source: 'flow',
    title: step.name,
    image: await store(join(FLOW_DIR, step.image)),
    regions,
    capturedAt,
  };
  if (mapStep.state) frame.subject.stateId = mapStep.state;
  if (screen?.source) frame.sourceFile = screen.source;
  frames.push(frame);
}

const lane: Lane = {
  id: LANE,
  title: 'Zwaailicht',
  platform: 'ios',
  repoRoot: process.env.AVEC_TESTBED ?? join(homedir(), 'Developer/zwaailicht'),
  branch: 'avec/spike',
  owner: 'local',
  agent: 'claude',
  createdAt: capturedAt,
};
const version: Version = {
  id: VERSION,
  laneId: LANE,
  n: 1,
  kind: 'turn',
  tree: '0000000000000000000000000000000000000000',
  files: [],
  summary: 'Spike captures: five previews and one walked flow.',
  createdAt: capturedAt,
};

const ops: Op[] = [
  { type: 'lane.registered', lane },
  { type: 'version.created', version },
  { type: 'map.updated', laneId: LANE, versionId: VERSION, map },
  ...frames.map((frame): Op => ({ type: 'frame.captured', frame })),
];
const entries: LogEntry[] = ops.map((op, i) => ({ seq: i + 1, at: capturedAt + i, actor: { kind: 'system' }, op }));

// Prove the log replays before anything reads it.
const state = replay(entries);
await mkdir(OUT_DIR, { recursive: true });
await writeFile(LOG_FILE, JSON.stringify(entries));

const regionCount = frames.reduce((sum, f) => sum + f.regions.length, 0);
console.log(`Fixture: ${entries.length} log entries, ${Object.keys(state.frames).length} frames, ${regionCount} regions, images in ${IMAGE_DIR}.`);
