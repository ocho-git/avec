// This browser's own key, for answers only a Mac's owner may give (approving tool use, grants, running a change).
//
// Made once with WebCrypto as an ECDSA P-256 pair whose private half cannot be read out, and kept in IndexedDB.
// The public half is offered on the shared canvas; the owner trusts it on their Mac (`avec open`). A Mac takes such
// an answer from the room only with a fresh signature by a key it trusts (@avec/protocol signing.ts).
import { deviceCode, deviceIdFromHash, deviceKeyText, signedText, type CanvasState, type DeviceKey, type DeviceSig, type Id, type SignedOp } from '@avec/protocol';

export interface BrowserDevice {
  id: Id;
  publicKey: DeviceKey;
  privateKey: CryptoKey;
  /** What the owner sees on the Mac, such as "Safari on Mac". */
  name: string;
}

const DB = 'avec-device';
const STORE = 'keys';
const KEY = 'device';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function open(): Promise<IDBDatabase> {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE);
  return request(r);
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A plain name for this browser, from what it says it is. */
export function browserName(agent: string = navigator.userAgent): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'A browser';
  const system = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Mac OS X|Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Android/.test(agent) ? 'Android' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

async function make(): Promise<{ privateKey: CryptoKey; publicKey: DeviceKey }> {
  // Not extractable: the private half stays in this browser. The public half always can be read.
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { privateKey: pair.privateKey, publicKey: { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y! } };
}

let known: BrowserDevice | undefined;
let keyLoading: Promise<{ privateKey: CryptoKey; publicKey: DeviceKey } | undefined> | undefined;
/** Who is signed in on this page: a browser's id is its key's and its person's. */
let forPerson: Id | undefined;

/**
 * This browser's key, made on first use, with its id for `personId` (the person signed in on the canvas; the last one
 * given when omitted). Undefined where IndexedDB or WebCrypto is missing (a private window), or before anyone is known.
 */
export async function browserDevice(personId?: Id): Promise<BrowserDevice | undefined> {
  const person = personId ?? forPerson;
  if (!person) return undefined;
  forPerson = person;
  keyLoading ??= (async () => {
    try {
      const db = await open();
      let saved = await request(db.transaction(STORE).objectStore(STORE).get(KEY)) as { privateKey: CryptoKey; publicKey: DeviceKey } | undefined;
      if (!saved) {
        saved = await make();
        await request(db.transaction(STORE, 'readwrite').objectStore(STORE).put(saved, KEY));
      }
      return saved;
    } catch {
      return undefined;
    }
  })();
  const saved = await keyLoading;
  if (!saved) return undefined;
  try {
    const id = deviceIdFromHash(hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(deviceKeyText(saved.publicKey, person)))));
    known = { id, publicKey: saved.publicKey, privateKey: saved.privateKey, name: browserName() };
    return known;
  } catch {
    return undefined;
  }
}

/** This browser's device id, once `browserDevice` has loaded it. */
export const knownDeviceId = (): Id | undefined => known?.id;

/** The code to compare with the one the Mac shows. */
export const knownDeviceCode = (): string | undefined => (known ? deviceCode(known.id) : undefined);

/** Signs an op for a canvas, now. Undefined when this browser has no key. */
export async function signOp(op: SignedOp, canvasId: string): Promise<DeviceSig | undefined> {
  const device = await browserDevice();
  if (!device) return undefined;
  const at = Date.now();
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, device.privateKey, new TextEncoder().encode(signedText(op, canvasId, at)));
  return { device: device.id, at, sig: base64url(sig) };
}

/** Whether the Mac `host` trusts this browser, as far as the canvas has been told. */
export function trustedHere(state: CanvasState, host: Id | undefined): boolean {
  const id = knownDeviceId();
  return !!id && !!host && (state.devices?.[id]?.trustedBy ?? []).includes(host);
}

/** What the owner is told when this browser is not trusted yet by that Mac. */
export function untrustedLine(mac: string): string {
  const code = knownDeviceCode();
  return `This browser isn’t trusted by ${mac.replace(/^Your /, 'your ')} yet. Trust it from the Mac once (avec open), then approve here.${code ? ` Its code is ${code}.` : ''}`;
}
