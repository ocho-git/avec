// Not a test: captures one preview of the preview host as a tall still and writes it to a file.
//   node packages/daemon/test/manual-tall.ts <udid> <host bundle id> <preview file> <preview name> <out.png> [serve-sim port]
import { writeFileSync } from 'node:fs';
import { Simulator } from '../src/capture/simulator.ts';
import { captureTall } from '../src/capture/tall.ts';

const [udid = '', bundle = '', file = '', name = '', out = 'tall.png', port = '3300'] = process.argv.slice(2);
const sim = new Simulator(udid, Number(port));
await sim.ready();
await sim.simctl('launch', '--terminate-running-process', udid, bundle, '-previewFile', file, '-previewName', name, '-avecNow', '2026-01-15T09:41:00+01:00');
const started = Date.now();
const shot = await captureTall(sim);
writeFileSync(out, shot.png);
const height = shot.png.readUInt32BE(20) / (shot.png.readUInt32BE(16) / shot.screen.width);
console.log(`${name}: ${shot.screen.width} x ${Math.round(height)} pt (screen is ${shot.screen.height}), pinned ${JSON.stringify(shot.pinned ?? null)}, ${shot.regions.length} regions, ${((Date.now() - started) / 1000).toFixed(1)} s`);
const lowest = [...shot.regions].sort((a, b) => b.frame.y - a.frame.y).slice(0, 3).map((r) => `${r.identifier ?? r.label} @ ${Math.round(r.frame.y)}`);
console.log('lowest regions:', lowest.join('; '));
process.exit(0); // The simulator's input socket would keep the process alive.
