// Σύνδεση με το Nord Stage 3 (ή άλλο όργανο) μέσω Web MIDI.
// Δουλεύει σε Chrome/Edge (υπολογιστής και Android, με καλώδιο USB-OTG). Όχι σε iPhone/iPad.
//
// Αρίθμηση του Nord Stage 3, όπως τη στέλνει και τη δέχεται το όργανο (μετρημένη στο ίδιο το Nord, όχι στο παλιό
// εγχειρίδιο). Το Global Channel στο μενού MIDI πρέπει να είναι ανοιχτό (π.χ. 1).
//   Program: CC0 = 0, CC32 = ομάδα 0–3, Program Change 0–124. Θέση = ομάδα*125 + PC (0–399, banks A–P των 25).
//   Song:    CC0 = 1, CC32 = 0–15, Program Change = (Song στην ομάδα)*5 + μέρος. 25 Songs ανά ομάδα, 400 συνολικά.
const CFG_KEY = 'chordbook.midi';
const BANKS = 'ABCDEFGHIJKLMNOP';

// ---------- Ήχοι: «B:12» (bank B, σελίδα 1, κουμπί 2) <-> { msb: 0, lsb, pc } ----------
export function parseProgram(text) {
  const m = /^\s*([A-Pa-p])\s*[:.\-·]?\s*([1-5])([1-5])\s*$/.exec(String(text || ''));
  if (!m) return null;
  const i = BANKS.indexOf(m[1].toUpperCase()) * 25 + (m[2] - 1) * 5 + (m[3] - 1);
  return { msb: 0, lsb: Math.floor(i / 125), pc: i % 125 };
}
export function programLabel(p) {
  if (!p) return '';
  const msb = p.msb || 0;
  if (msb === 0) {
    const i = p.lsb * 125 + p.pc;
    if (p.pc < 125 && i >= 0 && i < 400) return `${BANKS[Math.floor(i / 25)]}:${Math.floor((i % 25) / 5) + 1}${(i % 5) + 1}`;
  }
  if (msb === 1) {
    const i = p.lsb * 25 + Math.floor(p.pc / 5);
    if (p.pc < 125 && i >= 0 && i < 400) return `Song ${Math.floor(i / 50) + 1}.${(i % 50) + 1}`;
  }
  return `${p.msb ?? '-'}/${p.lsb ?? '-'}/${p.pc + 1}`; // ό,τι δεν είναι γνωστή θέση του Nord
}

// ---------- Songs: «5.15» = bank 5, Song 15 (όπως το δείχνει η οθόνη του Nord) ----------
/** Ό,τι έγραψε ο χρήστης («5.15», «5 15», «5-15») σε «5.15», αλλιώς ''. */
export function parseSongSlot(text) {
  const m = /^\s*([1-8])(?:\s*[:.·,\-]\s*|\s+)(\d{1,2})\s*$/.exec(String(text || ''));
  return m && +m[2] >= 1 && +m[2] <= 50 ? `${m[1]}.${+m[2]}` : '';
}
/** Αποθηκευμένη τιμή -> ετικέτα. Η έκδοση 1.10 έγραφε «5:35» (σελίδα 3, κουμπί 5)· αυτό είναι το «5.15». */
export function songSlotLabel(stored) {
  const old = /^([1-8]):(10|[1-9])([1-5])$/.exec(String(stored || ''));
  return old ? `${old[1]}.${(old[2] - 1) * 5 + +old[3]}` : parseSongSlot(stored);
}
/** Η αλλαγή MIDI που διαλέγει ένα Song (ξεκινάει από το μέρος 1). */
export function songProgram(slot) {
  const label = songSlotLabel(slot);
  if (!label) return null;
  const [bank, num] = label.split('.').map(Number);
  const i = (bank - 1) * 50 + (num - 1);
  return { msb: 1, lsb: Math.floor(i / 25), pc: (i % 25) * 5 };
}

/** Τα bytes για αλλαγή ήχου: Bank Select (CC0, CC32) και Program Change. */
export function programBytes(p, channel = 1) {
  const ch = (channel - 1) & 0x0f;
  const out = [];
  if (p.msb != null) out.push([0xb0 | ch, 0, p.msb & 0x7f]);
  if (p.lsb != null) out.push([0xb0 | ch, 32, p.lsb & 0x7f]);
  out.push([0xc0 | ch, p.pc & 0x7f]);
  return out;
}

