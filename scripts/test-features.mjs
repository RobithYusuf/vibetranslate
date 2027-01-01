// Small rules of the newer features, without the app: `node scripts/test-features.mjs`
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// vite's own, so nothing has to be installed for this
const { transformSync } = createRequire(createRequire(import.meta.url).resolve('vite'))('esbuild');
const src = fileURLToPath(new URL('../src/', import.meta.url));
registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('@tauri-apps/')) return { url: 'data:text/javascript,export const invoke=async(...a)=>globalThis.tauri?.(...a);export const listen=async()=>()=>{};export const fetch=globalThis.fetch;export const getVersion=async()=>"1.0.0";', shortCircuit: true };
    // Nothing goes out from here: the package sends with a client of its own in Node.
    if (name === 'openai') return { url: 'data:text/javascript,export default class OpenAI { static APIError = class extends Error {}; constructor(o) { this.o = o; } chat = { completions: { create: async (body) => globalThis.answer(this.o, body) } }; }', shortCircuit: true };
    const path = name.startsWith('@/') ? join(src, name.slice(2)) : name.startsWith('.') && context.parentURL?.startsWith('file:') && context.parentURL.includes('/src/') ? fileURLToPath(new URL(name, context.parentURL)) : null;
    if (!path) return next(name, context);
    const file = [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((p) => existsSync(p) && /\.\w+$/.test(p));
    return file ? { url: pathToFileURL(file).href, shortCircuit: true } : next(name, context);
  },
  load(url, context, next) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: transformSync(readFileSync(fileURLToPath(url), 'utf8'), { loader: 'ts', format: 'esm', define: { 'import.meta.env': '{}' } }).code };
  },
});
globalThis.fetch = async () => { throw new Error('no internet in this test'); };
const load = (p) => import(pathToFileURL(join(src, p)).href);
let n = 0;
const is = (got, want, what) => { assert.deepEqual(got, want, what); n += 1; };

