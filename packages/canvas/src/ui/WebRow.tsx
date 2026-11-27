import type { CSSProperties } from 'react';

/**
 * The card round one web page's viewports (desktop, tablet, mobile), as a phone screen has its own: the panel's colour
 * behind them, with room for each viewport's name above it (see `.web-vp-label`) or, when live, for the viewport picker.
 * The page's name, and the button that opens it live, stand above the card with its group's name.
 */
export function WebRowHead({ rect, live }: { rect: { x: number; y: number; width: number; height: number }; live: boolean }) {
  return (
    <div className="web-row" data-live={live || undefined} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height } as CSSProperties}>
      <div className="frame-card" aria-hidden="true" />
    </div>
  );
}
