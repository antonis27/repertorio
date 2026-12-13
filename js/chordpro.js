// ChordPro: ανάλυση/σειριοποίηση γραμμών, μεταδεδομένα, μετατροπή από "συγχορδίες πάνω από στίχους".
import { isChord, normalizeChordInput, transposeChord } from './chords.js';

const ALIASES = {
  t: 'title', st: 'subtitle', c: 'comment', ci: 'comment_italic', cb: 'comment_box',
  soc: 'start_of_chorus', eoc: 'end_of_chorus', sov: 'start_of_verse', eov: 'end_of_verse',
  sob: 'start_of_bridge', eob: 'end_of_bridge', sot: 'start_of_tab', eot: 'end_of_tab',
};

// Μεταδεδομένα που αποθηκεύονται σε πεδία του τραγουδιού και όχι στο κείμενο.
const META = {
  title: 'title', subtitle: 'artist', artist: 'artist', composer: 'composer', lyricist: 'lyricist',
  key: 'key', capo: 'capo', tempo: 'tempo', x_rhythm: 'rhythm', x_tags: 'tags',
  x_status: 'status', x_source: 'source', x_notes: 'notes',
};

export function parseLine(raw) {
  const t = raw.trim();
  if (/^\{.*\}$/.test(t)) {
    const m = /^\{\s*([^:}\s]+)\s*(?::\s*([\s\S]*?))?\s*\}$/.exec(t);
    if (m) {
      const name = m[1].toLowerCase();
      return { type: 'directive', name: ALIASES[name] || name, value: m[2] || '', raw };
    }
  }
  if (t.startsWith('#')) return { type: 'hash', raw };
  let text = '';
  const marks = [];
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '[') {
      const j = raw.indexOf(']', i + 1);
      if (j > i) {
        const inner = raw.slice(i + 1, j);
        if (inner.startsWith('*')) marks.push({ pos: text.length, kind: 'cue', value: inner.slice(1).trim() });
        else marks.push({ pos: text.length, kind: 'chord', value: inner.trim() });
        i = j + 1;
        continue;
      }
    }
    text += raw[i];
    i++;
  }
  return { type: 'lyric', text, marks };
}

const cleanValue = (v) => String(v).replace(/\[/g, '(').replace(/\]/g, ')').trim();

export function serializeLine(l) {
  if (l.type !== 'lyric') return l.raw;
  const marks = l.marks
    .map((m, idx) => ({ ...m, idx }))
    .sort((a, b) => a.pos - b.pos || a.idx - b.idx);
  let text = l.text;
  const maxPos = marks.reduce((mx, m) => Math.max(mx, m.pos), 0);
  if (maxPos > text.length) text = text.padEnd(maxPos, ' ');
  let out = '';
  let last = 0;
  for (const m of marks) {
    out += text.slice(last, m.pos);
    last = m.pos;
    out += m.kind === 'cue' ? `[*${cleanValue(m.value)}]` : `[${cleanValue(m.value)}]`;
  }
  out += text.slice(last);
  return out.replace(/\s+$/, '');
}

export const parseBody = (body) => String(body || '').split('\n').map(parseLine);
export const serializeBody = (lines) => lines.map(serializeLine).join('\n');

/**
 * Αλλάζει το κείμενο μιας γραμμής και μετακινεί τις συγχορδίες ώστε να μείνουν πάνω στις ίδιες λέξεις:
 * ό,τι είναι πριν από την αλλαγή μένει, ό,τι είναι μετά μετακινείται όσο μεγάλωσε/μίκρυνε το κείμενο.
 */
export function retextLine(line, text) {
  const old = line.text || '';
  let a = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a++;
  let b = 0;
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
  const tailStart = old.length - b;
  const delta = text.length - old.length;
  const marks = line.marks.map((m) => {
    let pos = m.pos;
    if (pos >= tailStart && (pos > a || a === tailStart)) pos += delta; // μετά την αλλαγή: ακολουθεί το κείμενο
    else if (pos > a) pos = a; // μέσα σε κείμενο που σβήστηκε: στην αρχή της αλλαγής
    return { ...m, pos: Math.max(0, Math.min(pos, text.length)) };
  });
  return { ...line, text, marks };
}

/**
 * Ορίζει τι μέρος είναι το κομμάτι (Κουπλέ, Ρεφρέν…). target: { start, head?, inline? } σε αριθμούς γραμμών.
 * Κενό name = αφαιρεί τον τίτλο. kind: 'chorus' | 'verse' | 'bridge' | άλλο.
 */