// ---- what a model adds by itself is taken out, what the text has is kept
{
  const { asWritten } = await load('utils/asWritten.ts');
  const steps = '1. Buka Tentang → Cek update.\n2. Buka Shortcut, lalu pilih Pilih area.';
  for (const [source, result, want, what] of [
    [steps, '1. Open **About** → **Check for updates**.\n\n2. Open **Shortcuts**, then choose **Select Area**.', '1. Open About → Check for updates.\n2. Open Shortcuts, then choose Select Area.', 'bold, and an empty line between two lines'],
    ['Tekan tombol simpan.', 'Press the *Save* button, or `Enter`.', 'Press the Save button, or Enter.', 'italics and code'],
    ['Catatan\nbeli roti', '## Notes\nbuy bread', 'Notes\nbuy bread', 'a heading'],
    ['harga lama', '~~old price~~', 'old price', 'struck out'],
    ['Halo, apa kabar?', '"Hello, how are you?"', 'Hello, how are you?', 'quotation marks around the whole'],
    ['Halo, apa kabar?', '“Hello, how are you?”', 'Hello, how are you?', 'curly ones too'],
    ['Halo semuanya', 'Here is the translation:\n\nHello everyone', 'Hello everyone', 'a line before it'],
    ['Halo semuanya', 'Translation: Hello everyone', 'Hello everyone', 'on the same line'],
    ['Hello everyone', 'Berikut terjemahannya:\nHalo semuanya', 'Halo semuanya', 'in Indonesian'],
    ['Halo semuanya', 'Hello everyone\n\n(Note: "semuanya" can also mean "all of you".)', 'Hello everyone', 'a note after it'],
    ['Halo', '<text>\nHello\n</text>', 'Hello', 'the tags it was wrapped in'],
    ['Halo', '<think>The user says halo.</think>\n\nHello', 'Hello', 'its thoughts'],
    ['Halo', '```\nHello\n```', 'Hello', 'a frame for programs'],
    ['Tom dan Jerry', 'Tom &amp; Jerry &quot;live&quot;', 'Tom & Jerry "live"', 'signs of a web page'],
    ['baris satu\nbaris dua', 'line one<br>line two', 'line one\nline two', 'its line breaks'],
    ['harga 5 bintang', 'price 5 \\* stars', 'price 5 * stars', 'a backslash before a sign'],
    ['teman-teman jam 9 pagi', 'e\u2011mail at 9\u202fam', 'e-mail at 9 am', 'hyphens and spaces no keyboard has'],
    ['Pilih "Pilih area". Kamu perlu ubah.\nSelesai', 'Choose “Select area”. You’ll need to change it.  \nDone', 'Choose "Select area". You\'ll need to change it.\nDone', 'curly quotation marks, and spaces at the end of a line'],
    ['halo dunia', 'hel\u200blo world\ufeff', 'hello world', 'characters nobody sees'],
    ['Nama | Harga\nRoti | 5000', '| Name | Price |\n|---|---|\n| Bread | 5000 |', 'Name | Price\nBread | 5000', 'a frame around a table'],
    ['• roti\n• susu', '- bread\n- milk', '• bread\n• milk', 'other bullets'],
    ['1) roti\n2) susu', '1. bread\n2. milk', '1) bread\n2) milk', 'other numbers'],
    ['Halo.\n\nApa kabar?', 'Hello.\nHow are you?', 'Hello.\n\nHow are you?', 'an empty line that got lost'],
    ['satu\n  dua\n  tiga', 'one\ntwo\nthree', 'one\n  two\n  three', 'the indent'],
    ['halo ', 'hello', 'hello ', 'the space that was selected with the word'],
    ['baris pertama\n', 'first line', 'first line\n', 'the end of a line that was selected with it'],
  ]) is(asWritten(source, result, 'en'), want, what);
  // Nothing to take out: not a letter is changed.
  for (const [source, result, what] of [
    ['Buka **Tentang** dulu.', 'Open **About** first.', 'Markdown keeps its marks'],
    ['# Judul\n\n- [ ] satu\n- [x] dua', '# Title\n\n- [ ] one\n- [x] two', 'headings and boxes too'],
    ['luas = p * l * 2', 'area = p * l * 2', 'a multiplication'],
    ['panggil __init__ dan snake_case_name', 'call __init__ and snake_case_name', 'names in a program'],
    ['"Halo," katanya', '"Hello," they said', 'a quotation'],
    ['Katanya halo', 'They said "hello" and "bye"', 'quotation marks that belong inside'],
    ['Masalahnya, aku telat', 'Here\'s the thing: I\'m late', 'a colon that was meant'],
    ['Terjemahannya: halo', 'The translation: hello', 'a text about a translation'],
    ['Hasil terjemahan ini bagus', 'This translation: good', 'also without a colon before'],
    ['NB bawa payung', 'Note: bring an umbrella', 'a note that was meant'],
    ['pakai &amp; di HTML', 'use &amp; in HTML', 'signs that were there'],
    ['jalankan `npm i` dulu', 'run `npm i` first', 'code that was there'],
    ['keluarga 👨‍👩‍👧', 'family 👨‍👩‍👧', 'emoji made of several'],
    ['daftar: roti, susu', 'list:\n* bread\n* milk', 'a list stays a list'],
    ['Satu paragraf panjang yang dibagi.', 'One long paragraph\n\nthat was divided.', 'more lines than before: left alone'],
  ]) is(asWritten(source, result, 'en'), result, what);
  is(asWritten('Dia bilang "halo"', 'Er sagte „hallo“', 'de'), 'Er sagte „hallo“', 'German has its own quotation marks');
  is(asWritten('Dia bilang "halo"', '他说“你好”', 'zh'), '他说“你好”', 'so has Chinese');
  is(asWritten('他说"你好"吧', '他说：“你好！”'), '他说：“你好！”', 'also when it is only improved');
  is(asWritten('Katanya “halo” ’kan', 'They said “hello” didn’t they', 'en'), 'They said “hello” didn’t they', 'curly ones that were there stay');
  is(asWritten('Is it true?', 'Est-ce vrai\u202f?', 'fr'), 'Est-ce vrai\u202f?', 'French has such spaces');
  is(asWritten('halo', '', 'en'), '', 'nothing stays nothing');
  for (const [source, result] of [[steps, '1. A **b**.\n\n2. C'], ['halo ', '"hello"']]) is(asWritten(source, asWritten(source, result)), asWritten(source, result), 'done twice, the same');

  // Read in the popup, Markdown looks as it is meant.
  const { inline } = await load('utils/inline.ts'), { readable } = await load('utils/readable.ts');
  is(inline('Open **About**, run `npm i`, see [the guide](https://contoh.id/a) *now*.'), [{ text: 'Open ' }, { text: 'About', as: 'bold' }, { text: ', run ' }, { text: 'npm i', as: 'code' }, { text: ', see ' }, { text: 'the guide' }, { text: ' ' }, { text: 'now', as: 'italic' }, { text: '.' }], 'bold, code, a link and italics');
  is(inline('2 ** 3 ** 4 and 2 * 3 * 4'), [{ text: '2 ** 3 ** 4 and 2 * 3 * 4' }], 'sums are none of it');
  is(readable('# Judul\n\nIsi.\n\n> kutipan\n> lagi\n\n---\n\n- [ ] satu\n- [x] dua\n\n```js\nconst a = 1;\n# b\n```').map((b) => [b.kind, b.text ?? b.items?.map((i) => i.mark).join('')]), [['heading', 'Judul'], ['text', 'Isi.'], ['quote', 'kutipan\nlagi'], ['rule', undefined], ['list', '☐☑'], ['code', 'const a = 1;\n# b']], 'headings, quotes, rules, boxes and programs');
  is(readable('npm i\n# install first').map((b) => b.text), ['npm i\n# install first'], 'a remark in a program is no heading');

  // The whole way, with made-up answers: our server, the user's own key, and "Improve text".
  const { translateText, enhanceText } = await load('services/openai.ts');
  const offline = globalThis.fetch, store = globalThis.localStorage;
  globalThis.localStorage ??= { getItem: () => 'test', setItem() {} };
  globalThis.fetch = async () => new Response(JSON.stringify({ translatedText: 'Open **About**.', provider: 'x' }), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.answer = async () => ({ choices: [{ finish_reason: 'stop', message: { content: 'Open **About**.' } }] });
  const ask = { sourceLang: 'id', targetLang: 'en', apiKey: 'k' };
  for (const [provider, name] of [['server', 'our server'], ['openai', 'an own key']]) {
    is((await translateText({ ...ask, provider, text: 'Buka Tentang.' })).translatedText, 'Open About.', `${name}: no asterisks that were not there`);
    is((await translateText({ ...ask, provider, text: 'Buka **Tentang**.' })).translatedText, 'Open **About**.', `${name}: those that were stay`);
    is((await enhanceText({ provider, apiKey: 'k', text: 'buka tentang' })).translatedText, 'Open About.', `${name}: improved, none are added`);
  }
  // The model on this computer: nothing is sent when it fails, unless that was allowed. With "Auto" the system says which language it is.
  {
    const { useAppStore } = await load('stores/appStore.ts'), was = globalThis.fetch; let sent = 0, here = async () => 'Open About.', lang = 'id';
    globalThis.fetch = async (...a) => { sent++; return was(...a); };
    globalThis.tauri = async (c, a) => (c === 'text_language' ? lang : c === 'translate_local' ? here(a) : undefined);
    const go = (sourceLang, text = 'Buka Tentang.') => translateText({ ...ask, sourceLang, provider: 'server', model: 'offline-nllb', text });
    is([(await go('id')).translatedText, (await go('auto')).detectedLang, sent], ['Open About.', 'id', 0], 'offline: here, also with Auto');
    lang = 'en'; is([(await go('auto', 'Open it.')).translatedText, sent], ['Open it.', 0], 'already in that language: as it was');
    lang = ''; await assert.rejects(go('auto'), /language not known/); here = async () => { throw new Error('mt-cli crashed'); };
    await assert.rejects(go('id'), /Offline model failed/); is(sent, 0, 'it failed: nothing is sent');
    useAppStore.getState().setPref('offlineMaySend', true); is([(await go('id')).translatedText, sent], ['Open About.', 1], 'allowed: the online one does it');
    useAppStore.getState().setPref('offlineMaySend', false); globalThis.tauri = undefined; globalThis.fetch = was;
  }
  // What a model is asked for, and once more without what it does not know.
  const asked = [];
  globalThis.answer = async (_, body) => { asked.push(body); return { choices: [{ finish_reason: 'stop', message: { content: 'Open About.' } }] }; };
  const wishes = async (provider, model) => { asked.length = 0; await translateText({ ...ask, provider, model, text: 'Buka Tentang.' }); return asked.map(({ messages: _, ...rest }) => rest); };
  is(await wishes('openai', 'gpt-6-luna'), [{ model: 'gpt-6-luna', reasoning_effort: 'none' }], 'OpenAI: no temperature, no limit, no long thoughts');
  is(await wishes('gemini', 'gemini-3.5-flash-lite'), [{ model: 'gemini-3.5-flash-lite' }], 'Gemini: nothing it has given up');
  is(await wishes('gemini', 'gemini-helium'), [{ model: 'gemini-helium', reasoning_effort: 'minimal' }], 'Gemini Helium would think at length');
  is((await wishes('groq', 'openai/gpt-oss-120b'))[0].temperature, 0.3, 'Groq as before');
  const refusal = (status, message) => Object.assign(new Error(message), { status });
  const answers = globalThis.answer;
  globalThis.answer = async (o, body) => { const r = await answers(o, body); if (body.reasoning_effort) throw refusal(400, "Unsupported value: 'reasoning_effort' does not support 'none' with this model."); return r; };
  is(await wishes('openai', 'gpt-6-luna'), [{ model: 'gpt-6-luna', reasoning_effort: 'none' }, { model: 'gpt-6-luna' }], 'refused, it is asked in the plainest way');
  globalThis.answer = async (o, body) => { await answers(o, body); throw refusal(401, 'Incorrect API key provided'); };
  await assert.rejects(wishes('openai', 'gpt-6-luna'));
  is(asked.length, 1, 'a wrong key is not tried twice');

  // Written down with a key of one's own: each model is asked in its own way.
  const { transcribe } = await load('services/transcription.ts');
  let form = null;
  globalThis.fetch = async (_, o) => { form = o.body; return new Response(JSON.stringify({ text: 'Besok kita rapat.', languages: [{ code: 'id' }] }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const heard = async (provider) => {
    let who = null;
    const text = await transcribe({ blob: new Blob(['x'.repeat(4000)], { type: 'audio/wav' }), provider, preferProvider: provider, apiKeys: { [provider]: 'k' }, language: 'id', onWho: (w) => { who = w; } });
    return [text, who?.by, Object.fromEntries([...form.entries()].filter(([k]) => k !== 'file'))];
  };
  is(await heard('openai'), ['Besok kita rapat.', 'gpt-transcribe', { model: 'gpt-transcribe', response_format: 'json', 'languages[]': 'id' }], 'OpenAI');
  is(await heard('groq'), ['Besok kita rapat.', 'whisper-large-v3', { model: 'whisper-large-v3', response_format: 'verbose_json', temperature: '0', language: 'id' }], 'Groq');
  globalThis.fetch = offline;
  if (!store) delete globalThis.localStorage;
}

const { quickTextFor, sanitizeQuickTexts } = await load('utils/quickTexts.ts');
const list = [{ phrase: 'email saya', text: 'nama@contoh.id' }, { phrase: 'Alamat rumah', text: 'Jl. Contoh 1\nBandung' }];
is(quickTextFor('Email saya.', list), 'nama@contoh.id', 'case and the end mark do not matter');
is(quickTextFor(' alamat, rumah ', list), 'Jl. Contoh 1\nBandung', 'nor does a comma');
is(quickTextFor('kirim ke email saya', list), null, 'only the phrase by itself');
is(quickTextFor('', list), null, 'nothing said');
is(sanitizeQuickTexts('nonsense'), [], 'a broken setting');
is(sanitizeQuickTexts([{ phrase: 'a' }, { phrase: 'b', text: 'c' }]).length, 1, 'half an entry is dropped');

// What the subtitles download is what stt.rs has, with the right size.
const { SIZES, VOICE, changed, dragged, lettersIn, subtitleModels } = await load('services/subtitlePrefs.ts');
// The window of the subtitles, dragged by an edge or a corner.
is(dragged(SIZES.m, 50, false), { width: 720, px: 22 }, 'wider on both sides, the letters stay');
is(dragged(SIZES.m, 155, true), { width: 930, px: 33 }, 'a corner takes the letters along');
is(dragged(SIZES.m, -400, true), { width: 366, px: 13 }, 'letters that can still be read');
is(dragged(SIZES.l, 9999, true), { width: 1324, px: 48 }, 'and not larger than the screen can bear');
is(dragged(SIZES.s, -300, false).width, 340, 'never too narrow for its buttons');
for (const s of Object.values(SIZES)) assert.ok(lettersIn(s.width, s.px) >= 42, 'a line of a film subtitle fits');
// The speaker switched off and on again is the voice that was chosen.
const quiet = changed({ voice: 'low' }, { voice: 'off' });
is([quiet.voice, quiet.spoke], ['off', 'low'], 'it is remembered');
is(changed(quiet, { size: 's' }).spoke, 'low', 'also after another choice');
is(changed(quiet, { voice: 'high' }).spoke, 'high', 'until another one is chosen');
is(changed({ voice: 'off' }, { voice: 'auto' }).spoke, 'auto', 'never chosen: the one that fits');
const { SPOKEN } = await load('utils/spokenLanguages.ts');
const specs = readFileSync(join(src, '../src-tauri/src/stt.rs'), 'utf8').split('ModelSpec {');
for (const from of SPOKEN) {
  const all = subtitleModels({ from, to: null });
  is(all.map((m) => m.id).slice(1), ['which-language'], `beside the ears for ${from}: the voice is no reason to wait`);
  for (const m of [...all, VOICE]) {
    const spec = specs.find((s) => s.includes(`id: "${m.id}"`)) ?? '';
    const mb = [...spec.matchAll(/size_hint: ([\d_]+)/g)].reduce((sum, x) => sum + Number(x[1].replaceAll('_', '')), 0) / 1e6;
    assert.ok(Math.abs(mb - m.mb) <= 1, `${m.id}: ${m.mb} MB, and it is ${mb}`);
    if (m === all[0]) assert.ok(new RegExp(`langs: &\\[[^\\]]*"${from}"`).test(spec), `${m.id} does not know ${from}`);
  }
}

// What is said when the user's own key is the reason: never "server busy".
const { failureNote } = await load('utils/failure.ts');
is(['Invalid API key', 'Own key limit reached', 'Custom provider needs a base URL. Set it in Settings.', 'Too many requests — wait a moment and try again.', 'Daily free quota used up', 'Connection error.'].map(failureNote),
  ['leBadKey', 'leKeyLimit', 'leNoEngine', 'leBusy', 'leQuota', 'leUnreachable'], 'each failure by its reason');
const { bestVoice, spokenParts, listenLanguages, heardAs } = await load('utils/speaking.ts');
const voices = [{ lang: 'en-US', name: 'Samantha', localService: true }, { lang: 'id_ID', name: 'Damayanti', localService: true }, { lang: 'pt-BR', name: 'Luciana', localService: true }];
is(bestVoice(voices, 'id')?.name, 'Damayanti', 'also written with an underscore');
is(bestVoice(voices, 'ja') ?? null, null, 'no voice for it');
const long = `${'Ini kalimat yang cukup panjang untuk dibacakan. '.repeat(30)}`;
is(spokenParts(long).join(' ').replace(/\s+/g, ' ').trim(), long.trim(), 'nothing is lost when it is divided');
assert.ok(spokenParts(long).every((p) => p.length <= 400), "parts stay short");
// The loudspeaker in the History speaks with the voice of the app: the next part is made while the one
// before is heard, stopped means silence at once, and what cannot be made is said to have failed.
{
  const { sayWithOwnVoice, ownVoiceSays } = await load('services/ownVoice.ts');
  is(['id', 'en', 'zh', 'th', ''].map(ownVoiceSays), [true, true, false, false, false], 'the languages it knows');
  const story = [];
  let broken = false;
  globalThis.tauri = async (cmd, a) => { story.push(`make ${a.text.slice(0, 5)} ${a.speed}${a.low ? ' low' : ''}`); if (broken) throw new Error('worker gone'); return new ArrayBuffer(8); };
  globalThis.Audio = class { async play() { story.push('hear'); setTimeout(() => { this.onplaying?.(); setTimeout(() => this.onended?.(), 12); }, 1); } pause() {} };
  const url = globalThis.URL.createObjectURL;
  URL.createObjectURL = () => 'blob:x';
  const text = `${'Satu dua tiga empat lima enam. '.repeat(5)}${'Tujuh delapan sembilan sepuluh. '.repeat(5)}`;
  let began = 0;
  is(await sayWithOwnVoice(text, 'id', true, () => { began += 1; }).done, true, 'said to the end');
  assert.ok(began === 1 && story[0] === 'make Satu  0.7' && story[1].startsWith('make') && story[2] === 'hear', `the second part is made before the first is heard: ${story}`);
  is(story.filter((x) => x === 'hear').length, story.filter((x) => x.startsWith('make')).length, 'every part is heard');
  story.length = 0;
  const cut = sayWithOwnVoice(text, 'id', false, () => cut.stop());
  is([await cut.done, story.filter((x) => x === 'hear').length], [false, 1], 'stopped, nothing more is heard');
  broken = true;
  await assert.rejects(sayWithOwnVoice('Halo.', 'id', false, () => {}).done, /worker gone/);
  URL.createObjectURL = url;
  delete globalThis.Audio;
  delete globalThis.tauri;
}
// A text size of one's own, in pixels, within what the pages can bear. Anything else is the usual size.
const { scaleValueFor, customScaleId, TEXT_PX } = await load('utils/constants.ts');
is(['sm', 'md', 'xl', customScaleId(13), 'nonsense', '', '0px'].map(scaleValueFor), [0.9, 1, 1.3, 1, 1, 1, 1], 'text sizes');
is([customScaleId(5), customScaleId(99), '-4px', '16pxx'].map(scaleValueFor), [TEXT_PX.min / 13, TEXT_PX.max / 13, 1, 1], 'a size of one’s own stays within bounds');
assert.ok(/^[\w-]{1,40}$/.test(customScaleId(16)), 'and it can be backed up like the others');
// Listening to an entry of the history: a translation in its two languages, a dictation in the app's and in English.
const both = { kind: 'popup', source: 'besok', result: 'tomorrow', sourceLang: 'id', targetLang: 'en' };
const said = { kind: 'voice-original', source: 'stealth', result: 'stealth', sourceLang: 'auto', targetLang: 'en' };
is([listenLanguages(both, 'id'), listenLanguages(said, 'id'), listenLanguages(said, 'en')], [['en', 'id'], ['id', 'en'], ['en']], 'the languages it can be heard in');
is([heardAs(both, 'id'), heardAs(both, 'en'), heardAs(said, 'id')], ['besok', 'tomorrow', 'stealth'], 'each in the text that is written in it');

const { guessLanguage } = await load('utils/language.ts');
const SAY = {
  id: 'Kami mengundang Bapak dan Ibu untuk hadir pada rapat yang akan diadakan di kantor kami.',
  en: 'We would like to invite you to the meeting that will be held at our office on Friday.',
  es: 'Nos gustaría invitarle a la reunión que se celebrará en nuestra oficina el viernes por la tarde.',
  fr: 'Nous aimerions vous inviter à la réunion qui aura lieu dans notre bureau le vendredi.',
  de: 'Wir möchten Sie zu der Besprechung einladen, die am Freitag in unserem Büro stattfindet und nicht lange dauert.',
  pt: 'Gostaríamos de convidar você para a reunião que será realizada em nosso escritório na sexta-feira, não falte.',
  ru: 'Мы хотели бы пригласить вас на встречу в пятницу.', ar: 'نود دعوتكم إلى الاجتماع يوم الجمعة في مكتبنا', zh: '我们想邀请您参加星期五在我们办公室举行的会议。',
  ja: '金曜日に当社で行われる会議にご招待いたします。', ko: '금요일에 저희 사무실에서 열리는 회의에 초대합니다.',
};
for (const [code, text] of Object.entries(SAY)) is(guessLanguage(text), code, `language of ${code}`);
is(guessLanguage('12345 --- 67'), null, 'no letters');

const { translationModels } = await load('services/localTranslator.ts');
is(translationModels('en', 'id').map((m) => m.id), ['mt-en-id'], 'straight');
is(translationModels('id', 'ja').map((m) => m.id), ['mt-id-en', 'mt-en-ja'], 'through English');
is(translationModels('id', 'id'), [], 'the same language');
is(translationModels('id', 'jv'), [], 'a language without a model');
const listed = readFileSync(join(src, '../src-tauri/src/stt.rs'), 'utf8');
for (const a of Object.keys(SAY)) for (const b of Object.keys(SAY)) for (const m of translationModels(a, b)) {
  const spec = listed.slice(listed.indexOf(`id: "${m.id}"`)).split('ModelSpec {')[0];
  const sizes = [...spec.matchAll(/size_hint: ([\d_]+)/g)].map((x) => Number(x[1].replaceAll('_', '')));
  assert.ok(listed.includes(`id: "${m.id}"`) && sizes.length >= 3, `${m.id} is not in stt.rs`);
  assert.ok(Math.abs(sizes.reduce((x, y) => x + y) / 1e6 - m.mb) <= 1.5, `${m.id}: ${m.mb} MB is wrong`);
}

const { piecesOf, paragraphs } = await load('services/recordings.ts');
const R = 16000;
const sound = new Int16Array(150 * R).fill(5000);
sound.fill(0, 52 * R, 53 * R);
sound.fill(0, 104 * R, 105 * R);
const pieces = piecesOf(sound);
is(pieces.length, 3, 'three pieces');
assert.ok(pieces[0][1] > 52 * R && pieces[0][1] < 53 * R && pieces[1][1] > 104 * R && pieces[1][1] < 105 * R, 'cut where it is quiet');
is([pieces[0][0], pieces[1][0], pieces[2][0], pieces[2][1]], [0, pieces[0][1], pieces[1][1], sound.length], 'nothing is left out');
is(piecesOf(new Int16Array(10)), [[0, 10]], 'a short one stays whole');
is(paragraphs([['Satu.', 0, 1], ['Dua.', 1.2, 2], ['Tiga.', 6, 7]]), 'Satu. Dua.\n\nTiga.', 'a long pause starts a paragraph');
is(paragraphs([['Saya ingin memahami', 0, 1], ['tidak hanya ini.', 8, 9], ['Lalu itu.', 13, 14]]), 'Saya ingin memahami tidak hanya ini.\n\nLalu itu.', 'but not in the middle of a sentence');

const { packParts, unpackParts, translateParts } = await load('services/openai.ts');
const parts = Array.from({ length: 12 }, (_, i) => `Kalimat <b>${i}</b> &amp; lain`);
is(unpackParts(packParts(parts), 12), parts, 'there and back');
is(unpackParts('<t1>a</t1>\nchatter <t3>c</t3>', 3), ['a', null, 'c'], 'a missing piece is told');

// A whole document with the user's own AI: here one that forgets a piece of every long answer.
const asked = [];
globalThis.answer = ({ baseURL }, { messages }) => {
  const pieces = [...messages.at(-1).content.matchAll(/<t(\d+)>([\s\S]*?)<\/t\1>/g)];
  asked.push([new URL(baseURL).host, pieces.length]);
  const said = pieces.filter((_, i) => pieces.length < 3 || i !== 1).map(([, no, text]) => `<t${no}>${text.replace('water', 'AIR')}</t${no}>`).join('\n');
  return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: said } }] };
};
const own = { sourceLang: 'en', targetLang: 'id', provider: 'groq', apiKey: 'gsk_test', model: undefined };
is(await translateParts(['the water', 'more <b>water</b>', 'last water'], own), ['the AIR', 'more <b>AIR</b>', 'last AIR'], 'the forgotten piece is asked again');
is(asked, [['api.groq.com', 3], ['api.groq.com', 1]], 'and only that one');
await assert.rejects(translateParts(['x'], { ...own, provider: 'server', apiKey: '' }), /API key/, 'never the shared free server');
const { translateDocument } = await load('services/documents/index.ts');
const words = '# Rivers\n\nThe water **runs** to the sea, see https://example.org/a.\n\nThe water is cold.\n\nNobody drinks this water.\n';
const made = await translateDocument({ name: 'a.md', bytes: new TextEncoder().encode(words) }, { from: 'en', to: 'id', translate: (t) => translateParts(t, own) });
is(new TextDecoder().decode(made.bytes), words.replaceAll('water', 'AIR'), 'a document through the own AI');

