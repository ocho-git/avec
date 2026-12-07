// What `avec doctor --report` leaves out of the file a person sends: keys and tokens by their shape wherever they are
// (Avec's own keys and link codes, bearer and JWT tokens, Authorization headers, URL fragments and secret query
// values), the home folder, and from log lines anything quoted, which is where comment text and file contents appear.

/** A run of URL-safe base64 at least as long as Avec's shortest secret (a 16-byte link code), with a capital and a digit. */
const SECRET_RUN = /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{22,}(?![A-Za-z0-9_-])/g;

export function redactReport(text: string, home: string): string {
  return text
    .replaceAll(home, '~')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[token]')
    .replace(/\b(authorization|cookie|set-cookie)(["']?\s*[:=]\s*)[^\n]*/gi, '$1$2[hidden]')
    .replace(/\bbearer\s+[^\s"',}]+/gi, 'Bearer [hidden]')
    .replace(/(x-avec-[a-z-]+["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[hidden]')
    .replace(/([?&](?:code|token|key|secret|sig|signature|auth|k)=)[^&#\s"']+/gi, '$1[hidden]')
    .replace(/#[^\s"'<>]*(?=[\s"'<>]|$)/g, (m) => (/[=&]/.test(m) || m.length > 12 ? '#[hidden]' : m))
    .replace(SECRET_RUN, '[key]');
}

/** A log line with what a person wrote taken out: anything in quotes, and the line capped. */
export function redactLogLine(line: string): string {
  return line
    .replace(/"(?:[^"\\]|\\.)*"/g, '"[text]"')
    .replace(/“[^”]*”/g, '“[text]”')
    .replace(/‘[^’]*’/g, '‘[text]’')
    .slice(0, 300);
}
