import toast from 'react-hot-toast';

/** Says what was done, with the way back beside it. Only for the last change: an older one would take back the later ones too. */
export function done(text: string, undo: string, back: () => void): void {
  toast.success((n) => (
    <span className="flex items-center gap-3">
      <span>{text}</span>
      <button type="button" onClick={() => { toast.dismiss(n.id); back(); }} className="shrink-0 font-semibold text-accent-ink hover:underline">{undo}</button>
    </span>
  ), { id: 'word-map', duration: 6000 });
}
