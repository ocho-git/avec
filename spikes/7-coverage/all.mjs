// Spike 7: run every preview state of the map once in the coverage build, then say what a change would retake.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const udid = process.argv[2];
const root = process.env.AVEC_TESTBED ?? join(homedir(), 'Developer/zwaailicht-avec');
const map = JSON.parse(readFileSync(join(root, '.avec/map.json'), 'utf8'));
const states = map.screens.flatMap((s) => s.states.filter((st) => st.preview).map((st) => ({ key: `${s.id}/${st.id}`, screen: s, label: `${s.id}-${st.id}`, preview: st.preview })));
const t0 = Date.now();
if (!process.argv.includes('--reuse')) {
  for (const st of states) process.stdout.write(execFileSync('node', [join(import.meta.dirname, 'run.mjs'), udid, st.label, st.preview.file, st.preview.name], { encoding: 'utf8' }).split('\n')[0] + '\n');
  console.log(`all ${states.length} states in ${Math.round((Date.now() - t0) / 1000)} s`);
}
// function -> states that ran it; file -> states that ran anything in it
const byFunction = new Map(), byFile = new Map();
for (const st of states) {
  for (const f of JSON.parse(readFileSync(join(import.meta.dirname, 'out', st.label, 'ran.json'), 'utf8'))) {
    const id = `${f.file}:${f.name}`;
    byFunction.set(id, (byFunction.get(id) ?? new Set()).add(st.key));
    byFile.set(f.file, (byFile.get(f.file) ?? new Set()).add(st.key));
  }
}
const oldRule = (file) => {
  const owners = map.screens.filter((s) => s.source === file);
  return owners.length ? owners.reduce((n, s) => n + s.states.length, 0) : states.length;
};
console.log('\nA change somewhere in one file retakes (states of 30):   by what ran | by the rule in use today');
const files = execFileSync('git', ['ls-files', '--', 'ios/Zwaailicht/*.swift'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
let sumRan = 0, sumOld = 0;
for (const file of files) {
  const ran = byFile.get(file)?.size ?? 0;
  sumRan += ran; sumOld += oldRule(file);
  console.log(`  ${file.replace('ios/Zwaailicht/', '').padEnd(36)} ${String(ran).padStart(2)} | ${oldRule(file)}`);
}
console.log(`  average over ${files.length} files: ${(sumRan / files.length).toFixed(1)} | ${(sumOld / files.length).toFixed(1)}`);
const sizes = [...byFunction.values()].map((s) => s.size).sort((a, b) => a - b);
const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
console.log(`\nA change to one function that ran in at least one still (${sizes.length} of them) retakes ${mean.toFixed(1)} states on average, median ${sizes[sizes.length >> 1]}; ${sizes.filter((n) => n === states.length).length} functions ran in every still.`);

// The turns already in the lane's log: what each would have retaken.
const dbFile = join(homedir(), 'Library/Application Support/Avec/canvas.sqlite');
if (existsSync(dbFile)) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const rows = db.prepare("select op from log where json_extract(op,'$.type')='version.created' and json_extract(op,'$.version.kind')='turn'").all();
  console.log(`\nThe ${rows.length} agent turns in the log:   files | by what ran | today's rule`);
  let a = 0, b = 0;
  for (const row of rows) {
    const version = JSON.parse(row.op).version;
    const changed = version.files.map((f) => f.path).filter((p) => !/(^|\/)(\.avec\/|docs\/)|\.(md|txt)$/.test(p));
    const ran = new Set(changed.flatMap((p) => [...(byFile.get(p) ?? [])]));
    const old = changed.some((p) => !map.screens.some((s) => s.source === p)) ? states.length : new Set(changed.flatMap((p) => map.screens.filter((s) => s.source === p).flatMap((s) => s.states.map((st) => `${s.id}/${st.id}`)))).size;
    a += ran.size; b += old;
    console.log(`  v${version.n}: ${changed.map((p) => p.split('/').at(-1)).join(', ') || '(nothing that shows)'}   ${ran.size} | ${old}`);
  }
  console.log(`  total stills: ${a} | ${b}`);
}
writeFileSync(join(import.meta.dirname, 'out', 'by-file.json'), JSON.stringify(Object.fromEntries([...byFile].map(([k, v]) => [k, [...v]])), null, 1));
