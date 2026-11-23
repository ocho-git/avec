// Not a test: walks the flows of a repo's `.avec/map.json` in a simulator and logs the frames.
//   AVEC_HOME=<scratch> node packages/daemon/test/manual-walk.ts <repo> <udid> [serve-sim port]
import { currentFrames } from '@avec/protocol';
import { captureFlows, readMap } from '../src/capture/flows.ts';
import { Simulator } from '../src/capture/simulator.ts';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';

const [repo = '.', udid = '', port = '3211'] = process.argv.slice(2);
const store = new Store();
const lane = new Lanes(store).register(repo, 'p_local');
const read = readMap(lane.repoRoot);
if (!read || 'problems' in read) throw new Error(read ? read.problems.join('\n') : 'No .avec/map.json in that repo.');
const started = Date.now();
const result = await captureFlows(store, lane, read.map, new Simulator(udid, Number(port)));
console.log(`${result.frames.length} frames in ${((Date.now() - started) / 1000).toFixed(1)} s`);
for (const problem of result.problems) console.log(`problem: ${problem}`);
for (const frame of currentFrames(store.state, lane.id)) {
  console.log(`${frame.title.padEnd(34)} ${frame.image.width}x${frame.image.height}@${frame.image.scale}  ${frame.regions.length} regions, ${frame.regions.filter((r) => r.identifier).length} ours  ${store.imagePath(frame.image.hash)}`);
}
store.close();
