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
const what = (ping: Ping) => (ping.kind === 'tagged' ? 'tagged you' : ping.kind === 'answered' ? 'replied' : ping.kind === 'approval' ? 'wants to do something only you can allow' : 'is waiting for you to allow a request');

/**
 * The canvas's own colours (`--surface`, `--panel`, `--text`, `--dim`, `--accent` in its stylesheet), written out because
 * mail has no variables. The first set is the light canvas, the media query below the dark one. Keep them in step.
 */
const LIGHT = { page: '#f5f5f4', card: '#ffffff', text: '#1d1d1f', dim: '#6e6e73', bubble: '#efefef', accent: '#0071e3' };
const DARK = { page: '#191919', card: '#252525', text: '#f5f5f7', dim: '#98989d', bubble: '#343434', accent: '#2997ff' };

const css = `
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <style>
    .logo-dark { display: none !important; }
    @media (prefers-color-scheme: dark) {
      body, .page { background: ${DARK.page} !important; }
      .card { background: ${DARK.card} !important; }
      .ink { color: ${DARK.text} !important; }
      .dim { color: ${DARK.dim} !important; }
      .quote { background: ${DARK.bubble} !important; color: ${DARK.text} !important; }
      .button { background: ${DARK.accent} !important; }
      .logo-light { display: none !important; }
      .logo-dark { display: inline-block !important; }
    }
  </style>`;

const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";

/** The frame every email shares: the Avec wordmark on top, the content in its own card. */
function shell(origin: string, title: string, inner: string, foot: string): string {
  const logo = `<img class="logo-light" src="${escape(origin)}/mail/avec-light.png" width="64" alt="Avec" style="display:inline-block;border:0;height:auto"><img class="logo-dark" src="${escape(origin)}/mail/avec-dark.png" width="64" alt="" style="display:none;border:0;height:auto">`;
  return [
    `<!doctype html><html><head><meta charset="utf-8">${css}<title>${escape(title)}</title></head>`,
    `<body class="page" style="margin:0;padding:0;background:${LIGHT.page};${FONT}">`,
    `<div class="page" style="background:${LIGHT.page};padding:28px 16px">`,
    `<div style="max-width:520px;margin:0 auto">`,
    `<div style="padding:0 4px 18px">${logo}</div>`,
    `<div class="card" style="background:${LIGHT.card};border-radius:16px;padding:24px 22px;color:${LIGHT.text};font-size:15px;line-height:1.5">${inner}</div>`,
    `<div class="dim" style="padding:16px 6px 0;color:${LIGHT.dim};font-size:12px;line-height:1.5">${foot}</div>`,
    `</div></div></body></html>`,
  ].join('');
}

const initial = (name: string) => escape((name.trim()[0] ?? '?').toUpperCase());
/** A person's colour, from their id: the same set and the same hash as the canvas (`colourFor`), so they look the same everywhere. */
const PEOPLE_COLOURS = ['#e5484d', '#f76b15', '#30a46c', '#12a594', '#0090ff', '#3e63dd', '#8e4ec6', '#d6409f'] as const;
export function colourFor(personId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < personId.length; i++) {
    h ^= personId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return PEOPLE_COLOURS[h % PEOPLE_COLOURS.length]!;
}
/** Claude's orange is the one its face has on the canvas. */
const tint = (ping: Ping) => (ping.from.kind === 'agent' ? '#d97757' : ping.from.kind === 'person' ? colourFor(ping.from.id) : LIGHT.dim);

/** Why this email came: it follows the person's own setting, so it never says something untrue about it. */
function reason(mode: EmailMode | undefined, settings: string): { text: string; html: string } {
  const why = mode === 'always' ? 'You chose to get an email about everything on Avec.' : 'You get this because nobody had seen it on the canvas yet.';
  return {
    text: `${why} Change how you are told at ${settings}`,
    html: `${why} <a href="${escape(settings)}" class="dim" style="color:inherit;text-decoration:underline">Change how you are told</a>.`,
  };
}

