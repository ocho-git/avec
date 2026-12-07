// A pick that fails part way puts back only what it wrote and nothing else: never through a folder that has become a
// link (so never outside the project), and never over a file changed since the pick wrote it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { PickRefused, addAvecWorktree, commitOf, pickIntoWorkTree, removeAvecWorktree, snapshot } from '../src/git.ts';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const read = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return undefined; } };
let n = 0;
function setup(t: TestContext, base: (root: string) => void, take: (wt: string) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avec-undo-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  sh(root, 'init', '-q', '-b', 'main');
  base(root);
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  const from = snapshot(root);
  const wt = join(realpathSync(tmpdir()), `avec-undo-take-${process.pid}-${++n}`);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  addAvecWorktree(root, wt, commitOf(root, from, 'a take'));
  take(wt);
  const to = snapshot(wt);
  removeAvecWorktree(root, wt);
  return { root, from, to };
}
function outsideFolder(t: TestContext, files: Record<string, string>) {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'avec-outside-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(outside, name), text);
  return outside;
}

test('the undo never writes through a folder swapped for a link to outside the project', async (t) => {
  const outside = outsideFolder(t, { 'a.swift': 'OUTSIDE a\n', 'b.swift': 'OUTSIDE b\n' });
  const { root, from, to } = setup(t, (r) => { mkdirSync(join(r, 'Sub')); for (const f of 'abc') writeFileSync(join(r, 'Sub', `${f}.swift`), `let ${f} = 1\n`); },
    (wt) => { writeFileSync(join(wt, 'Sub', 'a.swift'), 'take a\n'); rmSync(join(wt, 'Sub', 'b.swift')); writeFileSync(join(wt, 'Sub', 'c.swift'), 'take c\n'); });
  await assert.rejects(pickIntoWorkTree(root, from, to, { afterWrite: (p) => {
    if (p === 'Sub/b.swift') { rmSync(join(root, 'Sub'), { recursive: true }); symlinkSync(outside, join(root, 'Sub')); }
  } }), (e: Error) => e instanceof PickRefused && /Sub\/a\.swift/.test(e.message) && /Sub\/b\.swift/.test(e.message));
  assert.deepEqual(readdirSync(outside).sort(), ['a.swift', 'b.swift']);
  assert.equal(read(join(outside, 'a.swift')), 'OUTSIDE a\n');
  assert.equal(read(join(outside, 'b.swift')), 'OUTSIDE b\n');
});

test('the undo of an added file never deletes a file outside the project', async (t) => {
  const outside = outsideFolder(t, { 'n.swift': 'take n\n' });
  const { root, from, to } = setup(t, (r) => { mkdirSync(join(r, 'Sub')); writeFileSync(join(r, 'Sub', 'z.swift'), 'let z = 1\n'); },
    (wt) => { writeFileSync(join(wt, 'Sub', 'n.swift'), 'take n\n'); writeFileSync(join(wt, 'Sub', 'z.swift'), 'take z\n'); });
  await assert.rejects(pickIntoWorkTree(root, from, to, { afterWrite: (p) => {
    if (p === 'Sub/n.swift') { rmSync(join(root, 'Sub'), { recursive: true }); symlinkSync(outside, join(root, 'Sub')); }
  } }), PickRefused);
  assert.equal(read(join(outside, 'n.swift')), 'take n\n', 'even with the same bytes as the pick wrote');
});

test('the undo leaves the owner’s edits made after the pick wrote a file, and names them', async (t) => {
  const { root, from, to } = setup(t, (r) => { for (const f of ['A', 'B', 'D', 'Z']) writeFileSync(join(r, `${f}.swift`), `let ${f} = 1\n`); },
    (wt) => { writeFileSync(join(wt, 'A.swift'), 'take A\n'); writeFileSync(join(wt, 'B.swift'), 'take B\n'); rmSync(join(wt, 'D.swift')); writeFileSync(join(wt, 'N.swift'), 'take N\n'); writeFileSync(join(wt, 'Z.swift'), 'take Z\n'); });
  await assert.rejects(pickIntoWorkTree(root, from, to, { afterWrite: (p) => {
    if (p !== 'N.swift') return;
    writeFileSync(join(root, 'A.swift'), 'take A + mine\n');
    writeFileSync(join(root, 'D.swift'), 'my new D\n');
    writeFileSync(join(root, 'N.swift'), 'take N + mine\n');
    writeFileSync(join(root, 'Z.swift'), 'my Z\n');
  } }), (e: Error) => e instanceof PickRefused && /A\.swift/.test(e.message) && /D\.swift/.test(e.message) && /N\.swift/.test(e.message) && !/B\.swift/.test(e.message.split('left as they are')[1] ?? ''));
  assert.equal(read(join(root, 'A.swift')), 'take A + mine\n');
  assert.equal(read(join(root, 'D.swift')), 'my new D\n');
  assert.equal(read(join(root, 'N.swift')), 'take N + mine\n');
  assert.equal(read(join(root, 'Z.swift')), 'my Z\n');
  assert.equal(read(join(root, 'B.swift')), 'let B = 1\n', 'what is still as the pick left it is put back');
});
