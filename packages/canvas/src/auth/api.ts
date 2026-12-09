// The room's API outside a canvas: who is signed in, canvases, people, invites and linking a Mac. Same-origin
// requests with our own cookie; anything that changes something is a POST from this page (the Worker refuses
// it from anywhere else). Answers are plain: what came back, or the Worker's own words.
export interface Person {
  kind: 'person';
  id: string;
  name: string;
}
export interface CanvasSummary {
  id: string;
  name: string;
  role: 'owner' | 'member';
}

/** A canvas's picture for its card: the screen that changed last, as kept by its room. */
export interface CanvasCover {
  hash: string;
  width: number;
  height: number;
  scale: number;
  /** On a still taller than the screen: the screen's size in points. */
  viewport?: { width: number; height: number };
  lane: string;
  title: string;
}

/** A canvas as the home page shows it. Absent fields: a room older than cards. */
export interface CanvasCard extends CanvasSummary {
  cover?: CanvasCover;
  activeAt?: number;
  here?: Profile[];
  listening?: number;
  members?: number;
  /** Who owns it, for "by Jip" on a shared project's card. */
  owner?: Profile;
}
/** How a person shows up to others: a name, a username @ tags them by, a picture (its key under /api/avatars/). */
export interface Profile {
  id: string;
  name: string;
  username?: string;
  avatar?: string;
}
export interface Member {
  id: string;
  name: string;
  role: 'owner' | 'member';
  username?: string;
  avatar?: string;
  /** As Firebase checked it, and only where the room lets this viewer see it: the owner sees everyone's, anyone else
   *  their own and the owner's. Absent when unknown. */
  email?: string;
}
/** What the owner also sees of a canvas's people: invites not used yet, who was taken off, and the join link. */
export interface Roster {
  members: Member[];
  /** Invites sent and not used yet. `expires` is when the invite stops working. */
  invited?: { email: string; expires: number | string }[];
  /** People taken off this canvas: they cannot come back until the owner invites them again by email. */
  removed?: { person: string; name: string; email?: string; at: number | string }[];
  /** A link anyone signed in can join by; made on the first ask. */
  joinLink?: string;
}
export interface Me {
  person: Person;
  /** Absent from a room older than profiles. */
  profile?: Profile;
  canvases: CanvasCard[];
  /** Your own linked Macs; `version` is the Avec each last said it runs, where known. */
  hosts: { id: string; name: string; canvas: string; version?: string }[];
  /** Whether the room knows this person's email as Firebase checked it. Absent from an older room. */
  emailChecked?: boolean;
  /** Their own email as Firebase checked it, when known. Absent from an older room. */
  email?: string;
}

/** `said`: the answer came from the API itself (JSON), not from something else at that address. */
/** `smart`: only what I have not seen, three minutes after. `always`: everything. `never`. */
export type EmailMode = 'smart' | 'always' | 'never';

