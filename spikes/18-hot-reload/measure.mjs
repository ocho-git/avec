// Times save -> new pixels for one kind of edit, several runs.
//   node measure.mjs <label> <file> <regex> <replacement-with-{n}> <runs> [region x,y,w,h in pixels]
// Each run writes the replacement with a new {n}, so every run is a real change. Pixels are polled with
// `simctl io screenshot` and compared with the picture from before the save.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sharp = require('../../node_modules/sharp');
const here = new URL('.', import.meta.url).pathname;
const sim = readFileSync(here + 'build/sim-main.txt', 'utf8').trim();
const [label, file, pattern, replacement, runsArg, regionArg] = process.argv.slice(2);
const runs = Number(runsArg ?? 5);
const region = regionArg ? regionArg.split(',').map(Number) : undefined;
let shots = 0, slowest = 0;
const shot = async () => {
  const s0 = Date.now(); shots++;
  const path = here + 'out/poll.png';
  execFileSync('xcrun', ['simctl', 'io', sim, 'screenshot', path], { stdio: 'ignore' });
  let img = sharp(path);
  if (region) img = img.extract({ left: region[0], top: region[1], width: region[2], height: region[3] });
  slowest = Math.max(slowest, Date.now() - s0);
  return (await img.raw().toBuffer({ resolveWithObject: true })).data;
};
const diff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) n++; return n; };
const events = () => readFileSync(here + 'out/reload.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const results = [];
for (let r = 1; r <= runs; r++) {
  await new Promise((s) => setTimeout(s, 1500));
  const before = await shot();
  const noise = diff(before, await shot());
  const src = readFileSync(file, 'utf8');
  const next = src.replace(new RegExp(pattern), replacement.replaceAll('{n}', String(Date.now() % 100000)).replaceAll('{r}', String(r % 2)));
  if (next === src) throw new Error('pattern did not match');
  const t0 = Date.now() / 1000;
  writeFileSync(file, next);
  let pixels, changed = 0; shots = 0; slowest = 0;
  while (Date.now() / 1000 - t0 < 25) {
    const now = await shot();
    changed = diff(before, now);
    if (changed > Math.max(50, noise * 3)) { pixels = Date.now() / 1000 - t0; break; }
  }
  await new Promise((s) => setTimeout(s, 300));
  const ev = events().filter((e) => e.t >= t0);
  const at = (name) => { const e = ev.find((x) => x.event === name); return e ? +(e.t - t0).toFixed(2) : null; };
  const row = { label, run: r, compiled: at('compiled'), reloaded: at('reloaded'), pixels: pixels ? +pixels.toFixed(2) : null, changedPixels: changed, noise, shots, slowestShotMs: slowest, other: ev.filter((e) => !['compiling', 'compiled', 'reloaded', 'patched'].includes(e.event)).map((e) => `${e.event}: ${(e.detail ?? '').slice(0, 160)}`) };
  console.log(JSON.stringify(row));
  appendFileSync(here + 'out/measure.jsonl', JSON.stringify(row) + '\n');
  results.push(row);
}
