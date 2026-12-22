'use strict';

// IndexedDB stores: books (light metadata), covers, files (book bytes kept by versions before the collection folder), state (position and bookmarks), links (the collection folder and the media server).
BC.DB = (function () {
  const STORES = ['books', 'covers', 'files', 'state', 'links'];
  const BOOK = STORES.slice(0, 4);
  let dbp = null;

  function open() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open('bookcase', 2);
        r.onupgradeneeded = () => {
          for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbp;
  }

  async function run(stores, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const req = fn(tx);
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted'));
    });
  }

  return {
    get: (store, id) => run(store, 'readonly', tx => tx.objectStore(store).get(id)),
    has: async (store, id) => (await run(store, 'readonly', tx => tx.objectStore(store).count(id))) > 0,
    all: (store) => run(store, 'readonly', tx => tx.objectStore(store).getAll()),
    put: (store, value) => run(store, 'readwrite', tx => tx.objectStore(store).put(value)),
    del: (store, id) => run(store, 'readwrite', tx => tx.objectStore(store).delete(id)),
    putMany: (store, values) => run(store, 'readwrite', tx => { const s = tx.objectStore(store); values.forEach(v => s.put(v)); }),
    removeBook: (id) => run(BOOK, 'readwrite', tx => { BOOK.forEach(s => tx.objectStore(s).delete(id)); })
  };
})();
