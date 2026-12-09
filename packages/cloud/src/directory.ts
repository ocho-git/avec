// People, canvases, who is on which, and which Macs host for whom. Kept in D1; written against a small SQL
// interface so the same statements run on SQLite in the tests.
import { hashSecret, newSecret, type SignedIn } from './identity.ts';
import type { Person } from './core.ts';
import type { Cover, Glance } from './glance.ts';
import { avecVersion, joinRoots, parseRepoClaim, parseRoots, provable, repoVerdict, type RepoClaim, type RepoVerdict } from '@avec/protocol';

export interface Sql {
  run(sql: string, ...params: (string | number | null)[]): Promise<void>;
  first<T>(sql: string, ...params: (string | number | null)[]): Promise<T | undefined>;
  all<T>(sql: string, ...params: (string | number | null)[]): Promise<T[]>;
}

const letters = 'abcdefghjkmnpqrstuvwxyz23456789'; // No 0/o, 1/i/l: these get read aloud and typed.
const random = (length: number, alphabet = letters): string => [...crypto.getRandomValues(new Uint8Array(length))].map((b) => alphabet[b % alphabet.length]).join('');

const day = 86_400_000;
/** How long a code for linking a Mac waits for its approval. */
export const linkLifetime = 10 * 60_000;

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

