// Timings: a job's steps land on it through the async context, queue waits included; nothing outside a job is counted.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Queue } from '../src/capture/simulator.ts';
import { startDaemon } from '../src/server.ts';
import { addStep, currentJob, step, timingLines, Timings } from '../src/timings.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('steps deep inside a job are added to that job, summed when repeated, and logged as one line when it ends', async () => {
  const timings = new Timings();
  const lines: string[] = [];
  timings.log = (line) => lines.push(line);
  const deep = () => step('build', () => sleep(20));
  await timings.job('round', 'lane_a', 'v1', async () => {
    await deep();
    await deep();
    await step('previews', () => sleep(5));
    addStep('lane-wait', 7);
  });
  const [job] = timings.jobs;
  assert.equal(job!.kind, 'round');
  assert.ok(job!.steps.build! >= 38, `build summed: ${job!.steps.build}`);
  assert.ok(job!.steps.previews! >= 4);
  assert.equal(job!.steps['lane-wait'], 7);
  assert.equal(job!.outcome, 'ok');
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, / timing \{"kind":"round","lane":"lane_a","version":"v1","ms":\d+,"outcome":"ok","steps":\{/);
});

test('outside any job a step only runs its work, and two jobs at once keep their own steps', async () => {
  const timings = new Timings();
  timings.log = () => undefined;
  assert.equal(await step('build', () => 3), 3);
  assert.equal(currentJob(), undefined);
  await Promise.all([
    timings.job('round', 'a', undefined, () => step('build', () => sleep(30))),
    timings.job('build_app', 'b', undefined, () => step('reload', () => sleep(5))),
  ]);
  const a = timings.jobs.find((j) => j.laneId === 'a')!, b = timings.jobs.find((j) => j.laneId === 'b')!;
  assert.deepEqual(Object.keys(a.steps), ['build']);
  assert.deepEqual(Object.keys(b.steps), ['reload']);
});

test('the time a job waits for its turn in a queue is a step of that job, named after the queue', async () => {
  const timings = new Timings();
  timings.log = () => undefined;
  const queue = new Queue('simulator');
  const first = timings.job('round', 'a', undefined, () => queue.run(() => sleep(40)));
  const second = timings.job('build_app', 'a', undefined, () => queue.run(() => sleep(1)));
  await Promise.all([first, second]);
  const waited = timings.jobs.find((j) => j.kind === 'build_app')!.steps['simulator-wait'] ?? 0;
  assert.ok(waited >= 30, `waited ${waited} ms behind the round`);
  assert.equal(timings.jobs.find((j) => j.kind === 'round')!.steps['simulator-wait'], undefined, 'the first in line waits for nothing');
});

test('a job that throws ends as failed with the first line of why, and what an agent was told is counted', async () => {
  const timings = new Timings();
  timings.log = () => undefined;
  await assert.rejects(timings.job('round', 'a', undefined, async () => { throw new Error('The app did not build.\nerror: x'); }));
  assert.equal(timings.jobs[0]!.outcome, 'failed');
  assert.equal(timings.jobs[0]!.note, 'The app did not build.');
  timings.tell('retry');
  timings.tell('retry');
  const summary = timings.summary();
  assert.equal(summary.told.retry, 2);
  assert.equal(summary.jobs.round!.count, 1);
  const lines = timingLines(summary);
  assert.match(lines[0]!, /^Rounds after turns: 1, median /);
  assert.match(lines.at(-1)!, /Agents held up by Avec: retry 2\./);
  assert.deepEqual(timingLines(undefined), []);
});

test('/health carries the summary', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-timings-'));
  const daemon = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    daemon.timings.log = () => undefined;
    await daemon.timings.job('round', 'lane_x', undefined, () => step('copy', () => sleep(2)));
    const health = await (await fetch(`http://127.0.0.1:${daemon.port}/health`)).json() as { timings: { jobs: Record<string, { count: number }> } };
    assert.equal(health.timings.jobs.round!.count, 1);
  } finally {
    await daemon.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('the summary /health gives says nothing of lanes, paths or versions', async () => {
  const timings = new Timings();
  timings.log = () => undefined;
  await timings.job('round', 'lane-secret-id', 'version-secret-id', async () => { addStep('build', 5); addStep('/Users/someone/Project', 3); });
  const text = JSON.stringify(timings.summary());
  assert.ok(!/secret|Users|someone/.test(text), text);
  assert.ok(text.includes('"build"'));
});
