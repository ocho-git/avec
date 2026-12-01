// The browser's copy of a canvas's log, through the real IndexedDB code, on a small stand-in for IndexedDB.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LogEntry } from '@avec/protocol';
import { indexedCache } from '../src/store/logcache.ts';

/** Enough of IndexedDB for logcache.ts: two stores, array keys, bound ranges, and writes that can be made to fail. */
function fakeIndexedDB() {
  const stores = new Map<string, Map<string, { key: unknown; value: unknown }>>();
  const control = { failWrites: false };
  const within = (key: unknown, range: unknown) => {
    const r = range as { lower: unknown[]; upper: unknown[] } | undefined;
    if (!r || !Array.isArray(key)) return false;
    return key[0] === r.lower[0] && (key[1] as number) >= (r.lower[1] as number) && (key[1] as number) <= (r.upper[1] as number);
  };
  const request = (result: unknown) => ({ result } as IDBRequest);
  const storeOf = (name: string) => {
    const map = stores.get(name)!;
    return {
      get: (key: unknown) => request(map.get(JSON.stringify(key))?.value),
      put: (value: unknown, key: unknown) => { map.set(JSON.stringify(key), { key, value }); return request(undefined); },
      delete: (key: unknown) => {
        for (const [k, v] of [...map]) if (k === JSON.stringify(key) || within(v.key, key)) map.delete(k);
        return request(undefined);
      },
      getAll: (range?: unknown) => request([...map.values()].filter((v) => range === undefined || within(v.key, range)).sort((a, b) => ((a.key as number[])[1] ?? 0) - ((b.key as number[])[1] ?? 0)).map((v) => v.value)),
      getAllKeys: () => request([...map.values()].map((v) => v.key)),
      clear: () => { map.clear(); return request(undefined); },
    } as unknown as IDBObjectStore;
  };
  const db = {
    transaction: (_names: string[], mode: IDBTransactionMode) => {
      const t = { objectStore: storeOf, oncomplete: null as null | (() => void), onerror: null as null | (() => void), onabort: null as null | (() => void), error: null };
      queueMicrotask(() => (mode === 'readwrite' && control.failWrites ? t.onabort?.() : t.oncomplete?.()));
      return t as unknown as IDBTransaction;
    },
  };
  const factory = {
    open: () => {
      const req = { result: db, onupgradeneeded: null as null | (() => void), onsuccess: null as null | (() => void), onerror: null };
      queueMicrotask(() => {
        if (!stores.size) {
          (db as unknown as { createObjectStore(n: string): void }).createObjectStore = (n: string) => void stores.set(n, new Map());
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    },
  } as unknown as IDBFactory;
  (globalThis as Record<string, unknown>).IDBKeyRange ??= { bound: (lower: unknown[], upper: unknown[]) => ({ lower, upper }) };
  return { factory, control, stores };
}

const entry = (seq: number): LogEntry => ({ seq, at: seq, actor: { kind: 'system' }, op: { type: 'thread.seen', threadId: 'th_x' } });
const settle = () => new Promise((r) => setTimeout(r, 10));

test('kept per canvas, for one log and one person; another log or person replaces it', async () => {
  const { factory } = fakeIndexedDB();
  const cache = indexedCache(20, factory)!;
  cache.append('a', 'L1', [entry(1), entry(2)], 'p_anna');
  await settle();
  assert.deepEqual((await cache.load('a'))?.entries.map((e) => e.seq), [1, 2]);
  assert.equal((await cache.load('a'))?.person, 'p_anna');
  cache.append('a', 'L1', [entry(3)], 'p_bo');
  await settle();
  assert.deepEqual((await cache.load('a'))?.entries.map((e) => e.seq), [3], 'another person: what was kept for Anna is gone');
});

test('at most a few canvases are kept: the one used longest ago goes first', async () => {
  const { factory } = fakeIndexedDB();
  const cache = indexedCache(2, factory)!;
  for (const key of ['a', 'b', 'c']) { cache.append(key, 'L', [entry(1)], 'p'); await settle(); await new Promise((r) => setTimeout(r, 2)); }
  assert.equal(await cache.load('a'), undefined, 'the oldest went');
  assert.ok(await cache.load('c'));
});

test('a write the browser stops drops the copy and the page carries on', async () => {
  const { factory, control } = fakeIndexedDB();
  const cache = indexedCache(20, factory)!;
  cache.append('a', 'L', [entry(1)], 'p');
  await settle();
  control.failWrites = true;
  cache.append('a', 'L', [entry(2)], 'p');
  await settle();
  control.failWrites = false;
  assert.equal(await cache.load('a'), undefined, 'nothing is read from a copy that could not be written');
  cache.append('b', 'L', [entry(1)], 'p');
  await settle();
  assert.equal(await cache.load('b'), undefined, 'and nothing more is kept');
});
