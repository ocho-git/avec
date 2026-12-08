import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangedFile } from '@avec/protocol';
import { carried, overtakes } from '../src/refresh.ts';

const file = (path: string, status: ChangedFile['status'] = 'M'): ChangedFile => ({ path, status, source: 'tool' });

test('a newer version carries forward the files of the round it skips: every file either changed, the newer entry for a path both name', () => {
  assert.deepEqual(carried(undefined, [file('A.swift')]), [file('A.swift')]);
  assert.deepEqual(carried([file('A.swift'), file('B.swift', 'A')], [file('B.swift'), file('C.swift')]), [file('A.swift'), file('B.swift'), file('C.swift')]);
  // Three versions in a row while a round runs: the next round names all of them.
  const waiting = carried(carried([file('v2.swift')], [file('v3.swift')]), [file('v4.swift', 'D')]);
  assert.deepEqual(waiting.map((f) => f.path), ['v2.swift', 'v3.swift', 'v4.swift']);
  // A commit step (the same tree, no files) carries nothing: the waiting round's files stay as they were.
  assert.deepEqual(carried(waiting, []), waiting);
});

test('a newer version overtakes the running round only when it waits for a native round and may run now', () => {
  assert.equal(overtakes({ native: true }, undefined), true);
  assert.equal(overtakes({ native: true }, { kind: 'first' }), false, 'held for the owner\'s yes: the running round walks its flows');
  assert.equal(overtakes({ native: false }, undefined), false, 'a web-only round waiting');
  assert.equal(overtakes(undefined, undefined), false);
});
