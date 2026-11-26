import type { SourceStatus } from '../store/source.ts';

/** Initial sync lives on the canvas, under its existing navigation and tools. */
export function CanvasWaiting({ status, online, unavailable = false }: {
  status: SourceStatus; online?: readonly string[] | null; unavailable?: boolean;
}) {
  const connecting = status === 'connecting' || status === 'reconnecting';
  const busy = !unavailable && (connecting || status === 'ready' && !!online?.length);
  const label = unavailable ? 'Project unavailable' : status === 'failed' ? 'Couldn’t connect'
    : status === 'reconnecting' ? 'Reconnecting…' : connecting ? 'Connecting to your project…' : online === null ? 'Checking project connection…'
    : online?.length ? 'Receiving screens…' : 'Waiting for the project’s Mac';
  return <>
    {busy && <div className="canvas-scaffold" aria-hidden="true">
      {[0, 1, 2].map(i => <div className="canvas-scaffold-group" key={i}>
        <span className="canvas-scaffold-label" />
        <div className="canvas-scaffold-frames"><div /><div /></div>
      </div>)}
    </div>}
    <div className="canvas-connection dock" role="status" aria-live="polite">
      {busy && <span className="canvas-connection-dot" aria-hidden="true" />}
      <span>{label}{!busy && !unavailable && status === 'ready' && online?.length === 0 && <small>Open Avec on that Mac to sync its first screens.</small>}</span>
      {(connecting || status === 'failed') && <button className="text-button" type="button" onClick={() => location.reload()}>Retry</button>}
      {unavailable && <a className="text-button" href="/">Your projects</a>}
    </div>
  </>;
}
