// Τοπική αποθήκευση (IndexedDB): τραγούδια και λίστες. Δουλεύει χωρίς internet.
// Κάθε συλλογή κρατάει και ποια στοιχεία άλλαξαν ή σβήστηκαν από τον τελευταίο συγχρονισμό.
const DB_NAME = 'chordbook';
export const KINDS = { song: 'songs', setlist: 'setlists' }; // είδος -> object store

let dbPromise;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        for (const name of Object.values(KINDS)) {
          if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function idbBackend(store) {
  async function run(mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      let result;
      if (req) req.onsuccess = () => (result = req.result);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  return {
    all: () => run('readonly', (s) => s.getAll()),
    get: (id) => run('readonly', (s) => s.get(id)),
    put: (item) => run('readwrite', (s) => s.put(item)),
    del: (id) => run('readwrite', (s) => s.delete(id)),
  };
}

export function memoryBackend() {
  const m = new Map();
  const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  return {
    all: async () => [...m.values()].map(copy),
    get: async (id) => copy(m.get(id)),
    put: async (item) => void m.set(item.id, copy(item)),
    del: async (id) => void m.delete(id),
  };
}

export function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

// Η «σφραγίδα» μιας έκδοσης: πότε άλλαξε τελευταία (ms).
export const stampOf = (item) => item.changedAt || item.updatedAt || 0;

export function createStore(backend, storage, kind) {
  const DIRTY_KEY = `chordbook.sync.dirty.${kind}`; // ids που πρέπει να ανέβουν
  const TOMB_KEY = `chordbook.sync.deleted.${kind}`; // id -> πότε σβήστηκε
  const read = (k, def) => {
    try {
      return JSON.parse(storage.getItem(k)) ?? def;
    } catch {
      return def;
    }
  };
  const dirtySet = () => new Set(read(DIRTY_KEY, []));
  const saveDirty = (set) => storage.setItem(DIRTY_KEY, JSON.stringify([...set]));
  const tombs = () => read(TOMB_KEY, {});
  const saveTombs = (t) => storage.setItem(TOMB_KEY, JSON.stringify(t));
  const listeners = new Set();
  const emit = (id) => listeners.forEach((f) => f(kind, id));

  function markDirty(ids) {
    const d = dirtySet();
    ids.forEach((id) => d.add(id));
    saveDirty(d);
  }
  function clearTombstone(id) {
    const t = tombs();
    if (id in t) {
      delete t[id];
      saveTombs(t);
    }
  }

  return {
    kind,
    all: () => backend.all(),
    get: (id) => backend.get(id),

    /**
     * Αποθήκευση από τον χρήστη. Σημειώνει το στοιχείο για ανέβασμα.
     * sync:false  -> τοπική μόνο αλλαγή (π.χ. πότε το άνοιξα), δεν ανεβαίνει.
     * keepStamp   -> κρατάει την ημερομηνία αλλαγής του (επαναφορά από backup).
     */
    async put(item, { sync = true, keepStamp = false } = {}) {
      if (sync) item.changedAt = keepStamp ? stampOf(item) || Date.now() : Date.now();
      await backend.put(item);
      if (sync) {
        clearTombstone(item.id);
        markDirty([item.id]);
        emit(item.id);
      }
    },
    async del(id) {
      await backend.del(id);
      const t = tombs();
      t[id] = Date.now();
      saveTombs(t);
      markDirty([id]);
      emit(id);
    },

    // Για τον συγχρονισμό: αλλαγές που ήρθαν από το cloud, χωρίς να ξαναμαρκαριστούν.
    applyRemote: async (item) => {
      await backend.put(item);
      clearTombstone(item.id);
    },
    removeRemote: async (id, stamp) => {
      await backend.del(id);
      const t = tombs();
      t[id] = stamp;
      saveTombs(t);
    },
    dirty: () => dirtySet(),
    markDirty,
    clearDirty(ids) {
      const d = dirtySet();
      ids.forEach((id) => d.delete(id));
      saveDirty(d);
    },
    tombstone: (id) => tombs()[id],
    onChange(f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
}

const browser = typeof indexedDB !== 'undefined';
const storage = typeof localStorage !== 'undefined' ? localStorage : memoryStorage();
export const db = createStore(browser ? idbBackend(KINDS.song) : memoryBackend(), storage, 'song');
export const lists = createStore(browser ? idbBackend(KINDS.setlist) : memoryBackend(), storage, 'setlist');
