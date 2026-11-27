import type { Frame } from './records.ts';

const positive = (n: number | undefined) => Number.isFinite(n) && n! > 0;

/** Old captures could serialize an infinite scale as null. Repair on replay, never rewrite history. */
export function repairFrameScale(frame: Frame, before?: Frame): Frame {
  const usable = (scale: number | undefined) => positive(scale)
    && Number.isFinite(frame.image.width / scale!) && Number.isFinite(frame.image.height / scale!);
  if (usable(frame.image.scale)) return frame;
  const viewportWidth = frame.viewport?.width ?? frame.web?.viewport.width;
  const inferred = positive(viewportWidth) ? frame.image.width / viewportWidth! : undefined;
  const previous = before && before.laneId === frame.laneId && before.image.width === frame.image.width ? before.image.scale : undefined;
  const scale = usable(inferred) ? inferred! : usable(previous) ? previous! : 1;
  // Diff boxes were calculated using the broken scale too, so cannot be trusted.
  const { change: _change, ...rest } = frame;
  return { ...rest, image: { ...frame.image, scale } };
}
