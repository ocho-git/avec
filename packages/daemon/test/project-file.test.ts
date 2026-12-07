import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readProjectFile, writeProjectFile } from '../src/project-file.ts';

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
