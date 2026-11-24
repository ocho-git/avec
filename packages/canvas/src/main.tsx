import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { daemonSource } from './store/daemon.ts';
import { whereIsLog } from './store/where.ts';
import { probeRoom, RoomApi } from './auth/api.ts';
import { routeOf } from './route.ts';
import { Account } from './ui/account/Account.tsx';
import { CanvasStore } from './store/store.ts';
import { ViewportController } from './viewport/controller.ts';
import { startTrace } from './trace.ts';
import { fixtureSource } from './store/fixture.ts';
import './styles.css';

// ?trace in the address: send a trail of what the page is doing to the room (see trace.ts).
startTrace();

const store = new CanvasStore();
const controller = new ViewportController();
/** The room's pages outside a canvas render instead of the canvas. */
let account = false;

if (location.pathname === '/demo' || location.pathname === '/demo/') {
  // The canvas on the front page: a real stretch of one, kept with the page. Comments stay in this tab.
  store.use(fixtureSource({ url: '/demo/log.json', imageBase: '/demo' }));
} else if (import.meta.env.DEV) {
  // Development: the daemon if it answers, else the fixture.
  //   ?source=fixture or ?source=daemon picks one.
  //   ?daemon=4757 talks to a daemon on another port (a test one).
  //   ?frames=100 repeats the fixture's stills until there are that many, for checking speed.
  const { installBench } = await import('./bench.ts');
  const params = new URLSearchParams(location.search);
  const frames = Number(params.get('frames')) || undefined;
  const pick = frames ? 'fixture' : params.get('source');
  const port = Number(params.get('daemon')) || 4747;
  const daemon = daemonSource({ url: `ws://127.0.0.1:${port}/sync`, imageBase: `http://127.0.0.1:${port}` });
  //   ?changed=1 marks those copies as changed, for checking speed with before and after on.
  const fixture = fixtureSource(frames ? { frames, changed: params.has('changed') } : {});
  if (pick === 'fixture') store.use(fixture);
  else if (pick === 'daemon') store.use(daemon);
  else store.useFirst([daemon, fixture]);
  installBench(controller);
  // For looking at the state from the console while developing.
  (window as unknown as { __avec: Record<string, unknown> }).__avec.store = store;
} else {
  // Built: the daemon on this Mac serves this page at the root, or the room serves a shared canvas at /c/<id> and
  // its own pages (sign-in, your canvases, an invite, linking a Mac) everywhere else.
  const where = whereIsLog(location);
  if (where.mode === 'shared') {
    store.use(daemonSource({ name: 'room', url: where.sync, imageBase: where.imageBase, canvasId: where.canvasId, welcomeTimeoutMs: 8000, heartbeatMs: 30_000 }));
  } else {
    // Which one is this? The room answers /api/me itself (signed in or not); the daemon answers with this page.
    const api = new RoomApi();
    const probe = await probeRoom(api);
    if (probe.room) {
      const route = routeOf(location);
      if (route.page !== 'canvas') {
        createRoot(document.getElementById('root')!).render(
          <StrictMode>
            <Account api={api} route={route} me={probe.me} />
          </StrictMode>,
        );
        account = true;
      }
    } else {
      store.use(daemonSource({ url: where.sync, imageBase: '', welcomeTimeoutMs: 5000 }));
    }
  }
}

if (!account) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App store={store} controller={controller} />
    </StrictMode>,
  );
}
