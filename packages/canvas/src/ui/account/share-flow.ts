// The owner's share in one click: the local canvas sends its project's name along to avec.dev, which then picks the
// destination by itself where it can. Only a suggestion: the page still shows what it will do before the yes.

/** The approve page's address with the local project's name as a suggestion. */
export function withProject(url: string, project: string): string {
  const name = project.trim().slice(0, 80);
  if (!name) return url;
  try {
    const u = new URL(url);
    u.searchParams.set('project', name);
    return u.href;
  } catch { return url; }
}

/** The canvas a project's committed `.avec/project.json` names, as its Mac passes it along: an id, or nothing. */
export function suggestedCanvas(search: string): string | undefined {
  const raw = new URLSearchParams(search).get('canvas') ?? '';
  return /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : undefined;
}

/** The suggested name read back on avec.dev: plain text, one line, at most 80 characters. */
export function suggestedProject(search: string): string {
  const raw = new URLSearchParams(search).get('project') ?? '';
  return raw.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

interface Canvas { id: string; name: string; role: 'owner' | 'member' | string }

/** How the asking project fits a canvas, as the room says it (protocol repo.ts). */
export type Fit = 'open' | 'same' | 'other' | 'unproven';

/** Whether a project may go to a canvas: one with no repository yet, or the same one. The room checks it again. */
export const fits = (fit: Readonly<Record<string, Fit>> | undefined, id: string): boolean => !fit || fit[id] === undefined || fit[id] === 'open' || fit[id] === 'same';

/**
 * Where a linked Mac's project goes. A canvas that holds its repository already: that one. A canvas of yours with the
 * project's name: that one. No canvas: a new one named after the project, with nothing to choose. Otherwise the choice
 * is shown with a new canvas picked: an existing canvas is never the default for a project it may not belong to.
 * Canvases holding another repository are never picked. `own`: the project goes to a canvas of its own.
 */
export function destination(canvases: readonly Canvas[], suggested: string, wanted?: string, fit?: Readonly<Record<string, Fit>>, own = false): { pick: string; name: string; choose: boolean; notOn?: true } {
  const open = canvases.filter((c) => fits(fit, c.id));
  if (own) return { pick: 'new', name: suggested, choose: true };
  // Holds this project's repository already: the one to share to.
  const same = fit ? open.find((c) => fit[c.id] === 'same' && (!wanted || c.id === wanted)) ?? open.find((c) => fit[c.id] === 'same') : undefined;
  if (same) return { pick: same.id, name: suggested, choose: canvases.length > 1 };
  // The project's committed file names its repository's canvas: that one, preselected when this person is on it. The
  // file is anyone's to commit, so with another canvas to choose from it never decides in one click.
  if (wanted) {
    const named = open.find((c) => c.id === wanted);
    if (named) return { pick: named.id, name: suggested, choose: canvases.length > 1 };
    if (!canvases.some((c) => c.id === wanted)) return { ...destination(canvases, suggested, undefined, fit), choose: true, notOn: true };
  }
  const mine = open.filter((c) => c.role === 'owner');
  const named = suggested ? mine.find((c) => c.name.trim().toLowerCase() === suggested.toLowerCase()) : undefined;
  if (named) return { pick: named.id, name: suggested, choose: canvases.length > 1 };
  if (!canvases.length) return { pick: 'new', name: suggested, choose: false };
  return { pick: 'new', name: suggested, choose: true };
}

/** How long a Mac's code may be old and still get the one-click page. */
export const QUICK_MS = 120_000;

/**
 * The one-click page only for a link the owner just started on their own Mac's canvas: opened from a page on this
 * Mac (the browser says it came from 127.0.0.1 or localhost), less than two minutes old, with the project's name. Any
 * other link, one sent by someone else included, gets the full page with the choice.
 */
export function quickApproval({ referrer, search, createdAt, now = Date.now() }: { referrer: string; search: string; createdAt?: number; now?: number }): boolean {
  let local = false;
  try { local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(referrer).hostname); } catch { local = false; }
  return local && typeof createdAt === 'number' && now - createdAt >= 0 && now - createdAt < QUICK_MS && suggestedProject(search) !== '';
}
