import { DEFAULT_BRANCHES, type Lane } from '@avec/protocol';

/** Old discussion links select their lane too; an explicit destination wins over the current tab's project. */
export function projectId(search: string, hash: string): string | undefined {
  return new URLSearchParams(hash.replace(/^#/, '')).get('lane') || new URLSearchParams(search).get('project') || undefined;
}
export function projectUrl(search: string, id?: string): string {
  const params = new URLSearchParams(search);
  params.set('local', '');
  if (id) params.set('project', id); else params.delete('project');
  return `/?${params.toString()}`;
}
/** This Mac's projects: its lanes, without retired ones and without worktree lanes, which show under their project. */
export function localProjects(lanes: Record<string, Lane>): Lane[] {
  return Object.values(lanes).filter((lane) => !lane.host && !lane.project && !lane.retiredAt).sort((a, b) => a.title.localeCompare(b.title) || a.repoRoot.localeCompare(b.repoRoot));
}
export function projectStorage(scope: string, backing?: Pick<Storage, 'getItem' | 'setItem'>): Pick<Storage, 'getItem' | 'setItem'> {
  return {
    getItem(key) { try { return (backing ?? localStorage).getItem(`${key}:${scope}`); } catch { return null; } },
    setItem(key, value) { try { (backing ?? localStorage).setItem(`${key}:${scope}`, value); } catch { /* Private browser. */ } },
  };
}

/** The worktree lanes shown under a project, newest first, retired ones left out. */
export function worktreeLanes(lanes: Record<string, Lane>, projectId: string): Lane[] {
  return Object.values(lanes).filter((lane) => lane.project === projectId && !lane.retiredAt).sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * The projects on a shared canvas: every Mac's, without retired ones and without worktree lanes. A lane whose project
 * this canvas does not hold is a project here: it was shared by itself, and nothing else would show it.
 */
export function roomProjects(lanes: Record<string, Lane>): Lane[] {
  return Object.values(lanes).filter((lane) => (!lane.project || !lanes[lane.project]) && !lane.retiredAt).sort((a, b) => a.title.localeCompare(b.title) || a.createdAt - b.createdAt);
}


/**
 * What a shared canvas opens on when the link names no project: the checkouts of the canvas's own repository first
 * (`repo`, its id), and of those the viewer's own (on the default branch first), then the default branch's; then the
 * same over every project there, then the first.
 */
export function firstProject(lanes: Record<string, Lane>, me: string | null | undefined, repo?: string): Lane | undefined {
  const all = roomProjects(lanes);
  const main = (l: Lane) => DEFAULT_BRANCHES.includes(l.branch);
  const pick = (from: Lane[]) => {
    const mine = me ? from.filter((l) => l.owner === me) : [];
    return mine.find(main) ?? mine[0] ?? from.find(main);
  };
  return (repo ? pick(all.filter((l) => l.repo === repo)) : undefined) ?? pick(all) ?? all[0];
}

/**
 * A project's name in a list of a shared canvas's projects: its title, and its owner's name when another project
 * there has the same title ("Kitchen · Anna"), and its branch when the same person has two (left out where the branch is
 * shown beside it, as in the bar).
 */
export function projectLabel(lane: Lane, lanes: Record<string, Lane>, ownerName: (id: string) => string, withBranch = true): string {
  const same = roomProjects(lanes).filter((l) => l.id !== lane.id && l.title.trim().toLowerCase() === lane.title.trim().toLowerCase());
  if (!same.length) return lane.title;
  const owner = ownerName(lane.owner);
  return withBranch && same.some((l) => l.owner === lane.owner) ? `${lane.title} · ${owner} · ${lane.branch}` : `${lane.title} · ${owner}`;
}

/**
 * What the project switcher lists: each project, then its branches (its worktree lanes, oldest first). A project with
 * branches names its own branch too ("Coin · main", "Coin · send-redesign"), so each line says which one it opens.
 */
export function switcherProjects(lanes: Record<string, Lane>, ownerName: (id: string) => string): { value: string; label: string }[] {
  return roomProjects(lanes).flatMap((p) => {
    const branches = worktreeLanes(lanes, p.id).reverse();
    if (!branches.length) return [{ value: p.id, label: projectLabel(p, lanes, ownerName) }];
    const name = projectLabel(p, lanes, ownerName, false);
    return [p, ...branches].map((l) => ({ value: l.id, label: `${name} · ${l.branch}` }));
  });
}

/** The name in the bar: a branch goes by its project's (the branch is shown beside it). */
export function barTitle(lane: Lane, lanes: Record<string, Lane>, ownerName: (id: string) => string): string {
  const parent = lane.project ? lanes[lane.project] : undefined;
  return projectLabel(parent && !parent.retiredAt ? parent : lane, lanes, ownerName, false);
}
