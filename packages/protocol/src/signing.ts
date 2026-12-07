// Answers that only a Mac's owner may give, signed by the browser they gave them in.
//
// The room passes on who said what, but a Mac does not take the room's word for answers that let something run on
// it: approving what its agent does, granting someone rights, running a change. Each browser makes its own key
// pair (ECDSA P-256, the private half never leaves the browser) and offers the public half. The Mac's owner trusts
// it on the Mac itself. From then on, such an answer from the shared canvas counts on that Mac only when it carries
// a fresh signature by a key the Mac trusts. Pure: the signing and checking themselves are WebCrypto's and Node's.
import { sha256Hex } from './sha256.ts';
import type { Id, Time } from './records.ts';
import type { Op } from './ops.ts';

/** A P-256 public key as a JWK, with only the parts that say which key it is. */
export interface DeviceKey {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

/** A browser's signature on an op: which browser, when, and the signature (raw r‖s, base64url). */
export interface DeviceSig {
  device: Id;
  at: Time;
  sig: string;
}

/** Ops a browser signs. */
export type SignedOp = Extract<Op, { type: 'approval.answered' | 'grant.changed' | 'run.allowed' | 'run.declined' }>;

export const isSignable = (op: Op): op is SignedOp => op.type === 'approval.answered' || op.type === 'grant.changed' || op.type === 'run.allowed' || op.type === 'run.declined';

/** How old a signature may be when a Mac checks it. */
export const SIGNATURE_MAX_AGE_MS = 10 * 60_000;

const coord = /^[A-Za-z0-9_-]{43}$/;

/** The key as offered, or undefined when it is not a P-256 public key. */
export function deviceKeyOf(input: unknown): DeviceKey | undefined {
  const k = input as Partial<DeviceKey> | undefined;
  if (!k || k.kty !== 'EC' || k.crv !== 'P-256' || typeof k.x !== 'string' || typeof k.y !== 'string' || !coord.test(k.x) || !coord.test(k.y)) return undefined;
  return { kty: 'EC', crv: 'P-256', x: k.x, y: k.y };
}

/** A signature as sent, or undefined when it does not look like one. */
export function deviceSigOf(input: unknown): DeviceSig | undefined {
  const s = input as Partial<DeviceSig> | undefined;
  if (!s || typeof s.device !== 'string' || !/^dv_[0-9a-f]{24}$/.test(s.device) || !Number.isFinite(s.at) || typeof s.sig !== 'string' || !/^[A-Za-z0-9_-]{80,100}$/.test(s.sig)) return undefined;
  return { device: s.device, at: s.at as number, sig: s.sig };
}

/**
 * What the device id is the hash of: the key and the person it is offered for. So one person's browser has an id
 * nobody else can offer first: the same key under another person is another id.
 */
export const deviceKeyText = (key: DeviceKey, personId: Id): string => `${personId}:${key.x}.${key.y}`;

/** The device id for a key, from the hex SHA-256 of `deviceKeyText`. */
export const deviceIdFromHash = (hex: string): Id => `dv_${hex.slice(0, 24)}`;

/** The device id a person's browser with this key has. */
export const deviceIdFor = (key: DeviceKey, personId: Id): Id => deviceIdFromHash(sha256Hex(deviceKeyText(key, personId)));

/** A short code to compare by eye on the browser and on the Mac. */
export const deviceCode = (deviceId: Id): string => deviceId.slice(3, 11).toUpperCase().replace(/^(.{4})/, '$1-');

/** JSON with keys in order and nothing undefined, so the browser and the Mac sign and check the same text. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The parts of an op a signature covers: what it does, never the signature itself. */
export function signedPart(op: SignedOp): Record<string, unknown> {
  switch (op.type) {
    case 'approval.answered':
      return { type: op.type, requestId: op.requestId, answer: op.answer };
    case 'grant.changed':
      return { type: op.type, host: op.host, person: op.person, level: op.level };
    case 'run.allowed':
      return { type: op.type, laneId: op.laneId, versionId: op.versionId, ...(op.firstBuild ? { firstBuild: true } : {}), ...(op.back ? { back: true } : {}), ...(op.card !== undefined ? { card: op.card } : {}), ...(op.after !== undefined ? { after: op.after } : {}) };
    case 'run.declined':
      return { type: op.type, laneId: op.laneId, versionId: op.versionId, ...(op.card !== undefined ? { card: op.card } : {}) };
  }
}

/** The text a browser signs: the op, the canvas it is for, and when. */
export function signedText(op: SignedOp, canvasId: string, at: Time): string {
  return canonical({ v: 1, canvasId, at, op: signedPart(op) });
}
