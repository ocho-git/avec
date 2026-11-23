// Small builders for test data.
import type { ElementRegion, Frame, FrameSubject, LogEntry, Op, ScreenMap } from '@avec/protocol';

export function frame(id: string, subject: FrameSubject, more: Partial<Frame> = {}): Frame {
  return {
    id,
    laneId: 'lane',
    versionId: 'v1',
    subject,
    source: subject.flowId === undefined ? 'preview' : 'flow',
    title: id,
    image: { hash: 'a'.repeat(64), width: 1206, height: 2622, scale: 3 },
    regions: [],
    capturedAt: 0,
    ...more,
  };
}

export function region(kind: string, x: number, y: number, width: number, height: number, more: Partial<ElementRegion> = {}): ElementRegion {
  return { kind, frame: { x, y, width, height }, ...more };
}

export function log(ops: Op[]): LogEntry[] {
  return ops.map((op, i) => ({ seq: i + 1, at: 1000 + i, actor: { kind: 'system' }, op }));
}

export const map: ScreenMap = {
  version: 1,
  app: { name: 'Test' },
  screens: [
    { id: 'List', title: 'List', source: 'App/List.swift', states: [{ id: 'default', title: 'Default' }, { id: 'empty', title: 'Empty' }] },
    { id: 'Detail', title: 'Detail', states: [{ id: 'default', title: 'Default' }] },
    { id: 'Menu', title: 'Menu', states: [{ id: 'default', title: 'Default' }] },
  ],
  transitions: [],
  flows: [
    { id: 'open', title: 'Open one', steps: [{ screen: 'List' }, { screen: 'Detail', tap: 'List.row.*' }, { screen: 'List', tap: 'Detail.back' }] },
  ],
};

export const SCREEN = { width: 402, height: 874 };
