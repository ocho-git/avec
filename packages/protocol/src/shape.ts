// The shape of an op a Mac forwards, checked before the room keeps it.
//
// The room replays its log every time it wakes, and every page and Mac applies the same entries. One entry with
// a missing field could throw in `apply` there for good. So the fields `apply` and the canvas read are checked:
// ids look like ids, a string is a string, a list a list, a number a finite number, and the few values they
// branch on (a thread's status, a grant's level, a map's parts) are what they can handle. Nested parts nobody
// reads before checking (a region's extra fields, a map's states beyond their ids) are not looked into.
//
// Kept loose where it can be: an honest Mac one version ahead of the room may say a phase the room has not
// heard of yet, and must not be refused for it. What `apply` repairs (a still's scale written as null by old
// captures) is accepted as it is.
import { framesOf, type Op } from './ops.ts';
import { MAX_DISTANCE } from './records.ts';
import { DEFAULT_BRANCHES } from './together.ts';

type Check = (value: unknown) => boolean;

/** Text of at most `max` characters. Every string has a cap: what a Mac sends ends up in front of agents. */
const text = (max: number): Check => (v) => typeof v === 'string' && v.length <= max;
const str: Check = text(10_000);
/**
 * An id, as every id a canvas or a Mac makes looks: a short lowercase prefix, an underscore, 6 to 40 letters and
 * digits (`newId` on the Mac and on the page, `admit` for a browser). Nothing else: ids are printed into what an
 * agent reads, as Avec's own words.
 */
export const ID_PATTERN = /^[a-z]{1,8}_[A-Za-z0-9]{6,40}$/;
const id: Check = (v) => typeof v === 'string' && ID_PATTERN.test(v);
/** A person's id, as sign-in makes them (`p_` and letters and digits). `someone` (`SOMEONE`) is nobody's. */
export const PERSON_ID_PATTERN = /^p_[A-Za-z0-9]{3,40}$/;
const personId: Check = (v) => typeof v === 'string' && PERSON_ID_PATTERN.test(v) && v !== 'someone';
const num: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const bool: Check = (v) => typeof v === 'boolean';
const nul: Check = (v) => v === null;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (each: Check): Check => (v) => Array.isArray(v) && v.every(each);
const either = (...checks: Check[]): Check => (v) => checks.some((check) => check(v));
/** An object with these fields. A key ending in `?` may be absent or undefined; present, it must pass. */
const obj = (fields: Record<string, Check>): Check => (v) => {
  if (!isObject(v)) return false;
  for (const [key, check] of Object.entries(fields)) {
    const optional = key.endsWith('?');
    const value = v[optional ? key.slice(0, -1) : key];
    if (value === undefined ? !optional : !check(value)) return false;
  }
  return true;
};