export function setPart(body, target, name, kind = '') {
  const lines = parseBody(body);
  const title = String(name || '').replace(/[{}\n]/g, '').trim();
  const { start, head = null, inline = null } = target;
  const note = () => parseLine(`{c: ${title}}`);
  // Πριν από τον τίτλο μπαίνει κενή γραμμή, ώστε και ένα δικό σου όνομα να ξεχωρίζει το κομμάτι.
  const gapBefore = (i) => {
    const prev = lines[i - 1];
    if (prev && !(prev.type === 'lyric' && !prev.text.trim() && !prev.marks.length)) lines.splice(i, 0, parseLine(''));
  };
  if (inline) {
    const [li, mi] = inline.split(':').map(Number);
    if (lines[li] && lines[li].marks && mi >= 0) lines[li].marks.splice(mi, 1);
  }
  const at = head != null ? lines[head] : null;
  if (at && at.type === 'directive' && /^start_of_/.test(at.name)) {
    const old = at.name.slice('start_of_'.length);
    const type = ['chorus', 'verse', 'bridge'].includes(kind) ? kind : old;
    let end = -1;
    for (let i = head + 1; i < lines.length; i++) {
      if (lines[i].type === 'directive' && lines[i].name === `end_of_${old}`) {
        end = i;
        break;
      }
    }
    if (title) {
      lines[head] = parseLine(`{start_of_${type}: ${title}}`);
      if (end >= 0) lines[end] = parseLine(`{end_of_${type}}`);
    } else {
      if (end >= 0) lines.splice(end, 1);
      lines.splice(head, 1);
    }
  } else if (at && at.type === 'directive') {
    if (title) {
      lines[head] = note();
      gapBefore(head);
    } else lines.splice(head, 1);
  } else if (title) {
    lines.splice(start, 0, note());
    gapBefore(start);
  }
  return serializeBody(lines);
}

/** Μεταφέρει μόνιμα όλες τις συγχορδίες του κειμένου κατά `steps` ημιτόνια (οι οδηγίες [*…] μένουν ίδιες). */
export function transposeBody(body, steps, preferFlat) {
  if (!steps || body == null) return body;
  return serializeBody(
    parseBody(body).map((l) =>
      l.type !== 'lyric' ? l : { ...l, marks: l.marks.map((m) => (m.kind === 'chord' ? { ...m, value: transposeChord(m.value, steps, preferFlat) } : m)) },
    ),
  );
}

export function collectChords(body) {
  const out = [];
  for (const l of parseBody(body)) {
    if (l.type !== 'lyric') continue;
    for (const m of l.marks) if (m.kind === 'chord') out.push(m.value);
  }
  return out;
}

export function uniqueChords(body) {
  return [...new Set(collectChords(body))];
}

export function findInvalidChords(body) {
  const bad = [];
  parseBody(body).forEach((l, li) => {
    if (l.type !== 'lyric') return;
    for (const m of l.marks) if (m.kind === 'chord' && !isChord(m.value)) bad.push({ line: li + 1, value: m.value });
  });
  return bad;
}

/** Μόνο το κείμενο των στίχων, για αναζήτηση. */
export function lyricsText(body) {
  return parseBody(body)
    .map((l) => (l.type === 'lyric' ? l.text : l.type === 'directive' ? l.value : ''))
    .join(' ');
}

function trimBlankLines(lines) {
  const out = [];
  let blanks = 0;
  for (const l of lines) {
    if (!l.trim()) {
      blanks++;
      if (blanks > 1) continue;
    } else blanks = 0;
    out.push(l);
  }
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out;
}

/** Διαβάζει ένα αρχείο ChordPro: μεταδεδομένα σε πεδία, το υπόλοιπο σε body. */
export function parseSongText(text) {
  const meta = {};
  const body = [];
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const l = parseLine(raw);
    if (l.type === 'directive' && META[l.name]) {
      const field = META[l.name];
      if (field === 'artist' && meta.artist) continue;
      meta[field] = field === 'notes' ? l.value.replace(/\\n/g, '\n') : l.value;
      continue;
    }
    body.push(raw.replace(/\s+$/, ''));
  }
  if (meta.tags) meta.tags = meta.tags.split(',').map((t) => t.trim()).filter(Boolean);
  if (meta.capo) meta.capo = parseInt(meta.capo, 10) || 0;
  return { meta, body: trimBlankLines(body).join('\n') };
}

