// Απόδοση τραγουδιού σε HTML: συγχορδίες πάνω από τις συλλαβές, οδηγίες, ενότητες, διορθώσεις.
import { parseBody } from './chordpro.js';
import { transposeChord, displayChord, isChord } from './chords.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Τι είδος μέρος είναι (για το χρώμα), από όνομα ή συντομογραφία. */
export function partKind(name) {
  const n = name.trim().toLowerCase().replace(/[.:]+$/, '');
  if (/^(r|ρ|ref|ρεφ|chorus|refrain|ρεφραιν|ρεφρέν|ρεφρεν)/.test(n)) return 'chorus';
  if (/^(c|v|κ|couple|couplet|verse|κουπλ|στροφ)/.test(n)) return 'verse';
  if (/^(b|γ|br|bridge|γεφυρ|γέφυρ)/.test(n)) return 'bridge';
  if (/^(i|ε|εισ|intro|εισαγ)/.test(n)) return 'intro';
  if (/^(s|σ|solo|σολο|σόλο|instr|οργαν)/.test(n)) return 'solo';
  if (/^(o|outro|τελ|φιναλ|φινάλ|end)/.test(n)) return 'outro';
  return 'other';
}

/** Λέξεις που δηλώνουν μέρος του τραγουδιού. */
export const SECTION_WORDS = /^(κουπλ|στροφ|ρεφρ|γέφυρ|γεφυρ|εισαγ|σόλο|σολο|φινάλ|φιναλ|τέλος|τελος|intro|verse|chorus|refrain|bridge|solo|outro|instrumental|οργανικ|pre[- ]?chorus|interlude)/i;

export const CUE_TYPES = [
  { id: 'sound', label: 'Ήχος', icon: '🎹' },
  { id: 'dyn', label: 'Δυναμική', icon: '📢' },
  { id: 'tempo', label: 'Tempo', icon: '⏱' },
  { id: 'note', label: 'Σημείωση', icon: '📝' },
];

/**
 * Οδηγία -> { type, text, icon, display, nord }.
 * Στο τέλος μιας οδηγίας μπορεί να υπάρχει ήχος του Nord: «Ήχος: Strings @B:12».
 * text = όπως γράφτηκε (για επεξεργασία), display = χωρίς το @B:12, nord = «B:12».
 */
export function parseCue(value) {
  const v = String(value || '');
  const m = /^(Ήχος|Δυναμική|Tempo|Σημείωση)\s*:\s*([\s\S]*)$/i.exec(v);
  let c;
  if (m) {
    const t = CUE_TYPES.find((x) => x.label.toLowerCase() === m[1].toLowerCase()) || CUE_TYPES[3];
    c = { type: t.id, text: m[2], icon: t.icon };
  } else if (/^[x×]\s?\d+$|^\d+\s?[x×]$/i.test(v.trim())) c = { type: 'repeat', text: v.trim(), icon: '🔁' };
  else c = { type: 'note', text: v, icon: '📝' };
  const n = /\s*@\s*([A-Pa-p])\s*[:.\-·]?\s*([1-5][1-5])\s*$/.exec(c.text);
  c.display = n ? c.text.slice(0, n.index) : c.text;
  c.nord = n ? `${n[1].toUpperCase()}:${n[2]}` : null;
  return c;
}

/** Το HTML μιας οδηγίας (πάνω από συλλαβή, σε γραμμή ή στον οδηγό). */
function cueInner(c) {
  return `${c.icon} ${esc(c.display)}${c.nord ? ` <span class="nord-tag">${esc(c.nord)}</span>` : ''}`;
}
const nordAttr = (c) => (c.nord ? ` data-nord="${esc(c.nord)}"` : '');

export function formatCue(typeId, text) {
  const t = CUE_TYPES.find((c) => c.id === typeId);
  if (!t || t.id === 'note') return text.trim();
  return `${t.label}: ${text.trim()}`;
}

const SECTION_LABELS = { chorus: 'Ρεφρέν', verse: 'Κουπλέ', bridge: 'Γέφυρα', tab: 'Ταμπλατούρα', intro: 'Εισαγωγή', solo: 'Σόλο' };