const size = obj({ width: num, height: num });
const rect = obj({ x: num, y: num, width: num, height: num });
const image = obj({ hash: str, width: num, height: num, scale: num });
/** A still's picture: old captures wrote an infinite scale as null, and `apply` repairs any scale that is not usable. */
const stillImage = obj({ hash: (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v), width: num, height: num, scale: either(num, nul) });
const place = obj({ view: str, x: num, y: num });
const signed = isObject;
// As `admit` holds a browser's anchor: a screen or state of at most 200 characters, an element of 500, a path of 2048.
const anchor = obj({ laneId: id, 'appearance?': text(10), 'screenId?': text(200), 'stateId?': text(200), 'element?': text(500), 'size?': text(40), 'web?': obj({ path: text(2048), viewport: size, scroll: obj({ x: num, y: num }), rect, 'label?': text(200), 'mode?': text(10), 'versionId?': id, 'referenceFrameId?': id }), 'flowId?': text(200), 'stepIndex?': num, 'place?': place });
const actor = obj({ kind: str });
const comment = obj({
  id: id, threadId: id, author: actor, text: text(4000), mentions: arr(obj({ kind: str })), createdAt: num,
  'reply?': obj({ status: str, 'commentIds?': arr(id), 'readReceipt?': id, 'turnId?': id, 'versionId?': id, 'commit?': str }),
});
const thread = obj({ id: id, anchor, status: (v) => v === 'open' || v === 'resolved', createdAt: num, 'versionId?': id, 'reopenedAt?': num, 'statusAt?': num, 'releasedAt?': num, 'agentReleased?': bool, 'strokes?': arr(id), 'askedFrom?': id });
const lane = obj({ id: id, title: text(200), platform: text(10), 'platforms?': arr(text(10)), repoRoot: text(1000), branch: text(300), 'owner?': str, 'host?': str, 'agent?': str, createdAt: num, 'project?': id, 'retiredAt?': num, 'repo?': text(64) });
/** A whole number, zero or more. */
const count: Check = (v) => Number.isInteger(v) && (v as number) >= 0;
/** How far a version is from the base: a default branch's name, commits, and counts that stay small. */
const distance: Check = (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_DISTANCE;
const oid: Check = (v) => typeof v === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(v);
const versionBase = obj({ branch: (v) => typeof v === 'string' && DEFAULT_BRANCHES.includes(v), commit: oid, 'against?': (v) => v === 'room', 'head?': oid, ahead: distance, behind: distance, files: distance, 'landed?': (v) => v === true });
const version = obj({
  id: id, laneId: id, n: num, kind: str, tree: str, 'ref?': str, 'commit?': str, 'head?': oid, 'sessionId?': str, 'turnId?': id,
  files: arr(obj({ path: str, status: str, source: str })), summary: str, createdAt: num,
  'base?': versionBase,
});
const region = obj({ kind: str, frame: rect, 'identifier?': str, 'label?': str, 'value?': str, 'parent?': str, 'component?': str, 'source?': str, 'classes?': str });
const frame = obj({
  id: id, laneId: id, versionId: id, source: str, title: str, image: stillImage, capturedAt: num,
  subject: obj({ screenId: str, 'appearance?': str, 'stateId?': str, 'flowId?': str, 'stepIndex?': num, 'size?': str }),
  regions: arr(region),
  'web?': obj({ path: str, viewport: size, 'ready?': str, 'timeoutMs?': num, 'steps?': arr(obj({ selector: str })) }),
  'webCapture?': obj({ truncated: bool }),
  'referenceFrameId?': id, 'sourceFile?': str, 'sourceLine?': num,
  'viewport?': size, 'pinned?': obj({ top: num, bottom: num }),
  'change?': obj({ fromFrameId: id, boxes: arr(rect), ratio: num }), 'sizePreview?': bool, 'details?': (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v),
});
/** At most this many regions and change boxes in a still's details, and this long each of a region's texts. */
export const MAX_DETAIL_REGIONS = 5000, MAX_DETAIL_BOXES = 2000, MAX_REGION_TEXT = 2000;
/** The largest picture the room keeps (the Worker refuses more): what a Mac may read back. */
export const MAX_ROOM_PICTURE_BYTES = 12_000_000;
/** At most this many boxes, and moved regions, in one `frame.compared`: what a Mac sends (compare.ts). */
export const MAX_COMPARED_MOVED = 200;
const regionTexts = ['label', 'value', 'identifier', 'parent', 'component', 'source', 'classes'] as const;

/**
 * A still's details (`Frame.details`) as read from anywhere: every region and box checked as a frame's are in the
 * log, at most so many, each region's texts at most `MAX_REGION_TEXT` long (cut when `cut`, refused otherwise).
 * Undefined when it is not details at all.
 */
export function readDetails(value: unknown, cut = true): { regions: unknown[]; boxes: unknown[] } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const boxes = v.boxes === undefined ? [] : v.boxes;
  if (!Array.isArray(v.regions) || !Array.isArray(boxes) || v.regions.length > MAX_DETAIL_REGIONS || boxes.length > MAX_DETAIL_BOXES) return undefined;
  if (!boxes.every((b) => rect(b))) return undefined;
  const regions: unknown[] = [];
  for (const r of v.regions as unknown[]) {
    if (typeof r !== 'object' || r === null) return undefined;
    const each = { ...(r as Record<string, unknown>) };
    // Cut before the shape is checked, so a text of any length is cut, not refused, when `cut`.
    for (const f of regionTexts) {
      if (typeof each[f] !== 'string' || (each[f] as string).length <= MAX_REGION_TEXT) continue;
      if (!cut) return undefined;
      each[f] = (each[f] as string).slice(0, MAX_REGION_TEXT);
    }
    if (!region(each)) return undefined;
    regions.push(each);
  }
  return { regions, boxes };
}

