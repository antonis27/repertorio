// Backup στο Google Drive του χρήστη.
// Άδεια drive.file: η εφαρμογή βλέπει ΜΟΝΟ τα αρχεία που έφτιαξε η ίδια, όχι φωτογραφίες ή άλλα αρχεία.
// Τα backup μπαίνουν στον φάκελο «Ρεπερτόριο backup», κρατιούνται τα πιο πρόσφατα KEEP
// και τα παλιότερα πάνε στον κάδο του Drive (ανακτώνται για 30 μέρες).
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_NAME = 'Ρεπερτόριο backup';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const KEEP = 10;

export class DriveError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

let gisPromise = null;
/** Φορτώνει τη βιβλιοθήκη σύνδεσης της Google, μόνο όταν χρειαστεί. */
function loadGis() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        gisPromise = null;
        reject(new DriveError('network', 'Δεν φορτώθηκε η σύνδεση Google. Έλεγξε το internet.'));
      };
      document.head.appendChild(s);
    });
  }
  return gisPromise;
}

let cached = null; // { token, exp, clientId }

/**
 * Ζητάει άδεια από τη Google. Πρέπει να καλείται από πάτημα κουμπιού,
 * γιατί μπορεί να ανοίξει παράθυρο σύνδεσης.
 */
export async function getToken(clientId) {
  if (!clientId) throw new DriveError('config', 'Λείπει το Client ID της Google.');
  if (cached && cached.clientId === clientId && cached.exp - 60000 > Date.now()) return cached.token;
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (r) => {
        if (r.error) return reject(new DriveError('auth', 'Η Google δεν έδωσε άδεια: ' + (r.error_description || r.error)));
        cached = { token: r.access_token, exp: Date.now() + (+r.expires_in || 3600) * 1000, clientId };
        resolve(r.access_token);
      },
      error_callback: (e) => {
        const msg =
          e?.type === 'popup_closed' ? 'Έκλεισες το παράθυρο της Google.'
          : e?.type === 'popup_failed_to_open' ? 'Ο browser μπλόκαρε το παράθυρο της Google. Επίτρεψε τα αναδυόμενα για αυτή τη σελίδα.'
          : 'Αποτυχία σύνδεσης με Google.';
        reject(new DriveError('auth', msg));
      },
    });
    client.requestAccessToken({ prompt: '' });
  });
}

export function forgetToken() {
  if (cached && globalThis.google?.accounts?.oauth2) google.accounts.oauth2.revoke(cached.token, () => {});
  cached = null;
}

/** Οι κλήσεις στο Drive API. fetchFn μπορεί να αντικατασταθεί στα τεστ. */
export function driveApi(token, fetchFn = (...a) => fetch(...a)) {
  async function call(url, opts = {}) {
    let res;
    try {
      res = await fetchFn(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
    } catch {
      throw new DriveError('network', 'Δεν απαντά το Google Drive. Έλεγξε το internet.');
    }
    if (res.status === 401) {
      cached = null;
      throw new DriveError('auth', 'Η άδεια της Google έληξε. Πάτα ξανά το κουμπί.');
    }
    if (!res.ok) {
      let msg = res.statusText;
      try {
        msg = (await res.json()).error?.message || msg;
      } catch {
        /* κενό σώμα */
      }
      if (res.status === 403 && /has not been used|is disabled/i.test(msg)) msg = 'Δεν έχει ενεργοποιηθεί το Google Drive API στο project (δες README).';
      throw new DriveError(res.status, msg);
    }
    return res;
  }
  const q = (s) => encodeURIComponent(s);

  async function folderId() {
    const query = `name = '${FOLDER_NAME}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const r = await (await call(`${API}/files?q=${q(query)}&spaces=drive&fields=files(id,name)`)).json();
    if (r.files && r.files.length) return r.files[0].id;
    const made = await (
      await call(`${API}/files?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }),
      })
    ).json();
    return made.id;
  }

  async function list(folder) {
    const query = `'${folder}' in parents and trashed = false`;
    const r = await (await call(`${API}/files?q=${q(query)}&orderBy=createdTime desc&pageSize=100&fields=files(id,name,createdTime,size)`)).json();
    return r.files || [];
  }

  return {
    folderId,
    list: async () => list(await folderId()),

    /** Ανεβάζει ένα backup και πετάει στον κάδο ό,τι περισσεύει πέρα από τα KEEP πιο πρόσφατα. */
    async upload(name, json) {
      const folder = await folderId();
      const boundary = 'rep' + Math.random().toString(36).slice(2);
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        JSON.stringify({ name, parents: [folder], mimeType: 'application/json' }) +
        `\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        json +
        `\r\n--${boundary}--`;
      const file = await (
        await call(`${UPLOAD}/files?uploadType=multipart&fields=id,name,createdTime,size`, {
          method: 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body,
        })
      ).json();
      const all = await list(folder);
      let trashed = 0;
      for (const old of all.slice(KEEP)) {
        await call(`${API}/files/${old.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trashed: true }),
        });
        trashed++;
      }
      return { file, trashed };
    },

    download: async (id) => (await call(`${API}/files/${id}?alt=media`)).text(),
  };
}
