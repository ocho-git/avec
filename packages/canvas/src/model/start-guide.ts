// What the signed-in avec.dev page says to do next, from what the room knows of this person: a Mac linked, only
// invited to someone else's project, or nothing yet. Pure, so each case is tested without a page.

export type StartState =
  | { kind: 'linked'; macs: string[]; /** Linked Macs that said they run an older Avec than the newest release. */ behind: { name: string; version: string }[] }
  | { kind: 'invited'; project: { id: string; name: string }; owner?: string }
  | { kind: 'fresh' };

export function startState(
  me: { hosts: { name: string; version?: string }[]; canvases: { id: string; name: string; role: 'owner' | 'member'; owner?: { name: string } }[] },
  newest: string,
): StartState {
  if (me.hosts.length > 0) {
    const behind = new Map<string, { name: string; version: string }>();
    for (const h of me.hosts) if (h.version && olderThan(h.version, newest)) behind.set(`${h.name}\n${h.version}`, { name: h.name, version: h.version });
    return { kind: 'linked', macs: [...new Set(me.hosts.map((h) => h.name))], behind: [...behind.values()] };
  }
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

/** Whether a version is older than another, by its numbers; a tag after "-" is not counted. */
export function olderThan(a: string, b: string): boolean {
  const parts = (v: string) => v.split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/** "Michel’s MacBook Air runs 0.5.3." */
export function behindLine(b: { name: string; version: string }): string {
  return `${b.name} runs ${b.version}.`;
}
