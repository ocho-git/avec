import type { CSSProperties, ReactNode } from 'react';

/** Where each side button sits and how long it is, as shares of the device's height (an iPhone Pro's, from its drawing). */
const BUTTONS = [
  { side: 'left', kind: 'action', top: 0.125, long: 0.038 },
  { side: 'left', kind: 'up', top: 0.205, long: 0.07 },
  { side: 'left', kind: 'down', top: 0.3, long: 0.07 },
  { side: 'right', kind: 'power', top: 0.265, long: 0.12 },
] as const;

/**
 * The phone round the simulator's screen: a metal rim, a black bezel, and the side buttons. Every measure is a share of
 * the screen's width, so the whole device scales up and down with it, in whole pixels so no edge is smeared.
 * `rim` and `bezel` come from `useDockFit`.
 */
export function SimDevice({ width, height, rim, bezel, radius, buttons = true, children }: { width: number; height: number; rim: number; bezel: number; /** The screen's corner, in pixels: a phone's by default. */ radius?: number; /** The phone's side buttons; a tablet has none to the side. */ buttons?: boolean; children: ReactNode }) {
  const frame = rim + bezel;
  const total = height + frame * 2;
  const style = {
    width: width + frame * 2,
    height: total,
    '--r': `${radius ?? Math.round(width * 0.154)}px`,
    '--rim': `${rim}px`,
    '--bezel': `${bezel}px`,
    '--w': `${width}px`,
    // A button: this wide, and standing this far out of the frame.
    '--bw': `${Math.max(4, Math.round(width * 0.018))}px`,
    '--bo': `${Math.max(2, Math.round(width * 0.0085))}px`,
  } as CSSProperties;
  return (
    <div className="sim-device" style={style}>
      {(buttons ? BUTTONS : []).map((b) => (
        <span key={b.kind} className="sim-btn" data-side={b.side} data-kind={b.kind} style={{ top: Math.round(total * b.top), height: Math.max(4, Math.round(total * b.long)) }} aria-hidden="true" />
      ))}
      {children}
    </div>
  );
}