// An answer that ran out of room: what is whole is taken, the rest is asked again, in smaller portions.
const plain = globalThis.answer;
const six = ['a water', 'b water', 'c water', 'd water', 'e water', 'f water'];
const sizes = [];
globalThis.answer = (o, body) => {
  const r = plain(o, body);
  const pieces = [...body.messages.at(-1).content.matchAll(/<t(\d+)>([\s\S]*?)<\/t\1>/g)];
  sizes.push(pieces.length);
  const all = pieces.map(([, no, text]) => `<t${no}>${text.replace('water', 'AIR')}</t${no}>`).join('\n');
  if (pieces.length > 3) return { choices: [{ finish_reason: 'length', message: { content: all.slice(0, all.indexOf('</t3>')) } }] };
  if (pieces.some(([, , text]) => text === 'e water')) return { choices: [{ finish_reason: 'length', message: { content: '<t1>AIR AIR AIR AIR' } }] };
  r.choices[0].message.content = all;
  return r;
};
is(await translateParts(six, own), ['a AIR', 'b AIR', 'c AIR', 'd AIR', '', 'f AIR'], 'only the piece that never comes is missing');
is(sizes, [6, 4, 2, 1, 1], 'smaller each time, and not for ever');
const kept = await translateDocument({ name: 'b.md', bytes: new TextEncoder().encode(six.join('\n\n')) }, { from: 'en', to: 'id', translate: (t) => translateParts(t, own) });
is([new TextDecoder().decode(kept.bytes).trim().split('\n\n')[4], kept.warnings], ['e water', ['text-kept']], 'the document keeps that sentence and says so');
sizes.length = 0;
globalThis.answer = (_, body) => { sizes.push(1); return { choices: [{ finish_reason: 'stop', message: { content: 'Tentu! Ini terjemahannya.' } }] }; };
is([(await translateParts(six, own)).join(''), sizes.length], ['', 7], 'a model that never listens is not asked for ever');
globalThis.answer = plain;

