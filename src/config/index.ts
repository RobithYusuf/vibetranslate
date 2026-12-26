// App Configuration - Single source of truth

export const APP_CONFIG = {
  APP_NAME: 'VibeTranslate',
  DOMAIN: 'vibetranslate.web.id',

  // API URL - always production. vibetranslate.id (the old domain) lapsed on 2026-12-22;
  // the same Workers answer on vibetranslate.web.id.
  // VITE_API_URL is only set by the smoke test (scripts/smoke), never for a release.
  get API_URL(): string {
    return import.meta.env.VITE_API_URL || 'https://api.vibetranslate.web.id';
  },
};

export default APP_CONFIG;
