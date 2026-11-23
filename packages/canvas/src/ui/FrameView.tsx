import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { subjectKey, type Frame } from '@avec/protocol';
import type { Detail, FrameLines } from '../chrome.ts';
import { imageUrl, pickWidth } from '../images.ts';
import type { PlacedFrame } from '../layout/index.ts';
import { changeLabel } from '../model/versions.ts';
import { WipeLayers } from './Wipe.tsx';

interface FrameViewProps {
  placed: PlacedFrame;
  lines: FrameLines;
  detail: Detail;
  /** How wide the still is drawn, in device pixels, once zooming has settled. */
  devicePixels: number;
  imageBase: string;
  rounded: boolean;
  selected: boolean;
  /** Not looked at by this viewer yet. */
  unseen: boolean;
  /** Shown as a wipe against this frame (the same subject, the version before). */
  compareWith?: { frame: Frame; label: string } | undefined;
  /** Makes each copy its own download, so the speed check does not share one decoded image. */
  bust?: string | undefined;
}

function srcFor(frame: Frame, base: string, devicePixels: number, bust?: string): string {
  const width = pickWidth(devicePixels, frame.image);
  let src = imageUrl(base, frame.image.hash, width);
  if (bust) src += `${width === undefined ? '?' : '&'}n=${bust}`;
  return src;
}

/** One still on the surface, with its lines above it. Positions are in world units; the layer does the zoom. */
export const FrameView = memo(function FrameView({ placed, lines, detail, devicePixels, imageBase, rounded, selected, unseen, compareWith, bust }: FrameViewProps) {
  const { frame } = placed;
  const src = srcFor(frame, imageBase, devicePixels, bust);
  const change = changeLabel(frame);

  return (
    <div
      className="frame"
      data-frame-id={frame.id}
      data-key={placed.key}
      data-subject={subjectKey(frame.subject)}
      data-detail={detail}
      data-selected={selected || undefined}
      data-rounded={rounded || undefined}
      data-comparing={compareWith ? true : undefined}
      style={{ left: placed.x, top: placed.y, width: placed.width, height: placed.height, '--w': placed.width } as CSSProperties}
    >
      {compareWith ? (
        <div className="frame-still wipe" data-ready>
          <WipeLayers
            before={srcFor(compareWith.frame, imageBase, devicePixels, bust)}
            after={src}
            boxes={frame.change?.boxes ?? []}
            size={placed}
            labels={{ before: compareWith.label, after: lines.version || 'Now' }}
          />
        </div>
      ) : (
        <Still src={src} alt={`${lines.title}${lines.state ? `, ${lines.state}` : ''}`} />
      )}
      {detail !== 'none' && (
        <div className="frame-chrome">
          <div className="frame-line">
            <span className="frame-title">{lines.title}</span>
            {detail === 'full' && lines.state && <span className="frame-state">{lines.state}</span>}
            <span className="frame-marks">
              {change && (detail === 'full' || change.kind === 'changed') && (
                <span className="frame-change" data-kind={change.kind} data-unseen={(unseen && change.kind === 'changed') || undefined}>
                  {change.text}
                </span>
              )}
              {detail === 'full' && lines.version && <span className="frame-version">{lines.version}</span>}
            </span>
          </div>
          {detail === 'full' && (
            <div className="frame-source" title={lines.sourcePath || undefined}>
              {lines.source || ' '}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * The image itself. An image is loaded and decoded off to the side first and only then put in the
 * page, so panning never waits for a decode. When a different size is wanted, the new one is laid
 * over the old, which stays a moment longer, so a still never blanks.
 */
function Still({ src, alt }: { src: string; alt: string }) {
  const [shown, setShown] = useState<string | null>(null);
  const [under, setUnder] = useState<string | null>(null);
  const first = useRef<string | null>(null);

  useEffect(() => {
    if (src === shown) return;
    let live = true;
    const next = new Image();
    next.decoding = 'async';
    next.src = src;
    const swap = () => {
      if (!live) return;
      first.current ??= src;
      setUnder(shown);
      setShown(src);
    };
    // Show it even if decoding fails; the <img> will then report the error itself.
    next.decode().then(swap, swap);
    return () => {
      live = false;
    };
  }, [src, shown]);

  useEffect(() => {
    if (under === null) return;
    const timer = setTimeout(() => setUnder(null), 240);
    return () => clearTimeout(timer);
  }, [under]);

  return (
    <div className="frame-still" data-loaded={shown !== null || undefined}>
      {under !== null && under !== shown && <img key={under} src={under} alt="" decoding="async" draggable={false} />}
      {shown !== null && <img key={shown} src={shown} alt={alt} decoding="async" draggable={false} data-first={first.current === shown || undefined} />}
    </div>
  );
}
