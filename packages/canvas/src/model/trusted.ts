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
  trustAgain?: true;
}

export interface TrustedLine {
  id: string;
  /** The browser's own name, as it offered itself. */
  name: string;
  /** Whose it is: “Yours” for the Mac's owner. */
  who: string;
  code: string;
  trustedAt?: number;
  /** Trusted under an id from before ids were tied to their person: it signs nothing now, until trusted again. */
  trustAgain: boolean;
}

/** The trusted ones only: those that must be trusted again first, then the owner's, then by name. */
export function trustedLines(devices: readonly DeviceListed[], nameOf: (personId: string) => string): TrustedLine[] {
  return devices
    .filter((d) => d.trusted)
    .map((d) => ({ id: d.id, name: d.name, who: d.owner ? 'Yours' : nameOf(d.personId), code: d.code, ...(d.trustedAt !== undefined ? { trustedAt: d.trustedAt } : {}), trustAgain: !!d.trustAgain }))
    .sort((a, b) => Number(b.trustAgain) - Number(a.trustAgain) || Number(b.who === 'Yours') - Number(a.who === 'Yours') || a.name.localeCompare(b.name));
}
