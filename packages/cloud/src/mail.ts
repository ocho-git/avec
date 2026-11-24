// Which pings become an email, and what the email says. Plain functions; the room calls them when its alarm goes.
import { isSeen, pingsFor, type CanvasState, type Ping } from '@avec/protocol';
import type { Person } from './core.ts';

export type EmailMode = 'smart' | 'always' | 'never';

export interface Recipient {
  person: Person;
  username?: string;
  email?: string;
  mode: EmailMode;
}

/** How long something may sit unseen before an email goes out. Long enough that someone at the canvas is never emailed. */
export const unseenFor = 3 * 60_000;

/** Past this age a ping is no longer worth an email. */
export const stale = 24 * 60 * 60_000;

const key = (personId: string, ping: Ping) => `${personId}:${ping.kind}:${ping.commentId}`;

/**
 * Who is owed an email now, and for what. "Smart" waits to see whether they look; "always" does not wait;
 * "never" gets none. `next` is when to look again for the ones still waiting, if any.
 */
export function due(state: CanvasState, people: Recipient[], sent: (key: string) => boolean, now: number): { emails: { to: Recipient; pings: Ping[]; keys: string[] }[]; next?: number } {
  const emails: { to: Recipient; pings: Ping[]; keys: string[] }[] = [];
  let next: number | undefined;
  for (const to of people) {
    if (!to.email || to.mode === 'never') continue;
    const pings: Ping[] = [];
    for (const ping of pingsFor(state, { ...to.person, ...(to.username ? { username: to.username } : {}) })) {
      if (sent(key(to.person.id, ping))) continue;
      if (now - ping.at > stale) continue; // Old news: an email about last week helps nobody.
      if (to.mode === 'smart' && isSeen(state, to.person.id, ping)) continue;
      const ripe = to.mode === 'always' ? ping.at : ping.at + unseenFor;
      if (ripe <= now) pings.push(ping);
      else next = Math.min(next ?? Infinity, ripe);
    }
    if (pings.length) emails.push({ to, pings: pings.sort((a, b) => a.at - b.at), keys: pings.map((ping) => key(to.person.id, ping)) });
  }
  return { emails, ...(next !== undefined ? { next } : {}) };
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const who = (ping: Ping) => (ping.from.kind === 'person' ? ping.from.name : ping.from.kind === 'agent' ? (ping.from.agent === 'claude' ? 'Claude' : ping.from.agent === 'codex' ? 'Codex' : 'The agent') : 'Avec');
const what = (ping: Ping) => (ping.kind === 'tagged' ? 'tagged you' : ping.kind === 'answered' ? 'replied' : 'is waiting for you to allow a request');

/** One email for everything a person has waiting on one canvas. Text from other people is quoted, never run. */
export function compose(canvas: { id: string; name: string }, origin: string, pings: Ping[]): { subject: string; text: string; html: string } {
  const first = pings[0]!;
  const subject = pings.length === 1 ? `${who(first)} ${what(first)} on ${canvas.name}` : `${pings.length} things waiting for you on ${canvas.name}`;
  const link = (ping: Ping) => `${origin}/c/${canvas.id}#thread=${ping.threadId}`;
  const quote = (ping: Ping) => ping.text.replace(/\s+/g, ' ').trim().slice(0, 400);
  const text = [
    ...pings.map((ping) => `${who(ping)} ${what(ping)}:\n"${quote(ping)}"\n${link(ping)}`),
    `You get this because nobody had seen it on the canvas yet. Change how you are told at ${origin}/c/${canvas.id}`,
  ].join('\n\n');
  const html = [
    '<div style="font:15px/1.5 -apple-system,system-ui,sans-serif;color:#1d1d1f;max-width:520px">',
    ...pings.map((ping) => `<p style="margin:0 0 4px"><b>${escape(who(ping))}</b> ${what(ping)}</p><p style="margin:0 0 6px;padding:8px 12px;background:#f5f5f7;border-radius:10px">${escape(quote(ping))}</p><p style="margin:0 0 22px"><a href="${escape(link(ping))}" style="color:#0066cc">Open the thread</a></p>`),
    `<p style="margin:0;color:#86868b;font-size:13px">You get this because nobody had seen it on the canvas yet. <a href="${escape(`${origin}/c/${canvas.id}`)}" style="color:#86868b">Change how you are told</a>.</p>`,
    '</div>',
  ].join('');
  return { subject, text, html };
}

/** An invite by email: who asks, to which canvas, and the link that signs them in and takes them there. */
export function composeInvite(canvasName: string, from: string, link: string): { subject: string; text: string; html: string } {
  const subject = `${from} invited you to ${canvasName} on Avec`;
  const text = `${from} invited you to ${canvasName} on Avec, where every branch of an app is open as it runs, with its agent and the people working on it.\n\nJoin: ${link}\n\nSign in with this email address. The link works for a week.`;
  const html = [
    '<div style="font:15px/1.5 -apple-system,system-ui,sans-serif;color:#1d1d1f;max-width:520px">',
    `<p style="margin:0 0 12px"><b>${escape(from)}</b> invited you to <b>${escape(canvasName)}</b> on Avec, where every branch of an app is open as it runs, with its agent and the people working on it.</p>`,
    `<p style="margin:0 0 22px"><a href="${escape(link)}" style="display:inline-block;padding:10px 18px;background:#0071e3;color:#fff;border-radius:10px;text-decoration:none;font-weight:600">Join ${escape(canvasName)}</a></p>`,
    '<p style="margin:0;color:#86868b;font-size:13px">Sign in with this email address. The link works for a week.</p>',
    '</div>',
  ].join('');
  return { subject, text, html };
}
