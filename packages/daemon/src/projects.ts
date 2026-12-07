import type { ShareConfig } from './share.ts';

/**
 * Public destinations only: each shared project's canvas, by the local project it shares. The host credential never
 * reaches a page or a URL. `home`: the rooms' origin, from the first share that has a safe one.
 */
export function sharedProjects(shares: readonly { config: ShareConfig; connected: boolean }[]) {
  const projects = shares.flatMap(({ config, connected }) => {
    let url: URL;
    try { url = new URL(config.url); } catch { return []; }
    if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) return [];
    return [{ id: config.canvasId, name: 'Shared project', href: `${url.origin}/c/${encodeURIComponent(config.canvasId)}`, connected, ...(config.laneId ? { project: config.laneId } : {}), home: url.origin }];
  });
  return { home: projects[0]?.home ?? 'https://avec.dev', projects: projects.map(({ home: _home, ...p }) => p) };
}
