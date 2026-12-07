// `.avec/project.json`, committed in the project: which canvas the repository belongs to, so every checkout of it,
// on anyone's Mac, shares to the same one. Written by the first share; read by every later one.
//
// Anyone who can commit can write it, so it is only ever a suggestion: it preselects the canvas on the approve page,
// where the person approving still sees and confirms it, and it counts only for the rooms this Mac uses.
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ProjectFile {
  /** The canvas's id at the room. */
  canvas: string;
  /** The room's origin, e.g. `https://avec.dev`. */
  room: string;
}

const PATH = '.avec/project.json';
const CANVAS = /^[A-Za-z0-9_-]{1,64}$/;

/** The project's canvas, when its file names one at `rooms`' origin. Anything else is no answer. */
export function readProjectFile(root: string, rooms: string): ProjectFile | undefined {
  try {
    // A plain small file in the project's own folder: not a link, a pipe or anything that could block a read.
    const dir = lstatSync(join(root, '.avec'));
    const stat = lstatSync(join(root, PATH));
    if (!dir.isDirectory() || !stat.isFile() || stat.size > 4096) return undefined;
    const raw = JSON.parse(readFileSync(join(root, PATH), 'utf8')) as Partial<ProjectFile>;
    if (typeof raw.canvas !== 'string' || !CANVAS.test(raw.canvas) || typeof raw.room !== 'string') return undefined;
    if (new URL(raw.room).origin !== new URL(rooms).origin) return undefined;
    return { canvas: raw.canvas, room: new URL(raw.room).origin };
  } catch {
    return undefined;
  }
}

/**
 * Writes the file once, on the first share. A file already there is the project's own and is left as it is.
 * The repository may not be trusted: `.avec` or the file being a link (even a broken one) writes nothing, so a clone
 * can never have this Mac create a file outside it.
 */
export function writeProjectFile(root: string, file: ProjectFile): boolean {
  const dir = join(root, '.avec');
  const path = join(dir, 'project.json');
  const kind = (p: string) => { try { return lstatSync(p); } catch { return undefined; } };
  const folder = kind(dir);
  if (folder && (folder.isSymbolicLink() || !folder.isDirectory())) return false;
  if (kind(path)) return false;
  try {
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return false;
  }
  // Still the project's own folder, inside the project (a link swapped in meanwhile is refused).
  const real = (p: string) => { try { return realpathSync(p); } catch { return undefined; } };
  const top = real(root);
  const inside = real(dir);
  if (!top || !inside || inside !== join(top, '.avec') || kind(dir)?.isSymbolicLink()) return false;
  try {
    // `wx`: never over something already there, a link included.
    writeFileSync(path, `${JSON.stringify({ canvas: file.canvas, room: new URL(file.room).origin }, null, 2)}\n`, { flag: 'wx' });
  } catch {
    return false;
  }
  return true;
}
