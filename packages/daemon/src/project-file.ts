// `.avec/project.json`, committed in the project: which canvas the repository belongs to, so every checkout of it,
// on anyone's Mac, shares to the same one. Written by the first share; read by every later one.
//
// Anyone who can commit can write it, so it is only ever a suggestion: it preselects the canvas on the approve page,
// where the person approving still sees and confirms it, and it counts only for the rooms this Mac uses.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeSync, type Stats } from 'node:fs';
import { join } from 'node:path';

export interface ProjectFile {
  /** The canvas's id at the room. */
  canvas: string;
  /** The room's origin, e.g. `https://avec.dev`. */
  room: string;
}

const PATH = '.avec/project.json';
const CANVAS = /^[A-Za-z0-9_-]{1,64}$/;
// Never through a link at the file itself, and never waiting on a pipe or a device.
const SAFE = constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** Whether the open descriptor is the file now at `.avec/project.json` in the project's own `.avec` folder. */
function sameFile(root: string, opened: Stats): boolean {
  try {
    const dir = lstatSync(join(root, '.avec'));
    const at = lstatSync(join(root, PATH));
    if (!dir.isDirectory() || dir.isSymbolicLink() || realpathSync(join(root, '.avec')) !== join(realpathSync(root), '.avec')) return false;
    return at.isFile() && at.dev === opened.dev && at.ino === opened.ino;
  } catch {
    return false;
  }
}

/** The project's canvas, when its file names one at `rooms`' origin. Anything else is no answer. */
export function readProjectFile(root: string, rooms: string): ProjectFile | undefined {
  let fd: number | undefined;
  try {
    // A plain small file in the project's own folder: not a link, a pipe or anything that could block a read. What is
    // read is the descriptor that was checked, so nothing swapped in after the check is read instead.
    fd = openSync(join(root, PATH), constants.O_RDONLY | SAFE);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096 || !sameFile(root, stat)) return undefined;
    const buf = Buffer.alloc(4097);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (n > 4096) return undefined;
    const raw = JSON.parse(buf.subarray(0, n).toString('utf8')) as Partial<ProjectFile>;
    if (typeof raw.canvas !== 'string' || !CANVAS.test(raw.canvas) || typeof raw.room !== 'string') return undefined;
    if (new URL(raw.room).origin !== new URL(rooms).origin) return undefined;
    return { canvas: raw.canvas, room: new URL(raw.room).origin };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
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
  let fd: number | undefined;
  try {
    // Created here and nowhere else (`O_EXCL`: never over something already there, a link included), then checked to
    // be the file in the project's own `.avec` before anything is written to it: a folder swapped for a link in
    // between leaves at most an empty file there, never this Mac's words.
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | SAFE, 0o644);
    const stat = fstatSync(fd);
    if (!stat.isFile() || !sameFile(root, stat)) return false;
    writeSync(fd, `${JSON.stringify({ canvas: file.canvas, room: new URL(file.room).origin }, null, 2)}\n`);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return true;
}
