import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { daemonSource } from './store/daemon.ts';
import { whereIsLog } from './store/where.ts';
import { CanvasStore } from './store/store.ts';
import { ViewportController } from './viewport/controller.ts';
import './styles.css';

const store = new CanvasStore();
const controller = new ViewportController();

if (import.meta.env.DEV) {
  // Development: the daemon if it answers, else the fixture.
  //   ?source=fixture or ?source=daemon picks one.
  //   ?daemon=4757 talks to a daemon on another port (a test one).
  //   ?frames=100 repeats the fixture's stills until there are that many, for checking speed.
  const [{ fixtureSource }, { installBench }] = await Promise.all([import('./store/fixture.ts'), import('./bench.ts')]);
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
  // Built: the daemon on this Mac serves this page at the root, or the room serves a shared canvas at /c/<id>. Either
  // way the log and the images come from the page's own address.
  const where = whereIsLog(location);
  store.use(
    where.mode === 'shared'
      ? daemonSource({ name: 'room', url: where.sync, imageBase: where.imageBase, canvasId: where.canvasId, welcomeTimeoutMs: 8000, heartbeatMs: 30_000 })
      : daemonSource({ url: where.sync, imageBase: '', welcomeTimeoutMs: 5000 }),
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App store={store} controller={controller} />
  </StrictMode>,
);
