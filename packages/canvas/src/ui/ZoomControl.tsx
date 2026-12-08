import { useEffect, useState, type ReactNode } from 'react';
import { INK } from '../model/ink.ts';
import type { ViewportController } from '../viewport/controller.ts';
import { CompareIcon, ContrastIcon, ControlIcon, MinusIcon, MoonIcon, NoteIcon, PenIcon, PlusIcon, SunIcon, UndoIcon } from './icons.tsx';
import type { Tool } from './Surface.tsx';

const zoomPercent = (k: number) => k < 0.01 ? Math.round(k * 1000) / 10 : Math.round(k * 100);

interface ToolsProps {
  appearance: 'light' | 'dark' | 'both';
  onAppearance(value: 'light' | 'dark' | 'both'): void;
  /** iPhone sizes with pictures, smallest first; empty hides the size control. `ownSize`: the exact one's name. */
  sizes: string[];
  ownSize: string | undefined;
  deviceSize: string;
  onDeviceSize(value: string): void;
  display: 'viewport' | 'full';
  onDisplay(mode: 'viewport' | 'full'): void;
  /** The overview: each screen once, its other states stacked behind it. */
  overview?: boolean;
  onOverview?(): void;
  controller: ViewportController;
  onFit(): void;
  tool: Tool;
  onTool(tool: Tool): void;
  ink: string;
  onInk(color: string): void;
  /** Takes away the last stroke of the drawing being made; absent when there is none. */
  onUndo: (() => void) | undefined;
}

const MODES: { id: Tool; label: string; title: string; key: string; icon: ReactNode }[] = [
  { id: 'select', label: 'Select', title: 'Select', key: 'Esc', icon: <ControlIcon /> },
  { id: 'diff', label: 'Show what changed on every screen', title: 'Diff', key: 'D', icon: <CompareIcon /> },
  { id: 'note', label: 'Comment: leave a note in empty space', title: 'Comment', key: 'N', icon: <NoteIcon /> },
  { id: 'pen', label: 'Annotate: draw, then say what it is about', title: 'Annotate', key: 'P', icon: <PenIcon /> },
];

/** Bottom right: the four modes (cursor, diff, comment, annotate; one is always on), the pen's colours while it is on, and zoom. */
export function Tools({ appearance, onAppearance, sizes, ownSize, deviceSize, onDeviceSize, display, onDisplay, overview, onOverview, controller, onFit, tool, onTool, ink, onInk, onUndo }: ToolsProps) {
  const [percent, setPercent] = useState(() => zoomPercent(controller.viewport.k));
  useEffect(() => controller.subscribe((v) => setPercent(zoomPercent(v.k))), [controller]);
  const inking = tool === 'pen';

  return (
    <div className="tools">
      <div className="tool-group appearance-mode" role="group" aria-label="Page appearance">
        {([
          ['light', 'Light', <SunIcon />],
          ['dark', 'Dark', <MoonIcon />],
          ['both', 'Light and dark', <ContrastIcon />],
        ] as const).map(([a, name, icon]) => (
          <button key={a} type="button" aria-pressed={appearance === a} aria-label={name} title={name} onClick={() => onAppearance(a)}>
            {icon}
          </button>
        ))}
      </div>
      {sizes.length > 1 && (
        <div className="tool-group size-mode">
          <select aria-label="Size" title="Size: the exact one, another iPhone size, or all side by side" value={deviceSize === 'own' || deviceSize === ownSize || !sizes.includes(deviceSize) && deviceSize !== 'all' ? 'own' : deviceSize} onChange={(e) => onDeviceSize(e.target.value)}>
            <option value="own">{ownSize ?? 'This simulator'}</option>
            {sizes.filter((s) => s !== ownSize).map((s) => <option key={s} value={s}>{s}</option>)}
            <option value="all">All sizes</option>
          </select>
        </div>
      )}
      {onOverview && (
        // A level, not a mode: each screen once, or every still. Both are always in view; O goes between them.
        <div className="tool-group ov-level" role="radiogroup" aria-label="Level">
          <button type="button" role="radio" aria-checked={!!overview} onClick={() => !overview && onOverview()} title="Each screen once, its states stacked behind it  O">Overview</button>
          <button type="button" role="radio" aria-checked={!overview} onClick={() => overview && onOverview()} title="Every state of every screen  O">All screens</button>
        </div>
      )}
      <div className="tool-group display-mode" role="group" aria-label="Frame display">
        <button aria-pressed={display === 'viewport'} onClick={() => onDisplay('viewport')} title="Organized grid with scrollable viewports">Viewport</button>
        <button aria-pressed={display === 'full'} onClick={() => onDisplay('full')} title="Full captured pages in a horizontal row">Full page</button>
      </div>
      {inking && (
        <div className="tool-group inks" role="radiogroup" aria-label="Pen colour">
          {INK.map((c) => (
            <button
              key={c.color}
              type="button"
              role="radio"
              aria-checked={tool === 'pen' && ink === c.color}
              aria-label={c.name}
              title={c.name}
              className="swatch"
              style={{ '--ink': c.color } as React.CSSProperties}
              onClick={() => {
                onInk(c.color);
                onTool('pen');
              }}
            />
          ))}
          <span className="zoom-rule" />
          <button type="button" className="icon-button" onClick={onUndo} disabled={!onUndo} aria-label="Undo the last stroke" title="Undo the last stroke  ⌘Z">
            <UndoIcon />
          </button>
        </div>
      )}
      <div className="tool-group" role="radiogroup" aria-label="Mode">
        {MODES.map((m) => (
          <button key={m.id} type="button" role="radio" className="icon-button" aria-checked={tool === m.id} onClick={() => onTool(m.id)} aria-label={m.label} title={`${m.title}  ${m.key}`}>
            {m.icon}
          </button>
        ))}
      </div>
      <div className="tool-group zoom-group" role="group" aria-label="Zoom">
        <button type="button" className="icon-button" onClick={() => controller.stepZoom(1 / 1.5)} aria-label="Zoom out" title="Zoom out  −">
          <MinusIcon />
        </button>
        <button
          type="button"
          className="zoom-level"
          onClick={() => controller.toggleActual(onFit)}
          aria-label={percent === 100 ? 'Zoom 100 percent. Zoom to fit' : `Zoom ${percent} percent. Show at 100 percent`}
          title={percent === 100 ? 'Zoom to fit  1' : 'Zoom to 100%  0'}
        >
          {percent}%
        </button>
        <button type="button" className="icon-button" onClick={() => controller.stepZoom(1.5)} aria-label="Zoom in" title="Zoom in  +">
          <PlusIcon />
        </button>
      </div>
    </div>
  );
}
