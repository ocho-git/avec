// A capture round's own copy of its version (docs/FAST-CAPTURE.md, "Rounds from a copy"). A round compiles from Avec's
// copy of the version's tree, never from the live folder, so a chat that keeps editing does not end it: it finishes
// under its own version, and the next round goes to the newest one. One copy per project, updated from one version's
// tree to the next by git (only what changed is written, the rest keeps its times), so builds in it stay incremental
// and hot reload compiles from its paths. Nothing is written into the project or its `.git`.
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import type { Id, Lane } from '@avec/protocol';
import { avecGitAsync, gitForCopy } from './git.ts';
import { ensurePrivateDir, outputsIn, writeGit } from './tree.ts';

const safe = (id: Id) => id.replace(/[^A-Za-z0-9_-]/g, '_');

/** Where a project's round copy lives: Avec's own folder, private to this user. */
export function roundsDir(home: string): string { return join(home, 'rounds'); }

/** Whether a folder is a round copy (and not the live folder, nor a guarded project's approved copy). */
export function isRoundCopy(home: string, at: string): boolean { return at.startsWith(roundsDir(home) + '/'); }

export class RoundCopies {
  readonly home: string;
  #locks = new Map<Id, Promise<unknown>>();
  constructor(home: string) { this.home = home; }

  /** The project's copy folder, whether or not it holds anything yet. */
  dir(laneId: Id): string { return join(roundsDir(this.home), safe(laneId)); }
  #index(laneId: Id): string { return join(roundsDir(this.home), `${safe(laneId)}.index`); }
  #marker(laneId: Id): string { return join(roundsDir(this.home), `${safe(laneId)}.tree`); }

  /** The tree the copy holds now, if it holds one. */
  tree(laneId: Id): string | undefined {
    try { return readFileSync(this.#marker(laneId), 'utf8').trim() || undefined; } catch { return undefined; }
  }

  /** The copy, if it holds a tree: what a round's builds and reloads compile from. */
  ready(laneId: Id): string | undefined { return this.tree(laneId) ? this.dir(laneId) : undefined; }

  /**
   * Brings the copy to `tree` (a version's tree, in Avec's git store of the project) and returns its folder. Only the
   * files that differ are written; files the project ignores (and that are not build output) are linked from the live
   * folder, as a build there would read them. Call only once that version may run now (the gate).
   */
  at(lane: Lane, tree: string): Promise<string> {
    return this.#lock(lane.id, async () => {
      const dir = this.dir(lane.id);
      if (this.tree(lane.id) === tree && existsSync(dir)) return dir;
      await ensurePrivateDir(roundsDir(this.home));
      await mkdir(dir, { recursive: true, mode: 0o700 });
      // Mid-update the copy holds no version: the marker goes first and comes back only once it holds `tree`.
      rmSync(this.#marker(lane.id), { force: true });
      await avecGitAsync(lane.repoRoot, ['read-tree', '--reset', '-u', tree], { env: { GIT_INDEX_FILE: this.#index(lane.id), GIT_WORK_TREE: dir }, timeout: 120_000 });
      let git: ReturnType<typeof gitForCopy>;
      try { git = gitForCopy(lane.repoRoot); } catch { git = undefined; }
      await writeGit(dir, git);
      await this.#linkIgnored(lane.repoRoot, dir);
      writeFileSync(this.#marker(lane.id), tree, { mode: 0o600 });
      return dir;
    });
  }

  /** Throws unless the copy still holds `tree`: the round's check, in place of the live folder's. */
  assert(laneId: Id, tree: string | undefined): void {
    if (!tree || this.tree(laneId) !== tree) throw new Error('The round\'s copy moved on to a newer version. Waiting for the next round; the previous screens remain visible.');
  }

  /** Removes a project's copy: it retired or is gone. */
  remove(laneId: Id): void {
    rmSync(this.#marker(laneId), { force: true });
    rmSync(this.#index(laneId), { force: true });
    rmSync(this.dir(laneId), { recursive: true, force: true });
  }

  /** Removes the copy of every project not in `keep` (retired, gone, or never local); returns how many went. */
  tidy(keep: readonly Id[]): number {
    const kept = new Set(keep.map(safe));
    let names: string[] = [];
    try { names = readdirSync(roundsDir(this.home)); } catch { return 0; }
    const gone = new Set(names.map((n) => n.replace(/\.(index|tree)$/, '')).filter((n) => !kept.has(n)));
    for (const name of gone) this.remove(name);
    return gone.size;
  }

  /** Files and folders the project ignores but a build may read (a local config, secrets): linked, never copied. */
  async #linkIgnored(live: string, dir: string): Promise<void> {
    let ignored: string[] = [];
    try { ignored = (await avecGitAsync(live, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'], { work: true, maxBuffer: 64_000_000 })).split('\0').filter(Boolean); } catch { return; }
    const output = outputsIn(ignored);
    for (const raw of ignored) {
      const rel = raw.replace(/\/+$/, '');
      const name = rel.split('/').at(-1)!;
      if (!rel || rel.startsWith('.git/') || rel === '.git' || rel.startsWith('.claude') || rel.startsWith('.avec/') || name === '.DS_Store' || name === 'xcuserdata' || output(rel, name)) continue;
      const to = join(dir, rel);
      try { lstatSync(to); continue; } catch { /* not there yet */ }
      try { await mkdir(dirname(to), { recursive: true }); symlinkSync(join(live, rel), to); } catch { /* left out */ }
    }
  }

  #lock<T>(id: Id, fn: () => Promise<T>): Promise<T> {
    const run = (this.#locks.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.#locks.set(id, run.catch(() => undefined));
    return run;
  }
}