/**
 * A still's details made to fit what every reader takes (`readDetails` without cutting): at most so many regions and
 * boxes, each text cut to `MAX_REGION_TEXT`, a region of the wrong shape left out. The Mac stores only this, so the
 * Worker never refuses details for their size.
 */
export function fitDetails<D extends { regions: readonly unknown[]; boxes: readonly unknown[] }>(details: D): D {
  const regions = details.regions.slice(0, MAX_DETAIL_REGIONS).flatMap((r) => {
    if (typeof r !== 'object' || r === null) return [];
    const each = { ...(r as Record<string, unknown>) };
    for (const f of regionTexts) if (typeof each[f] === 'string' && (each[f] as string).length > MAX_REGION_TEXT) each[f] = (each[f] as string).slice(0, MAX_REGION_TEXT);
    return region(each) ? [each] : [];
  });
  return { ...details, regions, boxes: details.boxes.slice(0, MAX_DETAIL_BOXES).filter((b) => rect(b)) } as D;
}

/** At most this many stills in one `frames.captured`: the sizes of one state. */
export const MAX_FRAMES_AT_ONCE = 16;
// As `validateMap` checks it on the Mac before a map is logged: the canvas reads `app.web` and every list.
const map = obj({
  version: (v) => v === 1,
  app: obj({ name: str, 'web?': obj({ origin: str }), 'appearances?': arr(str) }),
  screens: arr(obj({ id: str, title: str, states: arr(obj({ id: str, title: str })) })),
  transitions: arr(obj({ from: str, element: str, to: str })),
  flows: arr(obj({ id: str, title: str, steps: arr(obj({ screen: str })) })),
});
const stroke = obj({ id: id, anchor, points: arr(arr(num)), color: str, width: num, createdAt: num });
const media = obj({ id: id, laneId: id, place: obj({ view: str, x: num, y: num, width: num }), image, createdAt: num });

