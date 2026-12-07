// Where a release key really is: its folder with every symlink followed, so a link cannot put the key inside the
// repository behind a path that looks like it is outside.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/** The path with its nearest existing folder resolved through symlinks; the parts not made yet kept as they are. */
export function realPath(path) {
  const full = resolve(path);
  let folder = dirname(full);
  const rest = [basename(full)];
  while (!existsSync(folder) && dirname(folder) !== folder) { rest.unshift(basename(folder)); folder = dirname(folder); }
  return join(realpathSync(folder), ...rest);
}

/** Whether a path is the repository or inside it, symlinks followed on both sides. */
export function insideRepository(path, root) {
  const real = realPath(path), repo = realpathSync(root);
  return real === repo || real.startsWith(repo + '/');
}
