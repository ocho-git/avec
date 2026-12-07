import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readProjectFile, writeProjectFile } from '../src/project-file.ts';
import { notCommitted } from '../src/git.ts';

test('the project file: written once on the first share, read only for this Mac’s rooms, never trusted beyond an id', () => {
  const root = mkdtempSync(join(tmpdir(), 'avec-project-file-'));
  try {
    assert.equal(readProjectFile(root, 'https://avec.dev'), undefined, 'none yet');
    assert.equal(writeProjectFile(root, { canvas: 'c_kitchen1', room: 'https://avec.dev/c/c_kitchen1' }), true);
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.avec/project.json'), 'utf8')), { canvas: 'c_kitchen1', room: 'https://avec.dev' });
    assert.equal(writeProjectFile(root, { canvas: 'c_other', room: 'https://avec.dev' }), false, 'the project’s own file is left as it is');
    assert.deepEqual(readProjectFile(root, 'https://avec.dev'), { canvas: 'c_kitchen1', room: 'https://avec.dev' });
    assert.equal(readProjectFile(root, 'https://elsewhere.example'), undefined, 'another room’s canvas is no answer here');
    mkdirSync(join(root, '.avec'), { recursive: true });
    writeFileSync(join(root, '.avec/project.json'), JSON.stringify({ canvas: '../../x', room: 'https://avec.dev' }));
    assert.equal(readProjectFile(root, 'https://avec.dev'), undefined, 'an id or nothing');
    writeFileSync(join(root, '.avec/project.json'), '{ not json');
    assert.equal(readProjectFile(root, 'https://avec.dev'), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the project file is never written through a link: not a linked folder, not a linked file, not a broken link', () => {
  const root = mkdtempSync(join(tmpdir(), 'avec-project-file-'));
  const outside = mkdtempSync(join(tmpdir(), 'avec-outside-'));
  const file = { canvas: 'c_kitchen1', room: 'https://avec.dev' };
  try {
    // `.avec` itself a link to a folder outside the project.
    symlinkSync(outside, join(root, '.avec'));
    assert.equal(writeProjectFile(root, file), false);
    assert.equal(existsSync(join(outside, 'project.json')), false, 'nothing created outside the project');
    rmSync(join(root, '.avec'));
    // The file a broken link pointing outside.
    mkdirSync(join(root, '.avec'));
    symlinkSync(join(outside, 'made.json'), join(root, '.avec/project.json'));
    assert.equal(writeProjectFile(root, file), false);
    assert.equal(existsSync(join(outside, 'made.json')), false, 'a broken link is not followed');
    assert.equal(readProjectFile(root, 'https://avec.dev'), undefined);
    // The file a link to a real one outside: read as no answer.
    writeFileSync(join(outside, 'made.json'), JSON.stringify(file));
    assert.equal(readProjectFile(root, 'https://avec.dev'), undefined, 'a linked file is no answer');
    // `.avec` a plain file: nothing written.
    rmSync(join(root, '.avec'), { recursive: true });
    writeFileSync(join(root, '.avec'), 'x');
    assert.equal(writeProjectFile(root, file), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('the project file is read from the descriptor that was checked: a pipe there never blocks, and is no answer', () => {
  const root = mkdtempSync(join(tmpdir(), 'avec-project-file-'));
  try {
    mkdirSync(join(root, '.avec'));
    execFileSync('mkfifo', [join(root, '.avec/project.json')]);
    const started = Date.now();
    assert.equal(readProjectFile(root, 'https://avec.dev'), undefined);
    assert.ok(Date.now() - started < 1000, 'no wait on a pipe with no writer');
    assert.equal(writeProjectFile(root, { canvas: 'c_kitchen1', room: 'https://avec.dev' }), false, 'nothing written over it');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('what the owner still has to commit: the project file and Avec’s ignore file, until a commit has them', () => {
  const root = mkdtempSync(join(tmpdir(), 'avec-notcommitted-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    git('init', '-q', '-b', 'main');
    const files = ['.avec/project.json', '.avec/.gitignore'];
    // No commit yet: nothing to say.
    mkdirSync(join(root, '.avec'));
    writeFileSync(join(root, '.avec/.gitignore'), 'context/\n');
    assert.deepEqual(notCommitted(root, files), []);
    writeFileSync(join(root, 'A.txt'), 'a\n');
    git('add', 'A.txt'); git('commit', '-qm', 'one');
    writeProjectFile(root, { canvas: 'cv_k', room: 'https://avec.dev' });
    assert.deepEqual(notCommitted(root, files), files);
    git('add', '.avec/project.json'); git('commit', '-qm', 'project');
    assert.deepEqual(notCommitted(root, files), ['.avec/.gitignore']);
    git('add', '.avec/.gitignore'); git('commit', '-qm', 'ignore');
    assert.deepEqual(notCommitted(root, files), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