/** A canvas as the home page shows it. */
export interface CanvasCard extends Canvas {
  cover?: Cover;
  activeAt?: number;
  /** People with it open now. */
  here: Profile[];
  listening: number;
  members: number;
  /** Who owns it: shown on a card as "by Jip". */
  owner?: Profile;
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
      await this.#setVerified(known.id, who);
      return { kind: 'person', id: known.id, name: known.name };
    }
    const id = `p_${random(14)}`;
    await this.#sql.run('insert into people (id, firebase_uid, email, name, created_at) values (?, ?, ?, ?, ?)', id, who.uid, who.email ?? null, name, this.#now());
    await this.#setVerified(id, who);
    return { kind: 'person', id, name };
  }

  /**
   * Whether `people.verified_email` exists (migration 0008). A Worker may go out before its migration: then a
   * person's checked email is simply unknown, and nothing else breaks. Learned on first use.
   */
  #verifiedColumn: boolean | undefined;
  async #tolerant<T>(use: () => Promise<T>, without: T): Promise<T> {
    if (this.#verifiedColumn === false) return without;
    try { const result = await use(); this.#verifiedColumn = true; return result; } catch (error) {
      if (!/verified_email/.test(String(error))) throw error;
      this.#verifiedColumn = false;
      return without;
    }
  }
  #setVerified(id: string, who: SignedIn): Promise<void> {
    return this.#tolerant(() => this.#sql.run('update people set verified_email = ? where id = ?', who.emailVerified ? who.email ?? null : null, id), undefined);
  }
  /**
   * A signed-in person's page sends a fresh Firebase token so their checked email is known without signing out and
   * in. Only for the same Firebase account as the person's own: never makes a person, never changes whose it is.
   * Returns whether the token was theirs.
   */
  async refreshEmail(personId: string, who: SignedIn): Promise<boolean> {
    const known = await this.#sql.first<{ id: string }>('select id from people where firebase_uid = ?', who.uid);
    if (known?.id !== personId) return false;
    await this.#sql.run('update people set email = ? where id = ?', who.email ?? null, personId);
    await this.#setVerified(personId, who);
    return true;
  }

  /** A person's email as Firebase checked it at their last sign-in, if known. */
  async verifiedEmail(id: string): Promise<string | undefined> {
    return (await this.#tolerant(() => this.#sql.first<{ verified_email: string | null }>('select verified_email from people where id = ?', id), undefined))?.verified_email ?? undefined;
  }

  async person(id: string): Promise<Person | undefined> {
    const row = await this.#sql.first<{ id: string; name: string }>('select id, name from people where id = ?', id);
    return row && { kind: 'person', id: row.id, name: row.name };
  }

  /** A person with their session version: a cookie made at another version no longer signs them in. */
  async session(id: string): Promise<{ person: Person; version: number } | undefined> {
    const row = await this.#sql.first<{ id: string; name: string; session_version: number }>('select id, name, session_version from people where id = ?', id);
    return row && { person: { kind: 'person', id: row.id, name: row.name }, version: row.session_version };
  }

  /** Ends every session of a person, everywhere. Returns the new version, for the session that asked. */
  async endSessions(id: string): Promise<number> {
    await this.#sql.run('update people set session_version = session_version + 1 where id = ?', id);
    return (await this.session(id))?.version ?? 0;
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

  /** The canvases a person is on, with what their cards show. Most recently active first. */
  async cardsOf(personId: string): Promise<CanvasCard[]> {
    const rows = await this.#sql.all<{ id: string; name: string; role: 'owner' | 'member'; created_at: number; cover: string | null; active_at: number | null; here: string | null; listening: number | null; members: number; owner: string | null }>(
      `select c.id, c.name, m.role, c.created_at, g.cover, g.active_at, g.here, g.listening,
         (select count(*) from members n where n.canvas = c.id) as members,
         (select o.person from members o where o.canvas = c.id and o.role = 'owner' order by o.created_at limit 1) as owner
       from members m join canvases c on c.id = m.canvas left join glances g on g.canvas = c.id
       where m.person = ?`,
      personId,
    );
    const parse = <T>(text: string | null, fallback: T): T => {
      try {
        return text ? (JSON.parse(text) as T) : fallback;
      } catch {
        return fallback;
      }
    };
    const ids = [...new Set(rows.flatMap((r) => [...parse<string[]>(r.here, []), ...(r.owner ? [r.owner] : [])]))];
    const people = new Map<string, Profile>();
    for (const id of ids) {
      const profile = await this.profile(id);
      if (profile) people.set(id, profile);
    }
    return rows
      .map((r): CanvasCard => {
        const cover = parse<Cover | undefined>(r.cover, undefined);
        return {
          id: r.id, name: r.name, role: r.role, members: r.members, listening: r.listening ?? 0,
          here: parse<string[]>(r.here, []).flatMap((id): Profile[] => { const p = people.get(id); return p ? [p] : []; }),
          ...(r.owner && people.get(r.owner) ? { owner: people.get(r.owner)! } : {}),
          ...(cover ? { cover } : {}),
          ...(r.active_at ?? r.created_at ? { activeAt: r.active_at ?? r.created_at } : {}),
        };
      })
      .sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0));
  }

  /** Keeps what a canvas's card shows. Written by its room. */
  async setGlance(canvasId: string, glance: Glance): Promise<void> {
    await this.#sql.run(
      `insert into glances (canvas, cover, active_at, here, listening, updated_at) values (?, ?, ?, ?, ?, ?)
       on conflict (canvas) do update set cover = excluded.cover, active_at = excluded.active_at, here = excluded.here, listening = excluded.listening, updated_at = excluded.updated_at`,
      canvasId, glance.cover ? JSON.stringify(glance.cover) : null, glance.activeAt ?? null, JSON.stringify(glance.here), glance.listening, this.#now(),
    );
  }

  /** Minimal public metadata for someone holding a project or invitation URL. */
  async previewName(canvasId: string): Promise<string | undefined> {
    return (await this.#sql.first<{ name: string }>('select name from canvases where id = ?', canvasId))?.name;
  }
  async invitePreviewName(code: string): Promise<string | undefined> {
    const joined = await this.#sql.first<{ name: string }>('select name from canvases where join_code = ?', code);
    if (joined) return joined.name;
    return (await this.#sql.first<{ name: string }>(`select c.name from invites i join canvases c on c.id = i.canvas
      where i.code_hash = ? and i.expires_at > ? and i.used_by is null`, await hashSecret(code), this.#now()))?.name;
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

  /**
   * Everyone on a canvas as `viewer` may see them: with the email Firebase checked, by `emailSeen`. Unknown, or not
   * theirs to see: no `email` at all.
   */
  async membersFor(canvasId: string, viewer: string): Promise<{ id: string; name: string; username: string | null; avatar: string | null; role: 'owner' | 'member'; email?: string }[]> {
    const all = await this.#tolerant(
      () => this.#sql.all<{ id: string; name: string; username: string | null; avatar: string | null; role: 'owner' | 'member'; verified_email: string | null }>("select p.id, p.name, p.username, p.avatar, m.role, p.verified_email from members m join people p on p.id = m.person where m.canvas = ? order by (m.role = 'owner') desc, m.created_at, p.name", canvasId),
      undefined,
    );
    if (!all) return this.members(canvasId);
    const role = all.find((m) => m.id === viewer)?.role;
    return all.map(({ verified_email, ...m }) => (verified_email && emailSeen(role, viewer, m) ? { ...m, email: verified_email } : m));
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

  /**
   * An invite for one email address, good for a week. Returns the code for the link, which is not kept.
   * Someone taken off the canvas can only be invited back by its owner, and that invite is what lets them back.
   */
  async invite(canvasId: string, by: string, email: string): Promise<string | undefined> {
    const address = email.trim().toLowerCase();
    const role = await this.role(canvasId, by);
    if (!role || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) || address.length > 200) return undefined;
    if (await this.#wasRemoved(canvasId, { email: address })) {
      if (role !== 'owner') return undefined;
      await this.#sql.run('delete from removed where canvas = ? and (email = ? or person in (select id from people where lower(email) = ?))', canvasId, address, address);
    }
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
    if (!invite) return this.#acceptJoinLink(code, person, who);
    if (invite.used_by === person.id || (await this.role(invite.canvas, person.id))) return { canvas: invite.canvas }; // Already in: opening the link again is fine.
    if (invite.used_by) return 'This invite has been used.';
    if (invite.expires_at <= this.#now()) return 'This invite has run out. Ask for a new one.';
    if (!who.emailVerified || who.email?.toLowerCase() !== invite.email) return `This invite is for ${invite.email.replace(/^(.).*(@.*)$/, '$1…$2')}. Sign in with that address.`;
    await this.#sql.run('update invites set used_by = ?, used_at = ? where code_hash = ? and used_by is null', person.id, this.#now(), hash);
    await this.#sql.run("insert or ignore into members (canvas, person, role, created_at) values (?, ?, 'member', ?)", invite.canvas, person.id, this.#now());
    return { canvas: invite.canvas };
  }

  /** A Mac asks to be linked. `device` stays with the Mac; `user` is what its owner confirms in the browser. */
  // The canvas's join link: whoever has it may join, unless they were taken off the canvas.

  /** The join link's code, made the first time its owner asks. Only the owner sees it. */
  async joinCode(canvasId: string, by: string): Promise<string | undefined> {
    if ((await this.role(canvasId, by)) !== 'owner') return undefined;
    const row = await this.#sql.first<{ join_code: string | null }>('select join_code from canvases where id = ?', canvasId);
    return row?.join_code ?? this.rotateJoinCode(canvasId, by);
  }

  /** A new join link. The old one stops working at once: for a link that went somewhere it should not have. */
  async rotateJoinCode(canvasId: string, by: string): Promise<string | undefined> {
    if ((await this.role(canvasId, by)) !== 'owner') return undefined;
    const code = newSecret();
    await this.#sql.run('update canvases set join_code = ? where id = ?', code, canvasId);
    return code;
  }

  async #acceptJoinLink(code: string, person: Person, who: Pick<SignedIn, 'email' | 'emailVerified'>): Promise<{ canvas: string } | string> {
    if (!code) return 'This invite is not known.';
    const canvas = await this.#sql.first<{ id: string }>('select id from canvases where join_code = ?', code);
    if (!canvas) return 'This link no longer works. Ask for a new one.';
    if (await this.role(canvas.id, person.id)) return { canvas: canvas.id };
    const stored = await this.#sql.first<{ email: string | null }>('select email from people where id = ?', person.id);
    const email = (who.emailVerified ? who.email : undefined) ?? stored?.email ?? undefined;
    if (await this.#wasRemoved(canvas.id, { person: person.id, ...(email ? { email: email.toLowerCase() } : {}) })) return 'You were taken off this canvas. Ask its owner to invite you again.';
    await this.#sql.run("insert or ignore into members (canvas, person, role, created_at) values (?, ?, 'member', ?)", canvas.id, person.id, this.#now());
    return { canvas: canvas.id };
  }

  async #wasRemoved(canvasId: string, who: { person?: string; email?: string }): Promise<boolean> {
    const row = await this.#sql.first<{ n: number }>('select count(*) as n from removed where canvas = ? and (person = ? or lower(email) = ?)', canvasId, who.person ?? '', who.email ?? '');
    return (row?.n ?? 0) > 0;
  }

  /**
   * Takes someone off a canvas. Only its owner can, and not themselves. They are let go at once (their Macs
   * too), their open invites stop working, and neither the join link nor signing in another way gets them back:
   * only a new invite from the owner, by email.
   */
  async remove(canvasId: string, by: string, personId: string): Promise<true | string> {
    if ((await this.role(canvasId, by)) !== 'owner') return 'Only the owner of this canvas can take someone off it.';
    if (personId === by) return 'You own this canvas.';
    const person = await this.#sql.first<{ email: string | null }>('select p.email from members m join people p on p.id = m.person where m.canvas = ? and m.person = ?', canvasId, personId);
    if (!person) return 'They are not on this canvas.';
    const email = person.email?.toLowerCase() ?? null;
    await this.#sql.run('insert into removed (canvas, person, email, removed_by, removed_at) values (?, ?, ?, ?, ?)', canvasId, personId, email, by, this.#now());
    await this.#sql.run('delete from members where canvas = ? and person = ?', canvasId, personId);
    await this.#sql.run('update hosts set revoked_at = ? where canvas = ? and person = ? and revoked_at is null', this.#now(), canvasId, personId);
    if (email) await this.#sql.run('delete from invites where canvas = ? and lower(email) = ? and used_by is null', canvasId, email);
    return true;
  }

  /** Invites not used yet and not run out, newest first: to show who is on the way. */
  pendingInvites(canvasId: string): Promise<{ email: string; expires: number }[]> {
    return this.#sql.all('select email, max(expires_at) as expires from invites where canvas = ? and used_by is null and expires_at > ? group by email order by expires desc', canvasId, this.#now());
  }

  /** Who was taken off, for the owner: by name when we know them. */
  removedFrom(canvasId: string): Promise<{ person: string | null; name: string | null; email: string | null; at: number }[]> {
    return this.#sql.all('select r.person, p.name, r.email, r.removed_at as at from removed r left join people p on p.id = r.person where r.canvas = ? order by r.removed_at desc', canvasId);
  }

  /**
   * A Mac asks to be linked. Anyone can ask, so a code lasts only ten minutes: long enough to approve one you
   * started yourself, short enough that a code sent to you by someone else has mostly run out.
   */
  async startLink(hostName: string, repo?: RepoClaim): Promise<{ device: string; user: string; expires: number }> {
    const device = newSecret(), user = `${random(4)}-${random(4)}`, now = this.#now(), expires = now + linkLifetime;
    const hash = await hashSecret(device);
    await this.#sql.run('insert into links (device_hash, user_code, host_name, expires_at, created_at) values (?, ?, ?, ?, ?)', hash, user, hostName.trim().slice(0, 80) || 'A Mac', expires, now);
    // The asking Mac's claim of its project's repository, checked when the link is approved. None from a Mac too old.
    if (repo) await this.#repoTolerant(() => this.#sql.run('update links set repo = ? where device_hash = ?', JSON.stringify(repo), hash), undefined);
    return { device, user, expires };
  }

  /**
   * Whether `canvases.repo` and `links.repo` exist (migration 0009). A Worker may go out before its migration: then
   * no canvas has a repository yet and every link is checked as today. Learned on first use.
   */
  #repoColumns: boolean | undefined;
  async #repoTolerant<T>(use: () => Promise<T>, without: T): Promise<T> {
    if (this.#repoColumns === false) return without;
    try { const result = await use(); this.#repoColumns = true; return result; } catch (error) {
      if (!/\brepo\b/.test(String(error))) throw error;
      this.#repoColumns = false;
      return without;
    }
  }

  /** The hashed root commits of the repository a canvas holds; undefined until its owner's first project says. */
  async canvasRepo(canvasId: string): Promise<string[] | undefined> {
    const row = await this.#repoTolerant(() => this.#sql.first<{ repo: string | null }>('select repo from canvases where id = ?', canvasId), undefined);
    try { return parseRoots(JSON.parse(row?.repo ?? 'null')); } catch { return undefined; }
  }

  /** Returns whether it is kept: not before migration 0009. */
  async #setCanvasRepo(canvasId: string, roots: string[]): Promise<boolean> {
    return this.#repoTolerant(async () => { await this.#sql.run('update canvases set repo = ? where id = ?', JSON.stringify(roots), canvasId); return true; }, false);
  }

  /** What a link's Mac claimed: `claim` undefined when it sent none (a Mac from before 0.5.4). */
  async #linkClaim(userCode: string): Promise<RepoClaim | undefined> {
    const row = await this.#repoTolerant(() => this.#sql.first<{ repo: string | null }>('select repo from links where user_code = ?', userCode), undefined);
    try { return parseRepoClaim(JSON.parse(row?.repo ?? 'null')); } catch { return undefined; }
  }

  /** For the approve page: how this link's project fits each canvas this person is on. */
  async linkFit(userCode: string, personId: string): Promise<{ claim: 'roots' | 'none' | 'shallow' | 'unknown' | 'old'; fit: Record<string, RepoVerdict> }> {
    const claim = await this.#linkClaim(userCode.trim().toLowerCase());
    const fit: Record<string, RepoVerdict> = {};
    for (const c of await this.canvasesOf(personId)) fit[c.id] = repoVerdict(await this.canvasRepo(c.id), claim);
    return { claim: !claim ? 'old' : claim.unknown ? 'unknown' : claim.shallow ? 'shallow' : claim.roots.length ? 'roots' : 'none', fit };
  }

  /**
   * Whether a project may go to a canvas, as the room decides it (never the page): undefined when it may, else why
   * not. `replace`: the canvas owner, on purpose, makes the canvas hold this project's repository instead.
   */
  async #repoRefusal(canvasId: string, claim: RepoClaim | undefined, role: 'owner' | 'member', replace: boolean): Promise<string | undefined> {
    const verdict = repoVerdict(await this.canvasRepo(canvasId), claim);
    if (verdict === 'open' || verdict === 'same') return undefined;
    if (verdict === 'other') return replace && role === 'owner' && provable(claim) ? undefined : 'This project belongs to another repository than the one this canvas holds. Share it to its own canvas.';
    if (!claim) return 'The Mac asking runs an older Avec that cannot say which repository this project is. Update Avec on that Mac, then share again.';
    if (claim.unknown) return 'Avec could not read this project’s history in time to tell which repository it is. Try sharing again; if it keeps failing, check that git works in the project.';
    if (claim.shallow) return 'Avec cannot tell which repository this project is: it is a shallow clone. Run git fetch --unshallow in it, then share again.';
    return 'This project has no commit yet, so Avec cannot tell which repository it is. Share it to a new canvas, or commit first.';
  }

  /** What a link is for, so the page can say which Mac is asking, and since when, before anyone agrees. */
  async link(userCode: string): Promise<{ hostName: string; createdAt?: number } | undefined> {
    const row = await this.#sql.first<{ host_name: string; created_at: number | null }>('select host_name, created_at from links where user_code = ? and expires_at > ? and approved_by is null', userCode.trim().toLowerCase(), this.#now());
    return row && { hostName: row.host_name, ...(row.created_at ? { createdAt: row.created_at } : {}) };
  }

  /**
   * A person, signed in, says yes: this Mac may host lanes on that canvas as them. The Mac acts as whoever
   * approves it, so a member can only ever approve a Mac for themselves, never for the owner or anyone else.
   * The canvas's owner and any member may approve; someone not on the canvas may not.
   */
  async approveLink(userCode: string, personId: string, canvasId: string, replace = false): Promise<true | string | false> {
    const role = await this.role(canvasId, personId);
    if (role !== 'owner' && role !== 'member') return false;
    const code = userCode.trim().toLowerCase();
    const open = await this.#sql.first<{ device_hash: string }>('select device_hash from links where user_code = ? and expires_at > ? and approved_by is null', code, this.#now());
    if (!open) return false;
    // A canvas holds one repository's projects: checked here, whatever the page offered.
    const claim = await this.#linkClaim(code);
    const refused = await this.#repoRefusal(canvasId, claim, role, replace);
    if (refused) return refused;
    await this.#sql.run('update links set approved_by = ?, canvas = ? where device_hash = ? and approved_by is null', personId, canvasId, open.device_hash);
    // The canvas takes its repository from its owner's own link only: a member's Mac never says what a canvas holds.
    if (role === 'owner' && provable(claim)) {
      const roots = await this.canvasRepo(canvasId);
      const verdict = repoVerdict(roots, claim);
      await this.#setCanvasRepo(canvasId, verdict === 'other' ? claim.roots : joinRoots(roots, claim));
    }
    return true;
  }

  /**
   * A linked Mac about to share says which repository its project is. `other`: it must not join. A canvas with no
   * repository yet takes this one only from its owner's Mac, and only for the project named like the canvas: so a
   * canvas that two repositories were linked onto before keeps the one it was made for, and the other is refused.
   * It never widens a canvas's roots: a lane can check out any history (one that merged an unrelated library, say),
   * so only the owner's own approved link adds roots.
   */
  async hostRepo(host: { canvas: string; owner: Person }, claim: RepoClaim | undefined, project: string): Promise<RepoVerdict> {
    const roots = await this.canvasRepo(host.canvas);
    const verdict = repoVerdict(roots, claim);
    if (!provable(claim) || (await this.role(host.canvas, host.owner.id)) !== 'owner') return verdict;
    if (verdict === 'open') {
      const canvas = await this.#sql.first<{ name: string }>('select name from canvases where id = ?', host.canvas);
      if (!canvas || !project || canvas.name.trim().toLowerCase() !== project.trim().toLowerCase()) return 'open';
      return (await this.#setCanvasRepo(host.canvas, claim.roots)) ? 'same' : 'open';
    }
    return verdict;
  }

  /** The Mac asks whether it has been approved. Once it has, it is handed its secret, one time only. */
  async collectLink(device: string): Promise<'waiting' | 'gone' | { host: string; token: string; canvas: string; owner: Person; ownerEmail?: string }> {
    const hash = await hashSecret(device);
    const row = await this.#sql.first<{ host_name: string; expires_at: number; approved_by: string | null; canvas: string | null; collected_at: number | null }>('select host_name, expires_at, approved_by, canvas, collected_at from links where device_hash = ?', hash);
    if (!row || row.collected_at || row.expires_at <= this.#now()) return 'gone';
    if (!row.approved_by || !row.canvas) return 'waiting';
    const owner = await this.person(row.approved_by);
    if (!owner) return 'gone';
    const host = `host_${random(12)}`, token = newSecret();
    await this.#sql.run('update links set collected_at = ? where device_hash = ? and collected_at is null', this.#now(), hash);
    await this.#sql.run('insert into hosts (id, person, canvas, name, token_hash, created_at) values (?, ?, ?, ?, ?, ?)', host, owner.id, row.canvas, row.host_name, await hashSecret(token), this.#now());
    // Who approved it, with their checked email: the Mac asks its owner to say yes to exactly them before it shares.
    const ownerEmail = await this.verifiedEmail(owner.id);
    return { host, token, canvas: row.canvas, owner, ...(ownerEmail ? { ownerEmail } : {}) };
  }

  /** The Mac a secret belongs to, if it is still welcome, and whose it is. A Mac is linked to one canvas. */
  async hostByToken(token: string): Promise<{ host: string; canvas: string; owner: Person; ownerEmail?: string } | undefined> {
    if (!token) return undefined;
    const row = await this.#sql.first<{ id: string; canvas: string; person: string; name: string }>(
      'select h.id, h.canvas, p.id as person, p.name from hosts h join people p on p.id = h.person where h.token_hash = ? and h.revoked_at is null', await hashSecret(token));
    // Still a member? Someone taken off a canvas takes their Macs with them.
    if (!row || !(await this.role(row.canvas, row.person))) return undefined;
    // Its owner's checked email goes to this Mac alone: beside a name anyone can choose, it says who they are.
    const ownerEmail = await this.verifiedEmail(row.person);
    return { host: row.id, canvas: row.canvas, owner: { kind: 'person', id: row.person, name: row.name }, ...(ownerEmail ? { ownerEmail } : {}) };
  }

  /** The Mac a secret belongs to, revoked or not: a Mac closing its own link may ask again after a failed close. */
  async hostBySecret(token: string): Promise<{ id: string; canvas: string; person: string } | undefined> {
    if (!token) return undefined;
    return (await this.#sql.first<{ id: string; canvas: string; person: string }>('select id, canvas, person from hosts where token_hash = ?', await hashSecret(token))) ?? undefined;
  }

  /** A Mac's link as the directory holds it, revoked or not (core.ts `mayHandOver`). */
  async hostRecord(hostId: string): Promise<{ person: string; canvas: string; revoked: boolean } | undefined> {
    const row = await this.#sql.first<{ person: string; canvas: string; revoked_at: number | null }>('select person, canvas, revoked_at from hosts where id = ?', hostId);
    return row ? { person: row.person, canvas: row.canvas, revoked: row.revoked_at !== null } : undefined;
  }

  /** A person's own linked Macs, with the Avec each last said it runs (migration 0010) where known. */
  async hostsOf(personId: string): Promise<{ id: string; name: string; canvas: string; version?: string }[]> {
    const rows = await this.#versionTolerant(
      () => this.#sql.all<{ id: string; name: string; canvas: string; version: string | null }>('select id, name, canvas, version from hosts where person = ? and revoked_at is null order by created_at', personId),
      undefined,
    );
    if (!rows) return this.#sql.all('select id, name, canvas from hosts where person = ? and revoked_at is null order by created_at', personId);
    return rows.map(({ version, ...h }) => (version ? { ...h, version } : h));
  }

  /** What a Mac says it runs as it connects; anything the protocol would not read is not kept. */
  async setHostVersion(hostId: string, version: string): Promise<void> {
    if (!avecVersion(version)) return;
    await this.#versionTolerant(() => this.#sql.run('update hosts set version = ? where id = ? and revoked_at is null', version, hostId), undefined);
  }

  /**
   * Whether `hosts.version` exists (migration 0010). A Worker may go out before its migration: then no Mac's
   * version is known and the page only names the newest. Learned on first use.
   */
  #versionColumn: boolean | undefined;
  async #versionTolerant<T>(use: () => Promise<T>, without: T): Promise<T> {
    if (this.#versionColumn === false) return without;
    try { const result = await use(); this.#versionColumn = true; return result; } catch (error) {
      if (!/\bversion\b/.test(String(error))) throw error;
      this.#versionColumn = false;
      return without;
    }
  }

  /** Unlinks a Mac. Only its owner can. */
  /** One of this person's Macs, unlinked or not: closing its connection may be asked for again after unlinking. */
  hostOwnedBy(hostId: string, personId: string): Promise<{ id: string; canvas: string } | undefined> {
    return this.#sql.first('select id, canvas from hosts where id = ? and person = ?', hostId, personId);
  }

  async revokeHost(hostId: string, personId: string): Promise<void> {
    await this.#sql.run('update hosts set revoked_at = ? where id = ? and person = ? and revoked_at is null', this.#now(), hostId, personId);
  }
}

/**
 * Whose checked email a person on a canvas may see. Its owner sees everyone's: that is how two people with the same
 * name are told apart, and how they were invited. Anyone else sees their own and the owner's, nobody else's. Someone
 * not on the canvas sees none.
 */
export function emailSeen(viewerRole: 'owner' | 'member' | undefined, viewer: string, member: { id: string; role: 'owner' | 'member' }): boolean {
  if (!viewerRole) return false;
  return viewerRole === 'owner' || member.id === viewer || member.role === 'owner';
}
