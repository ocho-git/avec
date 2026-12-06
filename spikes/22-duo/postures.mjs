// Spike 22: the iPhone Duo's postures as states of one screen.
//   node postures.mjs <udid> <rounds>
// For each posture: set the hinge with serve-sim, then take screenshots until the picture holds still.
// Prints the time to set the hinge, the time to a settled picture, and the picture's size (which display is lit).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sharp = require('../../node_modules/sharp');
const here = new URL('.', import.meta.url).pathname;
const [udid, roundsArg] = process.argv.slice(2);
const serveSim = here + '../../node_modules/serve-sim/dist/serve-sim.js';
const out = here + 'out'; mkdirSync(out, { recursive: true });
// Display 1 is the outer screen, 3 the inner one (simctl io enumerate; the default screenshot is one fixed display).
const shot = async (path, display) => {
  execFileSync('xcrun', ['simctl', 'io', udid, 'screenshot', `--display=${display}`, path], { stdio: 'ignore', timeout: 20000 });
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
};
const lit = (p) => { let n = 0; for (let i = 0; i < p.data.length; i += 3 * 97) if (p.data[i] + p.data[i + 1] + p.data[i + 2] > 30) n++; return n / (p.data.length / (3 * 97)); };
const same = (a, b) => a.w === b.w && a.h === b.h && Buffer.compare(a.data, b.data) === 0;
const postures = [['closed', 0], ['book', 130], ['open', 180]];
for (let r = 1; r <= Number(roundsArg ?? 5); r++) {
  for (const [name, deg] of postures) {
    const display = deg === 0 ? 1 : 3, other = deg === 0 ? 3 : 1;
    const t0 = performance.now();
    execFileSync(process.execPath, [serveSim, 'fold', String(deg), '-d', udid], { stdio: 'ignore' });
    const t1 = performance.now();
    // Shoot the display that should light for 6 s, then take the first shot that already equals the last one.
    const seen = [];
    while (performance.now() - t0 < 6000) seen.push({ t: performance.now() - t0, p: await shot(`${out}/${name}.png`, display) });
    const last = seen.at(-1).p;
    const first = seen.find((x) => same(x.p, last) && lit(x.p) > 0.05);
    const dark = lit(await shot(`${out}/${name}-other.png`, other)) < 0.05;
    console.log(JSON.stringify({ round: r, posture: name, degrees: deg, foldS: +((t1 - t0) / 1000).toFixed(2), finalPictureS: first ? +(first.t / 1000).toFixed(2) : null, lit: display === 1 ? 'outer' : 'inner', otherDark: dark, litFraction: +lit(last).toFixed(2), shots: seen.length, picture: [last.w, last.h] }));
  }
}
