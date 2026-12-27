import { useEffect } from 'react';
import { useI18n } from '@/i18n';
import { runOverlay } from '@/services/overlayEngine';

/** The hidden page behind the overlay for streaming programs (src-tauri/src/overlay.rs): it shows nothing itself. */
export default function OverlayEngine() {
  const { language } = useI18n();
  useEffect(() => runOverlay(language), [language]);
  return null;
}
