import { useMemo } from 'react';
import { inBold } from '@/utils/marks';
import { readable } from '@/utils/readable';

/** What a text in Markdown marks as bold is bold here. Copied and pasted, it keeps its marks. */
const words = (text: string) => inBold(text).map((p, i) => (p.bold ? <strong key={i} className="font-semibold">{p.text}</strong> : p.text));

/** A translation laid out for reading: paragraphs, lists and tables (see readable). */
export default function ReadableText({ text, className = '' }: { text: string; className?: string }) {
  const blocks = useMemo(() => readable(text), [text]);
  return (
    // Each block in its own direction: Arabic and Hebrew read from the right.
    <div className={`space-y-[0.8em] break-words select-text ${className}`}>
      {blocks.map((b, i) => {
        if (b.kind === 'text') return <p key={i} dir="auto" className="whitespace-pre-line">{words(b.text)}</p>;
        if (b.kind === 'list') {
          return (
            <ul key={i} dir="auto" className="space-y-[0.35em]">
              {b.items.map((item, n) => (
                <li key={n} className="flex gap-[0.6em]">
                  <span className="min-w-[1em] shrink-0 text-ink-3 tabular-nums">{item.mark}</span>
                  <span className="min-w-0">{words(item.text)}</span>
                </li>
              ))}
            </ul>
          );
        }
        return (
          <table key={i} dir="auto" className="w-full border-collapse text-[14px] leading-[1.45] font-normal">
            <tbody>
              {b.rows.map((row, r) => (
                <tr key={r} className={r === 0 ? 'font-semibold' : ''}>
                  {row.map((cell, c) => <td key={c} className="border border-line px-2.5 py-1.5 align-top">{words(cell)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}
