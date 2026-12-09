// What the signed-in avec.dev page says to do next, from what the room knows of this person: a Mac linked, only
// invited to someone else's project, or nothing yet. Pure, so each case is tested without a page.

export type StartState =
  | { kind: 'linked'; macs: string[] }
  | { kind: 'invited'; project: { id: string; name: string }; owner?: string }
  | { kind: 'fresh' };

export function startState(me: { hosts: { name: string }[]; canvases: { id: string; name: string; role: 'owner' | 'member'; owner?: { name: string } }[] }): StartState {
  if (me.hosts.length > 0) return { kind: 'linked', macs: [...new Set(me.hosts.map((h) => h.name))] };
  const theirs = me.canvases.filter((c) => c.role === 'member');
  // Invited only: on someone else's project and with none of their own, they can look and comment without a Mac.
  if (theirs.length > 0 && !me.canvases.some((c) => c.role === 'owner')) {
    const first = theirs[0]!;
    return { kind: 'invited', project: { id: first.id, name: first.name }, ...(first.owner ? { owner: first.owner.name } : {}) };
  }
  return { kind: 'fresh' };
}

/** "Jip’s MacBook Pro", "Jip’s MacBook Pro and Studio", "3 Macs". */
export function macsLine(macs: string[]): string {
  if (macs.length === 0) return 'Your Mac';
  if (macs.length === 1) return macs[0]!;
  if (macs.length === 2) return `${macs[0]} and ${macs[1]}`;
  return `${macs.length} Macs`;
}
