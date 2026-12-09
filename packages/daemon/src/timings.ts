// How long Avec's work takes, so a change to it can be measured: every round after a turn, every tool call an agent
// waits on, and the steps inside them (the copy, the reload or build, previews, stills, flows, and each wait for a
// queue). One quiet line per job in the daemon log, and a summary on /health for `avec status`.
//
// A job's steps are found through the async context: code deep in a build or a queue says `step('build', ...)` and
// the time lands on whichever job it runs for, with nothing passed down. Outside a job a step costs nothing.
import { AsyncLocalStorage } from 'node:async_hooks';

/** What a job was: a round after a turn, an agent's tool call, the exact stills after a round, a web round. */
export type JobKind = 'round' | 'web' | 'exact' | 'build_app' | 'capture_screens' | 'turn';

export interface Job {
  kind: JobKind;
  laneId: string;
  versionId?: string;
  startedAt: number;
  /** Set when it ended. */
  ms?: number;
  /** Milliseconds per step, summed when a step runs more than once. Waits end in `-wait`. */
  steps: Record<string, number>;
  outcome?: string;
  /** Free words: why it ended so, how many stills. */
  note?: string;
}

/** Things Avec said to an agent or a thread that cost it time: each is counted, and each should stay at zero. */
export type Told = 'retry' | 'wait' | 'woken' | 'stop-blocked' | 'build-failed-note';

const context = new AsyncLocalStorage<{ job: Job; timings: Timings }>();

/** Runs `work` as step `name` of the job it is part of, if any; returns what `work` returns. */
export async function step<T>(name: string, work: () => Promise<T> | T): Promise<T> {
  const at = context.getStore();
  if (!at || at.job.ms !== undefined) return work();
  const started = performance.now();
  try {
    return await work();
  } finally {
    at.job.steps[name] = Math.round((at.job.steps[name] ?? 0) + performance.now() - started);
  }
}

/** Adds `ms` to step `name` of the current job (for a wait measured elsewhere). */
export function addStep(name: string, ms: number): void {
  const at = context.getStore();
  if (!at || at.job.ms !== undefined || ms < 1) return;
  at.job.steps[name] = Math.round((at.job.steps[name] ?? 0) + ms);
}

/** The job the caller runs for, if any. */
export function currentJob(): Job | undefined {
  return context.getStore()?.job;
}

const median = (values: number[]): number | undefined => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2);
};

export class Timings {
  /** The last jobs, newest last. */
  readonly jobs: Job[] = [];
  readonly told: Record<Told, number> = { retry: 0, wait: 0, woken: 0, 'stop-blocked': 0, 'build-failed-note': 0 };
  /** How many jobs are kept for the summary. */
  keep = 300;
  /** Where lines go; the daemon log by default. Tests put a stand-in here. */
  log: (line: string) => void = (line) => console.log(line);

  /** Runs `work` as a job of its own: its steps, its time, one line when it ends. */
  async job<T>(kind: JobKind, laneId: string, versionId: string | undefined, work: (job: Job) => Promise<T>, outcome?: (result: T) => string | undefined): Promise<T> {
    const job: Job = { kind, laneId, ...(versionId ? { versionId } : {}), startedAt: Date.now(), steps: {} };
    try {
      const result = await context.run({ job, timings: this }, () => work(job));
      this.end(job, job.outcome ?? outcome?.(result) ?? 'ok');
      return result;
    } catch (error) {
      this.end(job, job.outcome ?? 'failed', job.note ?? (error instanceof Error ? error.message.split('\n')[0] : String(error)));
      throw error;
    }
  }

  end(job: Job, outcome: string, note?: string): void {
    if (job.ms !== undefined) return;
    job.ms = Date.now() - job.startedAt;
    job.outcome = outcome;
    if (note && !job.note) job.note = note.slice(0, 200);
    this.jobs.push(job);
    if (this.jobs.length > this.keep) this.jobs.splice(0, this.jobs.length - this.keep);
    this.log(`${new Date().toISOString()} timing ${JSON.stringify({ kind: job.kind, lane: job.laneId, ...(job.versionId ? { version: job.versionId } : {}), ms: job.ms, outcome, steps: job.steps, ...(job.note ? { note: job.note } : {}) })}`);
  }

  /** Counts something said to an agent that made it wait, retry or wake. */
  tell(what: Told): void {
    this.told[what]++;
  }

  /** What /health says: per kind of job, how many, their median and slowest time, the median of each step. */
  /**
   * Counts and times by kind of job and step, for `/health`, which anyone on this Mac may read: never a lane, path or
   * version, and only names of the fixed shape Avec gives its jobs and steps.
   */
  summary(): { jobs: Record<string, { count: number; medianMs?: number; maxMs?: number; steps: Record<string, number> }>; told: Record<Told, number> } {
    const jobs: Record<string, { count: number; medianMs?: number; maxMs?: number; steps: Record<string, number> }> = {};
    const plain = (name: string) => /^[a-z][a-z_-]{0,31}$/.test(name);
    for (const kind of new Set(this.jobs.map((j) => j.kind).filter(plain))) {
      const mine = this.jobs.filter((j) => j.kind === kind);
      const names = new Set(mine.flatMap((j) => Object.keys(j.steps)).filter(plain));
      const steps: Record<string, number> = {};
      for (const name of names) steps[name] = median(mine.map((j) => j.steps[name] ?? 0))!;
      jobs[kind] = { count: mine.length, medianMs: median(mine.map((j) => j.ms!)), maxMs: Math.max(...mine.map((j) => j.ms!)), steps };
    }
    return { jobs, told: { ...this.told } };
  }
}

/** What `avec status` says of the summary: one line per kind of job seen, and what agents were told. Empty if none. */
export function timingLines(summary: ReturnType<Timings['summary']> | undefined): string[] {
  if (!summary) return [];
  const names: Record<string, string> = { round: 'Rounds after turns', web: 'Web rounds', exact: 'Exact-still passes', build_app: 'build_app calls', capture_screens: 'capture_screens calls', turn: 'Woken turns' };
  const s = (ms: number | undefined) => (ms === undefined ? '?' : `${(ms / 1000).toFixed(1)} s`);
  const lines = Object.entries(summary.jobs).map(([kind, j]) => {
    const slow = Object.entries(j.steps).filter(([, ms]) => ms >= 50).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, ms]) => `${name} ${s(ms)}`).join(', ');
    return `${names[kind] ?? kind}: ${j.count}, median ${s(j.medianMs)}, slowest ${s(j.maxMs)}${slow ? ` (median ${slow})` : ''}.`;
  });
  const told = Object.entries(summary.told).filter(([, n]) => n > 0).map(([what, n]) => `${what} ${n}`);
  if (told.length) lines.push(`Agents held up by Avec: ${told.join(', ')}.`);
  return lines;
}