export function songToChordPro(song) {
  const head = [];
  const add = (name, v) => {
    if (v !== undefined && v !== null && String(v).trim() !== '' && v !== 0) head.push(`{${name}: ${v}}`);
  };
  add('title', song.title);
  add('artist', song.artist);
  add('composer', song.composer);
  add('lyricist', song.lyricist);
  add('key', song.key);
  add('capo', song.capo);
  add('tempo', song.tempo);
  add('x_rhythm', song.rhythm);
  add('x_tags', (song.tags || []).join(', '));
  add('x_status', song.status);
  add('x_source', song.source);
  add('x_notes', (song.notes || '').replace(/\n/g, '\\n'));
  return head.join('\n') + '\n\n' + (song.body || '') + '\n';
}

// ---------- Μετατροπή από απλό κείμενο (συγχορδίες πάνω από στίχους) ----------

export function looksLikeChordPro(text) {
  if (/^\s*\{\s*(title|t|soc|sov|start_of_\w+|c|comment|key|artist)\s*[:}]/im.test(text)) return true;
  const re = /\[([^\]\n]{1,20})\]/g;
  let m;
  let n = 0;
  let ok = 0;
  while ((m = re.exec(text))) {
    n++;
    if (m[1].startsWith('*') || isChord(m[1])) ok++;
  }
  return ok >= 2 && ok >= n * 0.6;
}

function expandTabs(line) {
  let out = '';
  for (const ch of line) {
    if (ch === '\t') out += ' '.repeat(8 - (out.length % 8));
    else out += ch;
  }
  return out;
}

const REPEAT_RE = /^\(?(?:[x×]\s?\d+|\d+\s?[x×])\)?$/i;
const DECO_RE = /^[|\-–—.,:;%/()*~]+$/;

/** Αν η γραμμή είναι γραμμή συγχορδιών, επιστρέφει τα στοιχεία της με τη στήλη τους, αλλιώς null. */
export function classifyChordLine(line) {
  const items = [];
  let chords = 0;
  const re = /\S+/g;
  let m;
  let first = true;
  while ((m = re.exec(line))) {
    const tok = m[0];
    const col = m.index;
    const isFirst = first;
    first = false;
    if (isFirst && /^[^\s]{2,}:$/.test(tok) && !isChord(tok.slice(0, -1))) {
      items.push({ type: 'label', value: tok.slice(0, -1), col, len: tok.length });
      continue;
    }
    if (REPEAT_RE.test(tok)) {
      items.push({ type: 'repeat', value: tok.replace(/[()]/g, ''), col, len: tok.length });
      continue;
    }
    if (DECO_RE.test(tok)) {
      items.push({ type: 'deco', col, len: tok.length });
      continue;
    }
    let core = tok;
    let shift = 0;
    if (core.startsWith('(') && core.endsWith(')')) {
      core = core.slice(1, -1);
      shift = 1;
    }
    core = core.replace(/[,;]+$/, '');
    if (isChord(core)) {
      chords++;
      items.push({ type: 'chord', value: normalizeChordInput(core), col: col + shift, tokCol: col, len: tok.length });
    } else {
      return null;
    }
  }
  return chords > 0 ? items : null;
}

const SECTION_WORDS =
  /^(ρεφρ[εέ]ν|ρεφρα[ιί]ν|refrain|chorus|intro|εισαγωγ[ηή]|κουπλ[εέ]|verse|γ[εέ]φυρα|bridge|solo|σ[οό]λο|outro|τ[εέ]λος|φινάλε|ενδι[αά]μεσο|interlude)\b/i;

function sectionHeader(line) {
  const t = line.trim();
  let m = /^\[([^\]]{1,30})\]$/.exec(t);
  if (m && !isChord(m[1])) return m[1].trim();
  m = /^\(([^)]{1,30})\)$/.exec(t);
  if (m && SECTION_WORDS.test(m[1].trim())) return m[1].trim();
  if (t.length <= 30 && SECTION_WORDS.test(t) && !/[,.!;]\s*\S/.test(t)) return t.replace(/:$/, '');
  return null;
}

