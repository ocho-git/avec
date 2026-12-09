// `avec share`: through the daemon's own link (share-link.ts), which holds one link at a time, sends the project's
// repository so the approve page picks the canvas that holds it, and reads the canvas the project's `.avec` names.
// The command never resumes what its owner paused and never starts a second link beside one that waits or is made.

/** How a project's sharing stands, as the daemon's `/projects/<id>/share` says it. */
export interface ShareState { phase?: string; url?: string; problem?: string; project?: string; resume?: boolean }

/** What the command does next: say something and stop, wait for the link, or start one. */
export type ShareStep = { say: string; stop: true } | { say?: string; wait: true } | { start: true };

export function shareStep(state: ShareState | undefined, started: boolean): ShareStep {
  const phase = state?.phase ?? 'idle';
  if (phase === 'shared' && state?.url) return { say: `The project is shared:\n  ${state.url}`, stop: true };
  if (phase === 'other') return { say: `${state?.project ?? 'Another project'} is waiting for its approval. Finish or cancel that first, then run avec share again.`, stop: true };
  if (phase === 'waiting' && state?.url) return { say: `Open this in a browser where you are signed in, and choose the canvas to share:\n  ${state.url}\nWaiting for you to agree…`, wait: true };
  if (phase === 'starting' || phase === 'linked') return { wait: true };
  // A link that failed or expired before this run: a new one. One that failed in this run: said, and stopped.
  if (phase === 'error') return started ? { say: state?.problem ?? 'Sharing could not start. Run avec share again.', stop: true } : state?.resume ? { say: 'Sharing this project is paused. Resume it with Share on the project in the canvas (avec open).', stop: true } : { start: true };
  // Idle. Paused by its owner: only they resume it, where they paused it.
  if (state?.resume) return { say: 'Sharing this project is paused. Resume it with Share on the project in the canvas (avec open).', stop: true };
  if (started) return { say: 'Sharing was cancelled.', stop: true };
  return { start: true };
}
