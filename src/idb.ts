/**
 * Tiny IndexedDB key-value store for things too big for localStorage
 * (uploaded ICC profiles, imported colour libraries).
 * Every call fails soft: if IndexedDB is unavailable the app still works,
 * it just won't remember the data between visits.
 */
const DB = 'smear-palette';
const STORE = 'kv';

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function idbGet<T>(key: string): Promise<T | undefined> {
  try { return await run<T>('readonly', (s) => s.get(key) as IDBRequest<T>); } catch { return undefined; }
}

export async function idbSet(key: string, value: unknown): Promise<boolean> {
  try { await run('readwrite', (s) => s.put(value, key)); return true; } catch { return false; }
}

export async function idbDel(key: string): Promise<void> {
  try { await run('readwrite', (s) => s.delete(key)); } catch { /* ignore */ }
}
