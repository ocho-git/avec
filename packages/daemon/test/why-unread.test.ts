// Why git could not read a project, as the card says it: by cause, in plain words, with git's own text left out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whyUnread } from '../src/runs.ts';

test('git’s errors become plain causes on the card', () => {
  const root = '/Users/a/Checkout';
  assert.equal(whyUnread('fatal: index file corrupt', root), 'The project’s git folder is damaged.');
  assert.equal(whyUnread('error: object file .git/objects/ab/cd is empty\nfatal: loose object abcd is corrupt', root), 'The project’s git folder is damaged.');
  assert.equal(whyUnread(`error: open("${root}/Secrets/key.pem"): Permission denied\nfatal: Unable to process path Secrets/key.pem`, root), 'Avec isn’t allowed to open Secrets/key.pem.');
  assert.equal(whyUnread("fatal: could not open '/etc/elsewhere' for reading: Permission denied", root), 'Avec isn’t allowed to open a file in the project.');
  assert.equal(whyUnread('fatal: unknown repository extension found:\n\tobjectformat', root), 'The project uses a git repository format Avec doesn’t support yet.');
  assert.equal(whyUnread('fatal: something new', root), 'git could not read the project. The details are in Avec’s log.');
  assert.ok(!whyUnread('fatal: index file corrupt', root).includes('fatal'));
});
