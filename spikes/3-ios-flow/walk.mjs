// Spike 3: walk one flow in the simulator. Per step: a screenshot and the accessibility tree.
// Needs serve-sim running for the device (see spikes/4-serve-sim): node walk.mjs <udid> [port]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const [udid, port = '3210'] = process.argv.slice(2);
const out = new URL('./out/flow/', import.meta.url).pathname;
const serveSim = new URL('../4-serve-sim/node_modules/.bin/serve-sim', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const flat = (nodes, acc = []) => { for (const n of nodes) { acc.push(n); flat(n.children ?? [], acc); } return acc; };
async function tree() {
  const t0 = performance.now();
  const raw = await (await fetch(`http://127.0.0.1:${port}/helper/${udid}/ax`)).json();
  const [app, ...rest] = flat(raw);
  return {
    ms: Math.round(performance.now() - t0),
    screen: app.frame,
    elements: rest.map((n) => ({ type: n.type, label: n.AXLabel, id: n.AXUniqueId, value: n.AXValue, enabled: n.enabled, frame: n.frame })),
  };
}
function tap(screen, frame) {
  const x = (frame.x + frame.width / 2) / screen.width, y = (frame.y + frame.height / 2) / screen.height;
  execFileSync(serveSim, ['tap', '-d', udid, x.toFixed(4), y.toFixed(4)]);
}
const steps = [];
async function capture(name, action) {
  await sleep(1500); // let the push or sheet animation settle
  const n = steps.length;
  const t0 = performance.now();
  execFileSync('xcrun', ['simctl', 'io', udid, 'screenshot', `${out}step-${n}.png`], { stdio: 'ignore' });
  const shotMs = Math.round(performance.now() - t0);
  const t = await tree();
  const step = { n, name, action, image: `step-${n}.png`, screen: t.screen, shotMs, treeMs: t.ms, elements: t.elements };
  steps.push(step);
  console.log(`step ${n} ${name}: ${t.elements.length} elements, ${t.elements.filter((e) => e.id).length} with identifiers, screenshot ${shotMs} ms, tree ${t.ms} ms`);
  return step;
}
const byId = (step, prefix) => {
  const el = step.elements.find((e) => e.id?.startsWith(prefix) && e.type === 'Button');
  if (!el) throw new Error(`no element ${prefix} in step ${step.name}`);
  return el;
};

let s = await capture('Nearby list', 'launch');
const row = byId(s, 'NearbySheet.incidentRow.');
tap(s.screen, row.frame);
s = await capture('Incident detail', `tap ${row.id}`);
tap(s.screen, byId(s, 'SheetHeader.backButton').frame);
s = await capture('Back on the list', 'tap SheetHeader.backButton');
tap(s.screen, byId(s, 'NearbySheet.menuButton').frame);
s = await capture('Menu', 'tap NearbySheet.menuButton');

writeFileSync(`${out}flow.json`, JSON.stringify({ udid, capturedAt: new Date().toISOString(), steps }, null, 1));
console.log(`wrote ${out}flow.json`);
