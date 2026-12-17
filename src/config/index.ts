// App Configuration - Single source of truth

// Check if running in development mode
const isDev = typeof window !== 'undefined' && 
  (window.location.hostname === 'localhost' || window.location.port === '1420');

export const APP_CONFIG = {
  // App info
  APP_NAME: 'VibeTranslate',
  APP_VERSION: '1.0.33',
  
  // URLs
  DOMAIN: 'vibetranslate.web.id',
  
  // API URL - always production. vibetranslate.id (the old domain) lapsed on 2026-12-22;
  // the same Workers answer on vibetranslate.web.id.
  get API_URL() {
    return 'https://api.vibetranslate.web.id';
  },
  
  // Landing page
  get WEB_URL() {
    return isDev 
      ? 'http://localhost:3000' 
      : 'https://vibetranslate.web.id';
  },
  
  // Pricing page
  get PRICING_URL() {
    return `${this.WEB_URL}/#pricing`;
  },
  
  // Support email
  SUPPORT_EMAIL: 'vibetranslateid@gmail.com',
  
  // Cache settings
  STATUS_CACHE_DURATION: 1000 * 60 * 60, // 1 hour
  FOCUS_CHECK_COOLDOWN: 1000 * 60 * 5, // 5 minutes
  
  // License
  LICENSE_PREFIX: 'VIBE',
  MAX_DEVICES: 3,
};

export default APP_CONFIG;