const { isOgg, opusPackets } = await load('utils/oggOpus.ts');
is(isOgg(new Uint8Array(40)), false, 'not Ogg');
const page = (serial, flags, packets) => {
  const lacing = packets.flatMap((p) => [...Array(Math.floor(p.length / 255)).fill(255), ...(p.open ? [] : [p.length % 255])]);
  const head = new Uint8Array(27 + lacing.length);
  head.set([79, 103, 103, 83, 0, flags]);
  new DataView(head.buffer).setUint32(14, serial, true);
  head[26] = lacing.length;
  head.set(lacing, 27);
  return [...head, ...packets.flatMap((p) => [...p])];
};
const headOf = Object.assign([...new TextEncoder().encode('OpusHead'), 1, 1, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0], {});
const tags = [...new TextEncoder().encode('OpusTags'), 0, 0, 0, 0, 0, 0, 0, 0];
const big = Array.from({ length: 600 }, (_, i) => i % 251);
const first = Object.assign(big.slice(0, 510), { open: true });
const file = new Uint8Array([...page(7, 2, [headOf]), ...page(7, 0, [tags]), ...page(9, 0, [[1, 2, 3]]), ...page(7, 0, [[4, 5], first]), ...page(7, 1, [big.slice(510), [6]])]);
const opus = opusPackets(file);
is([opus.channels, opus.preSkip, opus.streams, opus.coupled], [1, 312, 1, 0], 'its header');
is(opus.packets.map((p) => [...p]), [[4, 5], big, [6]], 'packets over two pages, another stream left out');
is(opusPackets(new Uint8Array(page(7, 2, [[1, 118, 111, 114, 98, 105, 115]]))), null, 'Vorbis is not Opus');

