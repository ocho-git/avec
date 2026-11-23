// How each person shows up: the name, username and picture they chose, by id. Pure. Comments in the log carry the
// name an author had when they wrote; what is shown is their current name and picture when the canvas knows them,
// else what the comment carries.
import type { Actor, Id } from '@avec/protocol';
import { agentName } from './threads.ts';

export interface Shown {
  name: string;
  username?: string;
  /** The picture's key under /api/avatars/. */
  avatar?: string;
}
export type Directory = ReadonlyMap<Id, Shown>;

/** Everyone a shared canvas knows: its members, with my own profile over mine (it changes first, on a save). */
export function directoryOf(members: readonly ({ id: Id } & Shown)[], mine?: ({ id: Id } & Shown) | null): Map<Id, Shown> {
  const out = new Map<Id, Shown>();
  const put = (p: { id: Id } & Shown) => out.set(p.id, { name: p.name, ...(p.username ? { username: p.username } : {}), ...(p.avatar ? { avatar: p.avatar } : {}) });
  for (const m of members) put(m);
  if (mine) put(mine);
  return out;
}

/** A person's name now, else `fallback` (the name they had when they wrote). */
export function nameNow(dir: Directory, id: Id, fallback: string): string {
  return dir.get(id)?.name || fallback;
}

/** Who wrote something, in words: a person's current name, an agent's name, or Avec. */
export function actorName(actor: Actor, dir: Directory): string {
  if (actor.kind === 'person') return nameNow(dir, actor.id, actor.name);
  if (actor.kind === 'agent') return agentName(actor.agent);
  return 'Avec';
}

/** Where a picture is served (signed-in only; a new picture gets a new key, so it is cached for good). */
export function avatarUrl(key: string): string {
  return `/api/avatars/${encodeURIComponent(key)}`;
}

/** A username as typed: without the @, spaces trimmed. The room says whether it is allowed. */
export function cleanUsername(typed: string): string {
  return typed.trim().replace(/^@+/, '');
}

/**
 * The square of a picture to keep, in the picture's pixels: `zoom` 1 is the largest square that fits, larger
 * zooms are smaller squares; `x` and `y` (each -1 to 1) move it within the picture.
 */
export function cropSquare(width: number, height: number, zoom: number, x: number, y: number): { sx: number; sy: number; side: number } {
  const side = Math.min(width, height) / Math.max(1, zoom);
  const room = { x: width - side, y: height - side };
  const at = (v: number) => (Math.max(-1, Math.min(1, v)) + 1) / 2;
  return { sx: room.x * at(x), sy: room.y * at(y), side };
}
