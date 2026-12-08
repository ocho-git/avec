// Browsers this Mac's owner trusts, and the check on what the room copies down.
//
// The room passes on who said what, and this Mac does not take its word for answers that let something run here:
// approving what an agent does, granting someone rights, running a change. Such an answer from the shared canvas
// counts only with a fresh signature by a browser key that the owner trusted on this Mac itself (the local page,
// or `avec devices`). The trusted keys are kept in this Mac's store and never come from the room (signing.ts).
// Changes to this Mac's threads are checked here by the room's own rule too, so a misbehaving room cannot cut an
// agent off.
import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  deviceCode, deviceIdFromHash, deviceKeyText, isMyHost, judgedAs, laneOfTake, mayChangeThread, own, ownsLane, signedText, SIGNATURE_MAX_AGE_MS,
  type DeviceKey, type Id, type Lane, type LogEntry, type SignedOp,
} from '@avec/protocol';
import type { Lanes } from './lanes.ts';
import { OVERWRITES, recordsOf } from './record-ids.ts';
import { lanesOfOp } from './share-scope.ts';
import { LOCAL, ROOM_UNKNOWN, type Store, type TrustedDevice } from './store.ts';

const system = { kind: 'system' } as const;

/** Whether a record's origin is this room: the same canvas, or a room before rooms were told apart. */
const sameRoom = (origin: string | undefined, room: string): boolean => origin !== undefined && origin !== LOCAL && (origin === room || origin === ROOM_UNKNOWN || room === ROOM_UNKNOWN);

/** The device id a person's key must have: `dv_` and the start of the SHA-256 of the person and its coordinates. */
export function deviceIdOf(key: DeviceKey, personId: Id): Id {
  return deviceIdFromHash(createHash('sha256').update(deviceKeyText(key, personId)).digest('hex'));
}