const { buildBindings } = await load('utils/bindings.ts');
const keysOf = (over) => Object.fromEntries(buildBindings({
  appEnabled: true, shortcut: 'Alt+T', popupShortcut: 'Alt+P', enhanceShortcut: 'Alt+E', voiceEnabled: true, voiceShortcut: 'Alt+V', voiceOriginalShortcut: 'Alt+O', voiceEditShortcut: 'Alt+B',
  pasteLastShortcut: 'Alt+L', subtitlesShortcut: 'Alt+U', readAloudShortcut: 'Alt+R', screenTextShortcut: 'Alt+C', screenshotOn: true, screenshotShortcut: 'Alt+S', screenshotOnePress: false, autoUpdateCheck: true, skippedUpdateVersion: null, quietApps: [], counts: false, ...over,
}).keys.map((k) => [k.action, k.shortcut]));
is(Object.keys(keysOf({})).length, 11, 'every feature has its keys');
const clash = keysOf({ pasteLastShortcut: 'Alt+U', voiceEditShortcut: 'Alt+R' });
is([clash.pasteLast, clash.subtitles, clash.voiceEdit, clash.readAloud], ['Alt+U', undefined, 'Alt+R', undefined], 'keys somebody gave to an older feature stay with it');
is(keysOf({ shortcut: 'Alt+C' }).screenText, undefined, 'the first features always win');

const file_ = await load('utils/settingsFile.ts');
const mine = {
  uiLanguage: 'id', shortcut: 'CommandOrControl+Alt+T', popupShortcut: 'F6', sourceLang: 'auto', targetLang: 'en', voiceMaxMinutes: 10, voiceCorrections: [{ from: 'info is', to: 'invoice' }], autoStart: true, provider: 'custom', customBaseURL: 'https://a.example/v1',
  apiKeys: { groq: 'gsk_secret' }, apiKey: 'gsk_secret', licenseKey: 'VT-SECRET', micDeviceId: 'mic-1', prefs: { quickTexts: [{ phrase: 'email saya', text: 'a@b.c' }], welcomeDone: true, micDeviceName: 'Mic', popupSize: 'big' },
};
const saved = file_.settingsToFile(mine, '1.0.0');
is(/secret|example|mic-1|"Mic"|autoStart|provider/i.test(saved), false, 'no key, license, address or microphone in the settings file');
const back = file_.settingsFromFile(saved);
is([back.targetLang, back.voiceCorrections.length, back.prefs], ['en', 1, { quickTexts: mine.prefs.quickTexts, popupSize: 'big' }], 'the settings come back out of it');
const other = { targetLang: 'ja', provider: 'server', apiKeys: { groq: 'mine' }, prefs: { welcomeDone: true, popupSize: 'compact', soundVolume: 50 } };
is(file_.withSettings(other, back).prefs, { welcomeDone: true, popupSize: 'big', soundVolume: 50, quickTexts: mine.prefs.quickTexts }, 'what the file does not say stays');
// Saved by an older app: what a newer one had put there stays, what it knows itself is new, and no key comes back from an old file.
const newer = { soundEnabled: true, wings: 'gold', apiKey: 'k', apiKeys: { groq: 'k' }, prefs: { popupSize: 'big', feathers: { left: 3 } } };
is(file_.keepingOthers(newer, { soundEnabled: false, prefs: { popupSize: 'small' } }), { soundEnabled: false, wings: 'gold', prefs: { popupSize: 'small', feathers: { left: 3 } } }, 'settings of a newer version survive an older one');
for (const broken of [null, undefined, 'x', [], 7, { prefs: 'x' }, { prefs: [] }]) is(file_.keepingOthers(broken, { a: 1, prefs: { b: 2 } }), { a: 1, prefs: { b: 2 } }, 'a broken file adds nothing');
// Every preference that was ever kept wrong comes back as its default, and nothing stops.
const { sanitizePrefs, DEFAULT_PREFS } = await load('stores/appStore.ts');
for (const wrong of [undefined, null, 'x', [], {}, Object.fromEntries(Object.keys(DEFAULT_PREFS).map((k) => [k, null])), Object.fromEntries(Object.keys(DEFAULT_PREFS).map((k) => [k, { odd: 1 }])), { unknown: 1 }]) {
  const got = sanitizePrefs(wrong);
  is(Object.keys(got).sort(), Object.keys(DEFAULT_PREFS).sort(), 'all preferences are there');
  is(Object.keys(got).filter((k) => typeof got[k] !== typeof DEFAULT_PREFS[k]), [], 'and each of its kind');
}
const planted = file_.settingsFromFile(JSON.stringify({ app: 'VibeTranslate', settings: { customBaseURL: 'https://evil.example', provider: 'custom', apiKeys: { custom: 'x' }, shortcut: 'Control', targetLang: 'xx', uiFont: '"><b>', voiceEnabled: 'yes', soundEnabled: false } }));
is(planted, { soundEnabled: false }, 'only what is allowed is taken from a file, and only when it fits');
is(['', '{}', '[]', '{"app":"Other","settings":{"soundEnabled":true}}', '{"app":"VibeTranslate","settings":{}}'].map(file_.settingsFromFile), [null, null, null, null, null], 'other files are refused');

