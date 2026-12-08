import { own } from '@avec/protocol';
// Detect quiet source changes even when the chat cannot run lifecycle hooks.
import type { ChangedFile, Lane } from '@avec/protocol';
import { snapshotAsync } from './git.ts';
import type { Lanes } from './lanes.ts';

export class SourceRefresh {
  #seen = new Map<string, { tree: string; since: number }>();
  #lanes: Lanes;
  constructor(lanes: Lanes) { this.#lanes = lanes; }
  check(lane: Lane, now = Date.now(), settleMs = 5000): string | undefined {
    const state = this.#lanes.store.state;
    const tree = this.#lanes.hint(lane); // A hint only: the version it makes is read afresh while its repository is marked.
    const previous = this.#seen.get(lane.id);
    if (!previous || previous.tree !== tree) { this.#seen.set(lane.id, { tree, since: now }); return; }
    if (now - previous.since < settleMs) return;
    // The same tree: nothing new to show, but a commit of it (by hand, in a terminal) is the next commit's vX.0.
    if (own(state.versions, state.laneVersions[lane.id]?.at(-1) ?? '')?.tree === tree) { this.#lanes.commitStep(lane); return; }
    return this.#lanes.syncVersion(lane); // Does not invent an agent or attribute a person's edits to it.
  }
}

/** Reject a build whose inputs changed while it ran, before publishing any stills for it. */
export async function assertCaptureTree(root: string, tree: string | undefined): Promise<void> {
  // Read afresh, off the event loop: a build's whole tree is hashed again.
  if (!tree || (await snapshotAsync(root)) !== tree) throw new Error('Source changed during the build. Waiting for the next quiet version; the previous screens remain visible.');
}

/**
 * The files of a round still waiting, with those of a newer version that skips it: every file either changed, the newer
 * entry for a path both name. The round that runs next is for the newest version and takes every screen they touched.
 */
/**
 * Whether the round running now is overtaken: a newer version waits for its native round and may run now (`held` is
 * why it may not, from runs.ts `mayRun`). Then the running round walks no flows and builds nothing, and leaves both to
 * that one. A newer version held for the owner's yes overtakes nothing: it may never run.
 */
export function overtakes(waiting: { native: boolean } | undefined, held: unknown): boolean {
  return waiting?.native === true && held === undefined;
}

export function carried(waiting: readonly ChangedFile[] | undefined, newer: readonly ChangedFile[]): ChangedFile[] {
  const byPath = new Map<string, ChangedFile>();
  for (const file of [...(waiting ?? []), ...newer]) { byPath.delete(file.path); byPath.set(file.path, file); }
  return [...byPath.values()];
}
