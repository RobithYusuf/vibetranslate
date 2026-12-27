// Tests the document translator without a browser: node scripts/test-documents.mjs [file …]
// With files: translates each with a stand-in translator and writes <name>.xx.<ending> next to
// the system's temporary files, to be looked at. Without: makes its own documents and checks them.
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, strToU8, unzipSync, zipSync, zlibSync } from 'fflate';
import { PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, degrees, rgb } from '@cantoo/pdf-lib';
import { EAST_FILES, FONT_FILES, documentKind, inspectDocument, translateDocument } from '../src/services/documents/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const need = createRequire(import.meta.url);
const inPackage = (file) => need.resolve(`@fontsource/${/^(noto-naskh-arabic|[a-z]+)-/.exec(file)[1]}/files/${file}`);
const asked = new Set();
const fonts = async (file) => {
  asked.add(file);
  if (!FONT_FILES.includes(file)) return process.env.EAST_FONTS ? new Uint8Array(readFileSync(join(process.env.EAST_FONTS, file))) : null;
  const copied = join(root, 'public/document-fonts', file);
  return new Uint8Array(readFileSync(existsSync(copied) ? copied : inPackage(file)));
};
/** Longer words, as in most translations, with the tags left alone. */
const longer = async (texts) => texts.map((t) => t.split(/(<[^<>]*>|&\w+;)/).map((p, i) => (i % 2 ? p : p.replace(/\p{L}{3,}/gu, (w) => `${w}ax`))).join(''));
const file = (name, bytes) => ({ name, bytes });
const text = (name, s) => file(name, new TextEncoder().encode(s));
const read = (r) => new TextDecoder().decode(r.bytes);
const run = (doc, more = {}) => translateDocument(doc, { from: 'en', to: 'id', translate: longer, fonts, ...more });

if (process.argv.length > 2) {
  const folder = mkdtempSync(join(tmpdir(), 'documents-'));
  for (const path of process.argv.slice(2)) {
    const doc = file(basename(path), new Uint8Array(readFileSync(path)));
    const start = performance.now();
    const r = await run(doc);
    const out = join(folder, r.name);
    writeFileSync(out, r.bytes);
    console.log(`${out}  ${Math.round(performance.now() - start)} ms  ${r.warnings.join(' ')}`);
  }
  process.exit(0);
}

let failed = 0;
const check = async (name, fn) => {
  const start = performance.now();
  try {
    await fn();
    console.log(`ok    ${name} (${Math.round(performance.now() - start)} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${e?.stack?.split('\n').slice(0, 4).join('\n      ')}`);
  }
};
const is = (a, b, what = '') => {
  if (a !== b) throw new Error(`${what}: ${JSON.stringify(a)} instead of ${JSON.stringify(b)}`);
};
const has = (s, ...parts) => {
  for (const p of parts) if (!s.includes(p)) throw new Error(`"${p}" is not in: ${s.slice(0, 700)}`);
};
const hasNot = (s, ...parts) => {
  for (const p of parts) if (s.includes(p)) throw new Error(`"${p}" should not be in: ${s.slice(0, 700)}`);
};
const failsWith = async (code, promise) => {
  try {
    await promise;
  } catch (e) {
    is(e?.code, code, `code (${e?.message})`);
    return;
  }
  throw new Error(`should have failed with ${code}`);
};

