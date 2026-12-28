import { canHear, hear } from './recognizer';

/** Opened in the browser when the user chose that Chrome listens for the overlay: it hears the microphone and gives the
 *  words to the app on this computer (src-tauri/src/overlay.rs), which does with them what it does with its own. */
const q = new URLSearchParams(location.search), key = q.get('k') ?? '', id = q.get('u') === 'id';
const say = (en: string, inId: string) => (id ? inId : en);
const at = (name: string) => document.getElementById(name)!;
const show = (title: string, note: string, button = '') => { at('title').textContent = title; at('note').textContent = note; at('again').textContent = button; at('again').hidden = !button; };
document.documentElement.lang = id ? 'id' : 'en';

const TAGS: Record<string, string> = { en: 'en-US', id: 'id-ID', ja: 'ja-JP', ko: 'ko-KR', zh: 'cmn-Hans-CN', es: 'es-ES', pt: 'pt-BR', fr: 'fr-FR', de: 'de-DE', ru: 'ru-RU', ar: 'ar-SA' };
let lang = '', stop: (() => void) | null = null, failed = false;
let said: string[] = [], open = '', told = '', busy = false, lastAt = 0, missed = 0;

const quiet = () => { stop?.(); stop = null; lang = ''; };
const begin = (to: string) => {
  quiet();
  lang = to;
  failed = false;
  show(say('Starting…', 'Menyiapkan…'), say('Allow the microphone when the browser asks.', 'Izinkan mikrofon saat browser bertanya.'));
  stop = hear(TAGS[to] ?? to, {
    listening: () => show(say('Listening for your overlay', 'Mendengarkan untuk overlay-mu'), say('Leave this tab open while you speak. The sound goes to the maker of this browser, not to us.', 'Biarkan tab ini terbuka selama kamu bicara. Suaranya diolah pembuat browser ini, bukan kami.')),
    words: (over, now) => { said.push(...over); open = now; at('said').textContent = now || over[over.length - 1] || ''; void give(); },
    failed: (why) => {
      failed = true;
      show(say('The microphone cannot be used', 'Mikrofonnya tidak bisa dipakai'), why === 'audio-capture' ? say('No microphone was found.', 'Tidak ada mikrofon yang ditemukan.') : say('Allow it beside the address of this page, then try again.', 'Izinkan di sebelah alamat halaman ini, lalu coba lagi.'), say('Try again', 'Coba lagi'));
    },
  });
};

/** One message at a time, in order; what comes meanwhile goes with the next. An empty one says that this page is still here. */
async function give(): Promise<void> {
  const text = `${said.length} ${open}`;
  if (busy || (text === told && !said.length && Date.now() - lastAt < 4000)) return;
  busy = true;
  const over = said;
  said = [];
  told = `0 ${open}`;
  try {
    const r = await fetch(`/heard?k=${encodeURIComponent(key)}`, { method: 'POST', body: JSON.stringify({ said: over.map((s) => s.slice(0, 1000)).slice(-8), open: open.slice(-1000), works: stop !== null && !failed }) });
    if (!r.ok) throw r.status;
    missed = 0;
    lastAt = Date.now();
    const wants = ((await r.json()) as { lang: string }).lang;
    if (wants !== lang && !failed) begin(wants);
  } catch {
    // Off for a moment when a choice is changed; off for good a few seconds later.
    said = [...over, ...said].slice(-8);
    if (++missed === 4) { quiet(); said = []; show(say('The overlay is off', 'Overlay-nya mati'), say('Switch it on in VibeTranslate. This page goes on by itself, or you can close it.', 'Nyalakan di VibeTranslate. Halaman ini lanjut sendiri, atau boleh ditutup.')); at('said').textContent = ''; }
  } finally {
    busy = false;
  }
  if (said.length && !missed) void give();
}

at('again').onclick = () => { const l = lang; begin(l); };
if (canHear()) { void give(); setInterval(() => void give(), 1500); }
else show(say('This browser cannot listen', 'Browser ini tidak bisa mendengarkan'), say('Open the address of this page in Google Chrome or Microsoft Edge.', 'Buka alamat halaman ini di Google Chrome atau Microsoft Edge.'));
