import { DocumentError } from './types.ts';

/**
 * Reads XML and HTML as text, never with the browser's own parser: nothing is loaded, run or
 * expanded. What is not translated comes out letter for letter as it went in.
 */
export interface Token {
  kind: 'open' | 'close' | 'single' | 'text' | 'other';
  /** Name of a tag; in HTML in small letters. */
  name: string;
  raw: string;
}

const RAW = /^(script|style|textarea|xmp|iframe|noembed|noframes|plaintext)$/;
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;

export function tokens(source: string, html = false): Token[] {
  const out: Token[] = [];
  const until = (at: number, what: string): number => {
    const end = source.indexOf(what, at);
    return end < 0 ? source.length : end + what.length;
  };
  let text = 0;
  let at = source.indexOf('<');
  while (at >= 0) {
    const next = source[at + 1] ?? '';
    let end: number;
    let kind: Token['kind'] = 'other';
    let name = '';
    if (source.startsWith('<!--', at)) end = until(at, '-->');
    else if (source.startsWith('<![CDATA[', at)) end = until(at, ']]>');
    else if (next === '?' || next === '!') end = until(at, '>');
    else if (next === '/' || /[A-Za-z_]/.test(next)) {
      end = at + 1;
      let quote = '';
      for (; end < source.length; end++) {
        const c = source[end];
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") {
          // An apostrophe only opens a value behind "=".
          if (!html || /=\s*$/.test(source.slice(Math.max(at, end - 5), end))) quote = c;
        } else if (c === '>') break;
      }
      end++;
      name = /^<\/?([^\s/>]+)/.exec(source.slice(at, Math.min(end, at + 200)))?.[1] ?? '';
      if (html) name = name.toLowerCase();
      kind = next === '/' ? 'close' : source[end - 2] === '/' || (html && VOID.test(name)) ? 'single' : 'open';
    } else {
      if (!html) throw new DocumentError('doc-damaged', 'xml');
      at = source.indexOf('<', at + 1);
      continue;
    }
    if (at > text) out.push({ kind: 'text', name: '', raw: source.slice(text, at) });
    out.push({ kind, name, raw: source.slice(at, end) });
    text = end;
    if (html && kind === 'open' && RAW.test(name)) {
      const close = new RegExp(`</${name}[\\s>/]`, 'gi');
      close.lastIndex = end;
      const stop = close.exec(source)?.index ?? source.length;
      if (stop > end) out.push({ kind: 'other', name: '', raw: source.slice(end, stop) });
      text = stop;
    }
    at = source.indexOf('<', text);
  }
  if (text < source.length) out.push({ kind: 'text', name: '', raw: source.slice(text) });
  return out;
}

export interface Element {
  name: string;
  /** The attributes as they are written, with the space in front. */
  head: string;
  children: Node[];
}
export type Node = Element | string;

export const make = (name: string, children: Node[] = [], head = ''): Element => ({ name, head, children });
export const isElement = (n: Node | undefined, name?: string): n is Element => typeof n === 'object' && (name === undefined || n.name === name);
export const child = (e: Element | null | undefined, name: string): Element | undefined => e?.children.find((c): c is Element => isElement(c, name));
export const attribute = (e: Element, name: string): string => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(e.head)?.slice(1).find((v) => v !== undefined) ?? '';

export function parseXml(source: string): Node[] {
  const top: Node[] = [];
  const stack: Element[] = [];
  let inside = top;
  for (const t of tokens(source)) {
    if (t.kind === 'open' || t.kind === 'single') {
      const e = make(t.name, [], t.raw.slice(1 + t.name.length, t.kind === 'single' ? -2 : -1));
      inside.push(e);
      if (t.kind === 'open') {
        stack.push(e);
        inside = e.children;
        if (stack.length > 400) throw new DocumentError('doc-damaged', 'nesting');
      }
    } else if (t.kind === 'close') {
      if (stack.pop()?.name !== t.name) throw new DocumentError('doc-damaged', 'xml');
      inside = stack[stack.length - 1]?.children ?? top;
    } else inside.push(t.raw);
  }
  if (stack.length) throw new DocumentError('doc-damaged', 'xml');
  return top;
}

export function writeXml(nodes: Node[]): string {
  const out: string[] = [];
  const write = (n: Node): void => {
    if (typeof n === 'string') {
      out.push(n);
      return;
    }
    if (!n.children.length) {
      out.push(`<${n.name}${n.head}/>`);
      return;
    }
    out.push(`<${n.name}${n.head}>`);
    n.children.forEach(write);
    out.push(`</${n.name}>`);
  };
  nodes.forEach(write);
  return out.join('');
}
