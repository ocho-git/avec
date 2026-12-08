// What a project's Share pane says while its Mac waits for its owner to say who owns it. A pure reading of the
// daemon's answer (GET /projects/<id>/share), so each state is tested apart from the pane.

type MacPerson = { id: string; name: string; email?: string };
export interface OwnerShareState {
  phase: string;
  connected?: boolean;
  syncing?: boolean;
  pictures?: number;
  /** Only on the owner's own page: whom the room names, and who owns this Mac now. */
  ownerConflict?: { current?: MacPerson; named: MacPerson };
  /** On any page: this share waits for the owner's choice. */
  ownerWaiting?: true;
  /** Asking the room whom this Mac is linked for, before it joins. */
  checking?: true;
  /** Stopped: another repository than the one its canvas holds. */
  repoOther?: true;
  repoHeld?: true;
}

export type OwnerStep =
  | { kind: 'none' }
  /** Not the owner's page (a viewer, Claude's preview pane): the choice is made in the owner's own browser. */
  | { kind: 'elsewhere' }
  /** Nobody owns this Mac yet, and the room names someone with a checked email: one click makes them the owner. */
  | { kind: 'first'; named: MacPerson }
  /** Someone else owns it: keep them, or make the person the room names the owner. */
  | { kind: 'conflict'; current: MacPerson; named: MacPerson }
  /** The person named has no checked email yet: they open avec.dev once, signed in, then the owner checks again. */
  | { kind: 'email'; named: MacPerson; current?: MacPerson };

export function ownerStep(state: OwnerShareState | null): OwnerStep {
  if (!state) return { kind: 'none' };
  const conflict = state.ownerConflict;
  if (!conflict) return state.ownerWaiting ? { kind: 'elsewhere' } : { kind: 'none' };
  if (!conflict.named.email) return { kind: 'email', named: conflict.named, ...(conflict.current ? { current: conflict.current } : {}) };
  return conflict.current ? { kind: 'conflict', current: conflict.current, named: conflict.named } : { kind: 'first', named: conflict.named };
}

/** The pane's one status line for a project that is shared: never a network problem while it waits for the owner. */
export function sharedLine(state: OwnerShareState): string {
  if (state.checking) return 'Checking who owns this Mac…';
  if (state.repoHeld) return 'Held: this branch has another history than the canvas’s project. Sharing carries on when the project is back on a branch of it.';
  if (state.repoOther) return 'Not shared: this project is another repository than the one this canvas holds.';
  if (state.ownerWaiting || state.ownerConflict) return 'Sharing waits until this Mac’s owner is confirmed.';
  if (!state.connected) return 'Connecting… Your project will sync when the connection returns.';
  return state.syncing ? `Sending this project… ${state.pictures ?? 0} screens sent. They appear on avec.dev as they arrive.` : 'Sharing is active. Updates sync in the background.';
}
