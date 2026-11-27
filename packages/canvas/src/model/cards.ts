// The home page's canvas cards, in words and shapes. Pure.

/** "Now", "5m", "3h", "2d", "3w", then a date: short, for under a card's name. */
export function shortAgo(at: number, now: number, locale?: string): string {
  const d = Math.max(0, now - at);
  if (d < 60_000) return 'Now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h`;
  if (d < 7 * 86_400_000) return `${Math.floor(d / 86_400_000)}d`;
  if (d < 5 * 7 * 86_400_000) return `${Math.floor(d / (7 * 86_400_000))}w`;
  const then = new Date(at);
  return then.toLocaleDateString(locale, { day: 'numeric', month: 'short', ...(then.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}

/**
 * The phone's screen as width over height. A tall still (a whole scrolling screen) is shown from its top at the
 * device's own shape; any other still at its own shape. Kept between an old iPhone and a tall one.
 */
export function screenRatio(cover: { width: number; height: number; viewport?: { width: number; height: number } }): number {
  const ratio = cover.viewport ? cover.viewport.width / cover.viewport.height : cover.width / cover.height;
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(0.75, Math.max(0.44, ratio)) : 0.46;
}

/** A tablet's screen as width over height: its own shape, kept between a phone's and a square. */
export function tabletRatio(cover: { width: number; height: number; viewport?: { width: number; height: number } }): number {
  const ratio = cover.viewport ? cover.viewport.width / cover.viewport.height : cover.width / cover.height;
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(0.89, Math.max(0.6, ratio)) : 0.75;
}

/**
 * Which device frame a card draws round its latest screen, by the screen's own shape (width over height): a phone is
 * tall and narrow, a tablet in portrait closer to square, and anything wider than tall is a page in a browser. A canvas
 * known to be a web app is always a browser.
 */
export function deviceFor(cover: { width: number; height: number; viewport?: { width: number; height: number } } | undefined, web: boolean): 'phone' | 'tablet' | 'browser' {
  if (web) return 'browser';
  if (!cover) return 'phone';
  const ratio = cover.viewport ? cover.viewport.width / cover.viewport.height : cover.width / cover.height;
  if (!Number.isFinite(ratio) || ratio <= 0) return 'phone';
  return ratio < 0.6 ? 'phone' : ratio < 0.9 ? 'tablet' : 'browser';
}

/** Who else has a canvas open, in words: "Anna is here", "Anna and Bo are here", "Anna and 2 others are here". Not me: I am on the home page. */
export function hereLine(people: readonly { id: string; name: string }[], me?: string): string {
  const names = people.filter((p) => p.id !== me).map((p) => p.name);
  if (!names.length) return '';
  if (names.length === 1) return `${names[0]} is here`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are here`;
  return `${names[0]} and ${names.length - 1} others are here`;
}