/** One email for everything a person has waiting on one canvas. Text from other people is quoted, never run. */
export function compose(canvas: { id: string; name: string }, origin: string, pings: Ping[], mode?: EmailMode): { subject: string; text: string; html: string } {
  const first = pings[0]!;
  const subject = pings.length === 1 ? `${who(first)} ${what(first)} on ${canvas.name}` : `${pings.length} things waiting for you on ${canvas.name}`;
  // An approval opens on the canvas, where its owner answers signed in; never from the email itself.
  const link = (ping: Ping) => `${origin}/c/${canvas.id}#${ping.kind === 'approval' ? 'approval' : 'thread'}=${ping.threadId}`;
  const quote = (ping: Ping) => ping.text.replace(/\s+/g, ' ').trim().slice(0, 400);
  const settings = `${origin}/c/${canvas.id}`;
  const why = reason(mode, settings);
  const text = [...pings.map((ping) => `${who(ping)} ${what(ping)}:\n"${quote(ping)}"\n${link(ping)}`), why.text].join('\n\n');
  const heading = pings.length === 1 ? `${escape(who(first))} ${what(first)}` : `${pings.length} things waiting for you`;
  const item = (ping: Ping, last: boolean) =>
    [
      `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;${last ? '' : 'margin-bottom:20px'}"><tr>`,
      `<td style="width:36px;vertical-align:top;padding-right:12px"><div style="width:36px;height:36px;line-height:36px;border-radius:18px;background:${tint(ping)};color:#ffffff;text-align:center;font-weight:600;font-size:15px">${initial(who(ping))}</div></td>`,
      `<td style="vertical-align:top">`,
      `<div class="ink" style="color:${LIGHT.text};font-weight:600;line-height:20px">${escape(who(ping))} <span class="dim" style="color:${LIGHT.dim};font-weight:400">${what(ping)}</span></div>`,
      `<div class="quote" style="margin:8px 0 12px;padding:12px 14px;background:${LIGHT.bubble};border-radius:4px 14px 14px 14px;color:${LIGHT.text}">${escape(quote(ping))}</div>`,
      `<a class="button" href="${escape(link(ping))}" style="display:inline-block;padding:7px 14px;background:${LIGHT.accent};color:#ffffff;border-radius:9px;text-decoration:none;font-weight:600;font-size:14px">${ping.kind === 'approval' ? 'Open it to allow or deny' : 'Open the thread'}</a>`,
      `</td></tr></table>`,
    ].join('');
  const inner = [
    `<div class="ink" style="margin:0 0 4px;color:${LIGHT.text};font-size:20px;line-height:1.3;font-weight:650">${heading}</div>`,
    `<div class="dim" style="margin:0 0 22px;color:${LIGHT.dim}">on ${escape(canvas.name)}</div>`,
    ...pings.map((ping, i) => item(ping, i === pings.length - 1)),
  ].join('');
  return { subject, text, html: shell(origin, subject, inner, why.html) };
}

/** An invite by email: who asks, to which canvas, and the link that signs them in and takes them there. */
export function composeInvite(canvasName: string, from: string, link: string): { subject: string; text: string; html: string } {
  const subject = `${from} invited you to ${canvasName} on Avec`;
  const text = `${from} invited you to ${canvasName} on Avec, where every branch of an app is open as it runs, with its agent and the people working on it.\n\nJoin: ${link}\n\nSign in with this email address. The link works for a week.`;
  let origin = 'https://avec.dev';
  try {
    origin = new URL(link).origin;
  } catch {
    // Not a full address: the logo comes from the home site.
  }
  const inner = [
    `<div class="ink" style="margin:0 0 6px;color:${LIGHT.text};font-size:20px;line-height:1.3;font-weight:650">${escape(from)} invited you</div>`,
    `<div class="dim" style="margin:0 0 20px;color:${LIGHT.dim}">to ${escape(canvasName)}, where every branch of an app is open as it runs, with its agent and the people working on it.</div>`,
    `<a class="button" href="${escape(link)}" style="display:inline-block;padding:10px 18px;background:${LIGHT.accent};color:#ffffff;border-radius:10px;text-decoration:none;font-weight:600">Join ${escape(canvasName)}</a>`,
  ].join('');
  return { subject, text, html: shell(origin, subject, inner, 'Sign in with this email address. The link works for a week.') };
}