/**
 * opts: offset (ημιτόνια), preferFlat, notation, chords (bool), corrections (από computeCorrections)
 */
export function renderSheet(body, opts = {}) {
  const { offset = 0, preferFlat = false, notation = 'latin', chords = true, corrections = null } = opts;
  const lines = parseBody(body);
  let html = '';
  let inSection = false;
  // Διαστολές (|) σε γραμμές μόνο με συγχορδίες: φαίνονται μόνο στα τραγούδια που έχουν {x_bars}.
  const showBars = lines.some((l) => l.type === 'directive' && l.name === 'x_bars');
  const barsHtml = (str) =>
    (str.match(/\|\|:|:\|\||\|\||\|/g) || []).map((b) => `<span class="bar">${esc(b)}</span>`).join('');

  const chordLabel = (v) => displayChord(transposeChord(v, offset, preferFlat), notation);

  lines.forEach((l, li) => {
    if (l.type === 'hash') return;
    const changed = corrections && corrections.changed.has(li);
    if (l.type === 'directive') {
      const n = l.name;
      let m;
      if ((m = /^start_of_(\w+)$/.exec(n))) {
        if (inSection) html += '</div>';
        const label = l.value || SECTION_LABELS[m[1]] || m[1];
        html += `<div class="section sec-${esc(m[1])}"><div class="sec-label">${esc(label)}</div>`;
        inSection = true;
        return;
      }
      if (/^end_of_/.test(n)) {
        if (inSection) html += '</div>';
        inSection = false;
        return;
      }
      if (/^(comment|comment_italic|comment_box|highlight)$/.test(n)) {
        const c = parseCue(l.value);
        html += `<div class="cue-line cue-${c.type}${changed ? ' changed' : ''}${c.nord ? ' has-nord' : ''}" data-li="${li}"${nordAttr(c)}>${cueInner(c)}</div>`;
        return;
      }
      if (n === 'chorus') {
        html += `<div class="cue-line cue-note" data-li="${li}">↻ ${esc(l.value || 'Ρεφρέν')}</div>`;
      }
      return; // άγνωστες οδηγίες δεν εμφανίζονται (φαίνονται στο ChordPro)
    }

    const marks = l.marks.map((m, mi) => ({ ...m, mi })).filter((m) => chords || m.kind === 'cue');
    const removed = corrections && corrections.removed.get(li);
    const cls = ['line'];
    if (changed) cls.push('changed');
    const removedHtml = removed
      ? `<span class="removed" title="Αφαιρέθηκαν από το πρωτότυπο">${removed.map((r) => esc(chordLabel(r))).join(' ')}</span>`
      : '';

    if (!l.text.trim() && !marks.length) {
      html += `<div class="line empty" data-li="${li}">${removedHtml}</div>`;
      return;
    }
    if (!marks.length) {
      html += `<div class="${cls.join(' ')}" data-li="${li}"><span class="seg" data-start="0" data-end="${l.text.length}"><span class="ly">${esc(l.text)}</span></span>${removedHtml}</div>`;
      return;
    }

    cls.push('has-ch');
    // Χωρίς γράμματα/αριθμούς (μόνο κενά ή |): δείχνουμε μόνο τη σειρά των συγχορδιών.
    const chordOnly = !/[\p{L}\p{N}]/u.test(l.text);
    if (chordOnly) cls.push('chord-only');
    const bars = (str) => (showBars && chordOnly ? barsHtml(str) : '');
    const positions = [...new Set(marks.map((m) => Math.min(m.pos, l.text.length)))].sort((a, b) => a - b);
    let segs = '';
    if (positions[0] > 0) {
      segs += `<span class="seg" data-start="0" data-end="${positions[0]}"><span class="ch">${bars(l.text.slice(0, positions[0]))}</span><span class="ly">${esc(l.text.slice(0, positions[0]))}</span></span>`;
    }
    positions.forEach((p, k) => {
      const end = k + 1 < positions.length ? positions[k + 1] : l.text.length;
      const group = marks.filter((m) => Math.min(m.pos, l.text.length) === p);
      const mk = group
        .map((m) => {
          const corr = corrections && corrections.marks.has(li + ':' + m.mi) ? ' corrected' : '';
          if (m.kind === 'cue') {
            const c = parseCue(m.value);
            return `<span class="mk cue cue-${c.type}${corr}${c.nord ? ' has-nord' : ''}" data-li="${li}" data-mi="${m.mi}"${nordAttr(c)}>${cueInner(c)}</span>`;
          }
          const bad = isChord(m.value) ? '' : ' invalid';
          return `<span class="mk chord${corr}${bad}" data-li="${li}" data-mi="${m.mi}">${esc(chordLabel(m.value))}</span>`;
        })
        .join('');
      segs += `<span class="seg" data-start="${p}" data-end="${end}"><span class="ch">${mk}${bars(l.text.slice(p, end))}</span><span class="ly">${esc(l.text.slice(p, end))}</span></span>`;
    });
    html += `<div class="${cls.join(' ')}" data-li="${li}">${segs}${removedHtml}</div>`;
  });
  if (inSection) html += '</div>';
  return html || '<p class="muted">Το τραγούδι είναι κενό.</p>';
}

