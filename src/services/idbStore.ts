/**
 * A small key-value store in IndexedDB. localStorage holds only about 5 MB per origin, which a kit with a few logos
 * or an imported design passes; IndexedDB gets a share of the disk. Values are stored as they are (structured
 * clone), so no JSON round trip.
 */
const DB_NAME = 'okarin-kit-editor';
const STORE = 'kv';

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // a failed open (storage blocked) may work on a later try
    dbPromise.catch(() => (dbPromise = null));
  }
  return dbPromise;
}

function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(STORE, mode);
        const req = op(tx.objectStore(STORE));
        // resolve once the transaction is committed, so a write is on disk when the promise settles
        tx.oncomplete = () => resolve(req.result as T);
        tx.onerror = () => reject(tx.error ?? req.error);
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      })
  );
}

export const idbGet = <T>(key: string): Promise<T | undefined> => run<T | undefined>('readonly', (s) => s.get(key));
export const idbSet = (key: string, value: unknown): Promise<void> => run<void>('readwrite', (s) => s.put(value, key));
export const idbDel = (key: string): Promise<void> => run<void>('readwrite', (s) => s.delete(key));
