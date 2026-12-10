// Συγχρονισμός με Supabase (δωρεάν βάση στο cloud), μέσω του REST API του, χωρίς βιβλιοθήκες.
// Κάθε συσκευή δουλεύει τοπικά και, όταν έχει internet:
//   1. κατεβάζει ό,τι άλλαξε στο cloud από την τελευταία φορά,
//   2. ανεβάζει ό,τι άλλαξε ή σβήστηκε τοπικά.
// Σε σύγκρουση κερδίζει η πιο πρόσφατη αλλαγή (changedAt).
import { stampOf } from './db.js';

const CFG_KEY = 'chordbook.sync';
const PAGE = 500;
const PUSH_BATCH = 100;
const OVERLAP_MS = 5000; // ξανακατεβάζει λίγα δευτερόλεπτα πίσω· η συγχώνευση είναι ασφαλής σε επανάληψη

export class SyncError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const MESSAGES = [
  [/invalid login credentials/i, 'Λάθος email ή κωδικός.'],
  [/email not confirmed/i, 'Δεν έχεις επιβεβαιώσει ακόμα το email σου. Πάτα τον σύνδεσμο που σου ήρθε.'],
  [/already registered|already been registered|user already exists/i, 'Υπάρχει ήδη λογαριασμός με αυτό το email. Πάτα «Σύνδεση».'],
  [/password should be at least (\d+)/i, (m) => `Ο κωδικός θέλει τουλάχιστον ${m[1]} χαρακτήρες.`],
  [/rate limit|too many/i, 'Πολλές προσπάθειες. Δοκίμασε ξανά σε λίγο.'],
  [/invalid api key|no api key/i, 'Λάθος κλειδί (anon / publishable key).'],
  [/relation .* does not exist|could not find the table/i, 'Λείπει ο πίνακας στη βάση. Τρέξε το supabase-setup.sql στο SQL Editor.'],
  [/signups not allowed|signup is disabled/i, 'Οι νέες εγγραφές είναι κλειστές στο project.'],
];
function friendly(raw) {
  for (const [re, msg] of MESSAGES) {
    const m = re.exec(raw || '');
    if (m) return typeof msg === 'function' ? msg(m) : msg;
  }
  return raw || 'Άγνωστο σφάλμα';
}

