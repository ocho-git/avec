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

/** Who else has a canvas open, in words: "Anna is here", "Anna and Bo are here", "Anna and 2 others are here". Not me: I am on the home page. */
export function hereLine(people: readonly { id: string; name: string }[], me?: string): string {
  const names = people.filter((p) => p.id !== me).map((p) => p.name);
  if (!names.length) return '';
  if (names.length === 1) return `${names[0]} is here`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are here`;
  return `${names[0]} and ${names.length - 1} others are here`;
}
