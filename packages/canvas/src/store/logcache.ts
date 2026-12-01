// The log kept in the browser, so a page that opens again asks only for what is new (docs/SEAMLESS.md, Phase 2).
// Per canvas, with the name of the log it came from: a log that was replaced is never mixed with the one before.
import type { LogEntry } from '@avec/protocol';

export interface CachedLog {
  /** The log these entries came from, as its welcome named it. */
  logId?: string;
  /** Who they were kept for, as the room named them: nobody else's page uses them. */
  person?: string;
  entries: LogEntry[];
}

export interface LogCache {
  load(key: string): Promise<CachedLog | undefined>;
  /** Adds entries after the ones held, under that log's name and that person. Written in the background. */
  append(key: string, logId: string | undefined, entries: readonly LogEntry[], person?: string): void;
  /** Forgets this canvas's log: it was replaced, or this browser may not keep it. */
  clear(key: string): void;
}

/** How many canvases a browser keeps: the one used longest ago goes first. */
export const KEPT_CANVASES = 20;

/** In memory, for tests and for pages with no IndexedDB. */
export function memoryCache(limit = KEPT_CANVASES): LogCache & { held: Map<string, CachedLog> } {
  const held = new Map<string, CachedLog>();
  return {
    held,
    load: async (key) => {
      const log = held.get(key);
      return log && { ...(log.logId ? { logId: log.logId } : {}), ...(log.person ? { person: log.person } : {}), entries: [...log.entries] };
    },
    append: (key, logId, entries, person) => {
      const log = held.get(key);
      const base = log && log.logId === logId && log.person === person ? log.entries : [];
      held.delete(key); // Most recently used last.
      held.set(key, { ...(logId ? { logId } : {}), ...(person ? { person } : {}), entries: [...base, ...entries.filter((e) => e.seq > (base.at(-1)?.seq ?? 0))] });
      while (held.size > limit) held.delete(held.keys().next().value!);
    },
    clear: (key) => void held.delete(key),
  };
}

const DB = 'avec-log';

/**
 * In IndexedDB: each entry its own record, keyed by canvas and number, and per canvas the name of its log. Undefined
 * where IndexedDB is missing (a private window, a test): the page then reads the whole log as before. Writes are
 * queued in order, and adding entries never rewrites the ones held.
 */
export function indexedCache(limit = KEPT_CANVASES, factory: IDBFactory | undefined = typeof indexedDB === 'undefined' ? undefined : indexedDB): LogCache | undefined {
  if (!factory) return undefined;
  /** Set when a write failed (the disk full, the quota spent): from then on nothing is kept, and the page carries on. */
  let broken = false;
  let db: Promise<IDBDatabase> | undefined;
  const open = () => (db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(DB, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('entries');
      request.result.createObjectStore('logs');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
  const range = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
  const tx = <T>(mode: IDBTransactionMode, work: (entries: IDBObjectStore, logs: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> =>
    open().then((d) => new Promise<T | undefined>((resolve, reject) => {
      const t = d.transaction(['entries', 'logs'], mode);
      const request = work(t.objectStore('entries'), t.objectStore('logs'));
      t.oncomplete = () => resolve(request ? request.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error('The browser stopped a write.'));
    }));
  let queue: Promise<unknown> = Promise.resolve();
  const later = (job: () => Promise<unknown>) => {
    if (broken) return;
    queue = queue.then(job, job).catch(() => {
      // A write that failed: keep nothing more, drop what is there, and let the page go on without it.
      broken = true;
      void open().then((d) => { const t = d.transaction(['entries', 'logs'], 'readwrite'); t.objectStore('entries').clear(); t.objectStore('logs').clear(); }).catch(() => undefined);
    });
  };
  return {
    load: async (key) => {
      if (broken) return undefined;
      try {
        const log = await tx<{ logId?: string; person?: string }>('readonly', (_e, logs) => logs.get(key));
        const entries = await tx<LogEntry[]>('readonly', (e) => e.getAll(range(key)));
        return entries?.length ? { ...(log?.logId ? { logId: log.logId } : {}), ...(log?.person ? { person: log.person } : {}), entries } : undefined;
      } catch {
        return undefined;
      }
    },
    append: (key, logId, entries, person) => later(async () => {
      const log = await tx<{ logId?: string; person?: string }>('readonly', (_e, logs) => logs.get(key));
      await tx('readwrite', (e, logs) => {
        // Another log, or another person, under this canvas: what was held goes.
        const same = !!log && log.logId === logId && log.person === person;
        if (log && !same) e.delete(range(key));
        logs.put({ ...(logId ? { logId } : {}), ...(person ? { person } : {}), usedAt: Date.now() }, key);
        for (const entry of entries) e.put(entry, [key, entry.seq]);
      });
      // More canvases than the limit: the one used longest ago goes.
      const all = await tx<{ usedAt?: number }[]>('readonly', (_e, logs) => logs.getAll());
      const keys = await tx<IDBValidKey[]>('readonly', (_e, logs) => logs.getAllKeys());
      if (all && keys && all.length > limit) {
        const oldest = keys.map((k, i) => ({ k: String(k), at: all[i]?.usedAt ?? 0 })).sort((a, b) => a.at - b.at).slice(0, all.length - limit);
        await tx('readwrite', (e, logs) => { for (const { k } of oldest) { e.delete(range(k)); logs.delete(k); } });
      }
    }),
    clear: (key) => later(() => tx('readwrite', (e, logs) => { e.delete(range(key)); logs.delete(key); })),
  };
}

/**
 * Forgets every canvas this browser keeps, at sign-out: the next person on this browser starts with none. Resolves
 * once the database is gone, or at once where there is none; never throws.
 */
export function forgetKeptCanvases(factory: IDBFactory | undefined = typeof indexedDB === 'undefined' ? undefined : indexedDB): Promise<void> {
  if (!factory) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const request = factory.deleteDatabase(DB);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    } catch { resolve(); }
  });
}
