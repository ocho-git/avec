import { useEffect, useState } from 'react';
import { INK } from '../model/ink.ts';
import type { ViewportController } from '../viewport/controller.ts';
import { FitIcon, MinusIcon, NoteIcon, PenIcon, PlusIcon, UndoIcon } from './icons.tsx';
import type { Tool } from './Surface.tsx';

interface ToolsProps {
  controller: ViewportController;
  onFit(): void;
  tool: Tool;
  onTool(tool: Tool): void;
  ink: string;
  onInk(color: string): void;
  /** Takes away the last stroke of the drawing being made; absent when there is none. */
  onUndo: (() => void) | undefined;
}

/** Bottom right: the tools (note, pen), the pen's colours while it is on, and zoom. */
export function Tools({ controller, onFit, tool, onTool, ink, onInk, onUndo }: ToolsProps) {
  const [percent, setPercent] = useState(() => Math.round(controller.viewport.k * 100));
  useEffect(() => controller.subscribe((v) => setPercent(Math.round(v.k * 100))), [controller]);
  const toggle = (t: Tool) => onTool(tool === t ? 'select' : t);
  const inking = tool === 'pen';

  return (
    <div className="tools">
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
      <div className="tool-group" role="group" aria-label="Tools">
        <button type="button" className="icon-button" aria-pressed={tool === 'note'} onClick={() => toggle('note')} aria-label="Leave a note in empty space" title="Note  N">
          <NoteIcon />
        </button>
        <button type="button" className="icon-button" aria-pressed={tool === 'pen'} onClick={() => toggle('pen')} aria-label="Draw, then say what it is about" title="Draw and comment  P">
          <PenIcon />
        </button>
      </div>
      <div className="tool-group zoom-group" role="group" aria-label="Zoom">
        <button type="button" className="icon-button" onClick={() => controller.stepZoom(1 / 1.5)} aria-label="Zoom out" title="Zoom out  −">
          <MinusIcon />
        </button>
        <button type="button" className="zoom-level" onClick={() => controller.zoomToActual()} aria-label={`Zoom ${percent} percent. Show at 100 percent`} title="Zoom to 100%  0">
          {percent}%
        </button>
        <button type="button" className="icon-button" onClick={() => controller.stepZoom(1.5)} aria-label="Zoom in" title="Zoom in  +">
          <PlusIcon />
        </button>
        <span className="zoom-rule" />
        <button type="button" className="icon-button" onClick={onFit} aria-label="Zoom to fit" title="Zoom to fit  1">
          <FitIcon />
        </button>
      </div>
    </div>
  );
}
