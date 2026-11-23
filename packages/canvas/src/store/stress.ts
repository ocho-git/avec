// Repeats a log's frames until there are `count`, for checking that the canvas stays fast. Pure.
// Each copy is its own screen and its own flow, so the grid lays them out as it would a larger app.
import type { Frame, LogEntry, MapFlow, MapScreen, Op, ScreenMap } from '@avec/protocol';

/** With `changed`, every copy is marked as changed against the still it copies, as after a large turn. */
export function repeatFrames(entries: readonly LogEntry[], count: number, changed = false): LogEntry[] {
  const frames = entries.flatMap((e) => (e.op.type === 'frame.captured' ? [e.op.frame] : []));
  const mapEntry = entries.findLast((e) => e.op.type === 'map.updated');
  if (frames.length === 0 || count <= frames.length) return [...entries];

  const tag = (id: string, copy: number) => `${id}~${copy}`;
  const baseMap = mapEntry?.op.type === 'map.updated' ? mapEntry.op.map : undefined;
  const screens: MapScreen[] = [...(baseMap?.screens ?? [])];
  const flows: MapFlow[] = [...(baseMap?.flows ?? [])];
  const extra: Frame[] = [];

  for (let copy = 1; frames.length + extra.length < count; copy++) {
    for (const s of baseMap?.screens ?? []) screens.push({ ...s, id: tag(s.id, copy) });
    for (const f of baseMap?.flows ?? []) {
      flows.push({ ...f, id: tag(f.id, copy), steps: f.steps.map((step) => ({ ...step, screen: tag(step.screen, copy) })) });
    }
    for (const frame of frames) {
      if (frames.length + extra.length >= count) break;
      const subject = { ...frame.subject, screenId: tag(frame.subject.screenId, copy) };
      if (subject.flowId !== undefined) subject.flowId = tag(subject.flowId, copy);
      const copied: Frame = { ...frame, id: tag(frame.id, copy), subject };
      if (changed) copied.change = { fromFrameId: frame.id, boxes: [{ x: 24, y: 120 + (copy % 5) * 90, width: 200, height: 48 }], ratio: 0.03 };
      extra.push(copied);
    }
  }

  const out: LogEntry[] = entries.map((e) => ({ ...e }));
  const last = out[out.length - 1]!;
  const push = (op: Op) => out.push({ seq: out.length + 1, at: last.at, actor: { kind: 'system' }, op });
  if (baseMap && mapEntry?.op.type === 'map.updated') {
    const map: ScreenMap = { ...baseMap, screens, flows };
    push({ type: 'map.updated', laneId: mapEntry.op.laneId, map });
  }
  for (const frame of extra) push({ type: 'frame.captured', frame });
  return out;
}
