import { db, lists } from './db.js';
import { createSync } from './sync.js';
import { SUPABASE } from './config.js';
import { parseForm, formatForm, suggestForm, formStripHtml } from './form.js';
import { getToken, driveApi, forgetToken, KEEP as DRIVE_KEEP } from './gdrive.js';
import { createMidi, parseSongSlot, songSlotLabel, songProgram, parseProgram, programLabel, programBytes, describe as describeMidi, triggerLabel, matches as midiMatches } from './midi.js';
import * as C from './chords.js';
import * as P from './chordpro.js';
import { readShared } from './share.js';
import { renderSheet, renderGuide, esc, CUE_TYPES, parseCue, formatCue, partKind, SECTION_WORDS } from './render.js';
const PARTS = ['Εισαγωγή', 'Κουπλέ', 'Ρεφρέν', 'Γέφυρα', 'Σόλο', 'Τέλος'];

const app = document.getElementById('app');

// ---------------- Ρυθμίσεις ----------------
const SKEY = 'chordbook.settings';
const DEFAULTS = {
  notation: 'latin', // 'latin' | 'greek'
  accidentals: 'auto', // 'auto' | 'sharp' | 'flat'
  theme: 'auto', // 'auto' | 'light' | 'dark'
  capoShapes: true,
  showCorrections: true,
  viewFontSize: 18,
  playFontSize: 24,
  scrollSpeed: 30,
  stageTheme: true, // μαύρο «σκηνικό» θέμα στο παίξιμο και στο live
};
let S = { ...DEFAULTS };
try {
  S = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SKEY) || '{}') };
} catch {
  /* χαλασμένες ρυθμίσεις: μένουν οι προεπιλογές */
}
function saveSettings() {
  localStorage.setItem(SKEY, JSON.stringify(S));
  applyTheme();
}
function applyTheme() {
  document.documentElement.dataset.theme = S.theme;
}
applyTheme();

const STATUS = { unchecked: 'Αδιόρθωτο', reviewing: 'Υπό έλεγχο', verified: 'Επαληθευμένο' };
const RHYTHMS = [
  'Ζεϊμπέκικο', 'Χασάπικο', 'Χασαποσέρβικο', 'Τσιφτετέλι', 'Καρσιλαμάς', 'Απτάλικο', 'Αντικρυστός',
  'Καλαματιανός', 'Συρτός', 'Μπάλος', 'Τσάμικο', 'Βαλς', 'Ταγκό', 'Μπαλάντα', 'Ροκ', 'Ποπ',
];

// ---------------- Βοηθητικά ----------------
const uid = () =>
  (crypto.randomUUID && window.isSecureContext ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ');

const signed = (n) => (n > 0 ? '+' + n : String(n));

// ---------------- Τρόποι εμφάνισης ----------------
const VIEW_MODES = [
  ['full', 'Στίχοι + συγχορδίες', 'Πλήρες'],
  ['guide', 'Σύντομος οδηγός: μόνο συγχορδίες ανά ενότητα', 'Οδηγός'],
  ['lyrics', 'Μόνο στίχοι', 'Στίχοι'],
];
/** Η προβολή με την οποία ανοίγει κάθε τραγούδι (ορίζεται με το «📌» δίπλα στους διακόπτες). */
const songView = (song) => (VIEW_MODES.some(([id]) => id === song.view) ? song.view : 'full');
/** Το κουμπί «κράτα αυτή την προβολή», μόνο όταν βλέπεις άλλη από αυτήν του τραγουδιού. */
function pinViewButton(song, current) {
  if (current === songView(song)) return '';
  return `<button class="btn sm pin-view" data-act="pinView" title="Το τραγούδι να ανοίγει πάντα με αυτή την προβολή">📌<span class="hide-narrow"> Να ανοίγει έτσι</span></button>`;
}
async function pinView(song, mode) {
  song.view = mode;
  await db.put(song);
  toast(`📌 Αυτό το τραγούδι θα ανοίγει σε «${VIEW_MODES.find(([id]) => id === mode)[2]}»`);
}
function viewModeSwitch(current) {
  return `<div class="seg-switch" role="group" aria-label="Εμφάνιση">${VIEW_MODES.map(
    ([id, title, label]) => `<button class="btn sm ${current === id ? 'on' : ''}" data-act="vm-${id}" title="${title}">${label}</button>`,
  ).join('')}</div>`;
}
/** Το σώμα του τραγουδιού στον τρόπο εμφάνισης που διάλεξε ο χρήστης. */
function sheetHtml(body, mode, opts) {
  if (mode === 'guide') return `<div class="guide">${renderGuide(body, opts)}</div>`;
  return renderSheet(body, { ...opts, chords: mode !== 'lyrics' });
}

function toast(msg, ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function download(name, text, type = 'text/plain') {
  const blob = new Blob([text], { type: type + ';charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name.replace(/[\\/:*?"<>|]+/g, '_');
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}

const readFile = (file) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsText(file, 'utf-8');
  });

function newSong(fields) {
  const now = Date.now();
  return {
    id: uid(),
    title: 'Χωρίς τίτλο',
    artist: '',
    composer: '',
    lyricist: '',
    key: '',
    capo: 0,
    rhythm: '',
    tempo: '',
    source: '',
    tags: [],
    status: 'unchecked',
    favorite: false,
    notes: '',
    form: '',
    nordSong: '', // θέση Song στο Nord, π.χ. «5.15»
    nordTranspose: 0, // Transpose που βάζεις με το χέρι στο Nord (-6..+6)
    view: '', // προεπιλεγμένη προβολή: '' (πλήρες) | 'full' | 'guide' | 'lyrics'
    body: '',
    original: null,
    transpose: 0,
    createdAt: now,
    updatedAt: now,
    openedAt: 0,
    ...fields,
  };
}

/** Δημιουργεί τραγούδι από κείμενο (επικόλληση ή αρχείο). */
function songFromText(text, fields = {}) {
  const r = P.importText(text);
  const m = r.meta;
  const key = fields.key || m.key || C.guessKey(P.collectChords(r.body));
  return newSong({
    ...Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined && v !== '')),
    ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== '')),
    key,
    body: r.body,
    original: r.body,
  });
}

let lastCueType = localStorage.getItem('chordbook.lastCue') || 'sound';
function rememberCue(type, text) {
  lastCueType = type;
  localStorage.setItem('chordbook.lastCue', type);
  return formatCue(type, text);
}

// ---------------- Popover & modal ----------------
let popCleanup = null;
function closePopover() {
  if (popCleanup) popCleanup();
  popCleanup = null;
}

function openPopover(anchor, html, bind) {
  closePopover();
  const pop = document.createElement('div');
  pop.className = 'popover';
  pop.innerHTML = html;
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  let left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
  const onDown = (e) => {
    if (!pop.contains(e.target)) closePopover();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') closePopover();
  };
  setTimeout(() => document.addEventListener('pointerdown', onDown), 0);
  document.addEventListener('keydown', onKey);
  popCleanup = () => {
    document.removeEventListener('pointerdown', onDown);
    document.removeEventListener('keydown', onKey);
    pop.remove();
  };
  bind(pop);
  const first = pop.querySelector('input:not([type=hidden]), textarea');
  if (first) {
    first.focus();
    if (first.select) first.select();
  }
  return pop;
}

function openModal(html, bind) {
  const dlg = document.getElementById('modal');
  dlg.innerHTML = html;
  bind(dlg);
  dlg.showModal();
  return dlg;
}

/**
 * Όταν ο χρήστης γράφει άλλη τονικότητα: μεταφέρονται και οι συγχορδίες ή αλλάζει μόνο η ετικέτα;
 * `from` = η τονικότητα στην οποία είναι γραμμένες οι συγχορδίες (εκτίμηση, διορθώνεται στο παράθυρο).
 * Επιστρέφει { action: 'move' | 'label' | 'cancel', steps, from }.
 */
function askKeyChange(from, to) {
  const d = (k) => C.displayChord(k, S.notation);
  const opts = C.ALL_KEYS.map((k) => `<option value="${k}" ${C.sameKey(k, from) ? 'selected' : ''}>${esc(d(k))}</option>`).join('');
  return new Promise((resolve) => {
    openModal(
      `<form method="dialog" class="key-form">
        <h2>Νέα τονικότητα: ${esc(d(to))}</h2>
        <label>Οι συγχορδίες τώρα είναι σε
          <select name="from">${C.parseKey(from) ? '' : '<option value="">— διάλεξε —</option>'}${opts}</select></label>
        <p class="small muted">Το βρήκα από τις ίδιες τις συγχορδίες. Αν δεν είναι σωστό, διόρθωσέ το.</p>
        <div class="stack">
          <button class="btn primary" value="move" id="kMove"></button>
          <button class="btn" value="label">Μόνο διόρθωση της τονικότητας<span class="small muted">&nbsp;(οι συγχορδίες μένουν ίδιες)</span></button>
          <button class="btn" value="cancel" formnovalidate>Άκυρο</button>
        </div>
      </form>`,
      (dlg) => {
        const sel = dlg.querySelector('[name=from]');
        const btn = dlg.querySelector('#kMove');
        const upd = () => {
          const st = C.keySteps(sel.value, to);
          btn.disabled = st === null || st === 0;
          btn.textContent =
            st === null ? 'Μετέφερε τις συγχορδίες' : st === 0 ? 'Οι συγχορδίες είναι ήδη σε αυτή την τονικότητα'
              : `Μετέφερε τις συγχορδίες σε ${d(to)} (${st > 0 ? '+' : ''}${st} ημιτόνια)`;
        };
        sel.onchange = upd;
        upd();
        dlg.onclose = () => {
          const from2 = sel.value;
          resolve({ action: dlg.returnValue || 'cancel', steps: C.keySteps(from2, to) || 0, from: from2 });
        };
      },
    );
  });
}

/** Μεταφέρει μόνιμα τις συγχορδίες του τραγουδιού (και το «πρωτότυπο», για να μη φαίνονται όλες ως διορθώσεις). */
function moveSongKey(song, steps, toKey) {
  const flat = C.prefersFlat(toKey, 0, S.accidentals, P.collectChords(song.body));
  song.body = P.transposeBody(song.body, steps, flat);
  if (song.original != null) song.original = P.transposeBody(song.original, steps, flat);
  song.transpose = 0;
}

// ---------------- Router ----------------
let teardown = [];
let skipAutoSend = false;
function cleanupPage() {
  closePopover();
  teardown.forEach((f) => f());
  teardown = [];
  app.onclick = app.oninput = app.onchange = app.onsubmit = null;
  remoteHook = null;
  document.body.classList.remove('play-mode', 'stage', 'bar-hidden');
}

