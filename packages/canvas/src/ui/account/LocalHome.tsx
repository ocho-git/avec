import { useEffect, useState } from 'react';
import type { CanvasState } from '@avec/protocol';
import { localProjects } from '../../model/projects.ts';
import { localProjectCard, type ProjectCard, type SharedProjects } from '../../model/project-cards.ts';
import { Home } from './Home.tsx';

/** Same homepage as avec.dev. The daemon only reveals its linked room, never browser session credentials. */
export function LocalHome({ state, imageBase, note }: { state: CanvasState; imageBase: string; note?: string | undefined }) {
  const [shared, setShared] = useState<SharedProjects>({ home: 'https://avec.dev', projects: [] });
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden || abort.signal.aborted) return;
      pending = true;
      try {
        const response = await fetch(`${imageBase}/projects/shared`, { signal: abort.signal, cache: 'no-store' });
        if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
          const result = await response.json() as SharedProjects;
          if (!abort.signal.aborted) setShared(result);
        }
      } catch { /* Keep the last directory while the daemon reconnects. */ }
      finally { pending = false; }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 30_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      abort.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [imageBase]);
  const projects = localProjects(state.lanes).map((lane) => localProjectCard(state, lane, location.search, imageBase));
  const cover = projects.find((p) => p.cover)?.cover;
  const linked: ProjectCard[] = shared.projects.map((project) => ({
    id: project.id, name: project.name, role: 'member', href: project.href,
    imageBase, detail: project.connected ? 'Shared · Linked to this Mac' : 'Shared · Reconnecting',
    // Local stills already mirrored to this linked room work without cross-site image cookies.
    ...(cover ? { cover } : {}),
  }));
  return <Home local={{ projects: [...projects, ...linked], sharedHome: shared.home, ...(note ? { note } : {}) }} />;
}
