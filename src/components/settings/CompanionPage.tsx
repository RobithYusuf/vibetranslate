import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '@/stores/appStore';
import { scaleValueFor } from '@/utils/constants';
import { formatShortcut } from '@/utils/helpers';
import { onCompanionView } from '@/services/companionPress';
import CompanionFrame, { type CompanionTells } from '../CompanionFrame';

/** What the program needs of the user's computer, and whether it has it. */
export interface May { id: 'mic' | 'access' | 'ears'; ok: boolean | null; busy?: string; go?: string; open: () => void }

/** The page of the companion program, in the menu like any other one. What stands in it is the program's own. */
export default function CompanionPage({ title, may, ownKey, onShortcuts }: { title: string; may: May[]; ownKey: string; onShortcuts: () => void }) {
  const shortcut = useAppStore((s) => s.prefs.companionShortcut), setPref = useAppStore((s) => s.setPref), scale = scaleValueFor(useAppStore((s) => s.uiScale)), frame = useRef<CompanionTells>(null);
  useEffect(() => onCompanionView((v) => frame.current?.tell('view', v)), []);
  const says = (what: string, data: unknown) => {
    if (what === 'allow') may.find((m) => m.id === data)?.open();
    else if (what === 'page') onShortcuts();
    // Its first key is the one it had; from then on it is chosen where all of them are.
    else if (what === 'key' && typeof data === 'string' && !useAppStore.getState().prefs.companionShortcut) setPref('companionShortcut', data);
    else if (what === 'on') setPref('companionOn', data === true);
    else if (what === 'language' && (data === 'id' || data === 'en')) useAppStore.getState().setUiLanguage(data);
    else if (what === 'settings') void invoke('show_settings_window').catch(() => {});
  };
  return <CompanionFrame ref={frame} scale={scale} path="/index.html" title={title} onSays={says} around={{ may: may.map(({ open: _, ...m }) => m), keys: shortcut ? formatShortcut(shortcut).split(/\s*\+\s*|\s+/) : [], ownKey }} />;
}
