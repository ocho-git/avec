// The browsers this Mac trusts to answer for people on the shared canvas, as its owner sees them on its own page.

/** One browser as the daemon lists it (`GET /devices`). */
export interface DeviceListed {
  id: string;
  personId: string;
  name: string;
  code: string;
  trusted: boolean;
  trustedAt?: number;
  owner: boolean;
  /** Whose it is, as the room named them: undefined when this Mac never heard. */
  person?: string;
  trustAgain?: true;
}

export interface TrustedLine {
  id: string;
  /** The browser's own name, as it offered itself. */
  name: string;
  /** Whether it is a browser of this Mac's owner: from the daemon's flag only, never from a name. */
  owner: boolean;
  /** Whose it is: “Yours” for the owner, their name, or “Unknown person”. */
  who: string;
  /** Nobody named its person: the code is all the owner has to tell it by. */
  unknown: boolean;
  code: string;
  trustedAt?: number;
  /** Trusted under an id from before ids were tied to their person: it signs nothing now, until trusted again. */
  trustAgain: boolean;
}

/** The trusted ones only: those that must be trusted again first, then the owner's, then by name. */
export function trustedLines(devices: readonly DeviceListed[]): TrustedLine[] {
  return devices
    .filter((d) => d.trusted)
    .map((d) => {
      const person = d.person?.trim();
      // Someone who calls themselves “Yours” is not read as the owner.
      const named = person && person.toLowerCase() === 'yours' ? `Someone called “${person}”` : person;
      return {
        id: d.id, name: d.name, owner: d.owner, who: d.owner ? 'Yours' : named || 'Unknown person', unknown: !d.owner && !person,
        code: d.code, ...(d.trustedAt !== undefined ? { trustedAt: d.trustedAt } : {}), trustAgain: !!d.trustAgain,
      };
    })
    .sort((a, b) => Number(b.trustAgain) - Number(a.trustAgain) || Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
