// Signing out forgets every canvas this browser kept, so the next person on it starts with none.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { forgetKeptCanvases } from '../src/store/logcache.ts';

test('forgetting deletes the kept database, and never throws', async () => {
  const deleted: string[] = [];
  const factory = {
    deleteDatabase: (name: string) => {
      deleted.push(name);
      const request = { onsuccess: null as null | (() => void), onerror: null, onblocked: null };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  } as unknown as IDBFactory;
  await forgetKeptCanvases(factory);
  assert.deepEqual(deleted, ['avec-log']);
  await forgetKeptCanvases(undefined);
  await forgetKeptCanvases({ deleteDatabase: () => { throw new Error('no'); } } as unknown as IDBFactory);
});

test('both ways of signing out forget the kept canvases before leaving the page', () => {
  const source = readFileSync(new URL('../src/ui/account/Account.tsx', import.meta.url), 'utf8');
  for (const name of ['signOut', 'signOutEverywhere']) {
    const body = source.slice(source.indexOf(`export async function ${name}(`), source.indexOf('\n}\n', source.indexOf(`export async function ${name}(`)));
    assert.ok(body.indexOf('await forgetKeptCanvases()') > 0 && body.indexOf('await forgetKeptCanvases()') < body.indexOf("location.assign('/')"), name);
  }
});