/**
 * Σύντομος οδηγός: μόνο οι συγχορδίες κάθε ενότητας (κουπλέ, ρεφρέν, γέφυρα…), χωρίς στίχους.
 * Κάθε γραμμή στίχου γίνεται μια ομάδα συγχορδιών. Ίδιες διαδοχικές γραμμές γίνονται «×2»,
 * και μια ενότητα ίδια με προηγούμενη γράφεται «= Κουπλέ 1».
 * opts: offset, preferFlat, notation
 */
export function renderGuide(body, opts = {}) {
  const { offset = 0, preferFlat = false, notation = 'latin' } = opts;
  const chordLabel = (v) => displayChord(transposeChord(v, offset, preferFlat), notation);
  const blocks = [];
  let cur = null;
  let inSection = false;
  let groupStart = null; // πρώτη γραμμή της τρέχουσας ομάδας (μετά από κενή)
  let li = -1;
  const newBlock = (title, kind = '', head = null) => {
    cur = { title, kind, rows: [], start: head ?? groupStart ?? li, head };
    blocks.push(cur);
    return cur;
  };

  for (const l of parseBody(body)) {
    li++;
    if (l.type === 'hash') continue;
    if (l.type === 'directive') groupStart = null;
    else if (!l.text.trim() && !l.marks.length) groupStart = null;
    else if (groupStart === null) groupStart = li;
    if (l.type === 'directive') {
      const n = l.name;
      let m;
      if ((m = /^start_of_(\w+)$/.exec(n))) {
        newBlock(l.value || SECTION_LABELS[m[1]] || m[1], m[1], li);
        inSection = true;
      } else if (/^end_of_/.test(n)) {
        cur = null;
        inSection = false;
      } else if (/^(comment|comment_italic|comment_box|highlight)$/.test(n)) {
        const c = parseCue(l.value);
        // απλό σχόλιο στην αρχή μιας ομάδας = τίτλος ενότητας (π.χ. «Ρεφρέν» από εισαγωγή κειμένου)
        const header = c.type === 'note' && !inSection;
        // «Ρεφρέν», «Κουπλέ»… ξεκινά νέο κομμάτι, ακόμα και χωρίς κενή γραμμή από πάνω
        if (header && cur && cur.rows.length && SECTION_WORDS.test(c.display.trim())) newBlock(c.display, 'label', li);
        else if (header && (!cur || (!cur.rows.length && !cur.title))) {
          if (cur) Object.assign(cur, { title: c.display, head: li, start: li });
          else newBlock(c.display, 'label', li);
        } else {
          (cur || newBlock('')).rows.push([{ cue: c }]);
        }
      } else if (n === 'chorus') {
        newBlock('↻ ' + (l.value || 'Ρεφρέν'), 'ref');
        cur = null;
      }
      continue;
    }
    const empty = !l.text.trim() && !l.marks.length;
    if (empty) {
      if (!inSection && cur && cur.rows.length) cur = null; // κενή γραμμή κλείνει την ομάδα
      continue;
    }
    const items = l.marks.map((mk) => (mk.kind === 'chord' ? { chord: chordLabel(mk.value), bad: !isChord(mk.value) } : { cue: parseCue(mk.value) }));
    if (!items.length) continue; // γραμμή μόνο με στίχο
    if (!cur) newBlock('');
    // «Intro:» μπροστά στις συγχορδίες της πρώτης γραμμής γίνεται τίτλος
    if (!cur.title && !cur.rows.length && items[0].cue && items[0].cue.type === 'note' && items.length > 1) {
      cur.title = items.shift().cue.display;
      cur.inline = `${li}:${l.marks.findIndex((mk) => mk.kind === 'cue')}`;
    }
    cur.rows.push(items);
  }

  const sig = (rows) => JSON.stringify(rows.map((r) => r.map((x) => x.chord || '')));
  const seen = [];
  let html = '';
  for (const b of blocks) {
    const kind = b.title && b.kind !== 'ref' ? partKind(b.title) : 'other';
    const colorCls = kind !== 'other' ? ` g-k-${kind}` : '';
    const where = `data-start="${b.start}"${b.head != null ? ` data-head="${b.head}"` : ''}${b.inline ? ` data-inline="${b.inline}"` : ''}`;
    if (!b.rows.length) {
      if (b.kind === 'ref' || b.kind === 'label') html += `<div class="g-block g-ref${colorCls}"${b.kind === 'ref' ? '' : ` ${where}`}><div class="g-title">${esc(b.title)}</div></div>`;
      continue;
    }
    const s = sig(b.rows);
    const chordCount = b.rows.flat().filter((x) => x.chord).length;
    const twin = chordCount >= 2 ? seen.find((x) => x.sig === s && x.title) : null;
    const kindCls = b.kind && b.kind !== 'label' ? ` sec-${esc(b.kind)}` : '';
    if (twin && b.title) {
      html += `<div class="g-block g-same${kindCls}${colorCls}" ${where}><span class="g-title">${esc(b.title)}</span> <span class="muted">= ${esc(twin.title)}</span></div>`;
      continue;
    }
    seen.push({ sig: s, title: b.title });
    const rowHtml = compressRows(b.rows)
      .map(({ rows, n }) => {
        const inner = rows.map(rowToHtml).join('');
        if (n === 1) return inner;
        if (rows.length === 1) return inner.replace(/<\/span>$/, ` <span class="g-rep">×${n}</span></span>`);
        return `<span class="g-grp"><span class="g-bar">‖:</span>${inner}<span class="g-bar">:‖</span> <span class="g-rep">×${n}</span></span>`;
      })
      .join('');
    html += `<div class="g-block${kindCls}${colorCls}" ${where}>${b.title ? `<div class="g-title">${esc(b.title)}</div>` : ''}<div class="g-rows">${rowHtml}</div></div>`;
  }
  return html || '<p class="muted">Δεν υπάρχουν συγχορδίες σε αυτό το τραγούδι.</p>';
}

