// Κοινοποίηση από άλλη εφαρμογή (Android: «Κοινοποίηση → Ρεπερτόριο»).
// Το manifest δηλώνει share_target με GET, οπότε τα δεδομένα έρχονται ως ?title=…&text=…&url=…

const URL_RE = /^https?:\/\/\S+$/i;
// Τα εισαγωγικά που βάζει ο Chrome γύρω από επιλεγμένο κείμενο.
const QUOTES = [['"', '"'], ['“', '”'], ['«', '»'], ['„', '“']];

/** Καθαρίζει το link: βγάζει το «#:~:text=…» που προσθέτει ο Chrome για να δείχνει την επιλογή. */
export function cleanUrl(u) {
  return (u || '').trim().replace(/#:~:text=.*$/, '');
}

/** Ο τίτλος της σελίδας χωρίς το όνομα του site στο τέλος. */
export function cleanTitle(t) {
  return (t || '')
    .trim()
    .replace(/\s*[|\-–—:]\s*(www\.)?kithara\.gr\b.*$/i, '')
    .replace(/^(www\.)?kithara\.gr\s*[|\-–—:]\s*/i, '')
    .trim();
}

/**
 * Διαβάζει ό,τι κοινοποιήθηκε. Επιστρέφει null αν η σελίδα δεν άνοιξε από κοινοποίηση.
 * @returns {{ text: string, title: string, source: string } | null}
 */
export function readShared(search) {
  const q = new URLSearchParams(search || '');
  if (!q.has('text') && !q.has('url') && !q.has('title')) return null;
  let text = (q.get('text') || '').replace(/\r\n?/g, '\n');
  let source = cleanUrl(q.get('url'));

  // Ο Chrome συχνά βάζει το link στην τελευταία γραμμή του κειμένου.
  const lines = text.replace(/\s+$/, '').split('\n');
  while (lines.length && URL_RE.test(lines[lines.length - 1].trim())) {
    const u = cleanUrl(lines.pop());
    if (!source) source = u;
  }
  text = lines.join('\n');
  // Μόνο το link ως κείμενο (κοινοποίηση ολόκληρης σελίδας).
  if (URL_RE.test(text.trim())) {
    if (!source) source = cleanUrl(text);
    text = '';
  }
  // Εισαγωγικά γύρω από όλο το κείμενο.
  const t = text.replace(/^\s*\n/, '').replace(/\s+$/, '');
  for (const [a, b] of QUOTES) {
    if (t.length > 1 && t.startsWith(a) && t.endsWith(b)) {
      text = t.slice(a.length, t.length - b.length);
      break;
    }
  }
  // Κενές γραμμές στην αρχή και στο τέλος φεύγουν· τα κενά μέσα στις γραμμές μένουν (κρατάνε τη θέση των συγχορδιών).
  text = text.replace(/^(\s*\n)+/, '').replace(/\s+$/, '');
  return { text, title: cleanTitle(q.get('title')), source };
}
