import type { ShareConfig } from './share.ts';

/** Public destinations only. The host credential never reaches a page or a URL. */
export function sharedProjects(config: ShareConfig | undefined, connected: boolean) {
  if (!config) return { home: 'https://avec.dev', projects: [] };
  const url = new URL(config.url);
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    return { home: 'https://avec.dev', projects: [] };
  }
  const home = url.origin;
  return { home, projects: [{ id: config.canvasId, name: 'Shared project', href: `${home}/c/${encodeURIComponent(config.canvasId)}`, connected }] };
}
