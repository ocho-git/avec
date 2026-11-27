import type { CSSProperties } from 'react';
import type { MapScreen } from '@avec/protocol';
import type { WebControls } from './WebFrame.tsx';
import { PlayIcon } from './icons.tsx';

/**
 * The card round one web page's viewports (desktop, tablet, mobile), as a phone screen has its own: the panel's colour
 * behind them, and its lines above (the page's name and path). The controls come only as far as they are needed: a button
 * to open the page live (which turns the row into the one live page, with its viewport picker), and the example picker
 * when the page is one of a template's.
 */
export function WebRowHead({ rect, title, path, live, interactive, family, controls, openLive }: { rect: { x: number; y: number; width: number; height: number }; title: string; path: string; live: boolean; interactive: boolean; family: [string, MapScreen[]] | undefined; controls: WebControls; openLive(): void }) {
  const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onWheel: (e: React.WheelEvent) => e.stopPropagation() };
  return (
    <div className="web-row" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, '--w': rect.width } as CSSProperties}>
      <div className="frame-card" aria-hidden="true" />
      {!live && (
        <div className="frame-chrome" {...stop}>
          <div className="frame-line">
            <span className="frame-title">{title}</span>
            {interactive && (
              <button type="button" className="frame-live frame-play" aria-label={`Open ${title} live`} title="Open live" onClick={openLive}>
                <PlayIcon />
              </button>
            )}
            <span className="frame-state">{path}</span>
            {interactive && family && family[1].length > 1 && (
              <select className="frame-live" aria-label={`${family[0]} example`} value={family[1].find((s) => s.title === title)?.id} onChange={(e) => controls.chooseExample(family[0], e.target.value)}>
                {family[1].map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