/** Μετατρέπει ένα μήνυμα MIDI σε κάτι αναγνώσιμο. Αγνοεί clock / active sensing. */
export function decode(data) {
  const [st, d1 = 0, d2 = 0] = data;
  if (st >= 0xf8) return null; // clock, active sensing κ.λπ.
  const kind = st & 0xf0;
  const ch = (st & 0x0f) + 1;
  if (kind === 0x90 && d2 > 0) return { kind: 'note', ch, num: d1, val: d2 };
  if (kind === 0x80 || (kind === 0x90 && d2 === 0)) return { kind: 'noteoff', ch, num: d1, val: 0 };
  if (kind === 0xb0) return { kind: 'cc', ch, num: d1, val: d2 };
  if (kind === 0xc0) return { kind: 'pc', ch, num: d1 };
  return { kind: 'other', ch, num: d1, val: d2 };
}

const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const CC_NAMES = { 0: 'Bank MSB', 1: 'Mod wheel', 4: 'Foot controller', 7: 'Volume', 11: 'Expression', 32: 'Bank LSB', 64: 'Sustain πεντάλ', 66: 'Sostenuto', 67: 'Soft πεντάλ' };
export function describe(m) {
  if (!m) return '';
  if (m.kind === 'program') return `Ήχος ${programLabel(m)} (κανάλι ${m.ch})`;
  if (m.kind === 'pc') return `Program Change ${m.num + 1} (κανάλι ${m.ch})`;
  if (m.kind === 'cc') return `CC ${m.num}${CC_NAMES[m.num] ? ' · ' + CC_NAMES[m.num] : ''} = ${m.val} (κανάλι ${m.ch})`;
  if (m.kind === 'note') return `Νότα ${NOTE[m.num % 12]}${Math.floor(m.num / 12) - 1} (κανάλι ${m.ch})`;
  if (m.kind === 'noteoff') return `Νότα off ${NOTE[m.num % 12]}${Math.floor(m.num / 12) - 1}`;
  return `MIDI ${m.kind}`;
}

/** Περιγραφή ενός «κουμπιού» (trigger) που έμαθε η εφαρμογή. */
export function triggerLabel(t) {
  if (!t) return 'κανένα';
  if (t.kind === 'cc') return `CC ${t.num}${CC_NAMES[t.num] ? ' · ' + CC_NAMES[t.num] : ''}, κανάλι ${t.ch}`;
  if (t.kind === 'note') return `Νότα ${NOTE[t.num % 12]}${Math.floor(t.num / 12) - 1}, κανάλι ${t.ch}`;
  if (t.kind === 'program') return `Ήχος ${programLabel(t)} στο Nord, κανάλι ${t.ch}`;
  return '?';
}
/** Ταιριάζει ένα εισερχόμενο μήνυμα με trigger; Για CC μετράει μόνο το πάτημα (τιμή ≥ 64). */
export function matches(t, m) {
  if (!t || !m || t.ch !== m.ch) return false;
  if (t.kind === 'cc') return m.kind === 'cc' && m.num === t.num && m.val >= 64;
  if (t.kind === 'note') return m.kind === 'note' && m.num === t.num;
  if (t.kind === 'program') return m.kind === 'program' && m.pc === t.pc && m.lsb === t.lsb && (m.msb || 0) === (t.msb || 0);
  return false;
}

