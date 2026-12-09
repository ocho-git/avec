// The quiet line under a person's name: their @username and, where the room sends it, their checked email. Nothing
// when neither is known: no placeholder.

export interface PersonLine {
  username?: string;
  email?: string;
}

/** The parts of the line, in order; empty when there is nothing to say. */
export function personLine(p: { username?: string | null; email?: string | null }): PersonLine {
  return { ...(p.username ? { username: `@${p.username}` } : {}), ...(p.email ? { email: p.email } : {}) };
}

/** What a screen reader hears for the account button: the name, and the email when known. */
export function accountLabel(name: string, email?: string): string {
  return email ? `Account: ${name}, ${email}` : `Account: ${name}`;
}
