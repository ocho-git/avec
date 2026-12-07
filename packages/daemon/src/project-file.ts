// `.avec/project.json`, committed in the project: which canvas the repository belongs to, so every checkout of it,
// on anyone's Mac, shares to the same one. Written by the first share; read by every later one.
//
// Anyone who can commit can write it, so it is only ever a suggestion: it preselects the canvas on the approve page,
// where the person approving still sees and confirms it, and it counts only for the rooms this Mac uses.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
    const raw = JSON.parse(readFileSync(join(root, PATH), 'utf8')) as Partial<ProjectFile>;
    if (typeof raw.canvas !== 'string' || !CANVAS.test(raw.canvas) || typeof raw.room !== 'string') return undefined;
    if (new URL(raw.room).origin !== new URL(rooms).origin) return undefined;
    return { canvas: raw.canvas, room: new URL(raw.room).origin };
  } catch {
    return undefined;
  }
}

/** Writes the file once, on the first share. A file already there is the project's own and is left as it is. */
export function writeProjectFile(root: string, file: ProjectFile): boolean {
  const path = join(root, PATH);
  if (existsSync(path)) return false;
  mkdirSync(join(root, '.avec'), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ canvas: file.canvas, room: new URL(file.room).origin }, null, 2)}\n`);
  return true;
}