export type Answer<T> = { ok: true; value: T } | { ok: false; status: number; reason: string; said: boolean };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class RoomApi {
  readonly #fetch: Fetch;
  constructor(fetchImpl: Fetch = (input, init) => fetch(input, init)) {
    this.#fetch = fetchImpl;
  }

  async #ask<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<Answer<T>> {
    try {
      const raw = body instanceof Blob;
      const res = await this.#fetch(path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        ...(body === undefined ? {} : raw ? { headers: { 'content-type': body.type }, body } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      const json = res.headers.get('content-type')?.includes('application/json') ? ((await res.json().catch(() => null)) as unknown) : null;
      if (json === null) return { ok: false, status: res.status, reason: 'The server did not answer as expected.', said: false };
      if (!res.ok) return { ok: false, status: res.status, reason: String((json as { error?: unknown }).error ?? 'That did not work.'), said: true };
      return { ok: true, value: json as T };
    } catch {
      return { ok: false, status: 0, reason: 'No connection. Try again.', said: false };
    }
  }

  me(): Promise<Answer<Me>> {
    return this.#ask('GET', '/api/me');
  }
  /** Our cookie for a Firebase ID token; an invite can go along. `joined` or `inviteProblem` say how that went. */
  session(idToken: string, invite?: string): Promise<Answer<{ person: Person; joined?: string; inviteProblem?: string }>> {
    return this.#ask('POST', '/api/session', invite ? { idToken, invite } : { idToken });
  }
  /** My checked email, from a fresh token of my own Firebase account (never an address from the page). */
  refreshEmail(idToken: string): Promise<Answer<{ emailChecked: boolean }>> {
    return this.#ask('POST', '/api/me/email', { idToken });
  }
  /** Changes my name or username ("" gives the username up). Refused with a sentence to show as it is. */
  setProfile(change: { name?: string; username?: string }): Promise<Answer<{ profile: Profile }>> {
    return this.#ask('POST', '/api/me', change);
  }
  /** My picture: PNG, JPEG or WebP, at most 1 MB. */
  setAvatar(picture: Blob): Promise<Answer<{ profile: Profile }>> {
    return this.#ask('PUT', '/api/me/avatar', picture);
  }
  removeAvatar(): Promise<Answer<{ profile: Profile }>> {
    return this.#ask('DELETE', '/api/me/avatar');
  }
  signOut(): Promise<Answer<object>> {
    return this.#ask('POST', '/api/signout');
  }
  /** Ends every session of mine, in every browser, this one too. */
  signOutEverywhere(): Promise<Answer<object>> {
    return this.#ask('POST', '/api/signout/everywhere');
  }
  createCanvas(name: string): Promise<Answer<CanvasSummary>> {
    return this.#ask('POST', '/api/canvases', { name });
  }
  acceptInvite(code: string, idToken: string): Promise<Answer<{ joined: string }>> {
    return this.#ask('POST', '/api/invites/accept', { code, idToken });
  }
  /** Which Mac asks, in its own words, and when it started asking (absent on a code from before that was kept). */
  /** Which Mac asks, and how its project fits each canvas of mine (`fit`, from a room since 0.5.4). */
  linkInfo(code: string): Promise<Answer<{ hostName: string; createdAt?: number; claim?: 'roots' | 'none' | 'shallow' | 'unknown' | 'old'; fit?: Record<string, 'open' | 'same' | 'other' | 'unproven'> }>> {
    return this.#ask('GET', `/api/link/${encodeURIComponent(code)}`);
  }
  /** `replace`: the canvas's owner makes it hold this project's repository instead of the one it holds. */
  approveLink(code: string, canvas: string, replace = false): Promise<Answer<object>> {
    return this.#ask('POST', '/api/link/approve', replace ? { user: code, canvas, replace: true } : { user: code, canvas });
  }
  members(canvasId: string): Promise<Answer<Roster>> {
    return this.#ask('GET', `/api/c/${encodeURIComponent(canvasId)}/members`);
  }
  /** How this person wants to be emailed about this canvas. */
  emailMode(canvasId: string): Promise<Answer<{ email: EmailMode }>> {
    return this.#ask('GET', `/api/c/${encodeURIComponent(canvasId)}/settings`);
  }
  setEmailMode(canvasId: string, email: EmailMode): Promise<Answer<{ email: EmailMode }>> {
    return this.#ask('POST', `/api/c/${encodeURIComponent(canvasId)}/settings`, { email });
  }
  /** A pass into this canvas's huddle. 503 while the huddle is not set up on this deployment. */
  huddlePass(canvasId: string): Promise<Answer<{ token: string }>> {
    return this.#ask('POST', `/api/c/${encodeURIComponent(canvasId)}/huddle`);
  }
  /** Invites one address: the room emails the link (`sent`), or says it could not and the link is there to pass on. */
  invite(canvasId: string, email: string): Promise<Answer<{ link: string; sent?: boolean }>> {
    return this.#ask('POST', `/api/c/${encodeURIComponent(canvasId)}/invites`, { email });
  }
  /** A new join link; the old one stops working. The owner's. */
  rotateJoinLink(canvasId: string): Promise<Answer<{ joinLink: string }>> {
    return this.#ask('POST', `/api/c/${encodeURIComponent(canvasId)}/join-link`);
  }
  /** Takes someone off the canvas at once. The owner's; not oneself. */
  removeMember(canvasId: string, personId: string): Promise<Answer<object>> {
    return this.#ask('DELETE', `/api/c/${encodeURIComponent(canvasId)}/members/${encodeURIComponent(personId)}`);
  }
}

/**
 * Whether this page is served by the room (it answers /api/me in JSON, signed in or not), and who is signed in.
 * The daemon on this Mac serves the page itself for that path, so it answers with the page: not a room.
 */
export async function probeRoom(api: RoomApi): Promise<{ room: false } | { room: true; me: Me | null }> {
  const answer = await api.me();
  if (answer.ok) return { room: true, me: answer.value };
  if (answer.said) return { room: true, me: null };
  return { room: false };
}
