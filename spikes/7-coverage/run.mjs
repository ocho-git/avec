// Spike 7: what code ran while one still was drawn?
// Launches one preview in the coverage build of the preview host, lets it draw, ends it, and lists the
// functions of the app's own source that ran. Usage: node run.mjs <udid> <label> <previewFile> <previewName>
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const [udid, label, previewFile, previewName] = process.argv.slice(2);
const root = process.env.AVEC_TESTBED ?? join(homedir(), 'Developer/zwaailicht-avec');
const derived = join(homedir(), 'Library/Application Support/Avec/derived/spike7-coverage');
const app = join(derived, 'Build/Products/Debug-iphonesimulator/ZwaailichtPreviewHost.app');
const out = join(import.meta.dirname, 'out', label);
const sh = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 500_000_000, ...options });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const t0 = Date.now();
// %c: the counters are kept in the file as the app runs, so nothing is lost when the app is ended from outside.
sh('xcrun', ['simctl', 'launch', '--terminate-running-process', udid, 'com.ocho.zwaailicht.previewhost', '-previewFile', previewFile, '-previewName', previewName, '-avecNow', '2026-01-15T09:41:00+01:00'], {
  env: { ...process.env, SIMCTL_CHILD_LLVM_PROFILE_FILE: join(out, 'run-%c.profraw') },
});
await sleep(2500);
sh('xcrun', ['simctl', 'io', udid, 'screenshot', join(out, 'still.png')], { stdio: 'pipe' });
sh('xcrun', ['simctl', 'terminate', udid, 'com.ocho.zwaailicht.previewhost']);
const t1 = Date.now();
const raws = readdirSync(out).filter((f) => f.endsWith('.profraw'));
if (!raws.length) throw new Error('No profile was written.');
sh('xcrun', ['llvm-profdata', 'merge', '-sparse', ...raws.map((f) => join(out, f)), '-o', join(out, 'run.profdata')]);
// Debug builds keep the app's code in a dylib beside a small launcher.
const objects = ['ZwaailichtPreviewHost.debug.dylib', 'ZwaailichtPreviewHost'].map((f) => join(app, f)).filter(existsSync);
const json = JSON.parse(sh('xcrun', ['llvm-cov', 'export', '-format=text', `-instr-profile=${join(out, 'run.profdata')}`, objects[0], ...objects.slice(1).flatMap((o) => ['-object', o])]));
const t2 = Date.now();
const functions = json.data[0].functions.filter((f) => f.filenames.some((n) => n.startsWith(root)));
const ran = functions.filter((f) => f.count > 0);
const byFile = new Map();
for (const f of functions) {
  const file = f.filenames[0].slice(root.length + 1);
  const entry = byFile.get(file) ?? { all: 0, ran: 0 };
  entry.all++;
  if (f.count > 0) entry.ran++;
  byFile.set(file, entry);
}
writeFileSync(join(out, 'ran.json'), JSON.stringify(ran.map((f) => ({ file: f.filenames[0].slice(root.length + 1), name: f.name, line: f.regions[0]?.[0], count: f.count })), null, 1));
console.log(`${label}: ${ran.length} of ${functions.length} functions ran; still in ${t1 - t0} ms, profile read in ${t2 - t1} ms`);
for (const [file, e] of [...byFile].sort()) if (e.ran) console.log(`  ${file.replace('ios/Zwaailicht/', '').padEnd(36)} ${String(e.ran).padStart(3)} of ${e.all}`);
console.log(`  files with nothing run: ${[...byFile].filter(([, e]) => !e.ran).map(([f]) => f.split('/').at(-1)).join(', ')}`);
