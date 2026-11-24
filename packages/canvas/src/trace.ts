// A trail of what the page was doing, sent to the room as it goes, for a page that dies on a device we cannot
// attach to (a phone). Off unless the address has ?trace. The last line that arrived says how far it got.
// What is sent: times, counts and sizes, and the text of errors. Nothing of the canvas's content.

const KEY = 'avec.trace';

export function startTrace(): void {
  let on = false;
  try {
    if (new URLSearchParams(location.search).has('trace')) sessionStorage.setItem(KEY, '1');
    on = sessionStorage.getItem(KEY) === '1';
  } catch {
    on = new URLSearchParams(location.search).has('trace');
  }
  if (!on) return;
  const t0 = performance.now();
  let n = 0;
  const send = (what: string, more: Record<string, unknown> = {}): void => {
    const body = JSON.stringify({ n: n++, ms: Math.round(performance.now() - t0), what, ...more });
    try {
      // keepalive: the request outlives the page, which is the point.
      void fetch('/api/trace', { method: 'POST', body: body.slice(0, 3500), keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'text/plain' } }).catch(() => undefined);
    } catch {
      // Nothing to do.
    }
  };
  const nav = navigator as Navigator & { deviceMemory?: number };
  send('start', {
    ua: navigator.userAgent,
    screen: `${screen.width}x${screen.height}@${devicePixelRatio}`,
    view: `${innerWidth}x${innerHeight}`,
    cores: navigator.hardwareConcurrency,
    memoryGB: nav.deviceMemory ?? null,
    decoder: typeof VideoDecoder !== 'undefined',
    path: location.pathname,
  });
  addEventListener('error', (e) => send('error', { message: String(e.message), at: `${e.filename}:${e.lineno}:${e.colno}`, stack: String((e.error as Error | undefined)?.stack ?? '').slice(0, 1200) }));
  addEventListener('unhandledrejection', (e) => send('rejection', { reason: String((e.reason as Error | undefined)?.stack ?? e.reason).slice(0, 1500) }));
  addEventListener('pagehide', () => send('pagehide'));
  document.addEventListener('visibilitychange', () => send('visibility', { state: document.visibilityState }));
  // What is in the page, four times a second: the last one to arrive is the page just before it died.
  const look = (): void => {
    let pictures = 0, decodedMB = 0, largest = '';
    let most = 0;
    for (const img of document.images) {
      if (!img.naturalWidth) continue;
      pictures++;
      const bytes = img.naturalWidth * img.naturalHeight * 4;
      decodedMB += bytes / 1e6;
      if (bytes > most) [most, largest] = [bytes, `${img.naturalWidth}x${img.naturalHeight}`];
    }
    const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    const surface = document.querySelector('.surface');
    send('look', {
      zoom: surface ? Number(getComputedStyle(surface).getPropertyValue('--k')).toFixed(3) : null,
      flat: surface?.hasAttribute('data-flat') ?? null,
      animating: typeof document.getAnimations === 'function' ? document.getAnimations().length : null,
      nodes: document.getElementsByTagName('*').length,
      pictures,
      decodedMB: Math.round(decodedMB),
      largest,
      stills: document.querySelectorAll('.frame-still').length,
      canvases: document.getElementsByTagName('canvas').length,
      videos: document.getElementsByTagName('video').length,
      ...(heap ? { heapMB: Math.round(heap / 1e6) } : {}),
      // In a huddle: how the microphone is set up and what the echo check sees (huddle.ts, check()).
      ...((): Record<string, unknown> => {
        try {
          const h = (window as unknown as { __avecHuddle?: { check(): { echo: unknown; levels: unknown } } }).__avecHuddle?.check();
          return h ? { echo: h.echo, levels: h.levels } : {};
        } catch {
          return {};
        }
      })(),
    });
  };
  look();
  const timer = setInterval(look, 250);
  // Two minutes is plenty; after that it only costs.
  setTimeout(() => {
    clearInterval(timer);
    send('done');
  }, 120_000);
}