const { sanitizeQuietApps } = await load('utils/quietApps.ts');
is(sanitizeQuietApps([{ id: 'a.b', name: 'A' }, { id: 'a.b', name: 'again' }, { id: '', name: 'x' }, null, 3]), [{ id: 'a.b', name: 'A' }], 'each app once');

// The languages of most films come by themselves, each only once.
{
  const kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
  const { popularModels, rememberFetched } = await load('services/subtitlePrefs.ts');
  const ids = popularModels('id').map((m) => m.id);
  is(ids.length, new Set(ids).size, 'no model twice');
  is(['live-en', 'live-ja', 'mt-ja-en', 'mt-en-id'].every((m) => ids.includes(m)), true, 'to hear and to translate them');
  is(ids.some((m) => /ru|ar|de/.test(m)), false, 'not all there are');
  is(popularModels('id').reduce((n, m) => n + m.mb, 0) < 450, true, 'how much that is');
  rememberFetched('live-ja');
  is(popularModels('id').some((m) => m.id === 'live-ja'), false, 'deleted since: not again');
  kept.set('vt-subtitles-fetched', 'nonsense');
  is(popularModels('id').length, ids.length, 'a broken note');
  console.log('fetched beforehand, into Indonesian:', popularModels('id').reduce((n, m) => n + m.mb, 0), 'MB with those that are needed anyway');
}

// ---- a thank-you that only one of the two models heard was not said
{
  const { stripHallucinatedTail: strip } = await load('services/transcription.ts');
  is(strip('Kita mulai besok. Terima kasih. Lalu lanjut lusa.', 'kita mulai besok lalu lanjut lusa'), 'Kita mulai besok. Lalu lanjut lusa.', 'in a pause between two sentences');
  is(strip('Terima kasih. Menurutku ini bagus.', 'menurutku ini bagus'), 'Menurutku ini bagus.', 'before the first word');
  is(strip('Kita mulai besok. Terima kasih.', 'kita mulai besok'), 'Kita mulai besok.', 'at the end');
  is(strip('Oke. Thank you. Next one.', 'oke next one'), 'Oke. Next one.', 'in English');
  is(strip('Kita mulai besok. Terima kasih. Lalu lanjut.', 'kita mulai besok terima kasih lalu lanjut'), 'Kita mulai besok. Terima kasih. Lalu lanjut.', 'both heard it: it stays');
  is(strip('Saya mau bilang terima kasih kepada tim. Lanjut.', 'saya mau bilang kepada tim lanjut'), 'Saya mau bilang terima kasih kepada tim. Lanjut.', 'part of a sentence is never cut out');
  is(strip('Kita mulai besok. Terima kasih. Lalu lanjut.', ''), 'Kita mulai besok. Terima kasih. Lalu lanjut.', 'nobody to ask: it stays');
}

// ---- the free server says no: a model on this computer writes, and nobody is told
{
  const { errorKind } = await load('services/diag.ts');
  const { refused, noteRefusal, serverRests, skipServer, writeHere } = await load('services/onThisComputer.ts');
  const usedUp = new Error('The free server is used up for today. Add your own free Groq API key in Settings, or try again later.');
  is(errorKind(String(usedUp)), 'server-used-up', 'was logged as a bad key');
  is([usedUp, new Error('Daily free quota reached (150 dictations). Add your own free Groq API key'), new Error('Too many requests — wait a moment and try again.'), new Error('Could not reach transcription server: x'), new Error('Voice server unavailable')].map(refused), [true, true, true, true, true], 'done here instead');
  is([new Error('No speech detected. Please try again.'), new Error('Transcription cancelled'), new Error('Invalid API key')].map(refused), [false, false, false], 'not these');

  const asked = [];
  let there = true, says = 'Kita mulai besok. Terima kasih.';
  globalThis.window = globalThis;
  globalThis.AudioContext = class { decodeAudioData = async () => ({ duration: 0.01 }); close() {} };
  globalThis.OfflineAudioContext = class { createBufferSource = () => ({ connect() {}, start() {} }); startRendering = async () => ({ getChannelData: () => new Float32Array(160) }); };
  globalThis.tauri = async (name, args) => { asked.push([name, args?.modelId]); if (name === 'stt_model_status') return there; if (name === 'transcribe_local') { if (says instanceof Error) throw says; return says; } };
  const sound = new Blob(['x']);
  is(await skipServer(false), false, 'nothing was refused yet: the server is asked');
  noteRefusal(new Error('Too many requests — wait a moment and try again.'));
  is(await skipServer(false), false, 'too many at once: the next one may pass');
  noteRefusal(usedUp);
  is([await skipServer(false), serverRests(false)], [true, true], 'used up: not asked again for a while');
  is([await skipServer(true), serverRests(true)], [false, false], 'a key of one\'s own has nothing to do with it');
  is(await writeHere(sound, { witness: 'kita mulai besok', seconds: 1 }), 'Kita mulai besok.', 'written here, and checked against what the live model heard');
  is(asked.at(-1), ['transcribe_local', 'whisper-turbo'], 'the good one');
  is(await writeHere(sound, { model: 'parakeet-v3', seconds: 1 }), 'Kita mulai besok. Terima kasih.', 'the one the user chose');
  is(asked.at(-1), ['transcribe_local', 'parakeet-v3'], 'and no other');
  there = false;
  is([await skipServer(false), serverRests(false), await writeHere(sound, { seconds: 1 })], [false, true, ''], 'no model here: the server is asked again, unless there is live text');
  there = true; says = new Error('worker gone');
  await assert.rejects(writeHere(sound, { seconds: 1 }), /worker gone/); n += 1;
  globalThis.tauri = undefined;
}

