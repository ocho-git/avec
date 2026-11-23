// People, canvases, who is on which, and which Macs host for whom. Kept in D1; written against a small SQL
// interface so the same statements run on SQLite in the tests.
import { hashSecret, newSecret, type SignedIn } from './identity.ts';
import type { Person } from './core.ts';

export interface Sql {
  run(sql: string, ...params: (string | number | null)[]): Promise<void>;
  first<T>(sql: string, ...params: (string | number | null)[]): Promise<T | undefined>;
  all<T>(sql: string, ...params: (string | number | null)[]): Promise<T[]>;
}

const letters = 'abcdefghjkmnpqrstuvwxyz23456789'; // No 0/o, 1/i/l: these get read aloud and typed.
const random = (length: number, alphabet = letters): string => [...crypto.getRandomValues(new Uint8Array(length))].map((b) => alphabet[b % alphabet.length]).join('');

const day = 86_400_000;

export interface Profile {
  id: string;
  name: string;
  /** What they are tagged by, when they chose one: `@jip`. */
  username?: string;
  /** Where their picture is, under /api/avatars/. */
  avatar?: string;
}

export interface Canvas {
  id: string;
  name: string;
  role: 'owner' | 'member';
}

export class Directory {
  #sql: Sql;
  #now: () => number;

  constructor(sql: Sql, now: () => number = Date.now) {
    this.#sql = sql;
    this.#now = now;
  }

  /** The person for a verified sign-in, made the first time they sign in. */
  async signIn(who: SignedIn): Promise<Person> {
    const known = await this.#sql.first<{ id: string; name: string }>('select id, name from people where firebase_uid = ?', who.uid);
    const name = (who.name ?? who.email?.split('@')[0] ?? 'Someone').slice(0, 80);
    if (known) {
      // Keep the address current: invites are matched against it.
      await this.#sql.run('update people set email = ? where id = ?', who.email ?? null, known.id);
      return { kind: 'person', id: known.id, name: known.name };
    }
    const id = `p_${random(14)}`;
    await this.#sql.run('insert into people (id, firebase_uid, email, name, created_at) values (?, ?, ?, ?, ?)', id, who.uid, who.email ?? null, name, this.#now());
    return { kind: 'person', id, name };
  }

  async person(id: string): Promise<Person | undefined> {
    const row = await this.#sql.first<{ id: string; name: string }>('select id, name from people where id = ?', id);
    return row && { kind: 'person', id: row.id, name: row.name };
  }

  async createCanvas(owner: Person, name: string): Promise<Canvas> {
    const id = random(10);
    const title = name.trim().slice(0, 80) || 'Canvas';
    await this.#sql.run('insert into canvases (id, name, owner, created_at) values (?, ?, ?, ?)', id, title, owner.id, this.#now());
    await this.#sql.run("insert into members (canvas, person, role, created_at) values (?, ?, 'owner', ?)", id, owner.id, this.#now());
    return { id, name: title, role: 'owner' };
  }

  canvasesOf(personId: string): Promise<Canvas[]> {
    return this.#sql.all<Canvas>('select c.id, c.name, m.role from members m join canvases c on c.id = m.canvas where m.person = ? order by c.created_at', personId);
  }

