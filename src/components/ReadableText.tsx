import { useMemo } from 'react';
import { inline } from '@/utils/inline';
import { readable } from '@/utils/readable';

/** What Markdown marks as bold is bold here, and so on. Copied and pasted, the text keeps its signs. */
const words = (text: string) => inline(text).map((p, i) => {
  if (p.as === 'bold') return <strong key={i} className="font-semibold">{p.text}</strong>;
  if (p.as === 'italic') return <em key={i}>{p.text}</em>;
  if (p.as === 'gone') return <s key={i} className="opacity-60">{p.text}</s>;
  if (p.as === 'code') return <code key={i} className="rounded-[4px] bg-ink/[0.07] px-[0.3em] py-[0.05em] font-mono text-[0.9em]">{p.text}</code>;
  return p.text;
});

/** A translation laid out for reading: paragraphs, lists and tables (see readable). */
export default function ReadableText({ text, className = '' }: { text: string; className?: string }) {
  const blocks = useMemo(() => readable(text), [text]);
  return (
    // Each block in its own direction: Arabic and Hebrew read from the right.
    <div className={`space-y-[0.8em] break-words select-text ${className}`}>
      {blocks.map((b, i) => {
        if (b.kind === 'text') return <p key={i} dir="auto" className="whitespace-pre-line">{words(b.text)}</p>;
        if (b.kind === 'heading') return <p key={i} dir="auto" className="font-semibold">{words(b.text)}</p>;
        if (b.kind === 'quote') return <p key={i} dir="auto" className="whitespace-pre-line border-s-2 border-line-strong ps-3 text-ink-2">{words(b.text)}</p>;
        if (b.kind === 'code') return <pre key={i} dir="ltr" className="whitespace-pre-wrap break-words rounded-[6px] bg-ink/[0.06] px-3 py-2 font-mono text-[0.85em] leading-[1.5]">{b.text}</pre>;
        if (b.kind === 'rule') return <hr key={i} className="border-line" />;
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
