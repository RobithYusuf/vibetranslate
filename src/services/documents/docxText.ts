import { attribute, child, isElement, parseXml, type Element, type Node } from './markup.ts';
import { unescape } from './segments.ts';
import { Zip } from './zip.ts';

export interface Run { text: string; bold: boolean; italic: boolean }
/** A piece of a Word file for the preview: a heading (1 to 3), a paragraph, an item of a list, or a table. */
export type Block = { is: 'heading'; level: number; runs: Run[] } | { is: 'text' | 'item'; runs: Run[] } | { is: 'table'; rows: string[][] };

/** No more of a file is shown than this: it is a look at it, not the file. */
const MOST = 1500;

const on = (e: Element | undefined): boolean => !!e && !/^(0|false|none)$/.test(attribute(e, 'w:val'));

function runsOf(paragraph: Element): Run[] {
  const out: Run[] = [];
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      if (!isElement(n) || n.name === 'w:del' || n.name === 'w:pPr') continue;
      if (n.name !== 'w:r') { walk(n.children); continue; }
      const look = child(n, 'w:rPr');
      const text = n.children.map((c) => (!isElement(c) ? '' : c.name === 'w:t' ? unescape(c.children.filter((t) => typeof t === 'string').join('')) : c.name === 'w:tab' ? '\t' : c.name === 'w:br' ? '\n' : '')).join('');
      if (text) out.push({ text, bold: on(look && child(look, 'w:b')), italic: on(look && child(look, 'w:i')) });
    }
  };
  walk(paragraph.children);
  return out;
}

/** The words of a Word file with their headings, lists and tables. How it looks on paper only Word knows. */
export function docxBlocks(bytes: Uint8Array): Block[] {
  const source = new Zip(bytes).read('word/document.xml');
  const blocks: Block[] = [];
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      if (blocks.length >= MOST) return;
      if (!isElement(n)) continue;
      if (n.name === 'w:tbl') {
        const rows = n.children.filter((r): r is Element => isElement(r, 'w:tr')).map((r) => r.children.filter((c): c is Element => isElement(c, 'w:tc'))
          .map((c) => c.children.filter((p): p is Element => isElement(p, 'w:p')).map((p) => runsOf(p).map((x) => x.text).join('')).join('\n')));
        if (rows.length) blocks.push({ is: 'table', rows: rows.slice(0, 200) });
      } else if (n.name === 'w:p') {
        const runs = runsOf(n);
        if (!runs.some((r) => r.text.trim())) continue;
        const how = child(n, 'w:pPr'), style = how && child(how, 'w:pStyle');
        const level = /^(?:heading|berschrift|judul)\s*(\d)|^(title)$/i.exec(style ? attribute(style, 'w:val') : '');
        if (level) blocks.push({ is: 'heading', level: level[2] ? 1 : Math.min(3, Number(level[1])), runs });
        else blocks.push({ is: how && child(how, 'w:numPr') ? 'item' : 'text', runs });
      } else if (n.name !== 'w:sectPr') walk(n.children);
    }
  };
  walk(parseXml(source ?? ''));
  return blocks;
}
