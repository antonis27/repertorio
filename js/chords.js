// Συγχορδίες: αναγνώριση, κανονικοποίηση, transpose, ελληνική γραφή.

const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const GREEK_OUT = { C: 'Ντο', D: 'Ρε', E: 'Μι', F: 'Φα', G: 'Σολ', A: 'Λα', B: 'Σι' };
// Σειρά: πρώτα τα μεγαλύτερα ονόματα.
const GREEK_IN = [['Σολ', 'G'], ['Ντο', 'C'], ['Ρε', 'D'], ['Μι', 'E'], ['Φα', 'F'], ['Λα', 'A'], ['Σι', 'B']];

// Ό,τι επιτρέπεται μετά τη ρίζα: m, maj7, sus4, add9, dim, aug, 7b9, 6/9, (b5) κ.λπ.
const QUALITY_RE = /^(?:maj|min|m|M|dim|aug|sus|add|no|alt|omit|\+|-|°|ø|Δ|\d|\(|\)|#|b|,|\/(?=\d)|\.)*$/;

function replaceGreekRoot(s) {
  for (const [g, l] of GREEK_IN) {
    if (s.startsWith(g)) return l + s.slice(g.length);
  }
  return s;
}

/** Μετατρέπει ό,τι έγραψε ο χρήστης (Λα-, A♭, Ρε/Φα#) σε τυπική μορφή (Am, Ab, D/F#). */
export function normalizeChordInput(raw) {
  let s = String(raw || '').trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (!s) return s;
  const slash = s.lastIndexOf('/');
  if (slash > 0) {
    const bass = replaceGreekRoot(s.slice(slash + 1));
    s = s.slice(0, slash + 1) + bass;
  }
  s = replaceGreekRoot(s);
  // "Λα-" / "A-7" → "Am" / "Am7"
  s = s.replace(/^([A-G][#b]?)-(?=$|\d|\/)/, '$1m');
  return s;
}

export function parseChord(str) {
  const m = /^([A-G])([#b]?)(.*)$/.exec(str);
  if (!m) return null;
  let rest = m[3];
  let bass = null;
  const sl = rest.lastIndexOf('/');
  if (sl >= 0) {
    const b = /^([A-G])([#b]?)$/.exec(rest.slice(sl + 1));
    if (b) {
      bass = { root: b[1], acc: b[2] };
      rest = rest.slice(0, sl);
    }
  }
  if (!QUALITY_RE.test(rest)) return null;
  return { root: m[1], acc: m[2], quality: rest, bass };
}

const NO_CHORD = /^(N\.?C\.?)$/i;

export function isChord(raw) {
  const s = normalizeChordInput(raw);
  if (!s) return false;
  return NO_CHORD.test(s) || parseChord(s) !== null;
}

function noteIndex(root, acc) {
  return (LETTER[root] + (acc === '#' ? 1 : acc === 'b' ? -1 : 0) + 12) % 12;
}

function mod12(n) {
  return ((n % 12) + 12) % 12;
}

/** Transpose κατά `steps` ημιτόνια. Με steps=0 η συγχορδία μένει όπως γράφτηκε. */
export function transposeChord(raw, steps, preferFlat) {
  if (!steps) return raw;
  const p = parseChord(normalizeChordInput(raw));
  if (!p) return raw;
  const names = preferFlat ? FLAT_NAMES : SHARP_NAMES;
  let out = names[mod12(noteIndex(p.root, p.acc) + steps)] + p.quality;
  if (p.bass) out += '/' + names[mod12(noteIndex(p.bass.root, p.bass.acc) + steps)];
  return out;
}

/** Εμφάνιση στη γραφή που διάλεξε ο χρήστης ('latin' ή 'greek'). */
export function displayChord(raw, notation) {
  if (notation !== 'greek') return raw;
  const p = parseChord(normalizeChordInput(raw));
  if (!p) return raw;
  let out = GREEK_OUT[p.root] + p.acc + p.quality;
  if (p.bass) out += '/' + GREEK_OUT[p.bass.root] + p.bass.acc;
  return out;
}

export function parseKey(key) {
  const p = parseChord(normalizeChordInput(key));
  if (!p) return null;
  const minor = /^(m(?!aj)|min|-)/.test(p.quality);
  return { index: noteIndex(p.root, p.acc), minor };
}

const FLAT_MAJOR = new Set([5, 10, 3, 8, 1, 6]); // F Bb Eb Ab Db Gb
const FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3]); // Dm Gm Cm Fm Bbm Ebm

/**
 * Αν θα γραφτούν ♭ ή ♯ μετά από transpose.
 * setting: 'auto' | 'sharp' | 'flat'.
 */
export function prefersFlat(key, steps, setting, chordsInSong = []) {
  if (setting === 'sharp') return false;
  if (setting === 'flat') return true;
  const k = key ? parseKey(key) : null;
  if (k) {
    const idx = mod12(k.index + steps);
    return k.minor ? FLAT_MINOR.has(idx) : FLAT_MAJOR.has(idx);
  }
  let flats = 0;
  let sharps = 0;
  for (const c of chordsInSong) {
    if (/^[A-G]b/.test(c)) flats++;
    if (/^[A-G]#/.test(c)) sharps++;
  }
  return flats > sharps;
}

/** Εκτίμηση τονικότητας: τα περισσότερα τραγούδια τελειώνουν στην τονική. */
export function guessKey(chords) {
  for (let i = chords.length - 1; i >= 0; i--) {
    const p = parseChord(normalizeChordInput(chords[i]));
    if (!p) continue;
    const minor = /^(m(?!aj)|min)/.test(p.quality);
    return p.root + p.acc + (minor ? 'm' : '');
  }
  return '';
}

export function transposeKey(key, steps, preferFlat) {
  if (!key) return '';
  return transposeChord(key, steps, preferFlat);
}
