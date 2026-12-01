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

/** In memory, for tests and for pages with no IndexedDB. */
export function memoryCache(): LogCache & { held: Map<string, CachedLog> } {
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
      held.set(key, { ...(logId ? { logId } : {}), ...(person ? { person } : {}), entries: [...base, ...entries.filter((e) => e.seq > (base.at(-1)?.seq ?? 0))] });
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
export function indexedCache(): LogCache | undefined {
  if (typeof indexedDB === 'undefined') return undefined;
  let db: Promise<IDBDatabase> | undefined;
  const open = () => (db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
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
    }));
  let queue: Promise<unknown> = Promise.resolve();
  const later = (job: () => Promise<unknown>) => { queue = queue.then(job, job).catch(() => undefined); };
  return {
    load: async (key) => {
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
        if (!same) logs.put({ ...(logId ? { logId } : {}), ...(person ? { person } : {}) }, key);
        for (const entry of entries) e.put(entry, [key, entry.seq]);
      });
    }),
    clear: (key) => later(() => tx('readwrite', (e, logs) => { e.delete(range(key)); logs.delete(key); })),
  };
}