// ---- PDF -----------------------------------------------------------------------------------
const LEFT = ['The river carries water from the mountains', 'down to the wide valley, where the farmers', 'use it for their fields in the dry season.'];
const RIGHT = ['Every village has a small channel of its', 'own, and the people clean it together two', 'times in a year before the rain begins.'];
async function samplePdf({ rotate = 0, password } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([500, 400]);
  if (rotate) page.setRotation(degrees(rotate));
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  page.drawText('Water for everybody', { x: 40, y: 350, size: 20, font: bold });
  LEFT.forEach((t, i) => page.drawText(t, { x: 40, y: 310 - i * 13, size: 11, font }));
  RIGHT.forEach((t, i) => page.drawText(t, { x: 262, y: 310 - i * 13, size: 11, font }));
  page.drawRectangle({ x: 40, y: 200, width: 200, height: 40, color: rgb(0.8, 0.9, 1) });
  page.drawText('A note on a blue ground', { x: 48, y: 216, size: 11, font });
  page.drawText('const answer = 42;', { x: 40, y: 170, size: 10, font: mono });
  page.drawText('7', { x: 248, y: 30, size: 9, font });
  const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [262, 280, 290, 292], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.com/') } });
  page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(link)]));
  if (password !== undefined) doc.encrypt({ userPassword: password, ownerPassword: 'owner' });
  return doc.save();
}
/** Every text the engine finds in a PDF, also headings. */
const allOfPdf = async (bytes) => {
  const seen = [];
  await run(file('x.pdf', bytes), { translate: async (t) => (seen.push(...t), t) });
  return seen.join('\n');
};
const textOfPdf = async (bytes, more) => (await inspectDocument(file('x.pdf', bytes), more)).sample;

await check('PDF: words change, columns, code and numbers stay', async () => {
  const bytes = await samplePdf();
  const info = await inspectDocument(file('a.pdf', bytes));
  is(info.kind, 'pdf');
  is(info.pages, 1);
  has(info.sample, 'The river carries water from the mountains down to the wide valley, where the farmers use it');
  const steps = [];
  const r = await run(file('a.pdf', bytes), { onProgress: (done, total) => steps.push(done / total) });
  is(r.name, 'a.id.pdf');
  const out = await allOfPdf(r.bytes);
  has(out, 'Theax riverax carriesax waterax', 'Everyax villageax', 'Waterax forax everybodyax', 'noteax');
  hasNot(out, 'river ', 'village ', 'const');
  is(steps[steps.length - 1], 1, 'progress');
  if (steps.some((s, i) => i && s < steps[i - 1])) throw new Error('progress went back');
  const doc = await PDFDocument.load(r.bytes);
  const [fontRef] = [...doc.getPages()[0].node.Resources().lookup(PDFName.of('Font')).keys()].filter((k) => k.decodeText().startsWith('VtF'));
  if (!fontRef) throw new Error('no new font');
});
await check('PDF: turned pages', async () => {
  for (const rotate of [90, 180, 270]) has(await textOfPdf((await run(file('a.pdf', await samplePdf({ rotate })))).bytes), 'Theax riverax');
});
await check('PDF: Russian and Arabic letters can be read back', async () => {
  const words = async (to, w) => textOfPdf((await run(file('a.pdf', await samplePdf()), { to, translate: async (t) => t.map(() => w) })).bytes);
  has(await words('ru', 'Вода для каждого человека'), 'Вода для каждого человека');
  has(await words('ar', 'الماء لكل إنسان'), 'الماء لكل إنسان');
});
await check('PDF: Chinese asks for its font, and says so when there is none', async () => {
  asked.clear();
  const answer = run(file('a.pdf', await samplePdf()), { to: 'zh', translate: async (t) => t.map(() => '每个人的水'), fonts: async (f) => { asked.add(f); return FONT_FILES.includes(f) ? fonts(f) : null; } });
  await failsWith('doc-font', answer);
  if (!asked.has(EAST_FILES.zh)) throw new Error([...asked].join());
});
await check('PDF: passwords', async () => {
  const bytes = await samplePdf({ password: 'secret' });
  await failsWith('doc-password', run(file('a.pdf', bytes)));
  await failsWith('doc-password', inspectDocument(file('a.pdf', bytes)));
  const r = await run(file('a.pdf', bytes), { password: 'secret' });
  has(await textOfPdf(r.bytes), 'Theax riverax');
  // Only a limit on copying or printing: opens without a password.
  has(await textOfPdf((await run(file('a.pdf', await samplePdf({ password: '' })))).bytes), 'Theax riverax');
});
await check('PDF: a scan has no text', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const picture = doc.context.register(PDFRawStream.of(doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }), new Uint8Array([90])));
  page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { P: picture } }));
  page.node.set(PDFName.of('Contents'), doc.context.register(PDFRawStream.of(doc.context.obj({}), strToU8('q 200 0 0 200 0 0 cm /P Do Q'))));
  const bytes = await doc.save();
  const info = await inspectDocument(file('a.pdf', bytes));
  is(info.textFound, false);
  is(info.sample, '');
  await failsWith('doc-no-text', run(file('a.pdf', bytes)));
});
await check('PDF: nothing runs by itself in the new file', async () => {
  const doc = await PDFDocument.load(await samplePdf());
  doc.catalog.set(PDFName.of('OpenAction'), doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }));
  const out = await PDFDocument.load((await run(file('a.pdf', await doc.save()))).bytes);
  is(out.catalog.has(PDFName.of('OpenAction')), false);
});
await check('PDF: a small file that unpacks to gigabytes is refused', async () => {
  const zeros = new Uint8Array(80 * 1024 * 1024).fill(32);
  const packed = zlibSync(zeros);
  const page = await PDFDocument.create();
  page.addPage([200, 200]).node.set(PDFName.of('Contents'), page.context.register(PDFRawStream.of(page.context.obj({ Filter: 'FlateDecode' }), packed)));
  await failsWith('doc-too-big', run(file('a.pdf', await page.save())));
  const head = strToU8(`%PDF-1.5\n1 0 obj\n<</Type/ObjStm/N 1/First 4/Filter/FlateDecode/Length ${packed.length}>>\nstream\n`);
  const bomb = Buffer.concat([head, packed, strToU8('\nendstream\nendobj\ntrailer<</Root 2 0 R>>\n%%EOF')]);
  await failsWith('doc-too-big', run(file('b.pdf', new Uint8Array(bomb))));
});
await check('PDF: damaged files end with a code, never with a crash or a hang', async () => {
  const good = await (await PDFDocument.load(await samplePdf())).save({ useObjectStreams: false });
  let done = 0;
  const codes = {};
  // Always the same damage: a simple generator instead of Math.random.
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 100; round++) {
    const bad = good.slice(0, round % 3 === 0 ? next(good.length) + 20 : good.length);
    for (let k = 0; k < 1 + (round % 5) * 3; k++) bad[8 + next(bad.length - 8)] = next(256);
    try {
      await run(file('a.pdf', bad));
      done++;
    } catch (e) {
      if (!/^doc-/.test(e?.code ?? '')) throw e;
      codes[e.code] = (codes[e.code] ?? 0) + 1;
    }
  }
  console.log(`      ${done} could still be read, refused: ${JSON.stringify(codes)}`);
});