/** Επιστροφή από τον σύνδεσμο επιβεβαίωσης του email: η διεύθυνση έχει κωδικούς (#access_token=…) που δεν κρατάμε. */
function handleAuthReturn() {
  const h = location.hash;
  if (!/^#(access_token|error)=|[#&]error_description=/.test(h)) return;
  const q = new URLSearchParams(h.slice(1));
  history.replaceState(null, '', location.pathname + location.search + '#/settings');
  setTimeout(() => {
    if (q.get('error_description')) toast('Ο σύνδεσμος δεν δούλεψε: ' + q.get('error_description').replace(/\+/g, ' '), 7000);
    else toast('✓ Το email επιβεβαιώθηκε. Τώρα πάτα «Σύνδεση» με το email και τον κωδικό σου.', 7000);
  }, 300);
}

async function route() {
  handleAuthReturn();
  cleanupPage();
  const parts = (location.hash.slice(1) || '/').split('/').filter(Boolean);
  window.scrollTo(0, 0);
  try {
    if (!parts.length) return await renderLibrary();
    if (parts[0] === 'import') return renderImport();
    if (parts[0] === 'settings') return await renderSettings();
    if (parts[0] === 'lists') return await renderLists();
    if (parts[0] === 'midi') return await renderMidi();
    if (parts[0] === 'list' && parts[1]) {
      return parts[2] === 'play' ? await renderLive(parts[1], +parts[3] || 0) : await renderList(parts[1]);
    }
    if (parts[0] === 'song' && parts[1]) {
      return parts[2] === 'play' ? await renderPlay(parts[1]) : await renderSong(parts[1]);
    }
    return await renderLibrary();
  } catch (err) {
    console.error(err);
    app.innerHTML = `<main class="container"><p>Κάτι πήγε στραβά: ${esc(err.message)}</p><a class="btn" href="#/">Αρχική</a></main>`;
  }
}
window.addEventListener('hashchange', route);

// ---------------- Βιβλιοθήκη ----------------
const libState = (() => {
  try {
    return JSON.parse(sessionStorage.getItem('chordbook.lib') || '{}');
  } catch {
    return {};
  }
})();

async function renderLibrary() {
  const songs = await db.all();
  const tags = [...new Set(songs.flatMap((s) => s.tags || []))].sort((a, b) => a.localeCompare(b, 'el'));
  const index = new Map(songs.map((s) => [s.id, norm([s.title, s.artist, s.composer, s.lyricist, (s.tags || []).join(' '), P.lyricsText(s.body)].join(' '))]));

  app.innerHTML = `
  <header class="topbar">
    <h1 class="brand">🎸 Ρεπερτόριο</h1>
    <div class="actions">
      <a class="btn primary" href="#/import">+ Νέο τραγούδι</a>
      ${syncButton()}
      <a class="btn icon" href="#/settings" title="Ρυθμίσεις" aria-label="Ρυθμίσεις">⚙</a>
    </div>
  </header>
  ${navTabs('songs')}
  <main class="container">
    ${gd.due() ? `<div class="banner gd-due">🗂 ${gd.get().last ? 'Πέρασε μια εβδομάδα από το τελευταίο backup στο Google Drive.' : 'Δεν έχεις κάνει ακόμα backup στο Google Drive.'}
      <span class="row-actions"><button class="btn sm primary" data-gd="now">Backup τώρα</button><button class="btn sm" data-gd="later">Αργότερα</button></span></div>` : ''}
    <div class="filters">
      <input type="search" id="q" placeholder="Αναζήτηση σε τίτλο, καλλιτέχνη, στίχους…" value="${esc(libState.q || '')}">
      <div class="filter-row">
        <select id="fStatus"><option value="">Όλες οι καταστάσεις</option>
          ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${libState.status === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
        <select id="fTag"><option value="">Όλες οι ετικέτες</option>
          ${tags.map((t) => `<option ${libState.tag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
        <select id="sort">
          <option value="title" ${libState.sort === 'title' ? 'selected' : ''}>Αλφαβητικά</option>
          <option value="updated" ${libState.sort === 'updated' ? 'selected' : ''}>Τελευταία αλλαγή</option>
          <option value="opened" ${libState.sort === 'opened' ? 'selected' : ''}>Τελευταία χρήση</option>
        </select>
        <label class="chk"><input type="checkbox" id="fFav" ${libState.fav ? 'checked' : ''}> ★ Αγαπημένα</label>
      </div>
    </div>
    <div id="count" class="muted small"></div>
    <ul id="list" class="song-list"></ul>
  </main>`;

  const list = app.querySelector('#list');
  const update = () => {
    libState.q = app.querySelector('#q').value;
    libState.status = app.querySelector('#fStatus').value;
    libState.tag = app.querySelector('#fTag').value;
    libState.sort = app.querySelector('#sort').value;
    libState.fav = app.querySelector('#fFav').checked;
    sessionStorage.setItem('chordbook.lib', JSON.stringify(libState));
    const words = norm(libState.q).split(/\s+/).filter(Boolean);
    let res = songs.filter((s) => {
      if (libState.status && s.status !== libState.status) return false;
      if (libState.tag && !(s.tags || []).includes(libState.tag)) return false;
      if (libState.fav && !s.favorite) return false;
      const hay = index.get(s.id);
      return words.every((w) => hay.includes(w));
    });
    const sort = libState.sort || 'title';
    res.sort((a, b) =>
      sort === 'updated' ? b.updatedAt - a.updatedAt : sort === 'opened' ? (b.openedAt || 0) - (a.openedAt || 0) : a.title.localeCompare(b.title, 'el'),
    );
    app.querySelector('#count').textContent = songs.length
      ? `${res.length} από ${songs.length} τραγούδια`
      : '';
    if (!songs.length) {
      list.innerHTML = `<li class="empty-state">
        <p><strong>Η βιβλιοθήκη είναι άδεια.</strong></p>
        <p>Πάτα «+ Νέο τραγούδι», αντίγραψε ένα κομμάτι από το kithara.gr ή άλλο site και επικόλλησέ το.</p>
        <p><button class="btn" data-act="demo">Πρόσθεσε ένα παράδειγμα</button></p></li>`;
      return;
    }
    list.innerHTML = res.length
      ? res
          .map(
            (s) => `<li><a class="card" href="#/song/${s.id}">
          <span class="keychip ${s.key ? '' : 'none'}" title="Τονικότητα">${esc(s.key ? C.displayChord(s.key, S.notation) : '—')}</span>
          <span class="card-main">
            <span class="t">${esc(s.title)}${s.favorite ? ' <span class="star" title="Αγαπημένο">★</span>' : ''}</span>
            <span class="sub">${esc([s.artist, s.rhythm, s.tempo && '♩ ' + s.tempo].filter(Boolean).join(' · ')) || '&nbsp;'}</span>
            <span class="meta">
              <span class="badge st-${s.status}">${STATUS[s.status] || ''}</span>
              ${s.nordSong ? `<span class="tag nord-chip">Song ${esc(songSlotLabel(s.nordSong))}</span>` : ''}
              ${s.nord ? `<span class="tag nord-chip">🎹 ${esc(programLabel(s.nord))}</span>` : ''}
              ${(s.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
            </span>
          </span>
        </a></li>`,
          )
          .join('')
      : '<li class="empty-state">Δεν βρέθηκε τραγούδι.</li>';
  };
  app.oninput = update;
  app.onchange = update;
  app.onclick = async (e) => {
    if (e.target.closest('[data-act=demo]')) {
      await db.put(demoSong());
      route();
      return;
    }
    const g = e.target.closest('[data-gd]')?.dataset.gd;
    if (g === 'later') {
      gd.set({ snoozeUntil: Date.now() + 24 * 3600 * 1000 }); // ξανά αύριο
      e.target.closest('.gd-due').remove();
    } else if (g === 'now') {
      const b = e.target.closest('button');
      b.disabled = true;
      b.textContent = 'Ανεβαίνει…';
      try {
        await driveBackupNow();
        toast('Το backup ανέβηκε στο Google Drive');
        e.target.closest('.gd-due')?.remove();
      } catch (err) {
        b.disabled = false;
        b.textContent = 'Backup τώρα';
        toast(err.message, 6000);
      }
    }
  };
  update();
}

// ---------------- Νέο τραγούδι / εισαγωγή ----------------
/** Ό,τι ήρθε από «Κοινοποίηση → Ρεπερτόριο», για να γεμίσει τη σελίδα «Νέο τραγούδι». */
let pendingShare = null;

function renderImport() {
  const shared = pendingShare;
  pendingShare = null;
  app.innerHTML = `
  <header class="topbar">
    <a class="btn icon" href="#/" title="Πίσω" aria-label="Πίσω">←</a>
    <h1>Νέο τραγούδι</h1>
  </header>
  <main class="container import">
    <p class="help">Αντίγραψε το τραγούδι από το kithara.gr ή από άλλο site, με τις συγχορδίες πάνω από τους στίχους, και επικόλλησέ το εδώ.
    Η εφαρμογή βάζει κάθε συγχορδία πάνω στη σωστή συλλαβή. Δέχεται και κείμενο ChordPro.
    <span class="share-tip">Στο tablet/κινητό: επίλεξε το κείμενο στο site και πάτα <b>Κοινοποίηση → Ρεπερτόριο</b>.</span></p>
    <div id="shareHint"></div>
    <div class="grid2">
      <div class="col">
        <label>Τίτλος<input id="title" autocomplete="off"></label>
        <label>Καλλιτέχνης<input id="artist" autocomplete="off"></label>
        <div class="row2">
          <label>Τονικότητα<input id="key" autocomplete="off" title="Γράψε τη σωστή τονικότητα· αν διαφέρει από τις συγχορδίες, θα σε ρωτήσω αν θα μεταφερθούν"></label>
          <label>Πηγή (link)<input id="source" type="url" autocomplete="off" placeholder="https://…"></label>
        </div>
        <label>Κείμενο<textarea id="src" rows="16" spellcheck="false" placeholder="Am             Dm\nΣτίχος πρώτος του τραγουδιού\n        E7          Am\nσυνέχεια εδώ"></textarea></label>
        <div class="row-actions">
          <button class="btn primary" data-act="save">Αποθήκευση</button>
          <label class="btn file">📂 Άνοιγμα αρχείων<input type="file" id="files" multiple accept=".cho,.chopro,.chordpro,.crd,.pro,.txt"></label>
        </div>
      </div>
      <div class="col">
        <h3>Προεπισκόπηση</h3>
        <div id="stats" class="muted small"></div>
        <div id="preview" class="sheet preview"><p class="muted">Η προεπισκόπηση εμφανίζεται μόλις επικολλήσεις.</p></div>
      </div>
    </div>
  </main>`;

  const $ = (s) => app.querySelector(s);
  let timer;
  let last = null;
  const refresh = () => {
    const text = $('#src').value;
    if (!text.trim()) {
      last = null;
      $('#preview').innerHTML = '<p class="muted">Η προεπισκόπηση εμφανίζεται μόλις επικολλήσεις.</p>';
      $('#stats').textContent = '';
      return;
    }
    last = P.importText(text);
    const m = last.meta;
    if (m.title && !$('#title').value) $('#title').value = m.title;
    if (m.artist && !$('#artist').value) $('#artist').value = m.artist;
    if (m.key && !$('#key').value) $('#key').value = m.key;
    const guess = C.guessKey(P.collectChords(last.body));
    $('#key').placeholder = guess ? `εκτίμηση: ${guess}` : '';
    const bad = P.findInvalidChords(last.body);
    $('#stats').innerHTML =
      `${last.mode === 'chordpro' ? 'Μορφή ChordPro' : 'Συγχορδίες πάνω από στίχους'} · ` +
      `${last.stats.chordLines} γραμμές με συγχορδίες, ${last.stats.chords} συγχορδίες` +
      (bad.length ? ` · <span class="warn">⚠ ${bad.length} άγνωστες: ${bad.slice(0, 6).map((b) => esc(b.value)).join(', ')}</span>` : '');
    $('#preview').innerHTML = renderSheet(last.body, { notation: S.notation });
  };
  app.oninput = (e) => {
    if (e.target.id === 'src') {
      clearTimeout(timer);
      timer = setTimeout(refresh, 150);
    }
  };
  if (shared) {
    if (shared.title) $('#title').value = shared.title;
    if (shared.source) $('#source').value = shared.source;
    $('#src').value = shared.text;
    refresh();
    const hasChords = last && last.stats.chords > 0;
    $('#shareHint').innerHTML = hasChords
      ? '<div class="hint">📥 Ήρθε από κοινοποίηση. Έλεγξε την προεπισκόπηση, συμπλήρωσε τίτλο/καλλιτέχνη και πάτα «Αποθήκευση».</div>'
      : `<div class="banner">${shared.text ? 'Το κείμενο που ήρθε δεν έχει συγχορδίες.' : 'Ήρθε μόνο ο σύνδεσμος της σελίδας, χωρίς το τραγούδι.'}
          Στο site <b>επίλεξε</b> το τραγούδι (συγχορδίες και στίχους μαζί) και μετά πάτα <b>Κοινοποίηση → Ρεπερτόριο</b>.</div>`;
  }
  app.onchange = async (e) => {
    if (e.target.id !== 'files') return;
    const files = [...e.target.files];
    if (!files.length) return;
    if (files.length === 1) {
      $('#src').value = await readFile(files[0]);
      if (!$('#title').value) $('#title').value = files[0].name.replace(/\.[^.]+$/, '');
      refresh();
      return;
    }
    let n = 0;
    for (const f of files) {
      const text = await readFile(f);
      const song = songFromText(text);
      if (!P.parseSongText(text).meta.title) song.title = f.name.replace(/\.[^.]+$/, '');
      await db.put(song);
      n++;
    }
    toast(`Προστέθηκαν ${n} τραγούδια`);
    location.hash = '#/';
  };
  app.onclick = async (e) => {
    if (!e.target.closest('[data-act=save]')) return;
    refresh();
    const song = songFromText($('#src').value, {
      title: $('#title').value.trim() || (last && last.meta.title) || 'Χωρίς τίτλο',
      artist: $('#artist').value.trim(),
      key: C.normalizeChordInput($('#key').value),
      source: $('#source').value.trim(),
    });
    if (!song.body.trim()) song.original = null;
    // Τονικότητα που έγραψε ο χρήστης, διαφορετική από αυτή των συγχορδιών: ρωτάμε αν θα μεταφερθούν.
    const typedKey = C.normalizeChordInput($('#key').value);
    const chordKey = C.guessKey(P.collectChords(song.body));
    if (typedKey && chordKey && C.parseKey(typedKey) && C.keySteps(chordKey, typedKey)) {
      const r = await askKeyChange(chordKey, typedKey);
      if (r.action === 'cancel') return;
      if (r.action === 'move' && r.steps) moveSongKey(song, r.steps, typedKey);
      song.key = typedKey;
    }
    await db.put(song);
    toast('Αποθηκεύτηκε');
    location.hash = '#/song/' + song.id;
  };
}

// ---------------- Τραγούδι: προβολή & επεξεργασία ----------------
async function renderSong(id) {
  const song = await db.get(id);
  if (!song) {
    toast('Το τραγούδι δεν βρέθηκε');
    location.hash = '#/';
    return;
  }
  song.openedAt = Date.now();
  db.put(song, { sync: false }); // ανά συσκευή, δεν συγχρονίζεται
  // Το Nord αλλάζει και από τη σελίδα του τραγουδιού, όχι όμως όταν η σελίδα ξαναφορτώνει λόγω συγχρονισμού.
  if (midi.cfg().enabled && !skipAutoSend) autoSendNord(song);
  skipAutoSend = false;

  const ui = { edit: false, text: false, original: false, undo: [], redo: [] };
  remoteHook = (changed) => {
    if (!changed.song.has(song.id)) return;
    if (ui.edit || ui.text) toast('Το τραγούδι άλλαξε σε άλλη συσκευή. Αν αποθηκεύσεις, κρατιέται η δική σου εκδοχή.', 6000);
    else {
      skipAutoSend = true;
      route();
    }
  };

  const offset = () => (song.transpose || 0) - (S.capoShapes && song.capo ? song.capo : 0);
  const flatFor = (steps) => C.prefersFlat(song.key, steps, S.accidentals, P.collectChords(song.body));

  async function save() {
    song.updatedAt = Date.now();
    await db.put(song);
  }

  async function commit(newBody) {
    if (newBody === song.body) return;
    ui.undo.push(song.body);
    if (ui.undo.length > 200) ui.undo.shift();
    ui.redo = [];
    song.body = newBody;
    if (song.status === 'unchecked') song.status = 'reviewing';
    await save();
    draw();
  }

  /** Από αυτό που βλέπει ο χρήστης (με transpose/capo) σε αυτό που αποθηκεύεται. */
  function toStored(input) {
    const v = C.normalizeChordInput(input);
    if (!C.isChord(v)) return v;
    return C.transposeChord(v, -offset(), flatFor(0));
  }
  const toShown = (v) => C.transposeChord(v, offset(), flatFor(offset()));

  function keyInfo() {
    if (!song.key) return '';
    const d = (k) => esc(C.displayChord(k, S.notation));
    let s = `Τονικότητα: <b>${d(song.key)}</b>`;
    if (song.transpose) s += ` → <b>${d(C.transposeKey(song.key, song.transpose, flatFor(song.transpose)))}</b>`;
    return s;
  }

  function draw() {
    const y = window.scrollY;
    const corrections =
      S.showCorrections && song.original != null && !ui.original ? P.computeCorrections(song.body, song.original) : null;
    // Πλήθος γραμμών που διόρθωσε ο χρήστης σε σχέση με την πηγή.
    const nCorr = corrections
      ? new Set([...[...corrections.marks].map((k) => +k.split(':')[0]), ...corrections.changed, ...corrections.removed.keys()]).size
      : 0;
    const body = ui.original ? song.original : song.body;
    const fixed = ui.edit || ui.text || ui.original;
    const mode = fixed ? 'full' : ui.view || songView(song);
    const info = [
      song.nordSong ? `<button class="tag nord-chip" data-act="song" title="Στείλε το Song στο Nord">🎹 Song ${esc(songSlotLabel(song.nordSong))}</button>` : '',
      keyInfo(),
      song.capo ? `Capo <b>${song.capo}</b>${S.capoShapes ? ' (σχήματα)' : ''}` : '',
      song.rhythm ? `Ρυθμός: <b>${esc(song.rhythm)}</b>` : '',
      song.tempo ? `Tempo: <b>${esc(song.tempo)}</b>` : '',
      nCorr ? `<span class="corr-legend">● διορθώσεις σε ${nCorr} ${nCorr === 1 ? 'γραμμή' : 'γραμμές'}</span>` : '',
    ].filter(Boolean);

    app.innerHTML = `
    <header class="topbar">
      <a class="btn icon" href="#/" title="Πίσω" aria-label="Πίσω">←</a>
      <div class="titlebox"><h1>${esc(song.title)}</h1>${song.artist ? `<div class="sub">${esc(song.artist)}</div>` : ''}</div>
      <button class="btn icon fav" data-act="fav" title="Αγαπημένο">${song.favorite ? '★' : '☆'}</button>
      <a class="btn primary" href="#/song/${song.id}/play">▶ Παίξιμο</a>
    </header>
    ${nordTrHtml(song)}
    <div class="toolbar">
      <div class="group" title="Transpose σε ημιτόνια">
        <span class="lbl">Transpose</span>
        <button class="btn sm" data-act="tr-1" aria-label="Κάτω">−</button>
        <span class="val">${signed(song.transpose || 0)}</span>
        <button class="btn sm" data-act="tr+1" aria-label="Πάνω">+</button>
        ${song.transpose ? '<button class="btn sm" data-act="tr0" title="Επαναφορά">↺</button>' : ''}
      </div>
      ${viewModeSwitch(mode)}
      ${fixed ? '' : pinViewButton(song, mode)}
      <div class="group">
        <button class="btn sm ${ui.edit ? 'on' : ''}" data-act="edit">✎ Επεξεργασία</button>
        <button class="btn sm ${ui.text ? 'on' : ''}" data-act="text">ChordPro</button>
        ${song.original != null ? `<button class="btn sm ${ui.original ? 'on' : ''}" data-act="orig">Πρωτότυπο</button>` : ''}
        <button class="btn sm" data-act="meta">ℹ Στοιχεία</button>
        <details class="menu"><summary class="btn sm" aria-label="Περισσότερα">⋯</summary>
          <div class="menu-items">
            <button data-act="addToList">＋ Σε λίστα για live</button>
            <button data-act="export">Εξαγωγή ChordPro (.cho)</button>
            <button data-act="dup">Διπλότυπο</button>
            <button data-act="del" class="danger">Διαγραφή</button>
          </div>
        </details>
      </div>
      ${ui.edit && !ui.text ? `<div class="group">
        <button class="btn sm" data-act="undo" ${ui.undo.length ? '' : 'disabled'} title="Αναίρεση (Ctrl+Z)">↶</button>
        <button class="btn sm" data-act="redo" ${ui.redo.length ? '' : 'disabled'} title="Επανάληψη (Ctrl+Y)">↷</button>
        ${ui.original ? '' : '<button class="btn sm" data-act="paste">📋 Επικόλληση κειμένου</button>'}
      </div>` : ''}
    </div>
    <div class="infobar">
      <span class="badge st-${song.status}" data-act="status" title="Πάτα για αλλαγή κατάστασης">${STATUS[song.status]}</span>
      ${info.map((x) => `<span>${x}</span>`).join('')}
      ${(song.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
    </div>
    <main class="container">
      ${song.form ? formStripHtml(song.form, 'data-act="form" title="Πάτα για αλλαγή"') : `<button class="btn sm form-add" data-act="form">＋ Δομή (π.χ. Κουπλέ → Ρεφρέν ×2)</button>`}
      ${song.notes ? `<details class="notes" open><summary>Σημειώσεις</summary><div class="notes-body">${esc(song.notes)}</div></details>` : ''}
      ${ui.original ? `<div class="banner">Βλέπεις το <b>πρωτότυπο της πηγής</b>, πριν από τις διορθώσεις σου.
          <button class="btn sm" data-act="revert">Επαναφορά στο πρωτότυπο</button></div>` : ''}
      ${ui.text ? textEditorHtml() : `
        ${ui.edit && !ui.original ? '<p class="hint">Πάτα σε συγχορδία ή οδηγία για να την αλλάξεις, ή σε σημείο του στίχου για να προσθέσεις συγχορδία ή οδηγία. Για σβήσιμο: πάτα το <b>✕</b> δεξιά σε όσες γραμμές θες και μετά «Σβήσε». Για νέο κείμενο: <b>📋 Επικόλληση κειμένου</b>.</p>' : ''}
        ${mode === 'guide' ? '<p class="small muted guide-tip">Πάτα ένα κομμάτι για να ορίσεις τι είναι: Κουπλέ, Ρεφρέν, Γέφυρα, Σόλο…</p>' : ''}
        <div id="sheet" class="sheet ${ui.edit && !ui.original ? 'editing' : ''}" style="font-size:${S.viewFontSize}px">
          ${mode === 'full'
            ? renderSheet(body, { offset: offset(), preferFlat: flatFor(offset()), notation: S.notation, corrections })
            : sheetHtml(body, mode, { offset: offset(), preferFlat: flatFor(offset()), notation: S.notation })}
        </div>`}
    </main>`;
    window.scrollTo(0, y);
    if (!ui.sel || !ui.edit || ui.text || ui.original) ui.sel = new Set();
    if (ui.edit && !ui.text && !ui.original) {
      // ✕ δεξιά σε κάθε γραμμή: μαρκάρει τη γραμμή για σβήσιμο (πολλές μαζί)
      app.querySelectorAll('#sheet [data-li]').forEach((el) => {
        if (!el.matches('.line, .cue-line')) return;
        el.classList.add('has-x');
        el.insertAdjacentHTML('beforeend', `<button type="button" class="line-x" data-delline="${el.dataset.li}" title="Επιλογή για σβήσιμο" aria-label="Επιλογή για σβήσιμο">✕</button>`);
      });
      app.insertAdjacentHTML('beforeend', '<div id="selBar" class="sel-bar" hidden></div>');
      drawSel();
    }
    if (ui.text) {
      const ta = app.querySelector('#cp');
      const check = () => {
        const bad = P.findInvalidChords(ta.value);
        app.querySelector('#cpWarn').innerHTML = bad.length
          ? `⚠ Άγνωστες συγχορδίες: ${bad.slice(0, 10).map((b) => `${esc(b.value)} (γρ. ${b.line})`).join(', ')}`
          : '';
      };
      ta.oninput = check;
      check();
    }
  }

  const partButtons = () => `<div class="part-grid">${PARTS.map((p) => `<button type="button" class="btn sm part-${partKind(p)}" data-part="${p}">${p}</button>`).join('')}</div>`;

  /** Οδηγός: πάτημα σε κομμάτι → τι μέρος είναι. */
  function guidePart(el) {
    const num = (v) => (v === undefined ? null : +v);
    const target = { start: num(el.dataset.start), head: num(el.dataset.head), inline: el.dataset.inline || null };
    const current = el.querySelector('.g-title')?.textContent || '';
    openPopover(
      el,
      `<div class="pop-title">Τι μέρος είναι;</div>
      ${partButtons()}
      <label>Άλλο όνομα<input id="partName" value="${esc(current)}" autocomplete="off"></label>
      <div class="pop-actions">
        ${current ? '<button class="btn sm danger" data-p="none">Χωρίς όνομα</button>' : ''}<span class="spacer"></span>
        <button class="btn sm" data-p="cancel">Άκυρο</button>
        <button class="btn sm primary" data-p="ok">OK</button>
      </div>`,
      (pop) => {
        const apply = async (name) => {
          closePopover();
          await commit(P.setPart(song.body, target, name, partKind(name)));
        };
        const inp = pop.querySelector('#partName');
        pop.querySelectorAll('[data-part]').forEach((b) => (b.onclick = () => apply(b.dataset.part)));
        inp.onkeydown = (e) => e.key === 'Enter' && (e.preventDefault(), inp.value.trim() && apply(inp.value));
        pop.querySelector('[data-p=ok]').onclick = () => (inp.value.trim() && inp.value !== current ? apply(inp.value) : closePopover());
        pop.querySelector('[data-p=cancel]').onclick = closePopover;
        const none = pop.querySelector('[data-p=none]');
        if (none) none.onclick = () => apply('');
      },
    );
  }

  /** Οι μαρκαρισμένες γραμμές και η μπάρα «Σβήσε N γραμμές». */
  function drawSel() {
    app.querySelectorAll('#sheet .has-x').forEach((el) => el.classList.toggle('sel', ui.sel.has(+el.dataset.li)));
    const bar = app.querySelector('#selBar');
    if (!bar) return;
    const n = ui.sel.size;
    bar.hidden = !n;
    if (!n) return;
    const list = [...ui.sel].sort((a, b) => a - b);
    const gaps = list[list.length - 1] - list[0] + 1 > n;
    bar.innerHTML = `
      <button class="btn danger" data-sel="del">🗑 Σβήσε ${n === 1 ? '1 γραμμή' : `${n} γραμμές`}</button>
      ${gaps ? '<button class="btn" data-sel="fill">Επίλεξε και τις ενδιάμεσες</button>' : ''}
      <button class="btn" data-sel="none">Άκυρο</button>`;
  }

  function textEditorHtml() {
    return `
      <div class="cp-help small muted">
        <code>[Am]</code> συγχορδία πριν από τη συλλαβή ·
        <code>[*Ήχος: Strings]</code> οδηγία στο σημείο ·
        <code>{c: Ρεφρέν δύο φορές}</code> οδηγία σε γραμμή ·
        <code>{soc}</code> … <code>{eoc}</code> ρεφρέν ·
        <code>{start_of_verse: Κουπλέ 1}</code> … <code>{eov}</code>
      </div>
      <textarea id="cp" class="cp-editor" spellcheck="false">${esc(song.body)}</textarea>
      <div id="cpWarn" class="warn small"></div>
      <div class="row-actions">
        <button class="btn primary" data-act="text-save">Αποθήκευση</button>
        <button class="btn" data-act="text-cancel">Άκυρο</button>
      </div>`;
  }

  // ---- Επεξεργασία σημαδιών (συγχορδίες/οδηγίες) ----
  function chordChips() {
    const seen = new Set();
    return P.uniqueChords(song.body)
      .map(toShown)
      .filter((c) => C.isChord(c) && !seen.has(c) && seen.add(c))
      .slice(0, 18)
      .map((c) => `<button type="button" class="chip" data-chip="${esc(c)}">${esc(C.displayChord(c, S.notation))}</button>`)
      .join('');
  }

  function chordFormHtml(value) {
    return `
      <label class="small">Συγχορδία<input id="pv" value="${esc(value)}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="π.χ. Am, D7, Λα-, Ρε/Φα#"></label>
      <div id="pvWarn" class="warn small"></div>
      <div class="chips">${chordChips()}</div>`;
  }

  function cueFormHtml(value) {
    const c = parseCue(value || '');
    // Νέα οδηγία: προτείνεται το είδος που χρησιμοποιήθηκε τελευταίο.
    const type = !value ? lastCueType : c.type === 'repeat' ? 'note' : c.type;
    return `
      <label class="small">Είδος<select id="ct">${CUE_TYPES.map((t) => `<option value="${t.id}" ${t.id === type ? 'selected' : ''}>${t.icon} ${t.label}</option>`).join('')}</select></label>
      <label class="small">Οδηγία<input id="cv" value="${esc(c.text)}" autocomplete="off" placeholder="π.χ. Strings, σιγά, αργά, όλοι μαζί"></label>
      ${type === 'sound' || !value ? '<div class="small muted">Για αλλαγή ήχου στο Nord με πάτημα, γράψε στο τέλος π.χ. <code>@B:12</code></div>' : ''}`;
  }

  function bindChordForm(pop, onSave) {
    const inp = pop.querySelector('#pv');
    const warn = pop.querySelector('#pvWarn');
    const check = () => (warn.textContent = inp.value.trim() && !C.isChord(inp.value) ? '⚠ Δεν μοιάζει με συγχορδία' : '');
    inp.oninput = check;
    check();
    pop.querySelectorAll('[data-chip]').forEach((b) => (b.onclick = () => ((inp.value = b.dataset.chip), check(), inp.focus())));
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        onSave();
      }
    };
  }

  function findMarkEl(li, mi) {
    return app.querySelector(`.mk[data-li="${li}"][data-mi="${mi}"]`);
  }

  function editMark(li, mi) {
    const lines = P.parseBody(song.body);
    const l = lines[li];
    const mk = l && l.marks[mi];
    if (!mk) return;
    const el = findMarkEl(li, mi);
    const isChordMark = mk.kind === 'chord';
    const html = `
      <div class="pop-title">${isChordMark ? 'Συγχορδία' : 'Οδηγία'}</div>
      ${isChordMark ? chordFormHtml(toShown(mk.value)) : cueFormHtml(mk.value)}
      <div class="pop-actions">
        <button class="btn sm" data-p="left" title="Μετακίνηση αριστερά">◀</button>
        <button class="btn sm" data-p="right" title="Μετακίνηση δεξιά">▶</button>
        <button class="btn sm danger" data-p="del" title="Διαγραφή">🗑</button>
        <span class="spacer"></span>
        <button class="btn sm" data-p="cancel">Άκυρο</button>
        <button class="btn sm primary" data-p="ok">OK</button>
      </div>`;
    openPopover(el, html, (pop) => {
      const doSave = async () => {
        if (isChordMark) {
          const v = pop.querySelector('#pv').value.trim();
          if (!v) l.marks.splice(mi, 1);
          else mk.value = toStored(v);
        } else {
          const v = pop.querySelector('#cv').value.trim();
          if (!v) l.marks.splice(mi, 1);
          else mk.value = rememberCue(pop.querySelector('#ct').value, v);
        }
        closePopover();
        await commit(P.serializeBody(lines));
      };
      if (isChordMark) bindChordForm(pop, doSave);
      else pop.querySelector('#cv').onkeydown = (e) => e.key === 'Enter' && (e.preventDefault(), doSave());
      pop.querySelector('[data-p=ok]').onclick = doSave;
      pop.querySelector('[data-p=cancel]').onclick = closePopover;
      pop.querySelector('[data-p=del]').onclick = async () => {
        l.marks.splice(mi, 1);
        closePopover();
        await commit(P.serializeBody(lines));
      };
      const move = async (d) => {
        const np = Math.max(0, Math.min(l.text.length, mk.pos + d));
        if (np === mk.pos) return;
        mk.pos = np;
        const { value, kind } = mk;
        closePopover();
        await commit(P.serializeBody(lines));
        // Μετά τη σειριοποίηση η σειρά των σημαδιών μπορεί να άλλαξε: βρίσκουμε το ίδιο σημάδι ξανά.
        const nl = P.parseBody(song.body)[li];
        const nmi = nl.marks.findIndex((m) => m.pos === np && m.value === value && m.kind === kind);
        if (nmi >= 0) editMark(li, nmi);
      };
      pop.querySelector('[data-p=left]').onclick = () => move(-1);
      pop.querySelector('[data-p=right]').onclick = () => move(1);
    });
  }

  function addAt(li, pos, anchor) {
    let mode = 'chord';
    const html = `
      <div class="tabs">
        <button class="tab on" data-tab="chord">Συγχορδία</button>
        <button class="tab" data-tab="cue">Οδηγία εδώ</button>
        <button class="tab" data-tab="line">Οδηγία γραμμής</button>
        <button class="tab" data-tab="part">Μέρος</button>
        <button class="tab" data-tab="text">Κείμενο</button>
      </div>
      <div id="tabBody">${chordFormHtml('')}</div>
      <div class="pop-actions"><span class="spacer"></span>
        <button class="btn sm" data-p="cancel">Άκυρο</button>
        <button class="btn sm primary" data-p="ok">Προσθήκη</button>
      </div>`;
    openPopover(anchor, html, (pop) => {
      const doSave = async () => {
        const lines = P.parseBody(song.body);
        const l = lines[li];
        if (mode === 'text') {
          // Νέο κείμενο γραμμής· οι συγχορδίες μένουν στις ίδιες θέσεις (όσες χωράνε).
          lines[li] = P.retextLine(l, pop.querySelector('#lt').value.replace(/\s+$/, ''));
        } else if (mode === 'chord') {
          const v = pop.querySelector('#pv').value.trim();
          if (!v) return closePopover();
          l.marks.push({ pos, kind: 'chord', value: toStored(v) });
        } else {
          const v = pop.querySelector('#cv').value.trim();
          if (!v) return closePopover();
          const cue = rememberCue(pop.querySelector('#ct').value, v);
          if (mode === 'cue') l.marks.push({ pos, kind: 'cue', value: cue });
          else lines.splice(li, 0, { type: 'directive', raw: `{c: ${cue}}` });
        }
        closePopover();
        await commit(P.serializeBody(lines));
      };
      const bindTab = () => {
        const body = pop.querySelector('#tabBody');
        pop.querySelector('[data-p=ok]').hidden = mode === 'part';
        if (mode === 'part') {
          body.innerHTML = `<p class="small muted">Από αυτή τη γραμμή αρχίζει:</p>${partButtons()}`;
          body.querySelectorAll('[data-part]').forEach(
            (b) =>
              (b.onclick = async () => {
                const prevLine = P.parseBody(song.body)[li - 1];
                const head = prevLine && prevLine.type === 'directive' && /^(c|comment)$/i.test(prevLine.name) && SECTION_WORDS.test(prevLine.value.trim()) ? li - 1 : null;
                closePopover();
                await commit(P.setPart(song.body, { start: li, head }, b.dataset.part));
              }),
          );
          return;
        }
        if (mode === 'text') {
          const cur = P.parseBody(song.body)[li];
          body.innerHTML = `<label>Διόρθωση στίχου<input id="lt" value="${esc(cur ? cur.text || '' : '')}" autocomplete="off" spellcheck="false"></label>`;
          body.querySelector('#lt').onkeydown = (e) => e.key === 'Enter' && (e.preventDefault(), doSave());
          pop.querySelector('[data-p=ok]').textContent = 'Αποθήκευση';
        } else {
          body.innerHTML = mode === 'chord' ? chordFormHtml('') : cueFormHtml('');
          pop.querySelector('[data-p=ok]').textContent = 'Προσθήκη';
        }
        if (mode === 'chord') bindChordForm(pop, doSave);
        else if (mode !== 'text') pop.querySelector('#cv').onkeydown = (e) => e.key === 'Enter' && (e.preventDefault(), doSave());
        const f = body.querySelector('input');
        if (f) f.focus();
      };
      pop.querySelectorAll('[data-tab]').forEach(
        (t) =>
          (t.onclick = () => {
            mode = t.dataset.tab;
            pop.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('on', x === t));
            bindTab();
          }),
      );
      bindChordForm(pop, doSave);
      pop.querySelector('[data-p=ok]').onclick = doSave;
      pop.querySelector('[data-p=cancel]').onclick = closePopover;
    });
  }

  function editCueLine(li, el) {
    const lines = P.parseBody(song.body);
    const l = lines[li];
    openPopover(
      el,
      `<div class="pop-title">Οδηγία γραμμής</div>${cueFormHtml(l.value)}
      <div class="pop-actions">
        <button class="btn sm danger" data-p="del">🗑</button><span class="spacer"></span>
        <button class="btn sm" data-p="cancel">Άκυρο</button>
        <button class="btn sm primary" data-p="ok">OK</button>
      </div>`,
      (pop) => {
        const doSave = async () => {
          const v = pop.querySelector('#cv').value.trim();
          if (!v) lines.splice(li, 1);
          else lines[li] = { type: 'directive', raw: `{c: ${rememberCue(pop.querySelector('#ct').value, v)}}` };
          closePopover();
          await commit(P.serializeBody(lines));
        };
        pop.querySelector('#cv').onkeydown = (e) => e.key === 'Enter' && (e.preventDefault(), doSave());
        pop.querySelector('[data-p=ok]').onclick = doSave;
        pop.querySelector('[data-p=cancel]').onclick = closePopover;
        pop.querySelector('[data-p=del]').onclick = async () => {
          lines.splice(li, 1);
          closePopover();
          await commit(P.serializeBody(lines));
        };
      },
    );
  }

  function posFromClick(e, ly) {
    const seg = ly.closest('.seg');
    const start = +seg.dataset.start;
    const end = +seg.dataset.end;
    let off = 0;
    if (document.caretPositionFromPoint) {
      const cp = document.caretPositionFromPoint(e.clientX, e.clientY);
      if (cp && ly.contains(cp.offsetNode)) off = cp.offset;
    } else if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (r && ly.contains(r.startContainer)) off = r.startOffset;
    }
    return Math.min(end, start + off);
  }

  /**
   * Επικόλληση νέου κειμένου μέσα στο τραγούδι. Οι συγχορδίες πάνω από τους στίχους (όπως στα sites)
   * μετατρέπονται όπως στο «Νέο τραγούδι».
   */
  function pasteText(initial = '') {
    const marked = [...ui.sel].sort((a, b) => a - b);
    const empty = !song.body.trim();
    openModal(
      `<form method="dialog" class="meta-form paste-form">
        <h2>Επικόλληση κειμένου</h2>
        <label>Πάτα παρατεταμένα μέσα στο πλαίσιο → «Επικόλληση»<textarea name="txt" rows="8" spellcheck="false">${esc(initial)}</textarea></label>
        <div id="pastePreview" class="sheet paste-preview"></div>
        <div class="row-actions">
          ${marked.length ? `<button class="btn primary" value="marked">Στη θέση των μαρκαρισμένων (${marked.length})</button>` : ''}
          ${empty ? '<button class="btn primary" value="all">Προσθήκη</button>' : `
            <button class="btn ${marked.length ? '' : 'primary'}" value="end">Στο τέλος</button>
            <button class="btn" value="start">Στην αρχή</button>
            <button class="btn danger" value="all">Αντικατάσταση όλων</button>`}
          <button class="btn" value="cancel" formnovalidate>Άκυρο</button>
        </div>
      </form>`,
      (dlg) => {
        const ta = dlg.querySelector('[name=txt]');
        const converted = () => {
          const t = ta.value;
          if (!t.trim()) return '';
          // Μικρό κομμάτι ήδη σε [Am]…: μένει όπως είναι, ακόμα και με μία μόνο συγχορδία.
          const inline = [...t.matchAll(/\[([^\]\n]{1,20})\]/g)];
          const asIs = inline.length && inline.every((m) => m[1].startsWith('*') || C.isChord(m[1])) && !t.split('\n').some((l) => P.classifyChordLine(l));
          return asIs ? P.parseSongText(t).body : P.importText(t).body;
        };
        const prev = () => (dlg.querySelector('#pastePreview').innerHTML = converted() ? renderSheet(converted(), { notation: S.notation }) : '');
        ta.oninput = prev;
        prev();
        ta.focus();
        dlg.onclose = async () => {
          const where = dlg.returnValue;
          const add = converted().replace(/^\n+|\n+$/g, '');
          if (where === 'cancel' || !where || !add) return;
          const old = song.body.replace(/^\n+|\n+$/g, '');
          let body = add;
          if (where === 'end' && old) body = `${old}\n\n${add}`;
          else if (where === 'start' && old) body = `${add}\n\n${old}`;
          else if (where === 'marked') {
            const lines = P.parseBody(song.body).filter((_, i) => !ui.sel.has(i));
            lines.splice(marked[0], 0, ...P.parseBody(add));
            body = P.serializeBody(lines);
          }
          ui.sel = new Set();
          if (!song.key) song.key = C.guessKey(P.collectChords(body)) || '';
          await commit(body);
          toast('✓ Το κείμενο μπήκε · ↶ για αναίρεση', 4000);
        };
      },
    );
  }

  /** Η δομή του τραγουδιού: γράφεται ελεύθερα, με πρόταση από τα μέρη του. */
  function editForm() {
    const sugg = suggestForm(song.body);
    openModal(
      `<form method="dialog" class="meta-form form-form">
        <h2>Δομή τραγουδιού</h2>
        <p class="small muted">Γράψε τη σειρά με βελάκια ή κόμματα. Συντομογραφίες: <b>Κ</b>/C κουπλέ, <b>Ρ</b>/R ρεφρέν,
          <b>Γ</b>/B γέφυρα, <b>Ε</b>/I εισαγωγή, <b>Σ</b> σόλο. Επανάληψη: <b>x2</b>.</p>
        <label>Δομή<input name="form" value="${esc(song.form || '')}" placeholder="Εισαγωγή -> Κ -> Ρ x2 -> Κ -> Γ -> Ρ" autocomplete="off" spellcheck="false"></label>
        <div id="formPreview" class="form-preview"></div>
        ${sugg ? `<p class="small">Από τα μέρη του τραγουδιού: <button type="button" class="btn sm" data-sugg>${esc(sugg)}</button></p>` : ''}
        <div class="row-actions">
          <button class="btn primary" value="ok">Αποθήκευση</button>
          <button class="btn" value="cancel" formnovalidate>Άκυρο</button>
        </div>
      </form>`,
      (dlg) => {
        const inp = dlg.querySelector('[name=form]');
        const prev = () => (dlg.querySelector('#formPreview').innerHTML = formStripHtml(inp.value));
        inp.oninput = prev;
        prev();
        const sb = dlg.querySelector('[data-sugg]');
        if (sb) sb.onclick = () => ((inp.value = sugg), prev());
        dlg.onclose = async () => {
          if (dlg.returnValue !== 'ok') return;
          const parts = parseForm(inp.value);
          song.form = parts.length ? formatForm(parts) : '';
          await save();
          draw();
        };
      },
    );
  }

  function editMeta() {
    const tagList = (song.tags || []).join(', ');
    openModal(
      `<form method="dialog" class="meta-form">
        <h2>Στοιχεία τραγουδιού</h2>
        <label>Τίτλος<input name="title" value="${esc(song.title)}" required></label>
        <label>Καλλιτέχνης<input name="artist" value="${esc(song.artist)}"></label>
        <div class="row2">
          <label>Συνθέτης<input name="composer" value="${esc(song.composer)}"></label>
          <label>Στιχουργός<input name="lyricist" value="${esc(song.lyricist)}"></label>
        </div>
        <div class="row3">
          <label>Τονικότητα<input name="key" value="${esc(song.key)}" placeholder="π.χ. Am"></label>
          <label>Capo<input name="capo" type="number" min="0" max="12" value="${song.capo || 0}"></label>
          <label>Tempo<input name="tempo" value="${esc(song.tempo)}" placeholder="π.χ. 90"></label>
        </div>
        <div class="row2">
          <label>Ρυθμός<input name="rhythm" list="rhythms" value="${esc(song.rhythm)}"></label>
          <label>Κατάσταση<select name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${song.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        </div>
        <datalist id="rhythms">${RHYTHMS.map((r) => `<option value="${r}">`).join('')}</datalist>
        <label>Song στο Nord (bank.αριθμός, όπως στην οθόνη)<input name="nordSong" value="${esc(songSlotLabel(song.nordSong))}" placeholder="π.χ. 5.15" autocomplete="off"></label>
        <label>Transpose στο Nord (για υπενθύμιση)<select name="nordTranspose">${[6, 5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5, -6].map((n) => `<option value="${n}" ${nordTr(song) === n ? 'selected' : ''}>${n ? signed(n) : 'Κανένα'}</option>`).join('')}</select></label>
        <div class="row2 nord-row">
          <label>Ήχος Nord (A:11–P:55)<input name="nord" value="${esc(programLabel(song.nord))}" placeholder="π.χ. B:12" autocomplete="off"></label>
          <div class="nord-learn"><button type="button" class="btn sm" data-learn-nord>🎹 Μάθε από το Nord</button>
            <span class="small muted" id="learnMsg">Άλλαξε ήχο ή Song στο Nord και γράφεται μόνο του.</span></div>
        </div>
        <label>Ετικέτες (χωρισμένες με κόμμα)<input name="tags" value="${esc(tagList)}" placeholder="ρεμπέτικο, για μελέτη"></label>
        <label>Πηγή (link)<input name="source" type="url" value="${esc(song.source)}"></label>
        ${song.source ? `<p class="small"><a href="${esc(song.source)}" target="_blank" rel="noopener noreferrer">Άνοιγμα πηγής ↗</a></p>` : ''}
        <label>Σημειώσεις<textarea name="notes" rows="4">${esc(song.notes)}</textarea></label>
        <div class="row-actions">
          <button class="btn primary" value="ok">Αποθήκευση</button>
          <button class="btn" value="cancel" formnovalidate>Άκυρο</button>
        </div>
      </form>`,
      (dlg) => {
        let stopLearn = null;
        dlg.querySelector('[data-learn-nord]').onclick = async () => {
          const msg = dlg.querySelector('#learnMsg');
          const st = await midi.connect();
          if (st !== 'ready') return (msg.textContent = midiStatusText(st));
          if (!midi.inputName()) return (msg.textContent = 'Δεν βρέθηκε όργανο. Σύνδεσε το καλώδιο.');
          msg.textContent = 'Άλλαξε τώρα ήχο στο Nord…';
          const learnPromise = midi.learn((m) => m.kind === 'program');
          stopLearn = () => learnPromise.catch(() => {});
          try {
            const p = await learnPromise;
            if (p.msb === 1) dlg.querySelector('[name=nordSong]').value = programLabel(p).replace('Song ', '');
            else dlg.querySelector('[name=nord]').value = programLabel(p);
            msg.textContent = '✓ ' + programLabel(p);
          } catch (err) {
            msg.textContent = err.message;
          }
        };
        dlg.onclose = async () => {
          if (stopLearn) stopLearn();
          if (dlg.returnValue !== 'ok') return;
          const f = new FormData(dlg.querySelector('form'));
          const slotText = (f.get('nordSong') || '').trim();
          if (!slotText || parseSongSlot(slotText)) song.nordSong = parseSongSlot(slotText);
          else toast('Το Song γράφεται σαν 5.15 (bank 1–8, αριθμός 1–50)· δεν άλλαξε.', 5000);
          song.nordTranspose = +f.get('nordTranspose') || 0;
          const nordText = (f.get('nord') || '').trim();
          if (!nordText) song.nord = null;
          else if (parseProgram(nordText)) song.nord = parseProgram(nordText);
          else toast('Ο ήχος του Nord γράφεται σαν A:11 έως P:55· δεν άλλαξε.', 5000);
          song.title = f.get('title').trim() || 'Χωρίς τίτλο';
          song.artist = f.get('artist').trim();
          song.composer = f.get('composer').trim();
          song.lyricist = f.get('lyricist').trim();
          const newKey = C.normalizeChordInput(f.get('key'));
          if (newKey && C.parseKey(newKey) && !C.sameKey(newKey, song.key)) {
            // Η τονικότητα όπως τη βλέπει τώρα ο χρήστης (με το transpose του τραγουδιού).
            const written = C.guessKey(P.collectChords(song.body)) || song.key;
            const tr = song.transpose || 0;
            const shown = tr ? C.transposeKey(written, tr, C.prefersFlat(written, tr, S.accidentals, [])) : written;
            const steps = C.keySteps(shown, newKey);
            if (steps) {
              const r = await askKeyChange(shown, newKey);
              const total = (((r.steps + tr) % 12) + 12) % 12;
              if (r.action === 'move' && total) {
                moveSongKey(song, total > 6 ? total - 12 : total, newKey);
                toast(`Οι συγχορδίες μεταφέρθηκαν σε ${C.displayChord(newKey, S.notation)}`);
              } else if (r.action === 'cancel') {
                toast('Η τονικότητα δεν άλλαξε');
                f.set('key', song.key || '');
              }
            }
          }
          song.key = C.normalizeChordInput(f.get('key'));
          song.capo = Math.max(0, Math.min(12, parseInt(f.get('capo'), 10) || 0));
          song.tempo = f.get('tempo').trim();
          song.rhythm = f.get('rhythm').trim();
          song.status = f.get('status');
          song.tags = f.get('tags').split(',').map((t) => t.trim()).filter(Boolean);
          song.source = f.get('source').trim();
          song.notes = f.get('notes').replace(/\s+$/, '');
          await save();
          draw();
        };
      },
    );
  }

  async function undo() {
    if (!ui.undo.length) return;
    ui.redo.push(song.body);
    song.body = ui.undo.pop();
    await save();
    draw();
  }
  async function redo() {
    if (!ui.redo.length) return;
    ui.undo.push(song.body);
    song.body = ui.redo.pop();
    await save();
    draw();
  }

  const onKey = (e) => {
    if (!ui.edit || ui.text || document.querySelector('.popover') || document.getElementById('modal').open) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault();
      redo();
    }
  };
  document.addEventListener('keydown', onKey);
  teardown.push(() => document.removeEventListener('keydown', onKey));
  const onPaste = (e) => {
    if (!ui.edit || ui.text || ui.original || document.querySelector('.popover') || document.getElementById('modal').open) return;
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!text || !text.trim()) return;
    e.preventDefault();
    pasteText(text);
  };
  document.addEventListener('paste', onPaste);
  teardown.push(() => document.removeEventListener('paste', onPaste));

  app.onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act) {
      switch (act) {
        case 'fav':
          song.favorite = !song.favorite;
          await db.put(song);
          return draw();
        case 'tr-1':
        case 'tr+1':
          song.transpose = (((song.transpose || 0) + (act === 'tr+1' ? 1 : -1) + 17) % 12) - 5; // εύρος -5..+6
          await db.put(song);
          return draw();
        case 'tr0':
          song.transpose = 0;
          await db.put(song);
          return draw();
        case 'edit':
          ui.edit = !ui.edit;
          ui.text = false;
          ui.original = false;
          return draw();
        case 'text':
          ui.text = !ui.text;
          ui.original = false;
          return draw();
        case 'orig':
          ui.original = !ui.original;
          ui.text = false;
          return draw();
        case 'revert':
          if (confirm('Να επανέλθει το τραγούδι στο πρωτότυπο της πηγής; Οι διορθώσεις σου χάνονται (μπορείς να κάνεις αναίρεση με ↶).')) {
            ui.original = false;
            ui.edit = true;
            await commit(song.original);
          }
          return;
        case 'song':
          return sendNord(songSlotLabel(song.nordSong), e.target.closest('button'));
        case 'trdone':
          nordTrDone(song);
          return draw();
        case 'meta':
          return editMeta();
        case 'form':
          return editForm();
        case 'paste':
          return pasteText();
        case 'vm-full':
        case 'vm-guide':
        case 'vm-lyrics':
          ui.view = act.slice(3); // προσωρινά· μόνιμα μόνο με το 📌
          ui.edit = ui.text = ui.original = false;
          return draw();
        case 'pinView':
          await pinView(song, ui.view);
          return draw();
        case 'addToList':
          e.target.closest('details')?.removeAttribute('open');
          return addToListDialog(song);
        case 'status': {
          const keys = Object.keys(STATUS);
          song.status = keys[(keys.indexOf(song.status) + 1) % keys.length];
          await save();
          return draw();
        }
        case 'undo':
          return undo();
        case 'redo':
          return redo();
        case 'text-save': {
          const v = app.querySelector('#cp').value.replace(/\r\n?/g, '\n');
          ui.text = false;
          return commit(v).then(draw);
        }
        case 'text-cancel':
          ui.text = false;
          return draw();
        case 'export':
          return download(`${song.title}${song.artist ? ' - ' + song.artist : ''}.cho`, P.songToChordPro(song));
        case 'dup': {
          const copy = newSong({ ...song, id: undefined, title: song.title + ' (αντίγραφο)', createdAt: Date.now(), updatedAt: Date.now() });
          copy.id = uid();
          await db.put(copy);
          location.hash = '#/song/' + copy.id;
          return;
        }
        case 'del':
          if (confirm(`Διαγραφή του «${song.title}»; Δεν αναιρείται.`)) {
            await db.del(song.id);
            toast('Διαγράφηκε');
            location.hash = '#/';
          }
          return;
      }
      return;
    }
    const nordCue = e.target.closest('[data-nord]');
    if (nordCue && !ui.edit) return sendNord(nordCue.dataset.nord, nordCue);
    const gb = e.target.closest('.guide .g-block[data-start]');
    if (gb && !ui.edit && !ui.text && !ui.original) return guidePart(gb);
    if (!ui.edit || ui.text || ui.original) return;
    const lx = e.target.closest('.line-x');
    if (lx) {
      const li = +lx.dataset.delline;
      if (ui.sel.has(li)) ui.sel.delete(li);
      else ui.sel.add(li);
      return drawSel();
    }
    const sb = e.target.closest('[data-sel]');
    if (sb) {
      const list = [...ui.sel].sort((a, b) => a - b);
      if (sb.dataset.sel === 'none') ui.sel.clear();
      else if (sb.dataset.sel === 'fill') {
        app.querySelectorAll('#sheet .has-x').forEach((el) => {
          const li = +el.dataset.li;
          if (li >= list[0] && li <= list[list.length - 1]) ui.sel.add(li);
        });
      } else {
        const n = list.length;
        const lines = P.parseBody(song.body).filter((_, i) => !ui.sel.has(i));
        ui.sel = new Set();
        await commit(P.serializeBody(lines));
        toast(`${n === 1 ? 'Σβήστηκε 1 γραμμή' : `Σβήστηκαν ${n} γραμμές`} · ↶ για αναίρεση`, 4000);
        return;
      }
      return drawSel();
    }
    const mk = e.target.closest('.mk');
    if (mk) return editMark(+mk.dataset.li, +mk.dataset.mi);
    const cl = e.target.closest('.cue-line');
    if (cl) return editCueLine(+cl.dataset.li, cl);
    const ly = e.target.closest('.ly');
    if (ly) {
      const li = +ly.closest('.line').dataset.li;
      const pos = posFromClick(e, ly);
      return addAt(li, pos, { left: e.clientX, right: e.clientX, top: e.clientY - 10, bottom: e.clientY + 10 });
    }
    const emptyLine = e.target.closest('.line.empty');
    if (emptyLine) return addAt(+emptyLine.dataset.li, 0, emptyLine);
  };

  draw();
}

// ---------------- Παίξιμο ----------------
let wakeLock = null;
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    wakeLock = null;
  }
}

async function renderPlay(id, live = null) {
  const song = await db.get(id);
  if (!song) {
    location.hash = '#/';
    return;
  }
  document.body.classList.add('play-mode');
  document.body.classList.toggle('stage', !!S.stageTheme);
  const st = { cols: false, scrolling: false, more: false };
  const exitHref = live ? `#/list/${live.list.id}` : `#/song/${song.id}`;
  const liveNote = live ? live.list.items[live.index].note : '';
  const goTo = (i) => {
    if (!live || i < 0 || i >= live.list.items.length) return;
    location.replace(`#/list/${live.list.id}/play/${i}`); // χωρίς να γεμίζει το ιστορικό του browser
  };
  /** Μεγάλα κουμπιά κάτω, για να αλλάζεις τραγούδι εύκολα ενώ κρατάς όργανο. */
  function liveFabHtml() {
    const nxt = live.list.items[live.index + 1];
    return `<div class="live-fab">
      <button class="fab prev" data-act="prev" ${live.index > 0 ? '' : 'disabled'} aria-label="Προηγούμενο τραγούδι">‹</button>
      <button class="fab next" data-act="next" ${nxt ? '' : 'disabled'} aria-label="Επόμενο τραγούδι">
        ${nxt ? `<span class="fab-lbl">Επόμενο</span><b>${esc(live.titles.get(nxt.songId) || '—')}</b>` : '<b>Τέλος λίστας</b>'}<span class="fab-arrow">›</span></button>
    </div>`;
  }
  function nextSongHtml() {
    const nxt = live.list.items[live.index + 1];
    if (!nxt) return '<div class="next-song muted">Τέλος λίστας 🎉</div>';
    return `<button class="next-song btn" data-act="next">Επόμενο: <b>${esc(live.titles.get(nxt.songId) || '—')}</b>${live.slots.get(nxt.songId) ? ` · Song ${esc(live.slots.get(nxt.songId))}` : ''} ›</button>`;
  }
  let raf = 0;
  let lastT = 0;
  let acc = 0;

  const offset = () => (song.transpose || 0) - (S.capoShapes && song.capo ? song.capo : 0);
  const flatFor = (steps) => C.prefersFlat(song.key, steps, S.accidentals, P.collectChords(song.body));

  function stopScroll() {
    st.scrolling = false;
    cancelAnimationFrame(raf);
  }
  function tick(t) {
    if (!st.scrolling) return;
    if (lastT) {
      acc += (S.scrollSpeed * (t - lastT)) / 1000;
      const px = Math.floor(acc);
      if (px >= 1) {
        window.scrollBy(0, px);
        acc -= px;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
        stopScroll();
        draw();
        return;
      }
    }
    lastT = t;
    raf = requestAnimationFrame(tick);
  }

  function draw() {
    const y = window.scrollY;
    const keyShown = song.key ? C.displayChord(C.transposeKey(song.key, song.transpose || 0, flatFor(song.transpose || 0)), S.notation) : '';
    app.innerHTML = `
    <div class="playbar">
      <a class="btn icon" href="${exitHref}" title="Έξοδος" aria-label="Έξοδος">✕</a>
      ${live ? `<div class="live-nav">
        <button class="btn sm" data-act="prev" ${live.index > 0 ? '' : 'disabled'} title="Προηγούμενο (←)">‹</button>
        <span class="val">${live.index + 1}/${live.list.items.length}</span>
        <button class="btn sm" data-act="next" ${live.index < live.list.items.length - 1 ? '' : 'disabled'} title="Επόμενο (→)">›</button>
      </div>` : ''}
      <div class="pb-title"><b>${esc(song.title)}</b>
        <span class="muted small">${esc([keyShown && 'Τον. ' + keyShown, song.capo ? 'Capo ' + song.capo : '', song.rhythm].filter(Boolean).join(' · '))}</span></div>
      <div class="pb-controls">
        ${song.nordSong ? `<button class="song-slot" data-act="song" title="Στείλε το Song στο Nord"><small>Song</small> ${esc(songSlotLabel(song.nordSong))}</button>` : ''}
        ${song.nord ? `<button class="btn sm nord-btn" data-act="nord" title="Στείλε τον ήχο στο Nord">🎹 ${esc(programLabel(song.nord))}</button>` : ''}
        ${viewModeSwitch(st.view || songView(song))}
        ${pinViewButton(song, st.view || songView(song))}
        <button class="btn sm ${st.scrolling ? 'on' : ''}" data-act="scroll" title="Αυτόματη κύλιση (Space)">${st.scrolling ? '⏸' : '⏬'}<span class="hide-narrow"> Κύλιση</span></button>
        <button class="btn sm ${st.more ? 'on' : ''}" data-act="more" title="Περισσότερα" aria-expanded="${st.more}">⋯</button>
      </div>
      ${st.more ? `<div class="pb-more">
        <span class="grp"><span class="lbl">Μέγεθος</span><button class="btn sm" data-act="fs-">A−</button><span class="val">${S.playFontSize}</span><button class="btn sm" data-act="fs+">A+</button></span>
        <span class="grp"><span class="lbl">Τόνος</span><button class="btn sm" data-act="tr-1" title="Transpose κάτω">♭</button><span class="val">${signed(song.transpose || 0)}</span><button class="btn sm" data-act="tr+1" title="Transpose πάνω">♯</button></span>
        <span class="grp"><span class="lbl">Κύλιση</span><button class="btn sm" data-act="sp-">−</button><span class="val" title="Ταχύτητα κύλισης">${S.scrollSpeed}</span><button class="btn sm" data-act="sp+">+</button></span>
        <button class="btn sm ${st.cols ? 'on' : ''}" data-act="cols" title="Δύο στήλες">2 στήλες</button>
        <button class="btn sm ${S.stageTheme ? 'on' : ''}" data-act="stage" title="Μαύρο φόντο για τη σκηνή">🌙 Σκηνή</button>
      </div>` : ''}
    </div>
    ${nordTrHtml(song)}
    ${live ? liveFabHtml() : ''}
    <main class="play-sheet ${st.cols ? 'cols' : ''}" style="font-size:${S.playFontSize}px">
      ${song.form ? formStripHtml(song.form) : ''}
      ${liveNote ? `<div class="play-notes live-note">🎤 ${esc(liveNote)}</div>` : ''}
      ${song.notes ? `<div class="play-notes">${esc(song.notes)}</div>` : ''}
      <div class="sheet">${sheetHtml(song.body, st.view || songView(song), { offset: offset(), preferFlat: flatFor(offset()), notation: S.notation })}</div>
      ${live ? nextSongHtml() : ''}
    </main>`;
    window.scrollTo(0, y);
  }

  function toggleScroll() {
    if (st.scrolling) stopScroll();
    else {
      st.scrolling = true;
      lastT = 0;
      acc = 0;
      raf = requestAnimationFrame(tick);
    }
    draw();
  }

  app.onclick = async (e) => {
    const nordCue = e.target.closest('[data-nord]');
    if (nordCue) return sendNord(nordCue.dataset.nord, nordCue);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) {
      // Πάτημα πάνω στο τραγούδι: εμφανίζει/κρύβει τη μπάρα (στο θέμα σκηνής).
      if (S.stageTheme && e.target.closest('.play-sheet') && !e.target.closest('a,button,input,select')) {
        document.body.classList.toggle('bar-hidden');
      }
      return;
    }
    if (act === 'fs-' || act === 'fs+') {
      S.playFontSize = Math.max(12, Math.min(60, S.playFontSize + (act === 'fs+' ? 2 : -2)));
      saveSettings();
    } else if (act === 'tr-1' || act === 'tr+1') {
      song.transpose = (((song.transpose || 0) + (act === 'tr+1' ? 1 : -1) + 17) % 12) - 5;
      await db.put(song);
    } else if (act.startsWith('vm-')) {
      st.view = act.slice(3); // προσωρινά· μόνιμα μόνο με το 📌
    } else if (act === 'pinView') {
      await pinView(song, st.view);
    } else if (act === 'cols') st.cols = !st.cols;
    else if (act === 'more') st.more = !st.more;
    else if (act === 'stage') {
      S.stageTheme = !S.stageTheme;
      saveSettings();
      document.body.classList.toggle('stage', S.stageTheme);
      document.body.classList.remove('bar-hidden');
    }
    else if (act === 'scroll') return toggleScroll();
    else if (act === 'next' || act === 'prev') return goTo(live.index + (act === 'next' ? 1 : -1));
    else if (act === 'trdone') {
      nordTrDone(song);
      draw();
    } else if (act === 'song') return sendNord(songSlotLabel(song.nordSong), e.target.closest('button'));
    else if (act === 'nord') return sendNord(programLabel(song.nord), e.target.closest('button'));
    else if (act === 'sp-' || act === 'sp+') {
      S.scrollSpeed = Math.max(5, Math.min(200, S.scrollSpeed + (act === 'sp+' ? 5 : -5)));
      saveSettings();
    }
    draw();
  };

  const onKey = (e) => {
    if (e.key === ' ' && !e.target.closest('input,textarea')) {
      e.preventDefault();
      toggleScroll();
    } else if (e.key === 'Escape') location.hash = exitHref;
    else if (live && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.target.closest('input,textarea')) {
      goTo(live.index + (e.key === 'ArrowRight' ? 1 : -1));
    }
  };
  const onVis = () => {
    if (document.visibilityState === 'visible') requestWakeLock();
  };
  // Θέμα σκηνής: η μπάρα κρύβεται όταν κυλάει προς τα κάτω και ξαναβγαίνει όταν ανεβαίνεις.
  let lastY = window.scrollY;
  const onScroll = () => {
    const y = window.scrollY;
    if (!S.stageTheme || st.more) {
      lastY = y;
      return;
    }
    if (y > lastY + 6 && y > 80) document.body.classList.add('bar-hidden');
    else if (y < lastY - 6 || y < 40) document.body.classList.remove('bar-hidden');
    lastY = y;
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onVis);
  requestWakeLock();
  // Nord: ο ήχος του τραγουδιού αλλάζει μόνος του, και το πεντάλ/κουμπί που έμαθες
  // πάει στο επόμενο τραγούδι (στο live) ή γυρίζει σελίδα (σε ένα τραγούδι).
  let offMidi = () => {};
  if (midi.cfg().enabled) {
    midi.connect().then(() => {
      autoSendNord(song);
      offMidi = midi.onMessage((m) => {
        const c = midi.cfg();
        if (midiMatches(c.nextTrigger, m)) {
          if (live) goTo(live.index + 1);
          else window.scrollBy({ top: window.innerHeight * 0.75, behavior: 'smooth' });
        } else if (midiMatches(c.prevTrigger, m)) {
          if (live) goTo(live.index - 1);
          else window.scrollBy({ top: -window.innerHeight * 0.75, behavior: 'smooth' });
        }
      });
    });
  }
  teardown.push(() => {
    offMidi();
    stopScroll();
    window.removeEventListener('scroll', onScroll);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('visibilitychange', onVis);
    if (wakeLock) wakeLock.release().catch(() => {});
    wakeLock = null;
  });
  draw();
}

// ---------------- Nord / MIDI ----------------
const midi = createMidi();

function midiStatusText(st) {
  if (st === 'unsupported') {
    return window.isSecureContext
      ? 'Αυτός ο browser δεν υποστηρίζει MIDI. Χρησιμοποίησε Chrome ή Edge (υπολογιστής ή Android). Σε iPhone/iPad δεν γίνεται.'
      : 'Το MIDI θέλει την εφαρμογή σε https:// ή σε localhost.';
  }
  if (st === 'denied') return 'Ο browser δεν έδωσε άδεια για MIDI. Επίτρεψέ το από τις ρυθμίσεις του site (εικονίδιο δίπλα στη διεύθυνση).';
  return '';
}

/** Με το άνοιγμα ενός τραγουδιού: πρώτα το Song του· αν δεν έχει, ο ήχος του. */
function autoSendNord(song) {
  const ref = song.nordSong ? songSlotLabel(song.nordSong) : programLabel(song.nord);
  if (ref && midi.cfg().autoSend) sendNord(ref, null, true);
}

// Υπενθύμιση για το Transpose του Nord. Η εφαρμογή δεν μπορεί να το διαβάσει από το όργανο,
// οπότε κρατάει ποιες τιμές μπορεί να έχει τώρα και ζητάει επιβεβαίωση όταν δεν ταιριάζουν με το τραγούδι.
// Η τιμή μπορεί να έρθει από backup ή συγχρονισμό: δεχόμαστε μόνο ακέραιο -6..+6.
const nordTr = (song) => Math.max(-6, Math.min(6, Math.trunc(+song.nordTranspose) || 0));

const TR_KEY = 'chordbook.nordTr';
const nordTrState = () => {
  try {
    const v = JSON.parse(localStorage.getItem(TR_KEY));
    if (Array.isArray(v) && v.length) return v;
  } catch {}
  return [0];
};
function nordTrHtml(song) {
  const want = nordTr(song);
  const maybe = nordTrState();
  if (maybe.some((v) => v !== want)) {
    if (!maybe.includes(want)) localStorage.setItem(TR_KEY, JSON.stringify([...maybe, want]));
    return `<button class="nord-tr ask" data-act="trdone" role="alert">
      <b>⚠ ${want ? `Βάλε Transpose ${signed(want)} στο Nord` : 'Βγάλε το Transpose στο Nord'}</b><span>✓ Το έκανα</span></button>`;
  }
  return want ? `<div class="nord-tr">Nord Transpose ${signed(want)}</div>` : '';
}
const nordTrDone = (song) => localStorage.setItem(TR_KEY, JSON.stringify([nordTr(song)]));

/** «5.15» είναι Song, «B:12» ήχος. */
const parseRef = (ref) => (/^\s*\d/.test(ref) ? songProgram(ref) : parseProgram(ref));

/** Στέλνει ήχο («B:12») ή Song («5.15») στο Nord. Το κουμπί/οδηγία που πατήθηκε αναβοσβήνει. */
async function sendNord(ref, el = null, quiet = false) {
  const p = parseRef(ref);
  if (!p) return;
  const st = await midi.connect();
  if (st !== 'ready') {
    if (!quiet) toast(midiStatusText(st), 5000);
    return;
  }
  if (!midi.sendProgram(p)) {
    if (!quiet) toast('Δεν βρέθηκε το Nord. Σύνδεσε το καλώδιο USB και άναψέ το.', 4000);
    return;
  }
  if (el) {
    el.classList.remove('sent');
    void el.offsetWidth;
    el.classList.add('sent');
  }
  toast('🎹 ' + programLabel(p), 1200);
}

async function renderMidi() {
  const log = [];
  let learning = null; // 'nextTrigger' | 'prevTrigger' | null
  const hex = (bytes) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  if (midi.cfg().enabled) await midi.connect();

  function deviceSelect(name, ports, current) {
    if (!ports.length) return '<span class="muted small">καμία συσκευή</span>';
    return `<select id="${name}">${ports.map((p) => `<option ${p.name === current ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`;
  }
  function triggerRow(key, label) {
    const t = midi.cfg()[key];
    return `<div class="trig-row"><span class="trig-name">${label}</span>
      <span class="trig-val">${learning === key ? '<b>Πάτα τώρα το πεντάλ ή το κουμπί…</b>' : esc(triggerLabel(t))}</span>
      <button class="btn sm" data-act="learn" data-key="${key}" ${learning ? 'disabled' : ''}>Μάθε</button>
      ${t ? `<button class="btn sm" data-act="clearTrig" data-key="${key}" aria-label="Αφαίρεση">✕</button>` : ''}
      ${t && t.kind === 'cc' && t.num === 64 ? '<div class="warn small">⚠ Αυτό είναι το sustain: θα αλλάζει τραγούδι κάθε φορά που το πατάς ενώ παίζεις. Καλύτερα ένα δεύτερο πεντάλ ή ένα κουμπί.</div>' : ''}</div>`;
  }

  function draw() {
    const st = midi.status;
    const c = midi.cfg();
    const ready = st === 'ready';
    const outs = ready ? midi.outputs() : [];
    const ins = ready ? midi.inputs() : [];
    app.innerHTML = `
    <header class="topbar">
      <a class="btn icon" href="#/settings" title="Πίσω" aria-label="Πίσω">←</a>
      <h1>🎹 Nord / MIDI</h1>
    </header>
    <main class="container settings">
      <section>
        <h2>Σύνδεση</h2>
        ${!ready ? `
          <p class="small ${st === 'idle' ? 'muted' : 'warn'}">${midiStatusText(st) || 'Σύνδεσε το Nord με καλώδιο USB και πάτα «Σύνδεση MIDI». Ο browser θα ζητήσει άδεια.'}</p>
          ${midi.supported() ? '<button class="btn primary" data-act="connect">Σύνδεση MIDI</button>' : ''}` : `
          ${outs.length ? '' : '<p class="warn small">Δεν βρέθηκε συσκευή MIDI. Σύνδεσε το καλώδιο USB και άναψε το Nord· η λίστα ενημερώνεται μόνη της.</p>'}
          <div class="midi-grid">
            <label class="field"><span>Αποστολή ήχων σε</span>${deviceSelect('outSel', outs, midi.outputName())}</label>
            <label class="field"><span>Λήψη από</span>${deviceSelect('inSel', ins, midi.inputName())}</label>
            <label class="field"><span>Κανάλι MIDI</span><select id="chSel">${Array.from({ length: 16 }, (_, i) => `<option ${c.channel === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></label>
          </div>
          <label class="chk"><input type="checkbox" id="autoSend" ${c.autoSend ? 'checked' : ''}> Αλλαγή ήχου στο Nord αυτόματα όταν ανοίγει ένα τραγούδι στο παίξιμο/live</label>`}
      </section>
      ${ready ? `
      <section>
        <h2>Δοκιμή αποστολής</h2>
        <p class="small muted">Γράψε θέση ήχου (π.χ. A:11) ή Song (π.χ. 5.15) και πάτα «Στείλε». Το Nord πρέπει να αλλάξει.</p>
        <div class="row-actions"><input id="testProg" value="A:11" class="short" autocomplete="off"> <button class="btn primary" data-act="test">Στείλε</button></div>
        <p class="small muted mono" id="sentBytes"></p>
      </section>
      <section>
        <h2>Πεντάλ / κουμπιά</h2>
        <p class="small muted">Στο live πάνε στο επόμενο/προηγούμενο τραγούδι· σε ένα τραγούδι γυρίζουν σελίδα.
          Πάτα «Μάθε» και μετά το πεντάλ, ένα πλήκτρο ή αλλαγή ήχου στο Nord.</p>
        ${triggerRow('nextTrigger', 'Επόμενο')}
        ${triggerRow('prevTrigger', 'Προηγούμενο')}
      </section>
      <section>
        <h2>Τι στέλνει το όργανο</h2>
        <p class="small muted">Άλλαξε ήχο, πάτα πεντάλ ή πλήκτρα στο Nord· εδώ φαίνεται τι λαμβάνει η εφαρμογή.</p>
        <ul id="midiLog" class="midi-log">${logHtml()}</ul>
      </section>` : ''}
      <section>
        <h2>Οδηγίες</h2>
        <ul class="small">
          <li>Καλώδιο <b>USB-C σε USB-B</b> (OTG) από το tablet/κινητό στη θύρα USB του Nord. Στον υπολογιστή, κανονικό καλώδιο USB.</li>
          <li>Στο μενού <b>MIDI</b> του Nord: το κανάλι (Global Channel) ίδιο με αυτό εδώ, και το Program Change ενεργό για αποστολή και λήψη.</li>
          <li>Ήχος ανά τραγούδι: στο τραγούδι, «ℹ Στοιχεία» → «Song στο Nord» (π.χ. 5.15) ή «Ήχος Nord» (π.χ. B:12), ή «Μάθε από το Nord».</li>
          <li>Αλλαγή ήχου μέσα στο τραγούδι: οδηγία «Ήχος» με <code>@B:12</code> στο τέλος, π.χ. <code>Ήχος: Strings @B:12</code>. Στο παίξιμο την πατάς και αλλάζει ο ήχος.</li>
          <li>Λειτουργεί σε Chrome/Edge (υπολογιστής, Android). Όχι σε iPhone/iPad.</li>
        </ul>
      </section>
    </main>`;
  }
  function logHtml() {
    return log.length ? log.map((l) => `<li><span class="mono muted">${hex(l.raw || [])}</span> ${esc(describeMidi(l))}</li>`).join('') : '<li class="muted">Τίποτα ακόμα.</li>';
  }

  const offMsg = midi.onMessage((m) => {
    if (m.kind === 'cc' && (m.num === 0 || m.num === 32)) return; // φαίνονται μαζί με τον ήχο
    log.unshift(m);
    log.length = Math.min(log.length, 15);
    const ul = app.querySelector('#midiLog');
    if (ul) ul.innerHTML = logHtml();
  });
  const offChange = midi.onChange(() => {
    if (!learning && !app.contains(document.activeElement)) draw();
  });
  teardown.push(offMsg, offChange);

  app.onchange = (e) => {
    const t = e.target;
    if (t.id === 'outSel') midi.setCfg({ outName: t.value });
    else if (t.id === 'inSel') midi.setCfg({ inName: t.value });
    else if (t.id === 'chSel') midi.setCfg({ channel: +t.value });
    else if (t.id === 'autoSend') midi.setCfg({ autoSend: t.checked });
  };
  app.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'connect') {
      await midi.connect();
      return draw();
    }
    if (act === 'test') {
      const p = parseRef(app.querySelector('#testProg').value);
      if (!p) return toast('Γράψε ήχο (A:11–P:55) ή Song (1.1–8.50)');
      const ok = midi.sendProgram(p);
      app.querySelector('#sentBytes').textContent = ok
        ? `Στάλθηκε στο «${midi.outputName()}»: ${programBytes(p, midi.cfg().channel).map(hex).join(' · ')}`
        : 'Δεν βρέθηκε συσκευή για αποστολή.';
      return;
    }
    if (act === 'learn') {
      learning = b.dataset.key;
      draw();
      try {
        const trig = await midi.learn();
        midi.setCfg({ [learning]: trig });
        toast('Το έμαθα: ' + triggerLabel(trig));
      } catch (err) {
        toast(err.message);
      }
      learning = null;
      return draw();
    }
    if (act === 'clearTrig') {
      midi.setCfg({ [b.dataset.key]: null });
      return draw();
    }
  };
  draw();
}

// ---------------- Λίστες για live ----------------
const NAV_ICONS = {
  songs: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
  lists: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/></svg>',
  settings: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/></svg>',
};
/** Καρτέλες: πάνω στον υπολογιστή, κάτω μπάρα σε tablet/κινητό (το CSS αποφασίζει). */
function navTabs(active) {
  const item = (key, href, label, cls = '') =>
    `<a href="${href}" class="${cls} ${active === key ? 'on' : ''}" ${active === key ? 'aria-current="page"' : ''}>${NAV_ICONS[key]}<span>${label}</span></a>`;
  return `<nav class="navtabs">
    ${item('songs', '#/', 'Τραγούδια')}
    ${item('lists', '#/lists', 'Λίστες live')}
    ${item('settings', '#/settings', 'Ρυθμίσεις', 'nav-only-touch')}
  </nav>`;
}
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fmtDate = (iso) => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('el-GR', { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' }) : '');
function newList(name) {
  const now = Date.now();
  return { id: uid(), name: name || 'Live ' + new Date().toLocaleDateString('el-GR'), date: todayIso(), notes: '', items: [], createdAt: now, updatedAt: now };
}
/** Η τονικότητα όπως παίζεται (με το transpose του τραγουδιού). */
function playedKey(song) {
  if (!song.key) return '';
  const t = song.transpose || 0;
  return C.displayChord(C.transposeKey(song.key, t, C.prefersFlat(song.key, t, S.accidentals, [])), S.notation);
}

async function renderLists() {
  const all = await lists.all();
  all.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.updatedAt - a.updatedAt);
  app.innerHTML = `
  <header class="topbar">
    <h1 class="brand">🎸 Ρεπερτόριο</h1>
    <div class="actions">
      <button class="btn primary" data-act="newList">+ Νέα λίστα</button>
      ${syncButton()}
      <a class="btn icon" href="#/settings" title="Ρυθμίσεις" aria-label="Ρυθμίσεις">⚙</a>
    </div>
  </header>
  ${navTabs('lists')}
  <main class="container">
    <ul class="song-list">
    ${
      all.length
        ? all
            .map(
              (l) => `<li>
          <a href="#/list/${l.id}"><div class="t">${esc(l.name)}</div>
            <div class="sub">${esc([fmtDate(l.date), `${l.items.length} ${l.items.length === 1 ? 'τραγούδι' : 'τραγούδια'}`, l.notes].filter(Boolean).join(' · '))}</div></a>
          ${l.items.length ? `<a class="btn sm live-btn" href="#/list/${l.id}/play/0" title="Ξεκίνα το live">▶ Live</a>` : ''}
        </li>`,
            )
            .join('')
        : `<li><span class="empty-state">Δεν έχεις λίστες ακόμα.<br>Φτιάξε μία για το επόμενο live: διαλέγεις τραγούδια, τα βάζεις στη σειρά που θες,
            και στο live περνάς από το ένα στο άλλο με ένα πάτημα.</span></li>`
    }
    </ul>
  </main>`;
  app.onclick = async (e) => {
    if (e.target.closest('[data-act]')?.dataset.act !== 'newList') return;
    const l = newList();
    await lists.put(l);
    location.hash = '#/list/' + l.id + '?new';
  };
}

async function renderList(id) {
  const isNew = location.hash.endsWith('?new');
  id = id.replace(/\?.*$/, '');
  const list = await lists.get(id);
  if (!list) {
    toast('Η λίστα δεν βρέθηκε');
    location.hash = '#/lists';
    return;
  }
  const songs = new Map((await db.all()).map((s) => [s.id, s]));
  let dragging = false;

  async function save(redraw = true) {
    list.updatedAt = Date.now();
    await lists.put(list);
    if (redraw) draw();
  }

  function itemHtml(it, i) {
    const s = songs.get(it.songId);
    const sub = s ? [s.nordSong && 'Song ' + songSlotLabel(s.nordSong), nordTr(s) && 'Nord Transpose ' + signed(nordTr(s)), s.artist, playedKey(s) && 'Τον. ' + playedKey(s), s.capo ? 'Capo ' + s.capo : ''].filter(Boolean).join(' · ') : '';
    return `<li data-i="${i}">
      <span class="drag" title="Σύρε για να αλλάξεις σειρά" aria-hidden="true">⠿</span>
      <span class="num">${i + 1}</span>
      <div class="sl-main">
        ${s ? `<a class="t" href="#/list/${list.id}/play/${i}">${esc(s.title)}</a> <span class="sub">${esc(sub)}</span>` : '<span class="muted">(το τραγούδι διαγράφηκε)</span>'}
        <input class="sl-note" data-i="${i}" value="${esc(it.note || '')}" placeholder="σημείωση για το live (π.χ. ξεκινάει η κιθάρα)">
      </div>
      <div class="sl-btns">
        <button class="btn sm" data-act="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Πάνω">▲</button>
        <button class="btn sm" data-act="down" data-i="${i}" ${i === list.items.length - 1 ? 'disabled' : ''} aria-label="Κάτω">▼</button>
        <button class="btn sm" data-act="rm" data-i="${i}" aria-label="Αφαίρεση" title="Αφαίρεση από τη λίστα">✕</button>
      </div>
    </li>`;
  }

  function draw() {
    const y = window.scrollY;
    const n = list.items.length;
    app.innerHTML = `
    <header class="topbar">
      <a class="btn icon" href="#/lists" title="Πίσω" aria-label="Πίσω">←</a>
      <div class="titlebox"><h1 id="lTitle">${esc(list.name)}</h1><div class="sub">${n} ${n === 1 ? 'τραγούδι' : 'τραγούδια'}${list.date ? ' · ' + esc(fmtDate(list.date)) : ''}</div></div>
      ${n ? `<a class="btn primary" href="#/list/${list.id}/play/0">▶ Live</a>` : ''}
      <details class="menu"><summary class="btn icon" aria-label="Περισσότερα">⋯</summary>
        <div class="menu-items right">
          <button data-act="share">Αποστολή ως κείμενο</button>
          <button data-act="dupList">Διπλότυπο λίστας</button>
          <button data-act="delList" class="danger">Διαγραφή λίστας</button>
        </div>
      </details>
    </header>
    <main class="container">
      <div class="list-meta">
        <label class="field grow"><span>Όνομα</span><input id="lName" value="${esc(list.name)}"></label>
        <label class="field"><span>Ημερομηνία</span><input id="lDate" type="date" value="${esc(list.date || '')}"></label>
        <label class="field grow"><span>Σημειώσεις</span><input id="lNotes" value="${esc(list.notes || '')}" placeholder="π.χ. μαγαζί, ώρα, ποιοι παίζουν"></label>
      </div>
      <ol class="setlist" id="setlist">${list.items.map(itemHtml).join('')}</ol>
      <div class="add-song">
        <input type="search" id="addQ" placeholder="+ Πρόσθεσε τραγούδι: γράψε τίτλο ή καλλιτέχνη…" autocomplete="off">
        <ul id="addRes" class="add-res"></ul>
        <button class="btn sm" data-act="bulk">☑ Πρόσθεσε πολλά μαζί</button>
      </div>
      ${n ? '' : '<p class="muted small">Γράψε στο πεδίο από πάνω ή πάτα «Πρόσθεσε πολλά μαζί». Τη σειρά την αλλάζεις σέρνοντας το ⠿ ή με τα ▲▼.</p>'}
    </main>`;
    window.scrollTo(0, y);
    app.querySelectorAll('.drag').forEach((h) => h.addEventListener('pointerdown', startDrag));
  }

  function showResults() {
    const q = norm(app.querySelector('#addQ').value.trim());
    const box = app.querySelector('#addRes');
    if (!q) {
      box.innerHTML = '';
      return;
    }
    const inList = new Set(list.items.map((x) => x.songId));
    const found = [...songs.values()]
      .filter((s) => norm(s.title + ' ' + (s.artist || '')).includes(q))
      .sort((a, b) => a.title.localeCompare(b.title, 'el'))
      .slice(0, 8);
    box.innerHTML = found.length
      ? found
          .map(
            (s) => `<li><button type="button" data-add="${s.id}">${esc(s.title)} <span class="muted small">${esc(s.artist || '')}${inList.has(s.id) ? ' · ✓ ήδη στη λίστα' : ''}</span></button></li>`,
          )
          .join('')
      : '<li class="muted small">Δεν βρέθηκε τραγούδι.</li>';
  }

  /** Διαλέγεις πολλά τραγούδια μαζί. Μπαίνουν στο τέλος της λίστας, με τη σειρά που τα τσέκαρες. */
  function bulkAddDialog() {
    const inList = new Set(list.items.map((x) => x.songId));
    const all = [...songs.values()].sort((a, b) => a.title.localeCompare(b.title, 'el'));
    const picked = new Set();
    openModal(
      `<form method="dialog" class="meta-form bulk-form">
        <h2>Πρόσθεσε τραγούδια στη λίστα</h2>
        <input type="search" id="bulkQ" placeholder="Ψάξε τίτλο ή καλλιτέχνη…" autocomplete="off">
        <label class="chk"><input type="checkbox" id="bulkAll"> Όλα όσα φαίνονται</label>
        <ul id="bulkList" class="bulk-list"></ul>
        <div class="row-actions">
          <button class="btn primary" value="ok" id="bulkOk" disabled>Προσθήκη</button>
          <button class="btn" value="cancel">Άκυρο</button>
        </div>
      </form>`,
      (dlg) => {
        const q = dlg.querySelector('#bulkQ');
        const ul = dlg.querySelector('#bulkList');
        const allBox = dlg.querySelector('#bulkAll');
        const ok = dlg.querySelector('#bulkOk');
        const visible = () => all.filter((s) => norm(s.title + ' ' + (s.artist || '')).includes(norm(q.value.trim())));
        const sync = () => {
          const free = visible().filter((s) => !inList.has(s.id));
          allBox.checked = free.length > 0 && free.every((s) => picked.has(s.id));
          ok.disabled = !picked.size;
          ok.textContent = picked.size ? `Προσθήκη (${picked.size})` : 'Προσθήκη';
        };
        const fill = () => {
          ul.innerHTML = visible().map((s) => `<li><label><input type="checkbox" value="${esc(s.id)}" ${picked.has(s.id) || inList.has(s.id) ? 'checked' : ''} ${inList.has(s.id) ? 'disabled' : ''}>
            <span>${esc(s.title)} <span class="muted small">${esc(s.artist || '')}${inList.has(s.id) ? ' · ήδη στη λίστα' : ''}</span></span></label></li>`).join('')
            || '<li class="muted small">Δεν βρέθηκε τραγούδι.</li>';
          sync();
        };
        q.oninput = fill;
        q.onkeydown = (e) => e.key === 'Enter' && e.preventDefault();
        ul.onchange = (e) => {
          if (e.target.checked) picked.add(e.target.value);
          else picked.delete(e.target.value);
          sync();
        };
        allBox.onchange = () => {
          for (const s of visible()) {
            if (inList.has(s.id)) continue;
            if (allBox.checked) picked.add(s.id);
            else picked.delete(s.id);
          }
          fill();
        };
        dlg.returnValue = '';
        dlg.onclose = async () => {
          if (dlg.returnValue !== 'ok' || !picked.size) return;
          list.items.push(...[...picked].map((songId) => ({ songId, note: '' })));
          await save();
          toast(picked.size === 1 ? 'Προστέθηκε 1 τραγούδι' : `Προστέθηκαν ${picked.size} τραγούδια`);
        };
        fill();
      },
    );
  }

  // ---- σύρσιμο για αλλαγή σειράς (ποντίκι και δάχτυλο) ----
  function startDrag(e) {
    if (e.button > 0) return;
    e.preventDefault();
    const li = e.target.closest('li');
    const ol = li.parentElement;
    li.classList.add('dragging');
    dragging = true;
    // Οι ακροατές μπαίνουν στο window: όταν το στοιχείο αλλάζει θέση στο DOM,
    // ο browser σταματά να του στέλνει τα γεγονότα του δείκτη.
    const onMove = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      ev.preventDefault();
      if (ev.clientY < 70) window.scrollBy(0, -12);
      else if (ev.clientY > window.innerHeight - 70) window.scrollBy(0, 12);
      const others = [...ol.children].filter((x) => x !== li);
      const before = others.find((o) => {
        const r = o.getBoundingClientRect();
        return ev.clientY < r.top + r.height / 2;
      });
      if (before) {
        if (li.nextElementSibling !== before) ol.insertBefore(li, before);
      } else if (ol.lastElementChild !== li) ol.appendChild(li);
    };
    const onUp = async (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      stop();
      const order = [...ol.children].map((x) => +x.dataset.i);
      if (order.some((v, k) => v !== k)) {
        list.items = order.map((k) => list.items[k]);
        await save();
      } else draw();
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragging = false;
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    teardown.push(stop);
  }

  app.oninput = (e) => {
    if (e.target.id === 'addQ') showResults();
    if (e.target.id === 'lName') app.querySelector('#lTitle').textContent = e.target.value;
  };
  app.onchange = async (e) => {
    const t = e.target;
    if (t.id === 'lName') list.name = t.value.trim() || list.name;
    else if (t.id === 'lDate') list.date = t.value;
    else if (t.id === 'lNotes') list.notes = t.value.trim();
    else if (t.classList.contains('sl-note')) list.items[+t.dataset.i].note = t.value.trim();
    else return;
    await save(t.id === 'lDate');
  };
  app.onclick = async (e) => {
    const add = e.target.closest('[data-add]');
    if (add) {
      list.items.push({ songId: add.dataset.add, note: '' });
      await save();
      const q = app.querySelector('#addQ');
      q.focus();
      toast('Προστέθηκε στη θέση ' + list.items.length);
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const i = +b.dataset.i;
    switch (b.dataset.act) {
      case 'bulk':
        return bulkAddDialog();
      case 'up':
      case 'down': {
        const j = b.dataset.act === 'up' ? i - 1 : i + 1;
        [list.items[i], list.items[j]] = [list.items[j], list.items[i]];
        return save();
      }
      case 'rm':
        list.items.splice(i, 1);
        return save();
      case 'share': {
        b.closest('details')?.removeAttribute('open');
        const lines = list.items.map((it, k) => {
          const s = songs.get(it.songId);
          if (!s) return `${k + 1}. —`;
          const key = playedKey(s);
          return `${k + 1}. ${s.title}${key ? ` (${key})` : ''}${s.nordSong ? ` [Song ${songSlotLabel(s.nordSong)}]` : ''}${nordTr(s) ? ` [Nord Transpose ${signed(nordTr(s))}]` : ''}${it.note ? ` — ${it.note}` : ''}`;
        });
        const text = [list.name + (list.date ? ' · ' + fmtDate(list.date) : ''), list.notes, '', ...lines].filter((x, k) => x || k === 2).join('\n');
        try {
          if (navigator.share) await navigator.share({ title: list.name, text });
          else {
            await navigator.clipboard.writeText(text);
            toast('Αντιγράφηκε. Κάνε επικόλληση σε Viber, email κλπ.');
          }
        } catch (err) {
          if (err.name !== 'AbortError') download(list.name + '.txt', text);
        }
        return;
      }
      case 'dupList': {
        const copy = { ...newList(list.name + ' (αντίγραφο)'), date: list.date, notes: list.notes, items: list.items.map((x) => ({ ...x })) };
        await lists.put(copy);
        location.hash = '#/list/' + copy.id;
        return;
      }
      case 'delList':
        if (confirm(`Διαγραφή της λίστας «${list.name}»; Τα τραγούδια δεν σβήνονται.`)) {
          await lists.del(list.id);
          location.hash = '#/lists';
        }
        return;
    }
  };
  remoteHook = async (changed) => {
    if (dragging) return;
    if (changed.setlist.has(list.id)) {
      const fresh = await lists.get(list.id);
      if (!fresh) {
        toast('Η λίστα διαγράφηκε σε άλλη συσκευή');
        location.hash = '#/lists';
        return;
      }
      Object.assign(list, fresh);
    }
    if (changed.song.size) (await db.all()).forEach((s) => songs.set(s.id, s));
    if (!app.contains(document.activeElement) || document.activeElement === document.body) draw();
  };

  draw();
  if (isNew) {
    history.replaceState(null, '', '#/list/' + list.id);
    const inp = app.querySelector('#lName');
    inp.focus();
    inp.select();
  }
}

async function renderLive(listId, index) {
  const list = await lists.get(listId);
  if (!list || !list.items.length) {
    location.hash = list ? '#/list/' + listId : '#/lists';
    return;
  }
  index = Math.max(0, Math.min(index, list.items.length - 1));
  const all = await db.all();
  const titles = new Map(all.map((s) => [s.id, s.title]));
  const slots = new Map(all.map((s) => [s.id, songSlotLabel(s.nordSong)]));
  const songId = list.items[index].songId;
  if (!titles.has(songId)) {
    toast('Το τραγούδι ' + (index + 1) + ' δεν υπάρχει πια');
    if (index + 1 < list.items.length) location.replace(`#/list/${listId}/play/${index + 1}`);
    else location.hash = '#/list/' + listId;
    return;
  }
  return renderPlay(songId, { list, index, titles, slots });
}

async function addToListDialog(song) {
  const all = (await lists.all()).sort((a, b) => b.updatedAt - a.updatedAt);
  const addTo = async (l) => {
    l.items.push({ songId: song.id, note: '' });
    l.updatedAt = Date.now();
    await lists.put(l);
    toast(`Μπήκε στη λίστα «${l.name}», θέση ${l.items.length}`);
  };
  openModal(
    `<form method="dialog" class="meta-form">
      <h2>Πρόσθεσε σε λίστα για live</h2>
      ${all.length ? `<div class="pick-lists">${all
        .map(
          (l) => `<button type="button" class="btn" data-list="${l.id}">${esc(l.name)}
            <span class="muted small">${l.items.length} τραγ.${l.items.some((x) => x.songId === song.id) ? ' · ✓ ήδη μέσα' : ''}</span></button>`,
        )
        .join('')}</div>` : ''}
      <label>Νέα λίστα<input name="newName" placeholder="π.χ. Live Σάββατο"></label>
      <div class="row-actions">
        <button class="btn primary" value="new">Νέα λίστα με αυτό το τραγούδι</button>
        <button class="btn" value="cancel">Κλείσιμο</button>
      </div>
    </form>`,
    (dlg) => {
      dlg.querySelectorAll('[data-list]').forEach((b) => {
        b.onclick = async () => {
          dlg.close();
          await addTo(all.find((l) => l.id === b.dataset.list));
        };
      });
      dlg.querySelector('form').onsubmit = async (e) => {
        if (e.submitter?.value !== 'new') return;
        e.preventDefault();
        dlg.close();
        const l = newList(dlg.querySelector('[name=newName]').value.trim());
        await addTo(l);
      };
    },
  );
}

// ---------------- Ρυθμίσεις & backup ----------------
// ---------------- Backup (αρχείο και Google Drive) ----------------
async function buildBackup() {
  const [songs, setlists] = await Promise.all([db.all(), lists.all()]);
  return JSON.stringify({ app: 'chordbook', version: 2, exportedAt: Date.now(), songs, setlists }, null, 1);
}

/** Συγχωνεύει ένα backup: προσθέτει ό,τι λείπει και κρατάει την πιο πρόσφατη εκδοχή. Δεν σβήνει τίποτα. */
async function mergeBackup(data) {
  const songList = Array.isArray(data) ? data : data && data.songs;
  if (!Array.isArray(songList)) throw new Error('Δεν είναι αρχείο backup');
  const r = { added: 0, updated: 0, lists: 0 };
  for (const s of songList) {
    if (!s || !s.id || typeof s.body !== 'string') continue;
    const cur = await db.get(s.id);
    if (!cur) {
      await db.put(newSong(s), { keepStamp: true });
      r.added++;
    } else if ((s.updatedAt || 0) > (cur.updatedAt || 0)) {
      await db.put({ ...cur, ...s }, { keepStamp: true });
      r.updated++;
    }
  }
  for (const l of Array.isArray(data.setlists) ? data.setlists : []) {
    if (!l || !l.id || !Array.isArray(l.items)) continue;
    const cur = await lists.get(l.id);
    if (!cur || (l.updatedAt || 0) > (cur.updatedAt || 0)) {
      await lists.put({ ...l }, { keepStamp: true });
      r.lists++;
    }
  }
  return r;
}
const mergeSummary = (r) => `Νέα: ${r.added} · Ενημερώθηκαν: ${r.updated}${r.lists ? ` · Λίστες: ${r.lists}` : ''}`;

const GD_KEY = 'chordbook.gdrive';
const WEEK = 7 * 24 * 3600 * 1000;
const gd = {
  get() {
    try {
      return { weekly: true, ...JSON.parse(localStorage.getItem(GD_KEY) || '{}') };
    } catch {
      return { weekly: true };
    }
  },
  set(patch) {
    localStorage.setItem(GD_KEY, JSON.stringify({ ...gd.get(), ...patch }));
  },
  /** Πρέπει να θυμίσουμε το εβδομαδιαίο backup; */
  due() {
    const c = gd.get();
    return !!c.clientId && c.weekly && Date.now() - (c.last || 0) > WEEK && Date.now() > (c.snoozeUntil || 0);
  },
};

/** Backup στο Drive. Καλείται από πάτημα κουμπιού (η Google μπορεί να ανοίξει παράθυρο). */
async function driveBackupNow() {
  const token = await getToken(gd.get().clientId);
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const name = `repertorio-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`;
  const r = await driveApi(token).upload(name, await buildBackup());
  gd.set({ last: Date.now(), snoozeUntil: 0 });
  return r;
}

function driveSectionHtml() {
  const c = gd.get();
  if (!c.clientId) {
    return `
      <h2>Backup στο Google Drive</h2>
      <p class="small muted">Ένα αντίγραφο όλων των τραγουδιών και λιστών στο Google Drive σου, με υπενθύμιση κάθε εβδομάδα.
      Η εφαρμογή βλέπει μόνο τα δικά της αρχεία στο Drive, όχι φωτογραφίες ή άλλα αρχεία.
      Χρειάζεται μία φορά ένα <b>Client ID</b> από το Google Cloud· τα βήματα είναι στο README.</p>
      <form id="gdCfg" class="stack">
        <label class="field"><span>Google Client ID</span><input name="clientId" placeholder="xxxx.apps.googleusercontent.com" required autocomplete="off"></label>
        <div class="row-actions"><button class="btn primary">Αποθήκευση</button></div>
      </form>`;
  }
  return `
    <h2>Backup στο Google Drive</h2>
    <p class="small muted">${c.last ? 'Τελευταίο backup: ' + esc(fmtTime(c.last)) : 'Δεν έχει γίνει backup στο Drive ακόμα.'}
      Κρατιούνται τα ${DRIVE_KEEP} πιο πρόσφατα, στον φάκελο «Ρεπερτόριο backup».</p>
    <div class="row-actions">
      <button class="btn primary" data-act="gdBackup">⬆ Backup στο Drive τώρα</button>
      <button class="btn" data-act="gdList">⬇ Επαναφορά από Drive</button>
    </div>
    <label class="chk"><input type="checkbox" id="gdWeekly" ${c.weekly ? 'checked' : ''}> Υπενθύμιση κάθε εβδομάδα</label>
    <div id="gdFiles"></div>
    <p class="small"><button class="btn sm" data-act="gdReset">Αλλαγή Client ID</button></p>`;
}

function syncSectionHtml() {
  const c = sync.config();
  const st = sync.status;
  if (!sync.configured()) {
    return `
      <h2>Συγχρονισμός</h2>
      <p class="small muted">Για να έχεις τα ίδια τραγούδια και λίστες σε υπολογιστή και κινητό, φτιάξε ένα δωρεάν project στο
      <a href="https://supabase.com" target="_blank" rel="noopener">supabase.com</a> και βάλε εδώ τη διεύθυνση και το κλειδί του
      (Project Settings → API). Τα βήματα είναι στο README.</p>
      <form id="syncCfg" class="stack">
        <label class="field"><span>Project URL</span><input name="url" type="url" placeholder="https://xxxx.supabase.co" value="${esc(c.url)}" required></label>
        <label class="field"><span>Κλειδί (anon ή publishable key)</span><input name="key" placeholder="eyJ… ή sb_publishable_…" value="${esc(c.key)}" required autocomplete="off"></label>
        <div class="row-actions"><button class="btn primary">Αποθήκευση</button></div>
      </form>`;
  }
  if (!sync.signedIn()) {
    return `
      <h2>Συγχρονισμός</h2>
      ${st.message ? `<p class="warn small">${esc(st.message)}</p>` : ''}
      <p class="small muted">Ίδια τραγούδια και λίστες σε όλες τις συσκευές. Συνδέσου με τον λογαριασμό σου.
        Την πρώτη φορά πάτα «Νέος λογαριασμός»: θα σου έρθει email επιβεβαίωσης, πατάς τον σύνδεσμο και μετά «Σύνδεση».</p>
      <form id="syncAuth" class="stack">
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="username" value="${esc(c.email)}" required></label>
        <label class="field"><span>Κωδικός</span><input name="password" type="password" autocomplete="current-password" minlength="6" required></label>
        <div class="row-actions">
          <button class="btn primary" value="signin">Σύνδεση</button>
          <button class="btn" value="signup">Νέος λογαριασμός</button>
        </div>
      </form>
      ${c.url === SUPABASE.url ? '' : `<p class="small muted">${esc(c.url)} · <button type="button" class="btn sm" data-act="syncReset">Πίσω στο κανονικό project</button></p>`}`;
  }
  return `
    <h2>Συγχρονισμός</h2>
    <p>Συνδεδεμένος ως <b>${esc(c.signedInAs)}</b></p>
    <p class="small ${st.state === 'error' ? 'warn' : 'muted'}">${syncStatusText()}</p>
    <div class="row-actions">
      <button class="btn primary" data-act="syncNow">⟳ Συγχρονισμός τώρα</button>
      <button class="btn" data-act="signOut">Αποσύνδεση</button>
    </div>`;
}

async function renderSettings() {
  const songs = await db.all();
  let persisted = null;
  try {
    persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
  } catch {
    /* δεν υποστηρίζεται */
  }
  const radio = (name, opts) =>
    opts.map(([v, l]) => `<label class="radio"><input type="radio" name="${name}" value="${v}" ${String(S[name]) === v ? 'checked' : ''}> ${l}</label>`).join('');

  app.innerHTML = `
  <header class="topbar">
    <a class="btn icon back-desk" href="#/" title="Πίσω" aria-label="Πίσω">←</a>
    <h1>Ρυθμίσεις</h1>
  </header>
  ${navTabs('settings')}
  <main class="container settings">
    <section>
      <h2>Συγχορδίες</h2>
      <div class="field"><span>Γραφή</span>${radio('notation', [['latin', 'A B C (Am, D7)'], ['greek', 'Λα Σι Ντο (Λαm, Ρε7)']])}</div>
      <div class="field"><span>Αλλοιώσεις στο transpose</span>${radio('accidentals', [['auto', 'Αυτόματα από την τονικότητα'], ['sharp', 'Πάντα ♯'], ['flat', 'Πάντα ♭']])}</div>
      <div class="field"><span>Capo</span><label class="chk"><input type="checkbox" name="capoShapes" ${S.capoShapes ? 'checked' : ''}> Δείχνε τα σχήματα που παίζονται με το capo</label></div>
      <div class="field"><span>Διορθώσεις</span><label class="chk"><input type="checkbox" name="showCorrections" ${S.showCorrections ? 'checked' : ''}> Επισήμανση όσων άλλαξα σε σχέση με την πηγή</label></div>
    </section>
    <section>
      <h2>Εμφάνιση</h2>
      <div class="field"><span>Θέμα</span>${radio('theme', [['auto', 'Όπως η συσκευή'], ['light', 'Ανοιχτό'], ['dark', 'Σκούρο']])}</div>
      <div class="field"><span>Παίξιμο και live</span><label class="chk"><input type="checkbox" name="stageTheme" ${S.stageTheme ? 'checked' : ''}> Θέμα σκηνής: μαύρο φόντο, έντονες συγχορδίες, η μπάρα κρύβεται όσο παίζεις</label></div>
      <div class="field"><span>Μέγεθος γραμμάτων (προβολή)</span><input type="range" name="viewFontSize" min="12" max="32" value="${S.viewFontSize}"> <output>${S.viewFontSize}</output></div>
    </section>
    <section id="syncSection">${syncSectionHtml()}</section>
    <section id="driveSection">${driveSectionHtml()}</section>
    <section>
      <h2>🎹 Nord / MIDI</h2>
      <p class="small muted">Αλλαγή ήχου στο Nord από την εφαρμογή, και επόμενο τραγούδι από πεντάλ ή κουμπί.
        ${midi.cfg().enabled ? '' : 'Δεν έχει ρυθμιστεί ακόμα.'}</p>
      <a class="btn" href="#/midi">Ρύθμιση και δοκιμή MIDI →</a>
    </section>
    <section>
      <h2>Backup</h2>
      <p class="small muted">${sync.signedIn()
        ? `Τα τραγούδια (${songs.length}) συγχρονίζονται στο cloud. Ένα backup σε αρχείο κάπου-κάπου δεν βλάπτει.`
        : `Τα τραγούδια (${songs.length}) αποθηκεύονται μόνο σε αυτή τη συσκευή.
      Κράτα backup συχνά, και με αυτό μεταφέρεις τη βιβλιοθήκη και σε άλλη συσκευή.`}
      ${persisted === false ? '<br>⚠ Ο browser δεν έχει δώσει μόνιμη αποθήκευση· μην καθαρίζεις τα δεδομένα του site.' : ''}</p>
      <div class="row-actions">
        <button class="btn primary" data-act="backup">⬇ Εξαγωγή backup</button>
        <label class="btn file">⬆ Επαναφορά από backup<input type="file" id="restore" accept=".json,application/json"></label>
        <button class="btn" data-act="exportCho">⬇ Όλα σε ChordPro</button>
      </div>
    </section>
    <p class="small muted">Ρεπερτόριο · έκδοση 1.13</p>
  </main>`;

  app.onchange = async (e) => {
    const t = e.target;
    if (t.id === 'gdWeekly') {
      gd.set({ weekly: t.checked });
      return;
    }
    if (t.id === 'restore') {
      const file = t.files[0];
      if (!file) return;
      try {
        const r = await mergeBackup(JSON.parse(await readFile(file)));
        toast(mergeSummary(r));
        renderSettings();
      } catch (err) {
        toast('Αποτυχία: ' + err.message, 4000);
      }
      return;
    }
    if (!t.name) return;
    if (t.type === 'checkbox') S[t.name] = t.checked;
    else if (t.type === 'range') S[t.name] = +t.value;
    else S[t.name] = t.value;
    saveSettings();
  };
  app.oninput = (e) => {
    if (e.target.type === 'range') e.target.nextElementSibling.textContent = e.target.value;
  };
  app.onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = e.submitter;
    const busy = (on) => f.querySelectorAll('button').forEach((b) => (b.disabled = on));
    try {
      busy(true);
      if (f.id === 'gdCfg') {
        const id = f.clientId.value.trim();
        if (!/\.apps\.googleusercontent\.com$/.test(id)) throw new Error('Το Client ID τελειώνει σε .apps.googleusercontent.com');
        gd.set({ clientId: id });
      } else if (f.id === 'syncCfg') {
        const url = f.url.value.trim();
        const key = f.key.value.trim();
        if (!/^https:\/\/.+/.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(url)) throw new Error('Η διεύθυνση πρέπει να αρχίζει με https://');
        if (!key) throw new Error('Λείπει το κλειδί.');
        sync.configure(url, key);
      } else if (f.id === 'syncAuth') {
        const email = f.email.value.trim();
        const pw = f.password.value;
        if (btn?.value === 'signup') {
          const r = await sync.signUp(email, pw);
          toast(r.confirm ? 'Σου στάλθηκε email. Πάτα τον σύνδεσμο και μετά «Σύνδεση».' : 'Ο λογαριασμός φτιάχτηκε.', 6000);
        } else {
          const r = await sync.signIn(email, pw);
          toast(`Συνδέθηκες · ήρθαν ${r?.pulled || 0}, ανέβηκαν ${r?.pushed || 0}`);
        }
      }
      renderSettings();
    } catch (err) {
      busy(false);
      toast(err.message, 6000);
    }
  };
  app.onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'gdBackup') {
      const b = e.target.closest('button');
      b.disabled = true;
      b.textContent = 'Ανεβαίνει…';
      try {
        const r = await driveBackupNow();
        toast('Το backup ανέβηκε στο Google Drive' + (r.trashed ? ` · ${r.trashed} παλιά πήγαν στον κάδο` : ''), 4000);
      } catch (err) {
        toast(err.message, 6000);
      }
      return renderSettings();
    }
    if (act === 'gdList') {
      const box = app.querySelector('#gdFiles');
      box.innerHTML = '<p class="small muted">Φόρτωση…</p>';
      try {
        const files = await driveApi(await getToken(gd.get().clientId)).list();
        box.innerHTML = files.length
          ? `<p class="small muted">Διάλεξε backup. Προστίθεται ό,τι λείπει και κρατιέται η πιο πρόσφατη εκδοχή κάθε τραγουδιού· τίποτα δεν σβήνεται.</p>
             <ul class="gd-files">${files
               .map((f) => `<li><button class="btn sm" data-gd-restore="${esc(f.id)}">${esc(fmtTime(Date.parse(f.createdTime)))}</button> <span class="small muted">${Math.round((+f.size || 0) / 1024)} KB</span></li>`)
               .join('')}</ul>`
          : '<p class="small muted">Δεν υπάρχει ακόμα backup στο Drive.</p>';
      } catch (err) {
        box.innerHTML = '';
        toast(err.message, 6000);
      }
      return;
    }
    const gdFile = e.target.closest('[data-gd-restore]')?.dataset.gdRestore;
    if (gdFile) {
      try {
        const text = await driveApi(await getToken(gd.get().clientId)).download(gdFile);
        toast(mergeSummary(await mergeBackup(JSON.parse(text))), 4000);
      } catch (err) {
        toast('Αποτυχία: ' + err.message, 6000);
      }
      return renderSettings();
    }
    if (act === 'gdReset') {
      if (!confirm('Να ξεχάσει η εφαρμογή το Client ID; Τα backup μένουν στο Drive.')) return;
      forgetToken();
      localStorage.removeItem(GD_KEY);
      return renderSettings();
    }
    if (act === 'syncNow') {
      try {
        const r = await sync.syncNow();
        toast(r ? `Ήρθαν ${r.pulled} · ανέβηκαν ${r.pushed}` : 'Δεν έχεις συνδεθεί');
      } catch (err) {
        toast(err.message, 6000);
      }
      return renderSettings();
    }
    if (act === 'signOut') {
      if (!confirm('Αποσύνδεση; Τα τραγούδια μένουν σε αυτή τη συσκευή.')) return;
      await sync.signOut();
      return renderSettings();
    }
    if (act === 'syncReset') {
      if (!confirm('Να ξεχάσει η συσκευή το project; Τα τραγούδια μένουν εδώ και στο cloud.')) return;
      await sync.signOut();
      sync.disconnect();
      return renderSettings();
    }
    if (act === 'backup') {
      const stamp = new Date().toISOString().slice(0, 10);
      download(`repertorio-backup-${stamp}.json`, await buildBackup(), 'application/json');
    } else if (act === 'exportCho') {
      const all = await db.all();
      all.sort((a, b) => a.title.localeCompare(b.title, 'el'));
      download('repertorio.cho', all.map(P.songToChordPro).join('\n{new_song}\n'));
    }
  };
}

// ---------------- Παράδειγμα ----------------
function demoSong() {
  const body = [
    '{start_of_verse: Εισαγωγή}',
    '[*Ήχος: Piano]  [Am]     [Dm]     [E7]     [Am]     [*x2]',
    '{end_of_verse}',
    '',
    '{start_of_verse: Κουπλέ}',
    '[Am]Ξύπνησα νωρίς με [Dm]βροχή στο τζάμι',
    'κι ο [G]καφές κρυώνει [C]πάνω στο τραπέζι',
    '[Dm]Γράφω τις συγχορδίες [Am]μία μία',
    'να [E7]μη χαθούν ξανά σε [Am]φωτογραφία',
    '{end_of_verse}',
    '',
    '{c: Ήχος: Strings + Piano}',
    '{start_of_chorus}',
    '[*Δυναμική: δυνατά][F]Τώρα τα έχω [G]όλα σ\' ένα [C]μέρος',
    'και [Dm]διορθώνω ό,τι [E7]ήταν λάθος',
    '[F]Στην πρόβα τα [G]κρατάω στο [C]χέρι  [Am]',
    'και [Dm]παίζω ως το [E7]τέλος [*Tempo: ritardando][Am]',
    '{end_of_chorus}',
  ].join('\n');
  // Το "πρωτότυπο" έχει δύο λάθη, για να φαίνεται η επισήμανση διορθώσεων.
  const original = body.replace('κι ο [G]καφές', 'κι ο [Em]καφές').replace('[Dm]διορθώνω', '[D]διορθώνω');
  return newSong({
    title: 'Παράδειγμα: Οι συγχορδίες μου',
    artist: 'Ρεπερτόριο',
    key: 'Am',
    rhythm: 'Μπαλάντα',
    tempo: '80',
    tags: ['παράδειγμα'],
    status: 'reviewing',
    notes: 'Αυτό είναι ένα παράδειγμα. Πάτα «✎ Επεξεργασία» και μετά σε μια συγχορδία για να την αλλάξεις, ή σε μια συλλαβή για να προσθέσεις συγχορδία ή οδηγία.',
    body,
    original,
  });
}

// ---------------- Συγχρονισμός ----------------
let remoteHook = null; // η τρέχουσα σελίδα αποφασίζει τι κάνει όταν έρθουν αλλαγές
const sync = createSync({
  defaults: SUPABASE,
  stores: [db, lists],
  storage: localStorage,
  onStatus: paintSync,
  onRemote: (changed) => {
    if (remoteHook) return remoteHook(changed);
    const parts = (location.hash.slice(1) || '/').split('/').filter(Boolean);
    if (!parts.length || parts[0] === 'lists') route(); // λίστες ξαναζωγραφίζονται με τα νέα
  },
});

function fmtTime(t) {
  if (!t) return '';
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString('el-GR', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString('el-GR', { dateStyle: 'short', timeStyle: 'short' });
}
function syncStatusText() {
  const st = sync.status;
  if (st.state === 'syncing') return 'Συγχρονίζει…';
  if (st.state === 'error') return '⚠ ' + st.message;
  const last = sync.config().lastSyncAt;
  return last ? 'Τελευταίος συγχρονισμός: ' + fmtTime(last) : 'Δεν έχει γίνει συγχρονισμός ακόμα';
}
function syncButton() {
  if (!sync.configured()) return '';
  const st = sync.status;
  const icon = { syncing: '⟳', error: '⚠', signedOut: '☁̸' }[st.state] || '☁';
  const title = st.state === 'signedOut' ? 'Δεν έχεις συνδεθεί' : syncStatusText();
  return `<button class="btn icon sync-btn st-${st.state}" data-sync-dot title="${esc(title)}" aria-label="Συγχρονισμός">${icon}</button>`;
}
function paintSync() {
  document.querySelectorAll('[data-sync-dot]').forEach((b) => (b.outerHTML = syncButton()));
  const sec = document.getElementById('syncSection');
  // στις ρυθμίσεις ανανεώνεται μόνο η γραμμή κατάστασης, όχι οι φόρμες (μη χαθεί ό,τι γράφεις)
  if (sec && sync.signedIn()) sec.innerHTML = syncSectionHtml();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-sync-dot]');
  if (!b) return;
  if (!sync.signedIn()) {
    location.hash = '#/settings';
    return;
  }
  sync.syncNow().catch((err) => toast(err.message, 5000));
});
window.addEventListener('online', () => sync.schedule(0));
let lastWake = 0;
document.addEventListener('visibilitychange', () => {
  // όταν ξαναγυρνάς στην εφαρμογή, φέρε ό,τι άλλαξε στην άλλη συσκευή
  if (document.visibilityState === 'visible' && Date.now() - lastWake > 20000) {
    lastWake = Date.now();
    sync.schedule(0);
  }
});
setInterval(() => {
  if (document.visibilityState === 'visible' && navigator.onLine !== false) sync.schedule(0);
}, 90000);

// ---------------- Εκκίνηση ----------------
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
handleAuthReturn();
// Άνοιγμα από «Κοινοποίηση»: τα δεδομένα πάνε στο «Νέο τραγούδι» και η διεύθυνση καθαρίζει.
{
  const shared = readShared(location.search);
  if (shared) {
    pendingShare = shared;
    history.replaceState(null, '', location.pathname.replace(/index\.html$/, '') + '#/import');
  }
}
route();
sync.schedule(500);
if (midi.cfg().enabled) midi.connect().catch(() => {});
