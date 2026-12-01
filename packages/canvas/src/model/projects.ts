import type { Lane } from '@avec/protocol';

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