// ---- DOCX ----------------------------------------------------------------------------------
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const docx = (body, more = {}) => zipSync({
  '[Content_Types].xml': strToU8('<Types/>'),
  'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`),
  'word/styles.xml': strToU8(`<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
  'word/media/image1.png': new Uint8Array([1, 2, 3, 4]),
  ...more,
});
const r = (t, props = '') => `<w:r>${props && `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const field = (code, shown) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${shown}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const inside = (result, name = 'word/document.xml') => new TextDecoder().decode(unzipSync(result.bytes)[name]);

await check('DOCX: looks, links, fields, tabs, tables and pictures', async () => {
  const body = `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${r('The great ')}${r('river', '<w:b/>')}${r(' &amp; the sea')}</w:p>`
    + `<w:p>${r('Look at ')}<w:hyperlink r:id="rId5">${r('this page', '<w:color w:val="0000FF"/>')}</w:hyperlink>${r(' or https://example.com/a now')}<w:r><w:footnoteReference w:id="2"/></w:r></w:p>`
    + `<w:p>${r('Page ')}${field('PAGE', r('3'))}${r(' of the book')}<w:r><w:tab/></w:r>${r('Right side')}</w:p>`
    + `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="0"/></w:tblPr><w:tr><w:tc><w:p>${r('Inside the table')}</w:p></w:tc></w:tr></w:tbl>`
    + `<w:p>${r('int main()', '<w:rFonts w:ascii="Consolas"/>')}</w:p>`;
  const out = await run(file('a.docx', docx(body)));
  const xml = inside(out);
  has(xml, '<w:pStyle w:val="Heading1"/>', '>Theax greatax </w:t>', '<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">riverax</w:t>', ' &amp; theax seaax',
    '<w:hyperlink r:id="rId5"><w:r><w:rPr><w:color w:val="0000FF"/></w:rPr><w:t xml:space="preserve">thisax pageax</w:t></w:r></w:hyperlink>',
    'https://example.com/a', '<w:footnoteReference w:id="2"/>', ' PAGE ', '>3</w:t>', '<w:tab/>', 'Rightax sideax', 'Insideax theax tableax', 'int main()');
  is((xml.match(/fldChar /g) ?? []).length, 3, 'field ends');
  is(unzipSync(out.bytes)['word/media/image1.png'].join(), '1,2,3,4');
  has(inside(out, 'word/styles.xml'), 'w:val="id-ID"');
  const info = await inspectDocument(file('a.docx', docx(body)));
  has(info.sample, 'The great river & the sea');
});
await check('DOCX: Arabic runs from the right', async () => {
  const body = `<w:p><w:pPr><w:jc w:val="both"/></w:pPr>${r('The river', '<w:b/><w:sz w:val="28"/>')}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="G"/><w:tblW w:w="0"/></w:tblPr><w:tr><w:tc><w:p>${r('A cell')}</w:p></w:tc></w:tr></w:tbl>`;
  const xml = inside(await run(file('a.docx', docx(body)), { to: 'ar', translate: async (t) => t.map(() => 'النهر') }));
  has(xml, '<w:pPr><w:bidi/><w:jc w:val="both"/></w:pPr>', '<w:b/><w:bCs/><w:sz w:val="28"/><w:szCs w:val="28"/><w:rtl/>', '<w:tblStyle w:val="G"/><w:bidiVisual/><w:tblW');
});
await check('DOCX: a translator that loses or doubles tags cannot break the file', async () => {
  const body = `<w:p>${r('See ')}${field('HYPERLINK "x"', r('the page', '<w:u w:val="single"/>'))}${r(' and the picture')}<w:r><w:drawing><a/></w:drawing></w:r>${r(' below it')}</w:p>`;
  for (const translate of [
    async (t) => t.map((x) => x.replace(/<[^<>]*>/g, '')),
    async (t) => t.map((x) => x + x),
    async (t) => t.map((x) => x.split(/(<span id="\d+"><\/span>)/).reverse().join('')),
    async (t) => t.map(() => ''),
    async (t) => t.map(() => '<b><span id="9">"\'><script>'),
  ]) {
    const xml = inside(await run(file('a.docx', docx(body)), { translate }));
    is((xml.match(/<w:drawing>/g) ?? []).length, 1, 'pictures');
    is((xml.match(/w:fldCharType="(begin|separate|end)"/g) ?? []).join(), 'w:fldCharType="begin",w:fldCharType="separate",w:fldCharType="end"', 'field');
    hasNot(xml, '<script>');
  }
});
await check('DOCX: its words for the preview', async () => {
  const { docxBlocks } = await import('../src/services/documents/docxText.ts');
  const body = `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${r('Fish &amp; chips')}</w:p><w:p>${r('At ')}${r('nine', '<w:b/>')}<w:hyperlink>${r(' here', '<w:i w:val="0"/>')}</w:hyperlink></w:p>`
    + `<w:p><w:pPr><w:numPr/></w:pPr>${r('First')}</w:p><w:p></w:p><w:tbl><w:tr><w:tc><w:p>${r('A')}</w:p><w:p>${r('B')}</w:p></w:tc><w:tc><w:p>${r('C')}</w:p></w:tc></w:tr></w:tbl><w:p><w:del>${r('gone')}</w:del></w:p>`;
  const plain = (text) => ({ text, bold: false, italic: false });
  is(JSON.stringify(docxBlocks(docx(body))), JSON.stringify([
    { is: 'heading', level: 2, runs: [plain('Fish & chips')] },
    { is: 'text', runs: [plain('At '), { text: 'nine', bold: true, italic: false }, plain(' here')] },
    { is: 'item', runs: [plain('First')] },
    { is: 'table', rows: [['A\nB', 'C']] },
  ]));
  is(docxBlocks(docx(`<w:p>${r('x')}</w:p>`.repeat(5000))).length, 1500, 'only a look at it');
});

await check('DOCX: zip bombs, wrong XML, other zips, old Word files', async () => {
  const big = new Uint8Array(70 * 1024 * 1024).fill(32);
  await failsWith('doc-too-big', run(file('a.docx', docx('', { 'word/document.xml': big }))));
  // The size in the zip is a lie; what counts is what comes out.
  const lie = Buffer.from(docx('', { 'word/document.xml': big }));
  for (let at = lie.indexOf('PK\x01\x02'); at >= 0; at = lie.indexOf('PK\x01\x02', at + 1)) lie.writeUInt32LE(10, at + 24);
  await failsWith('doc-too-big', run(file('a.docx', new Uint8Array(lie))));
  await failsWith('doc-damaged', run(file('a.docx', docx('<w:p><w:r></w:p>'))));
  await failsWith('doc-damaged', run(file('a.docx', docx('<w:p>'.repeat(5000) + '</w:p>'.repeat(5000)))));
  await failsWith('doc-type', run(file('a.docx', zipSync({ 'hello.txt': strToU8('hello') }))));
  await failsWith('doc-damaged', run(file('a.docx', docx('').slice(0, 300))));
  await failsWith('doc-type', run(file('a.doc', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(600).fill(0)]))));
  is(deflateSync(new Uint8Array(1)).length > 0, true);
});

// ---- Text ----------------------------------------------------------------------------------
await check('Markdown', async () => {
  const s = '---\ntitle: keep\n---\n# The title\n\nSome **bold words** and `code here` in\ntwo lines, see [the page](https://a.b/c_d).\n\n- [ ] first thing\n\n| Name | Size |\n|---|---|\n| big | small |\n\n```\nkeep this code\n```\n';
  const out = read(await run(text('a.md', s)));
  has(out, 'title: keep', '# Theax titleax', '**boldax wordsax**', '`code here`', '[theax pageax](https://a.b/c_d)', '- [ ] firstax thingax', '| Nameax | Sizeax |\n|---|---|\n', 'keep this code');
});
await check('Subtitles', async () => {
  const out = read(await run(text('a.srt', '1\r\n00:00:01,000 --> 00:00:03,000\r\n<i>Hello there</i>\r\nmy friend\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\n- Yes please\r\n- Not today\r\n')));
  has(out, '1\r\n00:00:01,000 --> 00:00:03,000\r\n<i>Helloax thereax</i>', '\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\n- Yesax pleaseax\r\n- Notax todayax');
  has(read(await run(text('a.vtt', 'WEBVTT\n\nNOTE keep me\n\n00:01.000 --> 00:02.000 line:0\n<v Anna>Good morning\n'))), 'WEBVTT\n\nNOTE keep me\n', 'line:0\n<v Anna>Goodax morningax');
});
await check('HTML: scripts, styles and addresses stay', async () => {
  const s = '<!DOCTYPE html><html lang="en"><head><title>The page</title><style>p{}</style></head><body><p class="a">Some <b>bold</b> words &eacute; <a href="?a=1&amp;b=2">here</a><br>next</p><script>var the = "<p>word</p>"</script><pre>keep it</pre><p><b>open <p>next one</b></p>';
  const out = read(await run(text('a.html', s), { to: 'ar' }));
  has(out, '<html lang="ar" dir="rtl">', '<title>Theax pageax</title>', '<style>p{}</style>', '<p class="a">Someax <b>boldax</b> wordsax é', '<a href="?a=1&amp;b=2">hereax</a><br>nextax</p>', 'var the = "<p>word</p>"', '<pre>keep it</pre>', '<p><b>openax <p>nextax oneax</b></p>');
});
await check('Text: cut lines are put together and cut again; other letters', async () => {
  const line = 'The water in the river is cold and clear in the early morning of the';
  const out = read(await run(text('a.txt', [line, line, line, line, line, 'short end.', '', 'Another one'].join('\n'))));
  has(await read(await run(text('a.html', '<p>one &unknown; two</p>'), { translate: async (t) => t })), 'one &unknown; two');
  has(out, '\n\nAnotherax oneax');
  if (Math.max(...out.split('\n').map((l) => l.length)) > 72) throw new Error('too wide');
  const wide = new Uint8Array([0xff, 0xfe, ...Buffer.from('Hello world', 'utf16le')]);
  is(read(await run(file('b.txt', wide))), 'Helloax worldax');
  is(read(await run(file('c.txt', new Uint8Array(Buffer.from('The caf\xe9 house', 'latin1'))))), 'Theax caféax houseax');
});
await check('Kinds of files', async () => {
  is(documentKind(text('x.bin', '%PDF-1.4')), 'pdf');
  for (const name of ['a.exe', 'noending', 'a.png']) await failsWith('doc-type', run(text(name, 'hello there')));
  await failsWith('doc-type', run(file('a.txt', new Uint8Array([0x4d, 0x5a, 0, 0, 1]))));
  await failsWith('doc-no-text', run(text('a.txt', '12345\n\n---')));
});

// ---- The translator ------------------------------------------------------------------------
await check('Texts sent: never too long, at most 40, each only once', async () => {
  const s = Array.from({ length: 120 }, (_, i) => `Sentence number ${i} about water. ${'It flows and flows and flows to the sea. '.repeat(i % 60)}`).join('\n\n');
  const seen = new Set();
  await run(text('a.md', `${s}\n\n${s}`), {
    translate: async (t) => {
      if (t.length > 40 || t.some((x) => x.length > 1800) || (t.length > 1 && t.join('').length > 4500)) throw new Error(`${t.length} texts, ${t.join('').length} characters`);
      for (const x of t) {
        if (seen.has(x)) throw new Error('asked twice');
        seen.add(x);
      }
      return t;
    },
  });
});
await check('Cancelling, and a translator that fails', async () => {
  const stop = new AbortController();
  await failsWith('doc-cancelled', run(file('a.pdf', await samplePdf()), { signal: stop.signal, translate: async (t) => { stop.abort(); return t; } }));
  await failsWith('doc-translate', run(text('a.txt', 'Hello there'), { translate: async () => { throw new Error('no network'); } }));
  await failsWith('doc-translate', run(text('a.txt', 'Hello there'), { translate: async () => [] }));
});
await check('A look that comes back far too wide is left out, a proper one stays', async () => {
  const word = `<w:p>${r('Nothing else here has changed since the ')}${r('spring', '<w:b/>')}${r(' of that year, and nobody expects that it will.')}</w:p>`;
  const wide = inside(await run(file('a.docx', docx(word)), { translate: async (t) => t.map((x) => x.replace('<b>', '').replace('Nothing', '<b>Nothing')) }));
  has(wide, 'Nothing else here has changed since the spring of that year, and nobody expects that it will.');
  if (wide.includes('<w:b/>')) throw new Error('the whole sentence is bold');
  has(inside(await run(file('a.docx', docx(word)), { translate: async (t) => t })), '<w:b/>');
});
await check('A translator without tags', async () => {
  const out = inside(await run(file('a.docx', docx(`<w:p>${r('The & river'.replace('&', '&amp;'))}${r('flows', '<w:b/>')}<w:r><w:footnoteReference w:id="1"/></w:r></w:p>`)), { markup: 'none', translate: async (t) => { if (t.some((x) => /[<>]|&amp;/.test(x))) throw new Error(t.join('|')); return t.map((x) => x.toUpperCase()); } }));
  has(out, 'THE &amp; RIVER', '<w:footnoteReference w:id="1"/>');
});

console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