  async role(canvasId: string, personId: string): Promise<'owner' | 'member' | undefined> {
    return (await this.#sql.first<{ role: 'owner' | 'member' }>('select role from members where canvas = ? and person = ?', canvasId, personId))?.role;
  }

  /** How a person shows up to others. */
  async profile(id: string): Promise<Profile | undefined> {
    const row = await this.#sql.first<{ id: string; name: string; username: string | null; avatar: string | null }>('select id, name, username, avatar from people where id = ?', id);
    return row && { id: row.id, name: row.name, ...(row.username ? { username: row.username } : {}), ...(row.avatar ? { avatar: row.avatar } : {}) };
  }

  /** Changes a person's name or username. Returns the profile, or why not. */
  async setProfile(id: string, change: { name?: unknown; username?: unknown }): Promise<Profile | string> {
    if (change.name !== undefined) {
      const name = typeof change.name === 'string' ? change.name.replace(/\s+/g, ' ').trim() : '';
      if (name.length < 1 || name.length > 60) return 'A name is 1 to 60 characters.';
      await this.#sql.run('update people set name = ? where id = ?', name, id);
    }
    if (change.username !== undefined) {
      const username = typeof change.username === 'string' ? change.username.trim().toLowerCase().replace(/^@/, '') : '';
      if (username === '') await this.#sql.run('update people set username = null where id = ?', id);
      else {
        if (!/^[a-z][a-z0-9_-]{1,29}$/.test(username)) return 'A username is 2 to 30 characters: letters, digits, - and _, starting with a letter.';
        // These tag an agent, never a person.
        if (['claude', 'codex', 'agent', 'avec', 'everyone', 'here'].includes(username)) return 'That username is taken.';
        const taken = await this.#sql.first<{ id: string }>('select id from people where username = ? and id != ?', username, id);
        if (taken) return 'That username is taken.';
        await this.#sql.run('update people set username = ? where id = ?', username, id);
      }
    }
    return (await this.profile(id)) ?? 'No such person.';
  }

  /** Records where a person's picture is kept. Returns the one it replaces, to be removed. */
  async setAvatar(id: string, key: string | null): Promise<string | undefined> {
    const before = (await this.profile(id))?.avatar;
    await this.#sql.run('update people set avatar = ? where id = ?', key, id);
    return before;
  }

  members(canvasId: string): Promise<{ id: string; name: string; username: string | null; avatar: string | null; role: 'owner' | 'member' }[]> {
    return this.#sql.all("select p.id, p.name, p.username, p.avatar, m.role from members m join people p on p.id = m.person where m.canvas = ? order by (m.role = 'owner') desc, m.created_at, p.name", canvasId);
  }

  /** Everyone on a canvas with where to write to them and how they want to be told. For the room's emails only. */
  async recipients(canvasId: string): Promise<{ person: Person; username?: string; email?: string; mode: 'smart' | 'always' | 'never' }[]> {
    const rows = await this.#sql.all<{ id: string; name: string; username: string | null; email: string | null; mode: 'smart' | 'always' | 'never' | null }>(
      'select p.id, p.name, p.username, p.email, s.email as mode from members m join people p on p.id = m.person left join settings s on s.person = p.id and s.canvas = m.canvas where m.canvas = ?', canvasId);
    return rows.map((row) => ({ person: { kind: 'person', id: row.id, name: row.name }, ...(row.username ? { username: row.username } : {}), ...(row.email ? { email: row.email } : {}), mode: row.mode ?? 'smart' }));
  }

