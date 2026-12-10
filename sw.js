// Service worker: η εφαρμογή ανοίγει και χωρίς internet (π.χ. στην πρόβα).
// Πρώτα δίκτυο (για να παίρνεις πάντα την τελευταία έκδοση), αλλιώς από την cache της συσκευής.
const CACHE = 'repertorio-v12';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/style.css',
  'js/app.js', 'js/db.js', 'js/sync.js', 'js/config.js', 'js/form.js', 'js/gdrive.js', 'js/midi.js', 'js/share.js', 'js/chords.js', 'js/chordpro.js', 'js/render.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Με αδύναμο σήμα ή Wi-Fi μαγαζιού που δεν βγάζει internet, το δίκτυο μπορεί να «κρεμάει».
// Μετά από 3 δευτερόλεπτα ανοίγει από τη συσκευή, και η νέα έκδοση (αν έρθει) μένει για την επόμενη φορά.
const NET_WAIT = 3000;
// Μόλις φανεί ότι το δίκτυο δεν απαντάει, για λίγο όλα τα αρχεία έρχονται κατευθείαν από τη συσκευή
// (αλλιώς κάθε αρχείο θα περίμενε 3 δευτερόλεπτα με τη σειρά του).
const OFFLINE_FOR = 30000;
let offlineUntil = 0;

function fromCache(req) {
  return caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html'));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (Date.now() < offlineUntil) {
    e.respondWith(fromCache(req).then((r) => r || fetch(req)));
    return;
  }
  let saved = Promise.resolve();
  const net = fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      saved = caches.open(CACHE).then((c) => c.put(req, copy));
    }
    return res;
  });
  e.waitUntil(net.then(() => saved, () => {}).catch(() => {}));
  e.respondWith(
    new Promise((resolve) => {
      let done = false;
      const finish = (r) => { if (!done && r) { done = true; resolve(r); } };
      const timer = setTimeout(() => {
        offlineUntil = Date.now() + OFFLINE_FOR;
        fromCache(req).then(finish);
      }, NET_WAIT);
      net.then((res) => { clearTimeout(timer); offlineUntil = 0; finish(res); })
        .catch(() => {
          clearTimeout(timer);
          offlineUntil = Date.now() + OFFLINE_FOR;
          fromCache(req).then((r) => finish(r || Response.error()));
        });
    }),
  );
});
