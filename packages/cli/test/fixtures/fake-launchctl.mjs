#!/usr/bin/env node
// A stand-in for launchctl in tests: bootstrap, kickstart and bootout as launchd does them for one LaunchAgent,
// with its state in FAKE_LAUNCHD. What it starts stays on the stand-in and under the test guard. It never restarts a
// daemon that dies; the real round trip, by hand, checks that (scripts/launchd-round-trip.mjs).
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.FAKE_LAUNCHD;
if (!dir) process.exit(2);
mkdirSync(dir, { recursive: true });
const [command, target, plistPath] = process.argv.slice(2);
appendFileSync(join(dir, 'calls'), `${process.argv.slice(2).join(' ')}\n`);
const label = target?.split('/').pop();
const state = (name) => join(dir, `${name}.json`);
const read = (name) => { try { return JSON.parse(readFileSync(state(name), 'utf8')); } catch { return undefined; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const unxml = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
function parse(text) {
  const strings = (block) => [...block.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => unxml(m[1]));
  const argv = strings(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)[1]);
  const envBlock = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)[1];
  const env = Object.fromEntries([...envBlock.matchAll(/<key>([^<]*)<\/key><string>([^<]*)<\/string>/g)].map((m) => [m[1], unxml(m[2])]));
  const name = unxml(/<key>Label<\/key><string>([^<]*)<\/string>/.exec(text)[1]);
  const out = unxml(/<key>StandardOutPath<\/key><string>([^<]*)<\/string>/.exec(text)[1]);
  return { argv, env, name, out };
}
function start(job) {
  if (job.pid && alive(job.pid)) return;
  const { argv, env, name, out } = parse(readFileSync(job.plist, 'utf8'));
  const log = openSync(out, 'a');
  const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: ['ignore', log, log], env: { ...env, XPC_SERVICE_NAME: name, AVEC_TEST_GUARD: '1', AVEC_LAUNCHCTL: process.env.AVEC_LAUNCHCTL ?? '', FAKE_LAUNCHD: dir } });
  child.unref();
  job.pid = child.pid;
  writeFileSync(state(name), JSON.stringify(job));
}
if (command === 'bootstrap') {
  const { name } = parse(readFileSync(plistPath, 'utf8'));
  if (read(name)) process.exit(37); // Already loaded, as launchd answers.
  const job = { plist: plistPath };
  writeFileSync(state(name), JSON.stringify(job));
  start(job);
} else if (command === 'kickstart') {
  const job = read(label);
  if (!job) process.exit(113);
  start(job);
} else if (command === 'bootout') {
  const job = read(label);
  if (!job) process.exit(113);
  if (job.pid && alive(job.pid)) {
    process.kill(job.pid, 'SIGTERM');
    for (let i = 0; i < 100 && alive(job.pid); i++) await new Promise((r) => setTimeout(r, 50));
    if (alive(job.pid)) process.kill(job.pid, 'SIGKILL');
  }
  rmSync(state(label), { force: true });
} else process.exit(64);
