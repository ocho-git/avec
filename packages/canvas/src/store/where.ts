// Where this page's log lives, from its own address. Pure.
//
// At `/c/<canvasId>` (and any deeper path under it) the page is a shared canvas, served by the room: the log, the
// images and uploads are all under that prefix, and the hello names that canvas. Anywhere else the page was served
// by the daemon on this Mac, at the root, as before.

export type Where =
  | { mode: 'local'; canvasId: 'local'; sync: string; imageBase: '' }
  | { mode: 'shared'; canvasId: string; sync: string; imageBase: string };

const SHARED = /^\/c\/([A-Za-z0-9_-]+)(?:\/|$)/;

export function whereIsLog(location: { protocol: string; host: string; pathname: string }): Where {
  const ws = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const shared = SHARED.exec(location.pathname);
  if (!shared) return { mode: 'local', canvasId: 'local', sync: `${ws}//${location.host}/sync`, imageBase: '' };
  const canvasId = shared[1]!;
  const base = `/c/${canvasId}`;
  return { mode: 'shared', canvasId, sync: `${ws}//${location.host}${base}/sync`, imageBase: base };
}