export function createMidi({ request, storage, now = () => Date.now() } = {}) {
  const injected = !!request; // στα τεστ δίνεται ψεύτικο MIDI
  const hasApi = () => injected || (typeof navigator !== 'undefined' && !!navigator.requestMIDIAccess);
  request = request || (() => navigator.requestMIDIAccess({ sysex: false }));
  storage = storage || localStorage;
  let access = null;
  let status = 'idle'; // idle | unsupported | denied | ready
  const listeners = new Set();
  const changeListeners = new Set();
  const bankState = new Map(); // κανάλι -> { msb, lsb, at }
  let lastCc = new Map();

  const cfg = () => {
    try {
      return { channel: 1, autoSend: true, ...JSON.parse(storage.getItem(CFG_KEY) || '{}') };
    } catch {
      return { channel: 1, autoSend: true };
    }
  };
  const setCfg = (patch) => {
    storage.setItem(CFG_KEY, JSON.stringify({ ...cfg(), ...patch }));
    attachInputs();
    changeListeners.forEach((f) => f());
  };

  const list = (map) => (map ? [...map.values()].map((p) => ({ id: p.id, name: p.name || p.id, state: p.state })) : []);
  const outputs = () => list(access?.outputs);
  const inputs = () => list(access?.inputs);

  // Η θύρα που διάλεξε ο χρήστης· αλλιώς ό,τι λέγεται «Nord»· αλλιώς η πρώτη.
  function pick(kind) {
    const ports = access ? [...access[kind].values()] : [];
    const want = cfg()[kind === 'outputs' ? 'outName' : 'inName'];
    return ports.find((p) => p.name === want) || ports.find((p) => /nord/i.test(p.name || '')) || ports[0] || null;
  }

  function handle(ev) {
    const m = decode(ev.data);
    if (!m) return;
    // Bank Select + Program Change -> ένα μήνυμα «program»
    if (m.kind === 'cc' && (m.num === 0 || m.num === 32)) {
      const b = bankState.get(m.ch) || {};
      b[m.num === 0 ? 'msb' : 'lsb'] = m.val;
      b.at = now();
      bankState.set(m.ch, b);
      lastCc = new Map(lastCc).set(m.ch, m);
      listeners.forEach((f) => f({ ...m, raw: [...ev.data] }));
      return;
    }
    if (m.kind === 'pc') {
      const b = bankState.get(m.ch) || {};
      const fresh = b.at && now() - b.at < 2000;
      const prog = { kind: 'program', ch: m.ch, msb: fresh ? b.msb ?? 0 : 0, lsb: fresh ? b.lsb ?? 0 : 0, pc: m.num, raw: [...ev.data] };
      listeners.forEach((f) => f(prog));
      return;
    }
    listeners.forEach((f) => f({ ...m, raw: [...ev.data] }));
  }

  function attachInputs() {
    if (!access) return;
    const chosen = pick('inputs');
    for (const p of access.inputs.values()) p.onmidimessage = p === chosen ? handle : null;
  }

  async function connect() {
    if (access) return status;
    if (!hasApi()) {
      status = 'unsupported';
      return status;
    }
    try {
      access = await request();
    } catch {
      status = 'denied';
      return status;
    }
    status = 'ready';
    access.onstatechange = () => {
      attachInputs();
      changeListeners.forEach((f) => f());
    };
    attachInputs();
    setCfg({ enabled: true });
    return status;
  }

  function send(bytesList) {
    const out = pick('outputs');
    if (!out) return false;
    bytesList.forEach((b) => out.send(b));
    return true;
  }

  return {
    get status() {
      return status;
    },
    supported: hasApi,
    connect,
    cfg,
    setCfg,
    outputs,
    inputs,
    outputName: () => pick('outputs')?.name || '',
    inputName: () => pick('inputs')?.name || '',
    /** Στέλνει ήχο στο Nord. Επιστρέφει false αν δεν υπάρχει συνδεδεμένη συσκευή. */
    sendProgram: (p) => send(programBytes(p, cfg().channel)),
    send,
    onMessage(f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    onChange(f) {
      changeListeners.add(f);
      return () => changeListeners.delete(f);
    },
    /** Περιμένει το επόμενο «πάτημα» (CC ≥ 64, νότα, ή αλλαγή ήχου) για να το μάθει. */
    learn(filter = () => true, ms = 15000) {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => {
          off();
          reject(new Error('Δεν ήρθε τίποτα από το όργανο.'));
        }, ms);
        const off = this.onMessage((m) => {
          const press = m.kind === 'program' || m.kind === 'note' || (m.kind === 'cc' && m.val >= 64 && m.num !== 0 && m.num !== 32);
          if (!press || !filter(m)) return;
          clearTimeout(t);
          off();
          const { raw, val, ...trig } = m;
          resolve(trig);
        });
      });
    },
  };
}
