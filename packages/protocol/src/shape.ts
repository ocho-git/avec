// The shape of an op a Mac forwards, checked before the room keeps it.
//
// The room replays its log every time it wakes, and every page and Mac applies the same entries. One entry with
// a missing field could throw in `apply` there for good. So every field that `apply`, the canvas or a Mac reads
// is checked for its kind of value: a string is a string, a list a list, a number a finite number.
//
// Kept to kinds of values, not to the exact words: an honest Mac one version ahead of the room may say a phase
// the room has not heard of yet, and must not be refused for it.
import type { Op } from './ops.ts';

type Check = (value: unknown) => boolean;

const str: Check = (v) => typeof v === 'string';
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
const place = obj({ view: str, x: num, y: num });
const signed = isObject;
const anchor = obj({ laneId: str, 'appearance?': str, 'screenId?': str, 'stateId?': str, 'element?': str, 'web?': obj({ path: str, viewport: size, scroll: obj({ x: num, y: num }), rect, 'label?': str, 'mode?': str, 'versionId?': str, 'referenceFrameId?': str }), 'flowId?': str, 'stepIndex?': num, 'place?': place });
const actor = obj({ kind: str });
const comment = obj({
  id: str, threadId: str, author: actor, text: str, mentions: arr(obj({ kind: str })), createdAt: num,
  'reply?': obj({ status: str, 'commentIds?': arr(str), 'readReceipt?': str, 'turnId?': str, 'versionId?': str, 'commit?': str }),
});
const thread = obj({ id: str, anchor, status: str, createdAt: num, 'versionId?': str, 'reopenedAt?': num, 'statusAt?': num, 'releasedAt?': num, 'agentReleased?': bool, 'strokes?': arr(str) });
const lane = obj({ id: str, title: str, platform: str, 'platforms?': arr(str), repoRoot: str, branch: str, 'owner?': str, 'host?': str, 'agent?': str, createdAt: num });
const version = obj({
  id: str, laneId: str, n: num, kind: str, tree: str, 'ref?': str, 'commit?': str, 'sessionId?': str, 'turnId?': str,
  files: arr(obj({ path: str, status: str, source: str })), summary: str, createdAt: num,
});
const frame = obj({
  id: str, laneId: str, versionId: str, source: str, title: str, image, capturedAt: num,
  subject: obj({ screenId: str, 'appearance?': str, 'stateId?': str, 'flowId?': str, 'stepIndex?': num }),
  regions: arr(obj({ kind: str, frame: rect, 'identifier?': str, 'label?': str, 'value?': str, 'parent?': str, 'component?': str, 'source?': str, 'classes?': str })),
  'web?': obj({ path: str, viewport: size, 'ready?': str, 'timeoutMs?': num, 'steps?': arr(obj({ selector: str })) }),
  'webCapture?': obj({ truncated: bool }),
  'referenceFrameId?': str, 'sourceFile?': str, 'sourceLine?': num,
  'viewport?': size, 'pinned?': obj({ top: num, bottom: num }),
  'change?': obj({ fromFrameId: str, boxes: arr(rect), ratio: num }),
});
const map = obj({ screens: arr(obj({ id: str, states: arr(obj({ id: str })) })), 'flows?': arr(obj({ id: str, steps: arr(isObject) })), 'transitions?': arr(isObject), 'app?': isObject });
const stroke = obj({ id: str, anchor, points: arr(arr(num)), color: str, width: num, createdAt: num });
const media = obj({ id: str, laneId: str, place: obj({ view: str, x: num, y: num, width: num }), image, createdAt: num });

/** For each kind of op a Mac may forward, the fields it must carry. */
const shapes: Record<Op['type'], Record<string, Check>> = {
  'work.updated': { laneId: str, agent: str, commentIds: arr(str), phase: str },
  'capture.updated': { laneId: str, versionId: str, phase: str, 'note?': str },
  'lane.registered': { lane },
  'turn.started': { turnId: str, laneId: str, sessionId: str },
  'file.changed': { laneId: str, sessionId: str, path: str, tool: str, 'stills?': arr(str) },
  'agent.message': { laneId: str, sessionId: str, text: str },
  'approval.needed': { laneId: str, sessionId: str, requestId: str, tool: str, summary: str },
  'approval.answered': { requestId: str, answer: str, 'signed?': signed },
  'turn.ended': { laneId: str, sessionId: str, 'versionId?': str, summary: str },
  'version.created': { version },
  'map.updated': { laneId: str, 'versionId?': str, map },
  'frame.captured': { frame },
  'build.published': { laneId: str, versionId: str, bundleId: str, bytes: num, 'sha256?': str },
  'thread.opened': { thread, comment },
  'comment.added': { comment },
  'comment.delivered': { commentId: str, sessionId: str },
  'thread.resolved': { threadId: str },
  'thread.reopened': { threadId: str },
  'thread.released': { threadId: str, released: bool },
  'grant.changed': { host: str, person: str, level: num, 'signed?': signed },
  'member.removed': { personId: str },
  'delivery.held': { laneId: str, agent: str, commentIds: arr(str), 'note?': str },
  'comment.answered': { commentId: str, answer: str },
  'thread.seen': { threadId: str },
  'stroke.added': { stroke },
  'stroke.removed': { strokeId: str },
  'media.added': { media },
  'media.removed': { mediaId: str },
  'iteration.asked': { iteration: obj({ id: str, laneId: str, anchor: obj({ screenId: str, 'stateId?': str }), prompt: str, count: num }) },
  'iteration.planned': { iterationId: str, fromVersionId: str, takes: arr(obj({ id: str, letter: str, direction: str })) },
  'take.updated': { iterationId: str, takeId: str, status: str, 'note?': str, 'versionId?': str },
  'iteration.noted': { iterationId: str, note: str },
  'iteration.decided': { iterationId: str, takeId: either(str, nul) },
  'iteration.ended': { iterationId: str, outcome: str, 'takeId?': str, 'versionId?': str, 'note?': str },
  'agent.wakeAsked': { laneId: str, 'agent?': str },
  'agent.awake': { laneId: str, until: either(num, nul), 'note?': str },
  'lane.chatShared': { laneId: str, shared: bool },
  'device.offered': { personId: str, deviceId: str, publicKey: isObject, name: str },
  'device.trusted': { deviceId: str, trusted: bool },
  'run.waiting': { laneId: str, versionId: str, by: obj({ id: str, name: str }) },
  'run.allowed': { laneId: str, versionId: str, 'signed?': signed },
};

/** Why an op is not the shape its type says, or undefined when it is. */
export function badShape(op: unknown): string | undefined {
  if (!isObject(op) || typeof op.type !== 'string') return 'Not an op.';
  const fields = Object.hasOwn(shapes, op.type) ? shapes[op.type as Op['type']] : undefined;
  if (!fields) return 'Not an op this room knows.';
  return obj(fields)(op) ? undefined : `A ${op.type} with a missing or wrong field.`;
}
