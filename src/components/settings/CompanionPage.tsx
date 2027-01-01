import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { scaleValueFor } from '@/utils/constants';
import { formatShortcut } from '@/utils/helpers';
import { onCompanionView } from '@/services/companionPress';
import { isShortcut, saySaved } from '@/services/shortcutSaved';
import { PREF_SHORTCUTS } from './useShortcutRecorder';
import CompanionFrame, { type CompanionTells } from '../CompanionFrame';

/** What the program needs of the user's computer, and whether it has it. */
export interface May { id: 'mic' | 'access' | 'ears'; ok: boolean | null; busy?: string; go?: string; open: () => void }

/** The page of the companion program, in the menu like any other one. What stands in it is the program's own. */
export default function CompanionPage({ title, may, ownKey, onShortcuts }: { title: string; may: May[]; ownKey: string; onShortcuts: () => void }) {
  const shortcut = useAppStore((s) => s.prefs.companionShortcut), setPref = useAppStore((s) => s.setPref), scale = scaleValueFor(useAppStore((s) => s.uiScale)), frame = useRef<CompanionTells>(null);
  const { t } = useI18n();
  useEffect(() => () => useAppStore.getState().setRecordingShortcut(false), []);
  useEffect(() => onCompanionView((v) => frame.current?.tell('view', v)), []);
  const says = (what: string, data: unknown) => {
    if (what === 'allow') may.find((m) => m.id === data)?.open();
    else if (what === 'page') onShortcuts();
    // Its first key is the one it had; from then on it is chosen where all of them are.
    else if (what === 'key' && typeof data === 'string' && !useAppStore.getState().prefs.companionShortcut) setPref('companionShortcut', data);
    // A new one, chosen on its page. While that listens for it, no mouse button does what it does otherwise.
    else if (what === 'rekey' && isShortcut(data)) {
      const s = useAppStore.getState();
      setPref('companionShortcut', data);
      saySaved(data, [s.shortcut, s.popupShortcut, s.enhanceShortcut, s.voiceShortcut, s.voiceOriginalShortcut, ...PREF_SHORTCUTS.filter((k) => k !== 'companion').map((k) => s.prefs[`${k}Shortcut`])], t);
    } else if (what === 'rekeying') useAppStore.getState().setRecordingShortcut(data === true);
    else if (what === 'on') setPref('companionOn', data === true);
    else if (what === 'language' && (data === 'id' || data === 'en')) useAppStore.getState().setUiLanguage(data);
    else if (what === 'settings') void invoke('show_settings_window').catch(() => {});
  };
  return <CompanionFrame ref={frame} scale={scale} path="/index.html" title={title} onSays={says} around={{ may: may.map(({ open: _, ...m }) => m), keys: shortcut ? formatShortcut(shortcut).split(/\s*\+\s*|\s+/) : [], shortcut, ownKey }} />;
}
