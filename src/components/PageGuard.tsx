import { Component, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useI18n } from '@/i18n';
import { diag, errorKind } from '@/services/diag';
import { btnSecondary } from './settings/ui';

function Broken({ onAgain }: { onAgain: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="grid justify-items-center gap-3 rounded-group border border-line bg-group px-6 py-12 text-center">
      <AlertTriangle size={22} className="text-warn" />
      <div>
        <p className="text-[14px] font-semibold text-ink">{t('pageBroken')}</p>
        <p className="mx-auto mt-1 max-w-[46ch] text-pretty text-[12.5px] leading-[1.5] text-ink-2">{t('pageBrokenSays')}</p>
      </div>
      <button type="button" onClick={onAgain} className={btnSecondary}><RotateCcw size={13} />{t('pageBrokenAgain')}</button>
    </div>
  );
}

/** A page of the settings that fails to draw says so, and the rest goes on: without this React takes
 *  the whole window away, and an empty window tells nobody anything. Give it the page's name as `key`. */
export default class PageGuard extends Component<{ page: string; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  componentDidCatch(error: unknown) {
    // The kind and the place only; a message may hold what somebody wrote.
    diag('app', `page ${this.props.page} failed to draw: ${errorKind(error instanceof Error ? error.name : String(error))}`);
  }

  render() {
    return this.state.broken ? <Broken onAgain={() => this.setState({ broken: false })} /> : this.props.children;
  }
}
