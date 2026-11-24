import type { CSSProperties, ReactNode } from 'react';

/**
 * The phone round the simulator's screen: a metal rim, a black bezel, and the side buttons. Every measure is a share of
 * the screen's width, so the whole device scales up and down with it. `rim` and `bezel` come from `useDockFit`.
 */
export function SimDevice({ width, height, rim, bezel, children }: { width: number; height: number; rim: number; bezel: number; children: ReactNode }) {
  const frame = rim + bezel;
  const style = {
    width: width + frame * 2,
    height: height + frame * 2,
    '--r': `${Math.round(width * 0.135)}px`,
    '--rim': `${rim}px`,
    '--bezel': `${bezel}px`,
    '--w': `${width}px`,
  } as CSSProperties;
  return (
    <div className="sim-device" style={style}>
      <span className="sim-btn" data-side="left" data-kind="action" aria-hidden="true" />
      <span className="sim-btn" data-side="left" data-kind="up" aria-hidden="true" />
      <span className="sim-btn" data-side="left" data-kind="down" aria-hidden="true" />
      <span className="sim-btn" data-side="right" data-kind="power" aria-hidden="true" />
      {children}
    </div>
  );
}