  /** The canvas's huddle meeting, once one has been made. */
  async meeting(canvasId: string): Promise<string | undefined> {
    return (await this.#sql.first<{ meeting: string | null }>('select meeting from canvases where id = ?', canvasId))?.meeting ?? undefined;
  }

  /** Keeps a meeting for the canvas unless it already has one. Returns the one it has now. */
  async keepMeeting(canvasId: string, meeting: string): Promise<string> {
    await this.#sql.run('update canvases set meeting = ? where id = ? and meeting is null', meeting, canvasId);
    return (await this.meeting(canvasId)) ?? meeting;
  }

  async canvasName(canvasId: string): Promise<string | undefined> {
    return (await this.#sql.first<{ name: string }>('select name from canvases where id = ?', canvasId))?.name;
  }

  async emailMode(canvasId: string, personId: string): Promise<'smart' | 'always' | 'never'> {
    return (await this.#sql.first<{ email: 'smart' | 'always' | 'never' }>('select email from settings where canvas = ? and person = ?', canvasId, personId))?.email ?? 'smart';
  }

  async setEmailMode(canvasId: string, personId: string, mode: 'smart' | 'always' | 'never'): Promise<void> {
    await this.#sql.run('insert into settings (person, canvas, email) values (?, ?, ?) on conflict (person, canvas) do update set email = excluded.email', personId, canvasId, mode);
  }

  /** An invite for one email address, good for a week. Returns the code for the link, which is not kept. */
  async invite(canvasId: string, by: string, email: string): Promise<string | undefined> {
    const address = email.trim().toLowerCase();
    if (!(await this.role(canvasId, by)) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) || address.length > 200) return undefined;
    const code = newSecret();
    await this.#sql.run('insert into invites (code_hash, canvas, email, created_by, expires_at) values (?, ?, ?, ?, ?)', await hashSecret(code), canvasId, address, by, this.#now() + 7 * day);
    return code;
  }

  /**
   * Uses an invite. It must be current, unused, and for the address the person signed in with, and that
   * address must be one the sign-in provider has confirmed. Returns the canvas joined, or why not.
   */
  async acceptInvite(code: string, person: Person, who: Pick<SignedIn, 'email' | 'emailVerified'>): Promise<{ canvas: string } | string> {
    const hash = await hashSecret(code);
    const invite = await this.#sql.first<{ canvas: string; email: string; expires_at: number; used_by: string | null }>('select canvas, email, expires_at, used_by from invites where code_hash = ?', hash);
    if (!invite) return 'This invite is not known.';
    if (invite.used_by === person.id || (await this.role(invite.canvas, person.id))) return { canvas: invite.canvas }; // Already in: opening the link again is fine.
    if (invite.used_by) return 'This invite has been used.';
    if (invite.expires_at <= this.#now()) return 'This invite has run out. Ask for a new one.';
    if (!who.emailVerified || who.email?.toLowerCase() !== invite.email) return `This invite is for ${invite.email.replace(/^(.).*(@.*)$/, '$1…$2')}. Sign in with that address.`;
    await this.#sql.run('update invites set used_by = ?, used_at = ? where code_hash = ? and used_by is null', person.id, this.#now(), hash);
    await this.#sql.run("insert or ignore into members (canvas, person, role, created_at) values (?, ?, 'member', ?)", invite.canvas, person.id, this.#now());
    return { canvas: invite.canvas };
  }

  /** A Mac asks to be linked. `device` stays with the Mac; `user` is what its owner confirms in the browser. */
  async startLink(hostName: string): Promise<{ device: string; user: string; expires: number }> {
    const device = newSecret(), user = `${random(4)}-${random(4)}`, expires = this.#now() + 15 * 60_000;
    await this.#sql.run('insert into links (device_hash, user_code, host_name, expires_at) values (?, ?, ?, ?)', await hashSecret(device), user, hostName.trim().slice(0, 80) || 'A Mac', expires);
    return { device, user, expires };
  }

  /** What a link is for, so the page can say which Mac is asking before its owner agrees. */
  async link(userCode: string): Promise<{ hostName: string } | undefined> {
    const row = await this.#sql.first<{ host_name: string }>('select host_name from links where user_code = ? and expires_at > ? and approved_by is null', userCode.trim().toLowerCase(), this.#now());
    return row && { hostName: row.host_name };
  }

  /** The Mac's owner, signed in, says yes: this Mac may host lanes on that canvas as them. */
  async approveLink(userCode: string, personId: string, canvasId: string): Promise<boolean> {
    if (!(await this.role(canvasId, personId))) return false;
    const code = userCode.trim().toLowerCase();
    const open = await this.#sql.first<{ device_hash: string }>('select device_hash from links where user_code = ? and expires_at > ? and approved_by is null', code, this.#now());
    if (!open) return false;
    await this.#sql.run('update links set approved_by = ?, canvas = ? where device_hash = ? and approved_by is null', personId, canvasId, open.device_hash);
    return true;
  }

  /** The Mac asks whether it has been approved. Once it has, it is handed its secret, one time only. */
  async collectLink(device: string): Promise<'waiting' | 'gone' | { host: string; token: string; canvas: string; owner: Person }> {
    const hash = await hashSecret(device);
    const row = await this.#sql.first<{ host_name: string; expires_at: number; approved_by: string | null; canvas: string | null; collected_at: number | null }>('select host_name, expires_at, approved_by, canvas, collected_at from links where device_hash = ?', hash);
    if (!row || row.collected_at || row.expires_at <= this.#now()) return 'gone';
    if (!row.approved_by || !row.canvas) return 'waiting';
    const owner = await this.person(row.approved_by);
    if (!owner) return 'gone';
    const host = `host_${random(12)}`, token = newSecret();
    await this.#sql.run('update links set collected_at = ? where device_hash = ? and collected_at is null', this.#now(), hash);
    await this.#sql.run('insert into hosts (id, person, canvas, name, token_hash, created_at) values (?, ?, ?, ?, ?, ?)', host, owner.id, row.canvas, row.host_name, await hashSecret(token), this.#now());
    return { host, token, canvas: row.canvas, owner };
  }

  /** The Mac a secret belongs to, if it is still welcome, and whose it is. A Mac is linked to one canvas. */
  async hostByToken(token: string): Promise<{ host: string; canvas: string; owner: Person } | undefined> {
    if (!token) return undefined;
    const row = await this.#sql.first<{ id: string; canvas: string; person: string; name: string }>(
      'select h.id, h.canvas, p.id as person, p.name from hosts h join people p on p.id = h.person where h.token_hash = ? and h.revoked_at is null', await hashSecret(token));
    // Still a member? Someone taken off a canvas takes their Macs with them.
    if (!row || !(await this.role(row.canvas, row.person))) return undefined;
    return { host: row.id, canvas: row.canvas, owner: { kind: 'person', id: row.person, name: row.name } };
  }

  hostsOf(personId: string): Promise<{ id: string; name: string; canvas: string }[]> {
    return this.#sql.all('select id, name, canvas from hosts where person = ? and revoked_at is null order by created_at', personId);
  }

  /** Unlinks a Mac. Only its owner can. */
  async revokeHost(hostId: string, personId: string): Promise<void> {
    await this.#sql.run('update hosts set revoked_at = ? where id = ? and person = ? and revoked_at is null', this.#now(), hostId, personId);
  }
}