export function createSync({ stores, storage, defaults = null, fetchFn = (...a) => fetch(...a), now = () => Date.now(), onStatus = () => {}, onRemote = () => {} }) {
  const byKind = Object.fromEntries(stores.map((s) => [s.kind, s]));
  let status = { state: 'off', message: '' };
  let running = null;
  let again = false;
  let timer = null;

  // Το project που είναι ενσωματωμένο στην εφαρμογή, εκτός αν ο χρήστης έχει βάλει άλλο.
  const base = defaults && defaults.url && defaults.key ? { url: defaults.url, key: defaults.key } : {};
  const cfg = () => {
    let stored = {};
    try {
      stored = JSON.parse(storage.getItem(CFG_KEY)) || {};
    } catch {
      /* χαλασμένες ρυθμίσεις */
    }
    return stored.url && stored.key ? stored : { ...stored, ...base };
  };
  const saveCfg = (patch) => {
    const c = { ...cfg(), ...patch };
    storage.setItem(CFG_KEY, JSON.stringify(c));
    return c;
  };
  const configured = (c = cfg()) => !!(c.url && c.key);
  const signedIn = (c = cfg()) => configured(c) && !!c.session;

  function setStatus(state, message = '') {
    status = { state, message, lastSyncAt: cfg().lastSyncAt || null };
    onStatus(status);
  }
  function initialState() {
    const c = cfg();
    if (!configured(c)) return 'off';
    return signedIn(c) ? 'ok' : 'signedOut';
  }
  status = { state: initialState(), message: '', lastSyncAt: cfg().lastSyncAt || null };

  // ---------- HTTP ----------
  async function request(path, { method = 'GET', body, auth = true, headers = {} } = {}, retried = false) {
    const c = cfg();
    if (!configured(c)) throw new SyncError('config', 'Δεν έχει ρυθμιστεί ο συγχρονισμός.');
    if (auth) await ensureFresh();
    const h = { apikey: c.key, 'Content-Type': 'application/json', ...headers };
    if (auth) h.Authorization = 'Bearer ' + cfg().session.access_token;
    let res;
    try {
      res = await fetchFn(c.url.replace(/\/+$/, '') + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new SyncError('network', 'Δεν απαντά ο server. Έλεγξε το internet και τη διεύθυνση του project (αν δεν το έχεις χρησιμοποιήσει μια εβδομάδα, μπορεί να έχει μπει σε παύση).');
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (res.status === 401 && auth && !retried) {
      await refresh();
      return request(path, { method, body, auth, headers }, true);
    }
    if (!res.ok) {
      const raw = data && typeof data === 'object' ? data.error_description || data.msg || data.message || data.error : String(data || res.statusText);
      throw new SyncError(res.status, friendly(raw));
    }
    return data;
  }

  // ---------- Λογαριασμός ----------
  function storeSession(d) {
    const nowSec = Math.floor(now() / 1000);
    const session = {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: d.expires_at || nowSec + (d.expires_in || 3600),
      user_id: d.user?.id,
      email: d.user?.email,
    };
    const prev = cfg().session;
    // νέος λογαριασμός ή πρώτη σύνδεση: κατέβασε τα πάντα και ανέβασε τα πάντα
    const fresh = !prev || prev.user_id !== session.user_id;
    saveCfg({ session, ...(fresh ? { lastPull: null, needFull: true } : {}) });
  }

  async function refresh() {
    const c = cfg();
    if (!c.session?.refresh_token) throw new SyncError('auth', 'Συνδέσου ξανά.');
    try {
      const d = await request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: c.session.refresh_token } });
      storeSession(d);
    } catch (e) {
      if (e.code === 'network') throw e;
      saveCfg({ session: null });
      setStatus('signedOut', 'Η σύνδεση έληξε. Συνδέσου ξανά.');
      throw new SyncError('auth', 'Η σύνδεση έληξε. Συνδέσου ξανά.');
    }
  }

  async function ensureFresh() {
    const s = cfg().session;
    if (!s) throw new SyncError('auth', 'Δεν έχεις συνδεθεί.');
    if (s.expires_at * 1000 - 60000 < now()) await refresh();
  }

  async function signUp(email, password) {
    // Ο σύνδεσμος επιβεβαίωσης στο email γυρίζει σε αυτή τη σελίδα (αρκεί να είναι στη λίστα του project, π.χ. ως Site URL).
    const back = typeof location !== 'undefined' && /^https?:/.test(location.protocol) ? '?redirect_to=' + encodeURIComponent(location.origin + location.pathname) : '';
    const d = await request('/auth/v1/signup' + back, { method: 'POST', auth: false, body: { email, password } });
    saveCfg({ email });
    if (d && d.access_token) {
      storeSession(d);
      setStatus('ok');
      schedule(0);
      return { confirm: false };
    }
    return { confirm: true };
  }

  async function signIn(email, password) {
    const d = await request('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email, password } });
    saveCfg({ email });
    storeSession(d);
    setStatus('ok');
    return syncNow();
  }

  async function signOut() {
    try {
      if (cfg().session) await request('/auth/v1/logout', { method: 'POST' });
    } catch {
      /* αποσύνδεση και χωρίς internet */
    }
    saveCfg({ session: null, lastPull: null });
    setStatus(configured() ? 'signedOut' : 'off');
  }

  function configure(url, key) {
    const c = cfg();
    const changed = c.url !== url || c.key !== key;
    saveCfg({ url, key, ...(changed ? { session: null, lastPull: null } : {}) });
    setStatus(configured() ? (signedIn() ? 'ok' : 'signedOut') : 'off');
  }

  function disconnect() {
    storage.removeItem(CFG_KEY);
    setStatus('off');
  }

  // ---------- Συγχώνευση ----------
  async function merge(store, r) {
    const local = await store.get(r.id);
    const tomb = store.tombstone(r.id);
    const localStamp = local ? stampOf(local) : tomb || 0;
    const rs = Number(r.changed_at) || 0;
    if (rs > localStamp) {
      store.clearDirty([r.id]);
      if (r.deleted) {
        if (!local) return false;
        await store.removeRemote(r.id, rs);
        return true;
      }
      // το «πότε το άνοιξα» είναι ανά συσκευή
      await store.applyRemote({ ...r.data, changedAt: rs, ...(local && local.openedAt ? { openedAt: local.openedAt } : {}) });
      return true;
    }
    if (rs === localStamp) store.clearDirty([r.id]);
    else store.markDirty([r.id]); // το τοπικό είναι νεότερο: θα ανέβει
    return false;
  }

  async function pull(changed) {
    const c = cfg();
    let maxSeen = c.lastPull || 0;
    const since = c.lastPull ? `&server_updated_at=gt.${encodeURIComponent(new Date(c.lastPull - OVERLAP_MS).toISOString())}` : '';
    for (let offset = 0; ; offset += PAGE) {
      const rows = await request(`/rest/v1/items?select=kind,id,data,changed_at,deleted,server_updated_at&order=server_updated_at.asc,id.asc&limit=${PAGE}&offset=${offset}${since}`);
      for (const r of rows) {
        const store = byKind[r.kind];
        if (store && (await merge(store, r))) changed[r.kind].add(r.id);
        const t = Date.parse(r.server_updated_at);
        if (t > maxSeen) maxSeen = t;
      }
      if (rows.length < PAGE) break;
    }
    return maxSeen;
  }

  async function push() {
    const userId = cfg().session.user_id;
    let pushed = 0;
    for (const store of stores) {
      const rows = [];
      for (const id of store.dirty()) {
        const item = await store.get(id);
        if (item) {
          const { openedAt, ...data } = item;
          rows.push({ user_id: userId, kind: store.kind, id, data, changed_at: stampOf(item), deleted: false });
        } else {
          const t = store.tombstone(id);
          if (t) rows.push({ user_id: userId, kind: store.kind, id, data: null, changed_at: t, deleted: true });
          else store.clearDirty([id]);
        }
      }
      for (let i = 0; i < rows.length; i += PUSH_BATCH) {
        const batch = rows.slice(i, i + PUSH_BATCH);
        await request('/rest/v1/items?on_conflict=user_id,id', {
          method: 'POST',
          body: batch,
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        });
        // ό,τι άλλαξε ξανά όσο ανέβαινε μένει για την επόμενη φορά
        const done = [];
        for (const r of batch) {
          const cur = await store.get(r.id);
          const stamp = cur ? stampOf(cur) : store.tombstone(r.id);
          if (stamp === r.changed_at) done.push(r.id);
        }
        store.clearDirty(done);
        pushed += batch.length;
      }
    }
    return pushed;
  }

  async function runSync() {
    if (!signedIn()) return null;
    setStatus('syncing');
    try {
      if (cfg().needFull) {
        for (const store of stores) store.markDirty((await store.all()).map((x) => x.id));
      }
      const changed = Object.fromEntries(stores.map((s) => [s.kind, new Set()]));
      const maxSeen = await pull(changed);
      const pushed = await push();
      saveCfg({ lastPull: maxSeen || null, needFull: false, lastSyncAt: now() });
      setStatus('ok');
      const pulled = Object.values(changed).reduce((n, s) => n + s.size, 0);
      if (pulled) onRemote(changed);
      return { pulled, pushed };
    } catch (e) {
      if (e.code !== 'auth') setStatus('error', e.message);
      throw e;
    }
  }

  function syncNow() {
    if (running) {
      again = true;
      return running;
    }
    running = runSync().finally(() => {
      running = null;
      if (again) {
        again = false;
        schedule(300);
      }
    });
    return running;
  }

  function schedule(ms = 2500) {
    if (!signedIn()) return;
    clearTimeout(timer);
    timer = setTimeout(() => syncNow().catch(() => {}), ms);
  }

  // κάθε τοπική αλλαγή -> συγχρονισμός λίγο αργότερα (μαζεύει τις διαδοχικές αλλαγές)
  stores.forEach((s) => s.onChange(() => schedule()));

  return {
    get status() {
      return status;
    },
    config: () => {
      const { url = '', key = '', email = '', session = null, lastSyncAt = null } = cfg();
      return { url, key, email, signedInAs: session?.email || null, lastSyncAt };
    },
    configured: () => configured(),
    signedIn: () => signedIn(),
    configure,
    disconnect,
    signUp,
    signIn,
    signOut,
    syncNow,
    schedule,
  };
}
