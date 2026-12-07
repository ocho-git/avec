// What `avec doctor --report` leaves out of the file a person sends: keys and tokens by their shape wherever they are
// (Avec's own keys and link codes, bearer and JWT tokens, Authorization headers, URL fragments and secret query
// values, hex runs, email addresses), the home folder, and every word of Avec's log: of that only times and event names go in.

/** A run of URL-safe base64 at least as long as Avec's shortest secret (a 16-byte link code), with a capital and a digit. */
const SECRET_RUN = /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{22,}(?![A-Za-z0-9_-])/g;

export function redactReport(text: string, home: string): string {
  return text
    .replaceAll(home, '~')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[token]')
    .replace(/\b(authorization|cookie|set-cookie)(["']?\s*[:=]\s*)[^\n]*/gi, '$1$2[hidden]')
    .replace(/\bbearer\s+[^\s"',}]+/gi, 'Bearer [hidden]')
    .replace(/(x-avec-[a-z-]+["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[hidden]')
    .replace(/([?&;\s](?:code|token|access_token|id_token|refresh_token|key|apikey|api_key|password|secret|sig|signature|auth|k|avec_[a-z]+)=)[^&#;\s"']+/gi, '$1[hidden]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[hex]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/#[^\s"'<>]*(?=[\s"'<>]|$)/g, (m) => (/[=&]/.test(m) || m.length > 12 ? '#[hidden]' : m))
    .replace(SECRET_RUN, '[key]');
}

/**
 * Avec's log line by line as a time and a fixed event name, never its text: a line can hold comment text, file
 * contents or a key in a shape no pattern knows. A line no pattern names is "other"; one with no time is counted only.
 */
const EVENTS: [RegExp, string][] = [
  [/failed, dropped:/, 'dropped after an error'],
  [/an error nobody handled/, 'unhandled error'],
  [/woken turn in .* failed/, 'woken chat failed'],
  [/the room refused entry/, 'room refused an entry'],
  [/left out room entry/, 'room entry left out'],
  [/iteration \S+: take \S+: stills/, 'take pictures failed'],
  [/iteration \S+ failed/, 'variations failed'],
  [/iteration \S+:/, 'variations'],
  [/a take’s build was allowed/, 'take allowed elsewhere'],
  [/a take’s build failed/, 'take build failed'],
  [/ refused \(/, 'model refused'],
  [/ changed fil/, 'files changed'],
  [/cleared the files of/, 'old versions tidied'],
  [/the preview did not start again/, 'preview did not restart'],
  [/the pick is in, but/, 'pick follow-up failed'],
  [/could not put back/, 'pick undo failed'],
  [/was removed or replaced while/, 'file replaced while written'],
  [/the build was not published/, 'build not published'],
  [/the Fix for Claude did not finish/, 'Claude fix failed'],
  [/the reporting check failed/, 'reporting check failed'],
  [/settings\.json is not valid JSON/, 'settings not valid'],
  [/could not tidy Avec’s copies/, 'tidying copies failed'],
  [/could not tidy it/, 'tidying failed'],
  [/could not remove the refs/, 'removing refs failed'],
  [/could not read the wor/, 'worktree unreadable'],
  [/capture failed/, 'capture failed'],
  [/an answer on a card failed/, 'card answer failed'],
  [/a picture could not be sent/, 'picture not sent'],
];
const TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\s/;

export function logEvents(lines: string[]): string {
  const out: string[] = [];
  const counts = new Map<string, number>();
  let untimed = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const time = TIME.exec(line)?.[1];
    if (!time) { untimed++; continue; }
    const event = EVENTS.find(([pattern]) => pattern.test(line))?.[1] ?? 'other';
    counts.set(event, (counts.get(event) ?? 0) + 1);
    out.push(`${time} ${event}`);
  }
  const tally = [...counts].sort((a, b) => b[1] - a[1]).map(([event, n]) => `${event}: ${n}`);
  if (untimed) tally.push(`lines with no time (stack traces and the like): ${untimed}`);
  return [...(out.length ? out : ['(no events)']), '', 'Counts:', ...(tally.length ? tally : ['none'])].join('\n');
}
