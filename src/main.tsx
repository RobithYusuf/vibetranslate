import React from 'react';
import ReactDOM from 'react-dom/client';
// Bundled fonts (CSP-safe, offline). User picks one in Settings → Appearance.
import '@fontsource-variable/inter';
import '@fontsource-variable/geist';
import '@fontsource-variable/manrope';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/onest';
import App from './App';
import './styles.css';
import './skins/skins.css';

// Production only: disable the right-click context menu (which is the only path to any
// inspect-like action) EVERYWHERE except editable fields, so copy/paste/select still work
// in text inputs. In dev it's left enabled so devtools/inspect stay available for debugging.
if (import.meta.env.PROD) {
  document.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target?.closest('input, textarea, [contenteditable="true"]')) {
      e.preventDefault();
    }
  });
}

// A file let go beside the place for it would be opened by the window, in place of the app.
for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, (e) => {
    if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'none';
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
