import { AlertTriangle, Check, X } from 'lucide-react';
import { Toaster, resolveValue, type Toast } from 'react-hot-toast';
import Bird from '@/skins/Bird';
import SkinScene from '@/skins/SkinScene';
import { useNoticeDressed, useSkin } from '@/skins/useSkin';

/** What Settings has to say, at the top in the middle: saved, up to date, or what went wrong. */
export default function Notices() {
  return (
    <Toaster position="top-center" gutter={8} containerStyle={{ top: 14, zIndex: 9998 }} toastOptions={{ duration: 2600 }}>
      {(note) => <Notice note={note} />}
    </Toaster>
  );
}

/** Dressed like the app, with its bird, or plain. A second line after a line break is the smaller one. */
function Notice({ note }: { note: Toast }) {
  const [skin] = useSkin();
  const [dressed] = useNoticeDressed();
  const said = resolveValue(note.message, note);
  const [main, small] = typeof said === 'string' ? said.split('\n') : [said, ''];
  const kind = note.type === 'error' ? 'error' : note.icon ? 'mind' : 'good';
  const [Mark, colours] = kind === 'error' ? [X, 'bg-danger text-white'] as const : kind === 'mind' ? [AlertTriangle, 'bg-warn text-white'] as const : [Check, 'bg-accent text-on-accent'] as const;
  return (
    <div
      {...note.ariaProps}
      className={`${note.visible ? 'vt-note-in' : 'vt-note-out'} relative flex max-w-[460px] items-center gap-3 overflow-hidden rounded-[13px] border border-line bg-group py-2 pr-4 text-ink shadow-pop ${dressed ? 'pl-2' : 'pl-3'}`}
    >
      {dressed ? (
        <span className="relative shrink-0" aria-hidden="true">
          <span data-theme="dark" className="relative block h-[38px] w-[58px] overflow-hidden rounded-[8px]">
            <SkinScene skin={skin} lively className="h-full w-full" />
            <Bird key={skin} skin={skin} className="absolute left-1/2 top-[5px] w-[44px] -translate-x-1/2" />
          </span>
          <span className={`absolute -bottom-1 -right-1.5 grid h-[17px] w-[17px] place-items-center rounded-full ring-2 ring-group ${colours}`}><Mark size={kind === 'mind' ? 10 : 11} strokeWidth={3} /></span>
        </span>
      ) : (
        <span className={`grid h-[20px] w-[20px] shrink-0 place-items-center rounded-full ${colours}`} aria-hidden="true"><Mark size={12} strokeWidth={3} /></span>
      )}
      <span className="min-w-0 leading-tight">
        <span className="block text-[13px] font-medium leading-[1.35]">{main}</span>
        {small && <span className="mt-0.5 block text-[11.5px] text-ink-2">{small}</span>}
      </span>
    </div>
  );
}
