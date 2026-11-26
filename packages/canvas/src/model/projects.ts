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
export function localProjects(lanes: Record<string, Lane>): Lane[] {
  return Object.values(lanes).filter((lane) => !lane.host).sort((a, b) => a.title.localeCompare(b.title) || a.repoRoot.localeCompare(b.repoRoot));
}
export function projectStorage(scope: string, backing?: Pick<Storage, 'getItem' | 'setItem'>): Pick<Storage, 'getItem' | 'setItem'> {
  return {
    getItem(key) { try { return (backing ?? localStorage).getItem(`${key}:${scope}`); } catch { return null; } },
    setItem(key, value) { try { (backing ?? localStorage).setItem(`${key}:${scope}`, value); } catch { /* Private browser. */ } },
  };
}