function rowToHtml(items) {
  return `<span class="g-row">${items
    .map((x) =>
      x.chord
        ? `<b class="g-ch${x.bad ? ' invalid' : ''}">${esc(x.chord)}</b>`
        : `<span class="mk cue cue-${x.cue.type}${x.cue.nord ? ' has-nord' : ''}"${nordAttr(x.cue)}>${cueInner(x.cue)}</span>`,
    )
    .join(' ')}</span>`;
}

/** Βρίσκει επαναλήψεις 1–4 διαδοχικών γραμμών: [A,B,A,B,C] -> [{rows:[A,B], n:2}, {rows:[C], n:1}] */
function compressRows(rows) {
  const keys = rows.map((r) => JSON.stringify(r));
  const out = [];
  let i = 0;
  while (i < rows.length) {
    let best = { p: 1, n: 1 };
    for (let p = 1; p <= 4 && i + 2 * p <= rows.length; p++) {
      let n = 1;
      while (i + (n + 1) * p <= rows.length && keys.slice(i + n * p, i + (n + 1) * p).join() === keys.slice(i, i + p).join()) n++;
      if (n > 1 && p * n > best.p * best.n) best = { p, n };
    }
    out.push({ rows: rows.slice(i, i + best.p), n: best.n });
    i += best.p * best.n;
  }
  return out;
}
