/* ==========================================================================
   SW.JS – VAKTEN I DØRA
   ==========================================================================
   Dette er en «service worker», et lite program som sitter mellom nettleseren
   og nettet. Alle filene på GitHub er kryptert. Når siden ber om for eksempel
   inne/bilder-1/fang.jpg, gjør vakten dette:

     1. Finner nøkkelen, som ble lagret da riktig passord ble skrevet inn.
     2. Slår opp i innholdslista hvilken kryptert fil bildet ligger i.
     3. Henter fila, dekrypterer den i minnet og gir den til siden.

   Uten nøkkel får du bare innloggingssiden.
   ========================================================================== */

const ROT = new URL('./', self.location).href; // adressen til mappa siden ligger i
const INNE = ROT + 'inne/';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Nøkkelen ligger i nettleserens egen database (IndexedDB). Den kan brukes,
// men ikke leses ut som tekst.
const hentNokkel = () =>
  new Promise((ferdig) => {
    const db = indexedDB.open('kanal-runar', 1);
    db.onupgradeneeded = () => db.result.createObjectStore('laas');
    db.onerror = () => ferdig(null);
    db.onsuccess = () => {
      const svar = db.result.transaction('laas').objectStore('laas').get('nokkel');
      svar.onerror = () => ferdig(null);
      svar.onsuccess = () => {
        db.result.close();
        const n = svar.result;
        ferdig(n && n.utloper > Date.now() ? n.nokkel : null);
      };
    };
  });

// De første 12 bytene i hver fil er startverdien (IV). Resten er innholdet.
const dekrypter = async (nokkel, data) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, nokkel, data.slice(12));

const hentLaast = async (nokkel, fil, valg) => {
  const svar = await fetch(ROT + fil, valg);
  if (!svar.ok) throw new Error(`${fil}: ${svar.status}`);
  return dekrypter(nokkel, await svar.arrayBuffer());
};

let liste; // innholdslista: { 'bilder-1/fang.jpg': ['laast-3/ab12….laas', 'image/jpeg'] }
const hentListe = async (nokkel, paaNytt) => {
  if (paaNytt || !liste) {
    liste = hentLaast(nokkel, 'innhold.laas', { cache: 'no-cache' }).then((d) => JSON.parse(new TextDecoder().decode(d)));
    liste.catch(() => (liste = null));
  }
  return liste;
};

// Film og lyd hentes i mange små biter. Vi husker de siste filene, så de ikke
// må dekrypteres på nytt for hver bit.
const husket = new Map();
const hentFil = (nokkel, fil) => {
  if (husket.has(fil)) return husket.get(fil);
  const data = hentLaast(nokkel, fil);
  husket.set(fil, data);
  data.catch(() => husket.delete(fil));
  if (husket.size > 4) husket.delete(husket.keys().next().value);
  return data;
};

async function svar(foresporsel) {
  const nokkel = await hentNokkel();
  const tilDora = () => (foresporsel.mode === 'navigate' ? Response.redirect(ROT) : new Response('Låst', { status: 403 }));
  if (!nokkel) {
    liste = null;
    husket.clear();
    return tilDora();
  }
  const sti = decodeURIComponent(new URL(foresporsel.url).pathname.slice(new URL(INNE).pathname.length)) || 'index.html';
  let post;
  try {
    post = (await hentListe(nokkel, foresporsel.mode === 'navigate'))[sti];
  } catch {
    return tilDora(); // passordet er byttet, eller nettet er borte
  }
  if (!post) return new Response('Fant ikke ' + sti, { status: 404 });

  const [fil, type] = post;
  const spiller = /^(audio|video)/.test(type);
  const data = await (spiller ? hentFil(nokkel, fil) : hentLaast(nokkel, fil));
  const hode = { 'Content-Type': type, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };

  // «Range» betyr at spilleren bare vil ha en bit, for eksempel når du spoler.
  const bit = /^bytes=(\d*)-(\d*)$/.exec(foresporsel.headers.get('range') || '');
  if (bit && (bit[1] || bit[2])) {
    const slutt = bit[1] && bit[2] ? Math.min(Number(bit[2]), data.byteLength - 1) : data.byteLength - 1;
    const start = bit[1] ? Number(bit[1]) : Math.max(0, data.byteLength - Number(bit[2]));
    if (start > slutt) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${data.byteLength}` } });
    return new Response(data.slice(start, slutt + 1), {
      status: 206,
      headers: { ...hode, 'Content-Range': `bytes ${start}-${slutt}/${data.byteLength}`, 'Content-Length': String(slutt - start + 1) },
    });
  }
  return new Response(data, { headers: { ...hode, 'Content-Length': String(data.byteLength) } });
}

self.addEventListener('fetch', (e) => {
  if (e.request.method === 'GET' && e.request.url.startsWith(INNE)) {
    e.respondWith(svar(e.request).catch(() => new Response('Fikk ikke hentet fila', { status: 503 })));
  }
});