/** For each kind of op a Mac may forward, the fields it must carry. */
const shapes: Record<Op['type'], Record<string, Check>> = {
  'work.updated': { laneId: id, agent: str, commentIds: arr(id), phase: str },
  'capture.updated': { laneId: id, versionId: id, phase: str, 'note?': str },
  'lane.registered': { lane },
  'lane.seen': { laneId: id, 'cleared?': (v) => v === true },
  'turn.started': { turnId: id, laneId: id, sessionId: str },
  'file.changed': { laneId: id, sessionId: str, path: str, tool: str, 'stills?': arr(str) },
  'agent.message': { laneId: id, sessionId: str, text: str },
  'approval.needed': { laneId: id, sessionId: str, requestId: id, tool: str, summary: str },
  'approval.answered': { requestId: id, answer: str, 'signed?': signed },
  'turn.ended': { laneId: id, sessionId: str, 'versionId?': id, summary: str },
  'version.created': { version },
  'version.measured': { laneId: id, versionId: id, base: versionBase },
  'map.updated': { laneId: id, 'versionId?': id, map },
  'frame.captured': { frame },
  // Each part laid over `common` must be a whole frame.
  'frames.captured': {
    common: isObject,
    frames: (v) => Array.isArray(v) && v.length > 0 && v.length <= MAX_FRAMES_AT_ONCE && v.every(isObject),
  },
  'frame.compared': { laneId: id, frameId: id, baseFrameId: id, ratio: (v) => num(v) && (v as number) >= 0 && (v as number) <= 1, boxes: (v) => Array.isArray(v) && v.length <= MAX_COMPARED_MOVED && v.every(rect), moved: (v) => v === null || Array.isArray(v) && v.length <= MAX_COMPARED_MOVED && v.every((m) => typeof m === 'string' && m.length <= MAX_REGION_TEXT) },
  'build.published': { laneId: id, versionId: id, bundleId: str, bytes: num, 'sha256?': str },
  'thread.opened': { thread, comment },
  'comment.added': { comment },
  'comment.delivered': { commentId: id, sessionId: str },
  'thread.resolved': { threadId: id },
  'thread.reopened': { threadId: id },
  'thread.released': { threadId: id, released: bool },
  'grant.changed': { host: str, person: personId, level: (v) => v === 1 || v === 2 || v === 3, 'signed?': signed },
  'member.removed': { personId: personId, 'canvas?': str },
  'delivery.held': { laneId: id, agent: str, commentIds: arr(id), 'note?': str },
  'comment.answered': { commentId: id, answer: str },
  'thread.seen': { threadId: id },
  'stroke.added': { stroke },
  'stroke.removed': { strokeId: id },
  'media.added': { media },
  'media.removed': { mediaId: id },
  'iteration.asked': { iteration: obj({ id: id, laneId: id, anchor: obj({ screenId: str, 'stateId?': str }), prompt: str, count: num }) },
  'iteration.planned': { iterationId: id, fromVersionId: id, takes: arr(obj({ id: id, letter: str, direction: str })) },
  'take.updated': { iterationId: id, takeId: id, status: str, 'note?': str, 'versionId?': id },
  'iteration.noted': { iterationId: id, note: str },
  'iteration.decided': { iterationId: id, takeId: either(id, nul) },
  'iteration.ended': { iterationId: id, outcome: str, 'takeId?': id, 'versionId?': id, 'note?': str },
  'agent.wakeAsked': { laneId: id, 'agent?': str },
  'agent.awake': { laneId: id, until: either(num, nul), 'note?': str },
  'lane.chatShared': { laneId: id, shared: bool },
  'device.offered': { personId: str, deviceId: id, publicKey: isObject, name: str },
  'device.trusted': { deviceId: id, trusted: bool },
  'run.queued': { laneId: id, versionId: id, turnId: id },
  'run.waiting': { laneId: id, versionId: id, by: obj({ id: str, name: str }), 'others?': arr(obj({ id: str, name: str })), 'firstBuild?': (v) => v === true, 'mine?': (v) => v === true, 'declined?': id, 'since?': (v) => typeof v === 'number' && Number.isFinite(v), 'also?': arr(obj({ laneId: id, versionId: id })), 'unread?': str, 'working?': (v) => v === true, 'closes?': (v) => v === true, 'again?': (v) => v === true, 'guarded?': (v) => v === true, 'tree?': (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v), 'changed?': arr(str), 'changedMore?': (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0, 'changes?': (v) => Array.isArray(v) && v.length <= 500 && v.every(obj({ path: str, how: (h) => h === 'added' || h === 'removed' || h === 'changed' || h === 'mode' })), 'changeCount?': (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0, 'wide?': (v) => v === true, 'ownServer?': (v) => v === true },
  'run.allowed': { laneId: id, versionId: id, 'firstBuild?': (v) => v === true, 'back?': (v) => v === true, 'card?': (v) => typeof v === 'number' && Number.isFinite(v), 'after?': (v) => typeof v === 'number' && Number.isFinite(v), 'signed?': signed },
  'run.declined': { laneId: id, versionId: id, 'card?': (v) => typeof v === 'number' && Number.isFinite(v), 'signed?': signed },
  'run.closed': { laneId: id },
};

/** Why an op is not the shape its type says, or undefined when it is. */
export function badShape(op: unknown): string | undefined {
  if (!isObject(op) || typeof op.type !== 'string') return 'Not an op.';
  const fields = Object.hasOwn(shapes, op.type) ? shapes[op.type as Op['type']] : undefined;
  if (!fields) return 'Not an op this room knows.';
  if (!obj(fields)(op)) return `A ${op.type} with a missing or wrong field.`;
  if (op.type === 'frames.captured' && !framesOf(op as Op).every((f) => frame(f))) return 'A frames.captured with a missing or wrong field.';
  return undefined;
}
