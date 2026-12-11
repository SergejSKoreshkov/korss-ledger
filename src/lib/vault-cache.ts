// Keeps the latest encrypted vault in IndexedDB so an unchanged workspace is not
// downloaded again after a reload. Only ciphertext is stored; it still needs the
// private key to open, and AES-GCM rejects a tampered copy.
type Entry = {account: string; revision: number; ciphertext: ArrayBuffer};

const DB = 'korss-ledger-cache', STORE = 'vaults';

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, {keyPath: 'account'});
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  try {
    return await new Promise<T | undefined>(resolve => {
      const request = work(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

export async function readCachedVault(account: string, revision: number) {
  const entry = await run<Entry | undefined>('readonly', store => store.get(account));
  return entry && entry.revision === revision && entry.ciphertext instanceof ArrayBuffer ? entry.ciphertext : null;
}

export async function writeCachedVault(account: string, revision: number, ciphertext: Uint8Array) {
  const copy = ciphertext.slice().buffer;
  await run('readwrite', store => store.put({account, revision, ciphertext: copy} satisfies Entry));
}

export async function clearCachedVault(account: string) {
  await run('readwrite', store => store.delete(account));
  await run('readwrite', store => store.delete(IDBKeyRange.bound(account+':',account+':~')));
}