const escapeLyric = (s) => s.replace(/\[/g, '(').replace(/\]/g, ')').replace(/^(\s*)\{/, '$1(');

export function convertPlainText(text) {
  const src = String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[   ]/g, ' ')
    .split('\n')
    .map((l) => expandTabs(l).replace(/\s+$/, ''));
  const out = [];
  const stats = { chordLines: 0, chords: 0 };
  for (let i = 0; i < src.length; i++) {
    const line = src[i];
    const items = line.trim() ? classifyChordLine(line) : null;
    if (!items) {
      const sec = line.trim() ? sectionHeader(line) : null;
      out.push(sec ? `{c: ${sec}}` : escapeLyric(line));
      continue;
    }
    stats.chordLines++;
    const next = src[i + 1];
    const nextIsLyric = next !== undefined && next.trim() !== '' && !classifyChordLine(next) && !sectionHeader(next);
    const marks = [];
    let lyric;
    if (nextIsLyric) {
      lyric = escapeLyric(next);
      i++;
      for (const it of items) {
        if (it.type === 'chord') marks.push({ pos: it.col, kind: 'chord', value: it.value });
        else if (it.type === 'label') marks.push({ pos: it.col, kind: 'cue', value: it.value });
        else if (it.type === 'repeat') {
          // το «x2» πάει στο τέλος της λέξης, να μη σπάει τη λέξη στα δύο
          const sp = lyric.slice(it.col).search(/\s/);
          marks.push({ pos: it.col >= lyric.length ? it.col : sp < 0 ? lyric.length : it.col + sp, kind: 'cue', value: it.value });
        }
      }
    } else {
      // Γραμμή μόνο με συγχορδίες (εισαγωγή, ενδιάμεσο): η ετικέτα γίνεται οδηγία, τα διαχωριστικά (|) μένουν ως κείμενο.
      const chars = line.split('');
      for (const it of items) {
        if (it.type === 'chord' || it.type === 'repeat' || it.type === 'label') {
          for (let k = it.tokCol ?? it.col; k < (it.tokCol ?? it.col) + it.len; k++) chars[k] = ' ';
          if (it.type === 'chord') marks.push({ pos: it.col, kind: 'chord', value: it.value });
          else marks.push({ pos: it.col, kind: 'cue', value: it.value });
        }
      }
      lyric = escapeLyric(chars.join(''));
    }
    stats.chords += marks.filter((m) => m.kind === 'chord').length;
    out.push(serializeLine({ type: 'lyric', text: lyric, marks }));
  }
  return { body: trimBlankLines(out).join('\n'), stats };
}

/** Ενιαίο σημείο εισόδου για ό,τι επικολλάει ο χρήστης ή ανοίγει από αρχείο. */
export function importText(text) {
  if (looksLikeChordPro(text)) {
    const { meta, body } = parseSongText(text);
    const chords = collectChords(body);
    const lines = parseBody(body).filter((l) => l.type === 'lyric' && l.marks.some((m) => m.kind === 'chord')).length;
    return { mode: 'chordpro', meta, body, stats: { chordLines: lines, chords: chords.length } };
  }
  const { body, stats } = convertPlainText(text);
  return { mode: 'plain', meta: {}, body, stats };
}

/**
 * Σύγκριση με το πρωτότυπο της πηγής.
 * Επιστρέφει: marks (Set "γραμμή:σημάδι" που άλλαξαν), changed (γραμμές με αλλαγμένους στίχους),
 * removed (Map γραμμή → συγχορδίες/οδηγίες που αφαιρέθηκαν).
 */
export function computeCorrections(body, original) {
  const res = { marks: new Set(), changed: new Set(), removed: new Map() };
  if (original == null || original === body) return res;
  const cur = parseBody(body);
  const org = parseBody(original);
  const key = (l) => (l.type === 'lyric' ? 'L:' + l.text.replace(/\s+/g, ' ').trim() : 'D:' + l.raw.trim());
  const orgKeys = org.map(key);
  const used = new Set();
  let ptr = 0;
  cur.forEach((l, li) => {
    const k = key(l);
    let found = -1;
    for (let j = ptr; j < org.length && found < 0; j++) if (!used.has(j) && orgKeys[j] === k) found = j;
    for (let j = 0; j < ptr && found < 0; j++) if (!used.has(j) && orgKeys[j] === k) found = j;
    if (found < 0) {
      if (l.type === 'lyric') {
        if (l.text.trim() || l.marks.length) {
          res.changed.add(li);
          l.marks.forEach((_, mi) => res.marks.add(li + ':' + mi));
        }
      } else if (l.type === 'directive') res.changed.add(li);
      return;
    }
    used.add(found);
    ptr = found + 1;
    if (l.type !== 'lyric') return;
    const omarks = org[found].marks.map((m) => ({ ...m, hit: false }));
    l.marks.forEach((m, mi) => {
      const h = omarks.find((x) => !x.hit && x.kind === m.kind && x.pos === m.pos && x.value === m.value);
      if (h) h.hit = true;
      else res.marks.add(li + ':' + mi);
    });
    const rem = omarks.filter((x) => !x.hit);
    if (rem.length) res.removed.set(li, rem.map((x) => x.value));
  });
  return res;
}