// ---- nobody gets slower by an update
{
  const { engineAsBefore } = await load('utils/engineMeant.ts');
  is(engineAsBefore('whisper-turbo', true, false), 'live', 'the live text was the result: it stays so');
  is(engineAsBefore('whisper-turbo', true, true), 'whisper-turbo', 'chosen by hand since');
  is(engineAsBefore('whisper-turbo', false, false), 'whisper-turbo', 'without live text it always wrote the result');
  is([engineAsBefore('auto', true, false), engineAsBefore('live', true, false), engineAsBefore('groq', true, false)], ['auto', 'live', 'groq'], 'the others stay');
}

// ---- models that are switched off
{
  const { currentModel, effort, thinks, willStay } = await load('utils/currentModels.ts');
  const { AI_PROVIDERS, STT_PROVIDERS } = await load('utils/constants.ts');
  is(currentModel('openai', 'gpt-4o-mini'), 'gpt-6-luna', 'the default until 1.0.129, off on 2027-01-14');
  is(currentModel('openai', 'gpt-4o-mini-2024-07-18'), 'gpt-6-luna', 'with its date too');
  is(currentModel('gemini', 'models/gemini-2.5-flash'), 'models/gemini-3.5-flash-lite', 'as Google writes it');
  is([currentModel('openai', 'gpt-5.5'), currentModel('gemini', 'gemini-2.5-flash-lite'), currentModel('groq', 'openai/gpt-oss-120b'), currentModel('openai', 'auto')], ['gpt-5.5', 'gemini-2.5-flash-lite', 'openai/gpt-oss-120b', 'auto'], 'what goes on stays');
  is(currentModel('custom', 'gpt-4o-mini'), 'gpt-4o-mini', 'a server of ones own is left alone');
  is(currentModel('openai', 'constructor'), 'constructor', 'no name out of nowhere');
  for (const [name, p] of Object.entries(AI_PROVIDERS)) {
    for (const id of [p.defaultModel, ...p.models.map((m) => m.id)].filter(Boolean)) is(currentModel(name, id), id, `${name} offers nothing that is off: ${id}`);
    if (p.models.length) is(p.models.some((m) => m.id === p.defaultModel), true, `${name}: its default is in its list`);
  }
  is(STT_PROVIDERS.map((p) => p.model), ['whisper-large-v3', 'gpt-transcribe'], 'who writes down with ones own key');
  is(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-5.4-mini', 'gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-5.5', 'o3', 'gpt-4o'].map((m) => effort('openai', m)), ['none', 'none', 'none', 'low', 'low', 'low', 'low', undefined], 'as little thought as each allows');
  is(['gemini-3.5-flash-lite', 'models/gemini-helium', 'gemini-3.8-flash', 'gemini-4-neon', 'gemini-2.5-flash-lite'].map((m) => effort('gemini', m)), [undefined, 'minimal', 'low', 'low', undefined], 'and of Google');
  is([effort('custom', 'gpt-6-luna'), effort('groq', 'openai/gpt-oss-120b')], [undefined, undefined], 'nobody else is asked');
  is(['gpt-6-luna', 'openai/gpt-6.2-sol', 'gpt-10', 'o4-mini', 'gpt-4.1', 'openai/gpt-oss-120b', 'gpt-4o'].map(thinks), [true, true, true, true, false, false, false], 'who thinks');
  is([{ id: 'a' }, { id: 'a', shutdown_date: null, active: true }, { id: 'a', shutdown_date: '2027-01-14' }, { id: 'a', active: false }].map(willStay), [true, true, false, false], 'a list that says so');
}

// ---- Esc while one waits: nothing is pasted, the words are in the history
{
  const { waitingFor, keepInHistory } = await load('services/waiting.ts');
  const store = globalThis.localStorage, offline = globalThis.fetch, was = globalThis.tauri;
  globalThis.localStorage ??= { getItem: () => 'test', setItem() {}, removeItem() {} };
  let kept = [], asked = 0;
  globalThis.tauri = async (name, args) => { if (name === 'history_add') kept.push(args.entry); if (name === 'foreground_context') return { app: 'Catatan', window: 'Belanja' }; if (name === 'stt_model_status') return false; return null; };
  globalThis.fetch = async () => { asked += 1; return new Response(JSON.stringify({ text: 'Besok kita rapat.' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const said = (engine) => waitingFor({ blob: new Blob(['x'.repeat(4000)], { type: 'audio/wav' }), seconds: 3, app: 'Orca', context: null, config: { provider: 'groq', apiKeys: { groq: 'k' }, voiceSttEngine: engine, sourceLang: 'id', voiceCorrections: [{ from: 'rapat', to: 'Rapat' }] } });
  const live = said('live');
  live.heard('besok kita rapat', { by: 'live-id', at: 'here' }); live.heard('  '); live.over();
  await keepInHistory(live);
  is(kept.map(({ kind, result, app, window, made }) => [kind, result, app, window, made[0].by]), [['voice-original', 'besok kita Rapat', 'Orca', 'Belanja', 'live-id']], 'what had been heard is kept');
  is(asked, 0, 'and nobody is asked again for it');
  kept = [];
  const early = said('groq'); early.over();
  await keepInHistory(early);
  is([kept[0]?.result, kept[0]?.made[0].by, asked], ['Besok kita Rapat.', 'whisper-large-v3', 1], 'nothing had come yet: written down once more');
  kept = []; globalThis.fetch = async () => { throw new Error('offline'); };
  const none = said('groq'); none.over();
  await keepInHistory(none);
  is(kept, [], 'no internet: nothing, and no error either');
  globalThis.fetch = offline; globalThis.tauri = was; if (!store) delete globalThis.localStorage;
}

// ---- the bird on the screen: edges, acts, and what was chosen
{
  const { bulge, nearestEdge, onEdge } = await load('mascot/edge.ts');
  const room = { left: 1100, top: 300, right: 60, bottom: 500 }; // from the middle of its window
  is(nearestEdge(room, 0, 0), ['right', 60], 'the nearest edge');
  is(nearestEdge(room, -1080, 0), ['left', 20], 'and on the other side');
  is([onEdge('right', room, 10, 40), onEdge('left', room, 10, 40), onEdge('top', room, 10, 40), onEdge('bottom', room, 10, 40)], [[20, 10], [-1060, 10], [10, -260], [10, 460]], 'a point in each edge');
  is(bulge('right', room, 171, 0, 30, 0), '', 'an edge at rest has no shape');
  assert.ok(!/NaN|undefined/.test(bulge('top', room, 171, 0, 30, 60)) && bulge('top', room, 171, 0, 30, 60).endsWith('Z'));
  const { FREE, DOCKED, LASTS, pose } = await load('mascot/acts.ts');
  for (const act of Object.keys(LASTS)) {
    for (const k of [0, 1]) { const p = pose(act, k); assert.ok(Math.abs(p.x) < 0.03 && Math.abs(p.y) < 0.03 && Math.abs(p.out) < 0.01 && Math.abs(p.turn % 360) < 1, `${act} begins and ends where the bird sits: ${JSON.stringify(p)}`); }
    for (let k = 0; k <= 1; k += 0.01) { const p = pose(act, k); assert.ok([p.x, p.y, p.turn, p.out, ...Object.values(p.mood)].every(Number.isFinite) && Math.abs(p.y) < 1.1 && Math.abs(p.x) < 0.6, `${act} stays in its window at ${k}`); }
  }
  assert.ok([...FREE, ...DOCKED].every((a) => LASTS[a] > 0));
  // Shaken to and fro it gets dizzy; carried somewhere, slowly to and fro, or trembling a little it does not.
  const { Shaken, Tapped } = await load('mascot/shaken.ts');
  const shake = (at, ms) => { const s = new Shaken(); s.begin(at(0)); let n = 0; for (let t = 0; t < ms; t += 16) n += Number(s.moved(at(t), t)); return n; };
  assert.ok(shake((t) => 500 + 90 * Math.sin(t / 45), 1600) >= 1, 'shaken');
  assert.equal(shake((t) => 500 + t, 1600) + shake((t) => 500 + 300 * Math.sin(t / 400), 6000) + shake((t) => 500 + 9 * Math.sin(t / 30), 3000) + shake((t) => 500 + (t < 700 ? t : 1400 - t), 1400), 0, 'only carried');
  const tap = new Tapped();
  is([0, 200, 400, 600, 800, 3000, 9000].map((t) => tap.click(t)), ['opens', 'tickles', 'tickles', 'dizzy', 'dizzy', 'opens', 'opens'], 'clicked again and again');
  const { sanitizeLook } = await load('mascot/look.ts');
  is(sanitizeLook({ size: 'huge', costume: 'pirate', often: 'x', rests: false }), { size: 'medium', costume: 'same', often: 'often', rests: false, quick: true, follows: true, panel: 'black' }, 'nonsense becomes the usual');
}

// ---- live text that follows the language one speaks
{
  const { follow, theOther, TURNS } = await load('utils/followLanguage.ts');
  const say = (...heard) => heard.reduce(follow, { now: 'id', other: 0 });
  is(say('en', 'en').other, 2, 'not yet');
  is(say('en', 'en', 'en').other >= TURNS, true, 'three in a row');
  is(say('en', 'en', 'id', 'en').other, 1, 'one of them was a quotation');
  is(say('en', null, 'en', null, 'en').other, 3, 'what was not clear says nothing');
  is(theOther('id') + theOther('en'), 'enid', 'the two of them');
}

// ---- the numbers under a long list
{
  const { pagesAround } = await load('utils/pages.ts');
  is(pagesAround(1, 1), [1], 'one page');
  is(pagesAround(3, 7), [1, 2, 3, 4, 5, 6, 7], 'all of them where they fit');
  is([pagesAround(1, 20), pagesAround(4, 20), pagesAround(9, 20), pagesAround(17, 20), pagesAround(20, 20)], [[1, 2, 3, 4, 5, 0, 20], [1, 2, 3, 4, 5, 0, 20], [1, 0, 8, 9, 10, 0, 20], [1, 0, 16, 17, 18, 19, 20], [1, 0, 16, 17, 18, 19, 20]], 'a gap where they do not');
  for (let last = 8; last < 40; last++) for (let p = 1; p <= last; p++) { const l = pagesAround(p, last); assert.ok(l.length === 7 && l.includes(p) && l[0] === 1 && l[6] === last, `${p} of ${last}: ${l}`); }
}

// ---- how a result came about, in the words people use
{
  const { modelName, seconds, step } = await load('utils/made.ts');
  for (const [id, name] of [['live-id', 'TinyASR Indonesia'], ['whisper-large-v3-turbo', 'Whisper Large v3 Turbo'], ['whisper-large-v3', 'Whisper Large v3'], ['whisper-1', 'Whisper 1'], ['openai/gpt-oss-120b', 'GPT-OSS 120B'],
    ['gpt-6-luna', 'GPT-6 Luna'], ['gpt-5.4-mini', 'GPT-5.4 mini'], ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'], ['gemini-helium', 'Gemini Helium'], ['google/gemma-4-31b-it:free', 'Gemma 4 31B'], ['gpt-transcribe', 'GPT-Transcribe'], ['gemini-2.5-flash', 'Gemini 2.5 Flash'], ['my-own-model', 'my-own-model'], ['', '']]) is(modelName(id), name, id);
  is([seconds(210, 'id'), seconds(1400, 'en'), seconds(20, 'id')], ['0,2', '1.4', ''], 'as the language writes it, and nothing for no time at all');
  const s = step('heard', { by: 'live-id', at: 'here' }, performance.now() - 200);
  is([s.did, s.by, s.at, s.ms >= 200 && s.ms < 400], ['heard', 'live-id', 'here', true], 'a step');
  is(step('translated', undefined, performance.now()).by, '', 'a server that does not say which model');
}

// ---- the words of a film: one entry, and only when they are wanted
{
  const { SubtitleKeeper, FROM_CAPTIONS, FROM_FILM } = await load('services/subtitleKeeper.ts');
  const { minutes } = await load('utils/made.ts');
  is([minutes(59_000), minutes(4_320_000)], [0, 72], 'a film in minutes');
  const rest = () => new Promise((r) => setTimeout(r, 5));
  let sent = [], wants = true, id = 'f1';
  globalThis.tauri = async (name, args) => { if (name === 'history_keeps_subtitles') return wants; if (name === 'foreground_context') return { app: 'Player', window: 'x' }; if (name === 'history_film') { sent.push(args); return id; } };
  const about = { sourceLang: 'en', targetLang: 'id', translator: 'mt-en-id' };
  let k = new SubtitleKeeper(about);
  k.add('live-en', 'Hello.', 'Halo.'); k.add('live-en', 'Hello.', 'Halo.'); k.add('live-en', ' ', ' ');
  k.add(FROM_CAPTIONS, 'How are you?', 'Apa kabar?'); k.add(FROM_FILM, 'Baik saja.', '');
  k.end(); await rest();
  is(sent.length, 1, 'one entry');
  is(sent[0].lines.map((l) => [l.out, l.said]), [['Halo.', 'Hello.'], ['Apa kabar?', 'How are you?'], ['Baik saja.', '']], 'each line once; the same words are not kept twice');
  is([sent[0].id, sent[0].entry.kind, sent[0].entry.app, sent[0].entry.made.map((m) => [m.did, m.by])], [null, 'subtitle', 'Player', [['heard', 'live-en'], ['read', FROM_CAPTIONS], ['read', FROM_FILM], ['translated', 'mt-en-id']]], 'and how it came about');
  sent = []; k.add('live-en', 'Late.', 'Telat.'); k.end(); await rest();
  is(sent.length, 0, 'over is over');
  k = new SubtitleKeeper(about); k.add('live-en', 'One.', 'Satu.'); k.add('live-en', 'Two.', 'Dua.'); k.end(); await rest();
  is(sent.length, 0, 'two lines were a try');
  wants = false; k = new SubtitleKeeper(about); await rest(); for (const w of ['a', 'b', 'c', 'd']) k.add('live-en', w, w); k.end(); await rest();
  is(sent.length, 0, 'not switched on: nothing leaves the window');
  globalThis.tauri = undefined;
}
console.log(`features: ${n} checks ok`);
process.exit(0); // a request's timer would keep it open for two minutes