/** Whether `sig` (raw r‖s, base64url) is the key's ECDSA P-256 signature on the op for this canvas at that time. */
export function verifySigned(op: SignedOp, canvasId: string, at: number, sig: string, key: DeviceKey): boolean {
  try {
    const publicKey = createPublicKey({ key: { kty: key.kty, crv: key.crv, x: key.x, y: key.y }, format: 'jwk' });
    return verify('sha256', Buffer.from(signedText(op, canvasId, at)), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  } catch {
    return false;
  }
}

export interface DeviceView {
  id: Id;
  personId: Id;
  name: string;
  /** Eight characters to compare with what the browser shows. */
  code: string;
  trusted: boolean;
  trustedAt?: number;
  /** Whether it is a browser of this Mac's owner. */
  owner: boolean;
  /** Whose it is, as the room named them when it was offered or trusted. Undefined when this Mac never heard. */
  person?: string;
  /** Trusted before a browser's id was its person's too: it signs nothing now, and must be trusted again. */
  trustAgain?: true;
}

export class Devices {
  readonly store: Store;
  readonly lanes: Lanes;
  /** The shared canvas's id, which every signature covers. Undefined while this Mac shares nothing. */
  #canvasId: () => string | undefined;
  #now: () => number;

  constructor(store: Store, lanes: Lanes, canvasId: () => string | undefined, now: () => number = Date.now) {
    this.store = store;
    this.lanes = lanes;
    this.#canvasId = canvasId;
    this.#now = now;
    // Signatures already taken are kept (`signature-used:`), so the room cannot play one back, even after a restart.
    // Past their age they are refused anyway, and forgotten.
    for (const [key, at] of store.metaPrefixed('signature-used:')) if (now() - Number(at) > 2 * SIGNATURE_MAX_AGE_MS) store.deleteMeta(key);
  }

  /** Browsers offered on the canvas and the ones trusted here, the owner's first. */
  list(): DeviceView[] {
    const owners = this.lanes.here.owners ?? new Set<string>();
    const trusted = new Map(this.store.trustedDevices().map((d) => [d.id, d]));
    const offered = Object.values(this.store.state.devices ?? {});
    const views: DeviceView[] = offered.map((d) => {
      const t = trusted.get(d.id);
      return { id: d.id, personId: d.personId, name: d.name, code: deviceCode(d.id), trusted: !!t, ...(t ? { trustedAt: t.trustedAt } : {}), owner: owners.has(d.personId) };
    });
    // Trusted here, though the room no longer lists it (another canvas, or a new room).
    for (const t of trusted.values()) if (!views.some((v) => v.id === t.id)) views.push({ id: t.id, personId: t.personId, name: t.name, code: deviceCode(t.id), trusted: true, trustedAt: t.trustedAt, owner: owners.has(t.personId) });
    for (const v of views) {
      const t = trusted.get(v.id);
      if (t && deviceIdOf(t.publicKey, t.personId) !== t.id) v.trustAgain = true;
      const person = this.#personName(v.personId);
      if (person) v.person = person;
    }
    return views.sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name));
  }

  /** Trusts a browser that was offered on the canvas. Its key must be the one its id was made from. */
  trust(deviceId: Id): DeviceView {
    const offered = this.store.state.devices?.[deviceId];
    if (!offered) throw new Error('No browser with that id was offered on the canvas.');
    if (deviceIdOf(offered.publicKey, offered.personId) !== offered.id) throw new Error('That browser’s key does not match its id. It was not trusted.');
    this.store.trustDevice({ id: offered.id, personId: offered.personId, name: offered.name, publicKey: offered.publicKey });
    if (offered.personName) this.store.setMeta(`personName:${offered.personId}`, offered.personName);
    this.store.append(system, { type: 'device.trusted', deviceId, trusted: true });
    // The same browser trusted before under an id from before ids were its person's: the same person and the same key
    // can only be that browser, so the old entry, which signs nothing now, goes.
    const key = JSON.stringify(offered.publicKey);
    for (const old of this.store.trustedDevices()) {
      if (old.id !== offered.id && old.personId === offered.personId && JSON.stringify(old.publicKey) === key && deviceIdOf(old.publicKey, old.personId) !== old.id) this.remove(old.id);
    }
    return this.list().find((d) => d.id === deviceId)!;
  }

  /** Whose a browser is: as the room named them on its offer, as kept when it was trusted, or this Mac's owner. */
  #personName(personId: Id): string | undefined {
    const offered = Object.values(this.store.state.devices ?? {}).find((d) => d.personId === personId && d.personName)?.personName;
    if (offered) return offered;
    const kept = this.store.meta(`personName:${personId}`);
    if (kept) return kept;
    return this.lanes.macOwner() === personId ? this.store.meta('macOwnerName') : undefined;
  }

  /** Stops trusting a browser. Returns whether it was trusted. */
  remove(deviceId: Id): boolean {
    const was = this.store.forgetDevice(deviceId);
    if (was || this.store.state.devices?.[deviceId]?.trustedBy?.length) this.store.append(system, { type: 'device.trusted', deviceId, trusted: false });
    return was;
  }

  /** This Mac's own lane (or a take of one), when `laneId` is one. */
  #local(laneId: Id | undefined): Lane | undefined {
    const state = this.store.state;
    const lane = own(state.lanes, laneId ?? '') ?? own(state.lanes, laneOfTake(state, laneId ?? '') ?? '');
    return this.lanes.isLocal(lane) ? lane : undefined;
  }

  /** Why a signed answer from `person` is not taken, or undefined when it is. */
  #unsigned(op: SignedOp, person: Id, canvas: string): string | undefined {
    const signed = op.signed;
    if (!signed) return 'Not signed by a browser this Mac trusts.';
    const device: TrustedDevice | undefined = this.store.trustedDevice(signed.device);
    if (!device || device.personId !== person) return 'Signed by a browser this Mac does not trust.';
    if (deviceIdOf(device.publicKey, device.personId) !== device.id) return 'That browser was trusted before its id was its person’s. Trust it again.';
    const age = this.#now() - signed.at;
    if (age > SIGNATURE_MAX_AGE_MS || age < -60_000) return 'The signature is too old.';
    const canvasId = canvas;
    if (!canvasId) return 'This Mac shares no canvas.';
    if (this.store.meta(`signature-used:${signed.sig}`) !== undefined) return 'That signature was used already.';
    if (!verifySigned(op, canvasId, signed.at, signed.sig, device.publicKey)) return 'The signature does not match.';
    this.store.setMeta(`signature-used:${signed.sig}`, String(signed.at));
    return undefined;
  }

  /**
   * The projects shared to a canvas, by lane id: set by the daemon, which holds the shares. Undefined while it does not
   * say (tests of one share): then only the other checks apply.
   */
  sharedOn: ((canvasId: string) => readonly Id[] | undefined) | undefined;

  /**
   * Why an entry from one canvas's room speaks for something that is not that canvas's: one of this Mac's projects not
   * shared there, a project another room sent, or this Mac's name in another room. Undefined when it does not.
   */
  #elsewhere(entry: LogEntry, canvas: string): string | undefined {
    const { op } = entry;
    const state = this.store.state;
    const removed = new Map<string, string>();
    if (op.type === 'stroke.removed') { const id = state.strokes[op.strokeId]?.anchor.laneId; if (id) removed.set(op.strokeId, id); }
    if (op.type === 'media.removed') { const id = state.media[op.mediaId]?.laneId; if (id) removed.set(op.mediaId, id); }
    const lanes = lanesOfOp(op, state, removed);
    if (lanes !== 'none') {
      const shared = this.sharedOn?.(canvas);
      for (const id of lanes) {
        if (id === undefined) continue; // Something this log does not know: it changes nothing here.
        const lane = own(state.lanes, id);
        if (this.lanes.isLocal(lane) || (!lane && shared?.includes(id))) {
          if (shared && !shared.includes(id)) return 'That project is not shared to this canvas.';
          if (op.type === 'lane.registered') return 'Only this Mac says what its own projects are.';
          continue;
        }
        const from = this.store.canvasOfLane(id);
        if (lane && from !== undefined && from !== canvas) return 'That project belongs to another canvas.';
      }
      return undefined;
    }
    if (op.type === 'grant.changed' && isMyHost(this.lanes.here, op.host) && op.host !== (this.lanes.identityIn(canvas)?.host ?? this.lanes.here.host)) return 'A grant for this Mac under another canvas’s name.';
    // Another Mac's grant: only one this room has shown here, by a project it sent.
    if (op.type === 'grant.changed' && !isMyHost(this.lanes.here, op.host) && !this.store.hostsShownBy(this.store.roomCanvas(canvas)).has(op.host)) return 'A grant for a Mac this canvas has not shown.';
    return undefined;
  }

  /** Whether a lane (or a take, as its lane) is one of this Mac's own. */
  #localLane(laneId: Id | undefined): boolean {
    if (laneId === undefined) return false;
    const state = this.store.state;
    return this.lanes.isLocal(own(state.lanes, laneOfTake(state, laneId) ?? laneId));
  }

  /** Whether a lane (or a take, as its lane) is the canvas's: one of this Mac's shared there, or one its room sent. */
  #belongs(laneId: Id | undefined, room: string): boolean {
    if (laneId === undefined) return false;
    const state = this.store.state;
    const id = laneOfTake(state, laneId) ?? laneId;
    const lane = own(state.lanes, id);
    if (this.lanes.isLocal(lane)) { const shared = this.sharedOn?.(room); return !shared || shared.includes(id); }
    return sameRoom(this.store.originOf('lane', id)?.canvas, room);
  }

  /**
   * Why an entry from a room names a record that is not that room's to make or touch, or undefined when it does not.
   * A room makes only ids nobody holds yet (one that keeps the first record may say it again, from the same room), and
   * touches only records it sent, or ones this Mac made on a project of that canvas. A record keeps the lane it was
   * made on: an op that names it on another lane is refused.
   */
  #foreign(entry: LogEntry, room: string): string | undefined {
    const { op } = entry;
    const refs = recordsOf(op, this.store.state);
    // One namespace: an id made here is held by no record of another kind, here or in the same entry.
    const made = refs.filter((r) => r.creates);
    if (new Set(made.map((r) => r.id)).size !== made.length) return 'One id for two things.';
    for (const ref of made) if ([...this.store.kindsHolding(ref.id)].some((kind) => kind !== ref.kind) || this.#heldAsOther(ref.kind, ref.id)) return 'That id is in use already.';
    for (const ref of refs) {
      const had = this.store.originOf(ref.kind, ref.id);
      if (!had) continue;
      if (ref.lane !== undefined && had.lane !== undefined && ref.lane !== had.lane) return 'That names something of another project.';
      if (ref.creates) {
        if (OVERWRITES.has(ref.kind)) return 'That id is in use already.';
        if (ref.kind === 'device' && op.type === 'device.offered') {
          if (deviceIdOf(op.publicKey, op.personId) !== op.deviceId) return 'That browser’s id is not its key’s and its person’s.';
          // The same browser on another canvas: its id is its key's hash, so the same id with the same key is the same browser.
          const held = this.store.state.devices?.[ref.id];
          if (held && held.personId === op.personId && JSON.stringify(held.publicKey) === JSON.stringify(op.publicKey)) continue;
          return 'That id is in use already.';
        }
        if (!sameRoom(had.canvas, room)) return 'That id is in use already.';
        continue;
      }
      // A record on one of this Mac's projects is the canvas's that project is shared to now: it moves with the project,
      // and the canvas it was shared to before has no more say in it.
      if (this.#localLane(had.lane)) { if (this.#belongs(had.lane, room)) continue; return 'That belongs to another canvas.'; }
      if (sameRoom(had.canvas, room)) continue;
      if (had.canvas === LOCAL && this.#belongs(had.lane, room)) continue;
      return 'That belongs to another canvas.';
    }
    return undefined;
  }

  /** Whether the log holds `id` as a record of another kind than `kind` (one made before records kept where they came from). */
  #heldAsOther(kind: string, id: Id): boolean {
    const state = this.store.state;
    const as: [string, object | undefined][] = [['lane', state.lanes], ['take', state.takeOf], ['iteration', state.iterations], ['thread', state.threads], ['comment', state.comments], ['stroke', state.strokes], ['media', state.media], ['version', state.versions], ['frame', state.frames], ['turn', state.turns], ['approval', state.approvals], ['device', state.devices]];
    return as.some(([k, records]) => k !== kind && records !== undefined && Object.hasOwn(records, id)) || (kind !== 'lane' && kind !== 'take' && Object.hasOwn(state.laneVersions, id));
  }

  /** The room gate (Store.roomGate): the entry to copy down, or why it is left out. `canvasId`: whose room sent it. */
  gate = (entry: LogEntry, canvasId = ''): LogEntry | string => {
    const canvas = canvasId || this.#canvasId() || '';
    const room = this.store.roomCanvas(canvas);
    const foreign = this.#foreign(entry, room);
    if (foreign) return foreign;
    const elsewhere = this.#elsewhere(entry, canvas);
    if (elsewhere) return elsewhere;
    const { op, actor } = entry;
    const state = this.store.state;
    const here = this.lanes.here;
    // Written in the canvas beside a Claude chat on another Mac: judged as the pane's, never as that Mac's owner.
    const person = judgedAs(actor);
    switch (op.type) {
      case 'approval.answered': {
        const lane = this.#local(state.approvals[op.requestId]?.laneId);
        if (!lane) return entry;
        if (!person || !ownsLane(lane, person, here)) return 'Only this Mac’s owner answers for its agents.';
        return this.#unsigned(op, person, canvas) ?? entry;
      }
      case 'grant.changed': {
        if (!isMyHost(here, op.host)) return entry;
        if (!person || !here.owners?.has(person)) return 'Only this Mac’s owner says who may use it.';
        const why = this.#unsigned(op, person, canvas);
        if (why) return why;
        // Never older than a grant taken before, so an old signature cannot undo a newer grant.
        const key = `grant-signed:${op.person}`;
        if (op.signed!.at <= Number(this.store.meta(key) ?? 0)) return 'A newer grant for this person was taken already.';
        this.store.setMeta(key, String(op.signed!.at));
        return { ...entry, at: Math.min(op.signed!.at, this.#now()) };
      }
      case 'run.allowed':
      case 'run.declined': {
        const lane = this.#local(op.laneId);
        if (!lane) return entry;
        if (!person || !ownsLane(lane, person, here)) return 'Only the owner of this Mac answers whether a change runs on it.';
        // An answer is for the card it was given on: one signed before this card was asked cannot answer it.
        const card = state.runs?.[op.laneId];
        if (op.signed && card && op.signed.at < card.at - 60_000) return 'That answer was for an earlier card.';
        // Bound to the card it was given on, as it was then: a yes held back past a no is not Build it after all.
        if (op.signed && op.card === undefined) return 'This page is older than its Mac. Reload it, then answer again.';
        if (op.signed && card && (op.card !== card.at || (op.type === 'run.allowed' && op.after !== card.declinedAt))) return 'That card changed since. Look at it again, then answer.';
        return this.#unsigned(op, person, canvas) ?? entry;
      }
      case 'thread.resolved':
      case 'thread.reopened':
      case 'thread.released': {
        const thread = own(state.threads, op.threadId);
        if (!thread || !this.#local(thread.anchor.laneId)) return entry;
        const canvasOwner = person !== undefined && person === (this.store.meta(`canvasOwner:${canvas}`) ?? ([undefined, canvas].includes(this.store.meta('canvasId')) ? this.store.meta('canvasOwner') : undefined));
        return person && mayChangeThread(state, op.threadId, person, here, canvasOwner) ? entry : 'Only whoever started this thread, the owner of this Mac, or the canvas’s owner can change it.';
      }
      // What this Mac's own agents did, and which of its changes wait, is said by this Mac alone: another Mac's word
      // on it would end a running turn or ask a card here (runs.ts).
      case 'turn.started':
      case 'turn.ended':
      case 'file.changed':
      case 'run.waiting':
      case 'run.queued':
        return this.#local(op.laneId) ? 'Only this Mac says what its own agents do.' : entry;
      case 'version.created':
        return this.#local(op.version.laneId) ? 'Only this Mac says what its own agents do.' : entry;
      // How this Mac's stills differ from their base is this Mac's own word.
      case 'frame.compared':
        return this.#local(op.laneId) ? 'Only this Mac says how its own stills compare.' : entry;
      case 'version.measured':
        return this.#local(op.laneId) ? 'Only this Mac says how far its own versions are.' : entry;
      case 'comment.delivered':
        return this.#local(own(state.threads, state.comments[op.commentId]?.threadId ?? '')?.anchor.laneId) ? 'Only this Mac says what its own agents do.' : entry;
      // A browser's id is its key's and its person's: one person cannot hold another's.
      case 'device.offered':
        return deviceIdOf(op.publicKey, op.personId) === op.deviceId ? entry : 'That browser’s id is not its key’s and its person’s.';
      // Taken off one canvas: off that canvas's projects on this Mac, never off the others' (removedOn).
      case 'member.removed':
        return room === ROOM_UNKNOWN ? { ...entry, op: { type: 'member.removed', personId: op.personId } } : { ...entry, op: { type: 'member.removed', personId: op.personId, canvas: room } };
      // What this Mac trusts is said by this Mac alone.
      case 'device.trusted':
        return 'Only this Mac says which browsers it trusts.';
      default:
        return entry;
    }
  };
}
