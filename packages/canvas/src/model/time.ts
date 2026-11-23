// Times in words. Pure: the clock is passed in.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** "Just now", "4 min ago", "2 h ago", "Yesterday 14:03", "12 Nov 14:03". */
export function timeAgo(at: number, now: number, locale?: string): string {
  const d = now - at;
  if (d < 45_000) return 'Just now';
  if (d < HOUR) return `${Math.max(1, Math.round(d / MINUTE))} min ago`;
  const then = new Date(at);
  const today = new Date(now);
  const clock = then.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (d < 12 * HOUR && then.getDate() === today.getDate()) return `${Math.round(d / HOUR)} h ago`;
  const yesterday = new Date(now - 24 * HOUR);
  if (then.toDateString() === today.toDateString()) return `Today ${clock}`;
  if (then.toDateString() === yesterday.toDateString()) return `Yesterday ${clock}`;
  return `${then.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} ${clock}`;
}
