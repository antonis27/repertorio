// Η «δομή» ενός τραγουδιού: ένας χάρτης σαν «Κουπλέ → Ρεφρέν ×2 → Κουπλέ → Γέφυρα».
// Ο χρήστης τη γράφει ελεύθερα (π.χ. «C -> R x2 -> C -> B» ή «Κ Ρ×2 Κ Γ»), ή την προτείνει η εφαρμογή από τα μέρη του τραγουδιού.
import { parseBody } from './chordpro.js';
import { parseCue, esc } from './render.js';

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

/** «C -> R x2 -> C ->B» → [{name:'C',n:1},{name:'R',n:2},{name:'C',n:1},{name:'B',n:1}] */
export function parseForm(text) {
  const src = String(text || '').trim();
  if (!src) return [];
  const parts = /->|→|⇒|>|,|\||–|—|\n/.test(src) ? src.split(/\s*(?:->|→|⇒|>|,|\||–|—|\n)\s*/) : src.split(/\s+/);
  const out = [];
  for (const raw of parts) {
    let t = raw.trim();
    if (!t) continue;
    let n = 1;
    let m = /\s*[x×χ*]\s*(\d+)$/i.exec(t) || /^(\d+)\s*[x×χ*]\s*/i.exec(t);
    if (m) {
      n = +m[1];
      t = t.replace(m[0], '').trim();
    }
    if (!t) {
      // σκέτο «x2» μόνο του: διπλασιάζει το προηγούμενο
      if (out.length) out[out.length - 1].n *= n;
      continue;
    }
    out.push({ name: t, n: Math.max(1, Math.min(n, 99)) });
  }
  return out;
}

export function formatForm(parts) {
  return parts.map((p) => (p.n > 1 ? `${p.name} ×${p.n}` : p.name)).join(' → ');
}

const SECTION_WORDS = /^(κουπλ|στροφ|ρεφρ|γέφυρ|γεφυρ|εισαγ|σόλο|σολο|φινάλ|φιναλ|τέλος|τελος|intro|verse|chorus|refrain|bridge|solo|outro|instrumental|οργανικ|pre[- ]?chorus|interlude)/i;
const SECTION_LABELS = { chorus: 'Ρεφρέν', verse: 'Κουπλέ', bridge: 'Γέφυρα', intro: 'Εισαγωγή', solo: 'Σόλο', tab: 'Ταμπλατούρα' };

/** Πρόταση δομής από τα μέρη του τραγουδιού ({soc}, {c: Ρεφρέν}, «Κουπλέ:» κλπ.). Κενό αν δεν βρεθούν. */
export function suggestForm(body) {
  const names = [];
  const add = (name) => {
    const nm = String(name || '').trim().replace(/[:.]+$/, '').replace(/\s*\(?\s*[x×χ]\s*\d+\s*\)?$/i, '');
    if (nm) names.push(nm);
  };
  for (const l of parseBody(body || '')) {
    if (l.type === 'directive') {
      const m = /^start_of_(\w+)$/.exec(l.name);
      if (m && m[1] !== 'tab' && m[1] !== 'grid') add(l.value || SECTION_LABELS[m[1]] || m[1]);
      else if (l.name === 'chorus') add(l.value || 'Ρεφρέν');
      else if (/^(comment|comment_italic|comment_box|highlight)$/.test(l.name)) {
        const c = parseCue(l.value);
        if (SECTION_WORDS.test(c.display.trim())) add(c.display);
      }
      continue;
    }
    if (l.type !== 'lyric') continue;
    // «Ρεφρέν:» σαν σκέτο κείμενο σε γραμμή
    const t = (l.text || '').trim();
    if (t && t.length < 30 && SECTION_WORDS.test(t) && (/:$/.test(t) || t.split(/\s+/).length <= 3) && !l.marks.some((m) => m.kind === 'chord')) add(t);
  }
  const parts = [];
  for (const nm of names) {
    const last = parts[parts.length - 1];
    if (last && last.name.toLowerCase() === nm.toLowerCase()) last.n++;
    else parts.push({ name: nm, n: 1 });
  }
  return parts.length >= 2 ? formatForm(parts) : '';
}

/** Η λωρίδα με τα μέρη, για πάνω από το τραγούδι. */
export function formStripHtml(text, attrs = '') {
  const parts = parseForm(text);
  if (!parts.length) return '';
  return `<div class="form-strip" ${attrs}>${parts
    .map(
      (p, i) =>
        `${i ? '<span class="fs-arrow">→</span>' : ''}<span class="fs-part fs-${partKind(p.name)}">${esc(p.name)}${p.n > 1 ? `<b class="fs-n">×${p.n}</b>` : ''}</span>`,
    )
    .join('')}</div>`;
}
