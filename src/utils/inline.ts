/** A piece of a line, and how it stands there. */
export interface Piece { text: string; as?: 'bold' | 'italic' | 'code' | 'gone' }

const MARKED = /(\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*|`[^`\n]+`|~~[^~\n]+~~|\[[^\][\n]+\]\(https?:\/\/[^\s)]+\))/;
const ITALIC = /((?:^|[^\w*])\*[^\s*](?:[^*\n]*[^\s*])?\*(?![\w*]))/;

/** For reading: a line of Markdown as it is meant, instead of with its signs. Only what is shown; copied and
 *  pasted, the text keeps them. */
export function inline(text: string): Piece[] {
  return text.split(MARKED).filter(Boolean).flatMap((part): Piece[] => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return [{ text: part.slice(2, -2), as: 'bold' }];
    if (/^`[^`]+`$/.test(part)) return [{ text: part.slice(1, -1), as: 'code' }];
    if (/^~~[^~]+~~$/.test(part)) return [{ text: part.slice(2, -2), as: 'gone' }];
    const link = /^\[([^\]]+)\]\(https?:/.exec(part);
    if (link) return [{ text: link[1] }];
    return part.split(ITALIC).filter(Boolean).flatMap((p): Piece[] => {
      const m = /^([^\w*]?)\*([^*]+)\*$/.exec(p);
      return m ? [...(m[1] ? [{ text: m[1] }] : []), { text: m[2], as: 'italic' }] : [{ text: p }];
    });
  });
}
