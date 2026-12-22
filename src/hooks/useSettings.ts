import { useEffect, useCallback } from 'react';
import { useAppStore, sanitizePrefs } from '@/stores/appStore';
import { loadSettings, saveSettings } from '@/services/storage';
import { apiKeysKnown, loadAllApiKeys, saveAllApiKeys, migratePlaintextKeys } from '@/services/secrets';
import { Settings, AIProvider, LicenseStatus } from '@/types';
import { Language } from '@/i18n';
import { sanitizeCorrections } from '@/utils/voiceCorrections';
import { isEnabled as isAutostartEnabled } from '@tauri-apps/plugin-autostart';
import { encodeMouseShortcut } from '@/utils/mouseShortcut';
import { emit, listen } from '@tauri-apps/api/event';
import { DEFAULT_SHORTCUT, DEFAULT_POPUP_SHORTCUT, DEFAULT_TERMINAL_SHORTCUT, DEFAULT_VOICE_SHORTCUT, DEFAULT_VOICE_ORIGINAL_SHORTCUT } from '@/utils/constants';

// Validate shortcut format - modifier + key, OR a single function key (F1–F24).
// Mouse shortcuts ("Mouse3", "Hold3+Mouse0", "Alt+Mouse4") are valid too. A plain "Mouse3" is a
// single part, so the keyboard rule below rejected it and every launch silently reset the
// binding the user had just recorded back to the default.
function isValidShortcut(shortcut: string): boolean {
  if (!shortcut) return false;
  if (encodeMouseShortcut(shortcut) !== null) return true;
  const parts = shortcut.split('+').map(p => p.trim());
  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/i.test(shortcut.trim());
  if (parts.length < 2) return isFunctionKey || (!!parts[0] && !['control', 'ctrl', 'alt', 'shift', 'meta', 'command', 'commandorcontrol', 'super', 'doubletap'].includes(parts[0].toLowerCase()));

  // Last part should be the key (not a modifier)
  const lastPart = parts[parts.length - 1].toLowerCase();
  const modifiers = ['control', 'ctrl', 'alt', 'shift', 'meta', 'command', 'commandorcontrol', 'super'];

  // Last part should NOT be a modifier (it should be the actual key)
  return !modifiers.includes(lastPart);
}

// App (every window) and Settings (main window) both call this hook, so the load ran twice in
// the main window: double keychain reads and migration, and the second pass could land after
// Settings had synced autostart from the OS, putting the stale file value back. Once per window.
let loadStarted = false;

export function useSettings() {
  const {
    licenseKey,
    licenseStatus,
    appEnabled,
    uiLanguage,
    apiKeys,
    provider,
    model,
    shortcut,
    popupShortcut,
    terminalShortcut,
    sourceLang,
    targetLang,
    autoStart,
    enhanceEnabled,
    enhanceShortcut,
    customBaseURL,
    customModel,
    voiceEnabled,
    voiceShortcut,
    voiceOriginalShortcut,
    voiceAutoStop,
    voiceHoldToTalk,
    voicePopupPosition,
    voiceMaxMinutes,
    voiceSilenceSec,
    micDeviceId,
    voiceCorrections,
    voiceSoundEnabled,
    micAutoGain,
    voiceSttEngine,
    voiceCleanup,
    voiceLiveMode,
    uiFont,
    uiScale,
    soundEnabled,
    loadingEnabled,
    autoUpdateCheck,
    skippedUpdateVersion,
    prefs,
    setLicenseKey,
    setLicenseStatus,
    setAppEnabled,
    setSettingsLoaded,
    setUiLanguage,
    setApiKey,
    setProvider,
    setModel,
    setCustomBaseURL,
    setCustomModel,
    setShortcut,
    setPopupShortcut,
    setTerminalShortcut,
    setSourceLang,
    setTargetLang,
    setAutoStart,
    setEnhanceEnabled,
    setEnhanceShortcut,
    setVoiceEnabled,
    setVoiceAutoStop,
    setVoiceHoldToTalk,
    setVoicePopupPosition,
    setVoiceSoundEnabled,
    setMicAutoGain,
    setVoiceMaxMinutes,
    setVoiceSilenceSec,
    setMicDeviceId,
    setVoiceCorrections,
    setUiFont,
    setUiScale,
    setVoiceShortcut,
    setVoiceOriginalShortcut,
    setSoundEnabled,
    setLoadingEnabled,
    setAutoUpdateCheck,
    setSkippedUpdateVersion,
  } = useAppStore();

  useEffect(() => {
    if (loadStarted) return;
    loadStarted = true;
    const load = async () => {
      console.log('[Settings] Loading settings from storage...');
      try {
        const settings = await loadSettings();
        // Never log the raw settings — it contains API keys + license key. Log only shape.
        console.log('[Settings] Loaded:', settings ? { ...settings, apiKey: settings.apiKey ? '***' : undefined, apiKeys: '***', licenseKey: (settings as { licenseKey?: string }).licenseKey ? '***' : null } : null);
        if (settings) {
          // Load provider first (this sets its default model too).
          if (settings.provider) setProvider(settings.provider as AIProvider);
          // Load all API keys per provider. NOTE: this loop switches provider back and
          // forth (setProvider resets `model` to that provider's default), so it MUST run
          // BEFORE we restore the saved model below — otherwise the user's model choice is
          // silently clobbered to the default on every launch.
          // API keys now live in the OS credential store. An older build wrote them into
          // settings.json in plaintext, so anything still in the file is migrated across and
          // then dropped from the file on the next save.
          const plaintextKeys = (settings as { apiKeys?: Record<string, string | null> }).apiKeys;
          const migrated = await migratePlaintextKeys(plaintextKeys);
          const savedApiKeys = { ...(plaintextKeys || {}), ...(await loadAllApiKeys()) };
          if (migrated) {
            // Strip the plaintext copy NOW rather than waiting for the user to happen to
            // change a setting — leaving a readable key on disk is the whole problem.
            const { apiKeys: _dropped, ...withoutKeys } = settings as unknown as Record<string, unknown>;
            try {
              await saveSettings(withoutKeys as unknown as Settings);
              console.log('[Settings] plaintext API keys removed from the settings file');
            } catch (e) {
              console.warn('[Settings] could not rewrite settings without the keys:', e);
            }
          }
          if (savedApiKeys) {
            console.log('[Settings] Loading API keys per provider');
            // Set each provider's API key
            for (const p of ['server', 'openai', 'openrouter', 'groq', 'gemini', 'custom'] as AIProvider[]) {
              if (savedApiKeys[p]) {
                // Temporarily switch provider to set the key, then switch back
                const currentProvider = settings.provider as AIProvider || provider;
                setProvider(p);
                setApiKey(savedApiKeys[p]);
                setProvider(currentProvider);
              } else if (apiKeysKnown()) {
                // Removed in Settings: the brain went on using it until the app was restarted.
                useAppStore.getState().setApiKeyFor(p, null);
              }
            }
          } else if (settings.apiKey) {
            // Legacy: single apiKey - save it for current provider
            console.log('[Settings] Setting legacy API key');
            setApiKey(settings.apiKey);
          }
          // Restore the saved model LAST, after the provider/key dance above, so it isn't
          // overwritten by a setProvider() default.
          // Migrate models their provider has DELETED. Groq removed both Llama entries and
          // OpenRouter dropped the :free variant of one; a saved id pointing at any of them
          // fails on every request, and a BYOK user talks to the provider directly, so
          // nothing downstream can rescue them. The server tier is safe either way — its
          // allowlist falls back — but silently leaving a dead id in settings means the
          // update fixes nothing for the people it was released for.
          const savedModel = (settings as { model?: string }).model;
          if (savedModel) {
            const RETIRED: Record<string, string> = {
              'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
              'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
              'meta-llama/llama-3.3-70b-instruct:free': 'openai/gpt-oss-120b:free',
            };
            setModel(RETIRED[savedModel] ?? savedModel);
          }
          // Validate shortcuts before applying - reset to default if invalid
          const savedShortcut = settings.shortcut;
          const savedPopupShortcut = (settings as { popupShortcut?: string }).popupShortcut;
          const savedTerminalShortcut = (settings as { terminalShortcut?: string }).terminalShortcut;
          
          if (savedShortcut && isValidShortcut(savedShortcut)) {
            setShortcut(savedShortcut);
          } else if (savedShortcut) {
            console.warn(`[Settings] Invalid shortcut "${savedShortcut}", resetting to default`);
            setShortcut(DEFAULT_SHORTCUT);
          }
          
          if (savedPopupShortcut && isValidShortcut(savedPopupShortcut)) {
            setPopupShortcut(savedPopupShortcut);
          } else if (savedPopupShortcut) {
            console.warn(`[Settings] Invalid popupShortcut "${savedPopupShortcut}", resetting to default`);
            setPopupShortcut(DEFAULT_POPUP_SHORTCUT);
          }
          
          if (savedTerminalShortcut && isValidShortcut(savedTerminalShortcut)) {
            setTerminalShortcut(savedTerminalShortcut);
          } else if (savedTerminalShortcut) {
            console.warn(`[Settings] Invalid terminalShortcut "${savedTerminalShortcut}", resetting to default`);
            setTerminalShortcut(DEFAULT_TERMINAL_SHORTCUT);
          }
          if (settings.sourceLang) setSourceLang(settings.sourceLang);
          if (settings.targetLang) setTargetLang(settings.targetLang);
          // The OS login item is the source of truth (the user can remove it in System Settings);
          // the file value is only a fallback when the OS cannot be asked.
          try {
            setAutoStart(await isAutostartEnabled());
          } catch {
            if (settings.autoStart !== undefined) setAutoStart(settings.autoStart);
          }
          if (settings.enhanceEnabled !== undefined) setEnhanceEnabled(settings.enhanceEnabled);
          if (settings.enhanceShortcut) setEnhanceShortcut(settings.enhanceShortcut);
          // Voice-to-Text settings
          if ((settings as { voiceEnabled?: boolean }).voiceEnabled !== undefined) {
            setVoiceEnabled((settings as { voiceEnabled?: boolean }).voiceEnabled!);
          }
          if ((settings as { voiceAutoStop?: boolean }).voiceAutoStop !== undefined) {
            setVoiceAutoStop((settings as { voiceAutoStop?: boolean }).voiceAutoStop!);
          }
          if ((settings as { voiceHoldToTalk?: boolean }).voiceHoldToTalk !== undefined) {
            setVoiceHoldToTalk((settings as { voiceHoldToTalk?: boolean }).voiceHoldToTalk!);
          }
          if ((settings as { voicePopupPosition?: string }).voicePopupPosition) {
            setVoicePopupPosition((settings as { voicePopupPosition?: string }).voicePopupPosition!);
          }
          if ((settings as { voiceSoundEnabled?: boolean }).voiceSoundEnabled !== undefined) {
            setVoiceSoundEnabled((settings as { voiceSoundEnabled?: boolean }).voiceSoundEnabled!);
          }
          if ((settings as { micAutoGain?: boolean }).micAutoGain !== undefined) {
            setMicAutoGain((settings as { micAutoGain?: boolean }).micAutoGain!);
          }
          if ((settings as { voiceSttEngine?: string }).voiceSttEngine !== undefined) {
            useAppStore.getState().setVoiceSttEngine((settings as { voiceSttEngine?: string }).voiceSttEngine!);
          }
          if ((settings as { voiceLiveMode?: boolean }).voiceLiveMode !== undefined) {
            useAppStore.getState().setVoiceLiveMode(!!(settings as { voiceLiveMode?: boolean }).voiceLiveMode);
          }
          if ((settings as { voiceCleanup?: boolean }).voiceCleanup !== undefined) {
            useAppStore.getState().setVoiceCleanup((settings as { voiceCleanup?: boolean }).voiceCleanup!);
          }
          {
            const vm = (settings as { voiceMaxMinutes?: number }).voiceMaxMinutes;
            if (typeof vm === 'number' && vm >= 1 && vm <= 15) {
              setVoiceMaxMinutes(vm);
            }
          }
          {
            const vs = (settings as { voiceSilenceSec?: number }).voiceSilenceSec;
            if (typeof vs === 'number' && vs >= 0.5 && vs <= 5) {
              setVoiceSilenceSec(vs);
            }
          }
          {
            const md = (settings as { micDeviceId?: string }).micDeviceId;
            if (typeof md === 'string') setMicDeviceId(md);
            const vc = (settings as { voiceCorrections?: unknown }).voiceCorrections;
            if (vc !== undefined) setVoiceCorrections(sanitizeCorrections(vc));
          }
          if ((settings as { uiFont?: string }).uiFont) setUiFont((settings as { uiFont?: string }).uiFont!);
          if ((settings as { uiScale?: string }).uiScale) setUiScale((settings as { uiScale?: string }).uiScale!);
          // Empty counts too: a cleared address must reach the brain, which reads this again.
          const { customBaseURL: url, customModel: own } = settings as { customBaseURL?: string; customModel?: string };
          if (typeof url === 'string') setCustomBaseURL(url);
          if (typeof own === 'string') setCustomModel(own);
          const savedVoiceShortcut = (settings as { voiceShortcut?: string }).voiceShortcut;
          if (savedVoiceShortcut && isValidShortcut(savedVoiceShortcut)) {
            setVoiceShortcut(savedVoiceShortcut);
          } else if (savedVoiceShortcut) {
            console.warn(`[Settings] Invalid voiceShortcut "${savedVoiceShortcut}", resetting to default`);
            setVoiceShortcut(DEFAULT_VOICE_SHORTCUT);
          }
          const savedVoiceOriginalShortcut = (settings as { voiceOriginalShortcut?: string }).voiceOriginalShortcut;
          if (savedVoiceOriginalShortcut && isValidShortcut(savedVoiceOriginalShortcut)) {
            setVoiceOriginalShortcut(savedVoiceOriginalShortcut);
          } else if (savedVoiceOriginalShortcut) {
            console.warn(`[Settings] Invalid voiceOriginalShortcut "${savedVoiceOriginalShortcut}", resetting to default`);
            setVoiceOriginalShortcut(DEFAULT_VOICE_ORIGINAL_SHORTCUT);
          }
          {
            const raw = (settings as { prefs?: { welcomeDone?: unknown } }).prefs;
            // Settings saved before the welcome existed: that person already knows the app.
            useAppStore.setState({ prefs: { ...sanitizePrefs(raw), welcomeDone: raw?.welcomeDone !== false } });
          }
          if (settings.soundEnabled !== undefined) setSoundEnabled(settings.soundEnabled);
          if (settings.loadingEnabled !== undefined) setLoadingEnabled(settings.loadingEnabled);
          if ((settings as { autoUpdateCheck?: boolean }).autoUpdateCheck !== undefined) {
            setAutoUpdateCheck((settings as { autoUpdateCheck?: boolean }).autoUpdateCheck!);
          }
          if ((settings as { skippedUpdateVersion?: string }).skippedUpdateVersion !== undefined) {
            setSkippedUpdateVersion((settings as { skippedUpdateVersion?: string }).skippedUpdateVersion!);
          }
          // App enabled (default to true if not set)
          if ((settings as { appEnabled?: boolean }).appEnabled !== undefined) {
            setAppEnabled((settings as { appEnabled?: boolean }).appEnabled!);
          }
          // UI Language
          if ((settings as { uiLanguage?: Language }).uiLanguage) {
            setUiLanguage((settings as { uiLanguage?: Language }).uiLanguage!);
          }
          // License
          if ((settings as { licenseKey?: string }).licenseKey) {
            setLicenseKey((settings as { licenseKey?: string }).licenseKey!);
            setLicenseStatus((settings as { licenseStatus?: LicenseStatus }).licenseStatus || 'valid');
          }
        } else {
          console.log('[Settings] No saved settings found');
          // First run: greet people in their own language when we speak it.
          if (/^(id|in)\b/i.test(navigator.language)) setUiLanguage('id');
        }
      } catch (err) {
        console.error('[Settings] Failed to load:', err);
      } finally {
        // Mark loaded (even on error / fresh install) so autosave may run from now on.
        setSettingsLoaded(true);
      }
    };
    load();
    // The brain (#/brain) runs the shortcuts with its own copy of the settings: read them again
    // whenever Settings saves (a burst of saves is one read).
    if (window.location.hash === '#/brain') {
      let t: ReturnType<typeof setTimeout> | null = null;
      void listen('settings-changed', () => {
        if (t) clearTimeout(t);
        t = setTimeout(() => { t = null; void load(); }, 250);
      });
    }
  }, [setApiKey, setProvider, setModel, setShortcut, setPopupShortcut, setTerminalShortcut, setSourceLang, setTargetLang, setAutoStart, setEnhanceEnabled, setEnhanceShortcut, setVoiceEnabled, setVoiceAutoStop, setVoiceHoldToTalk, setVoicePopupPosition, setVoiceSoundEnabled, setMicAutoGain, setVoiceMaxMinutes, setVoiceSilenceSec, setVoiceCorrections, setUiFont, setUiScale, setVoiceShortcut, setVoiceOriginalShortcut, setSoundEnabled, setLoadingEnabled, setAutoUpdateCheck, setSkippedUpdateVersion, setAppEnabled, setUiLanguage, setLicenseKey, setLicenseStatus, setCustomBaseURL, setCustomModel, setSettingsLoaded]);

  const save = useCallback(async () => {
    // Written to the OS credential store, deliberately NOT into the settings file below.
    // A credential-store failure must not also lose the user's other settings (shortcuts,
    // languages...): report it and carry on saving the file.
    try {
      await saveAllApiKeys(apiKeys);
    } catch (e) {
      console.error('[Settings] API keys not saved:', e);
    }
    const settings = {
      licenseKey,
      licenseStatus,
      appEnabled,
      uiLanguage,
      provider,
      model,
      customBaseURL,
      customModel,
      shortcut,
      popupShortcut,
      terminalShortcut,
      sourceLang,
      targetLang,
      autoStart,
      enhanceEnabled,
      enhanceShortcut,
      voiceEnabled,
      voiceLiveMode,
      voiceShortcut,
      voiceOriginalShortcut,
      voiceAutoStop,
      voiceHoldToTalk,
      voicePopupPosition,
      voiceSoundEnabled,
      micAutoGain,
      voiceSttEngine,
      voiceCleanup,
      voiceMaxMinutes,
      voiceSilenceSec,
      micDeviceId,
      voiceCorrections,
      uiFont,
      uiScale,
      soundEnabled,
      loadingEnabled,
      autoUpdateCheck,
      skippedUpdateVersion,
      prefs,
    };
    console.log('[Settings] Saving settings:', { ...settings, apiKeys: '***', licenseKey: licenseKey ? '***' : null });
    await saveSettings(settings as unknown as Settings);
    void emit('settings-changed').catch(() => {});
    console.log('[Settings] Saved successfully');
  }, [licenseKey, licenseStatus, appEnabled, uiLanguage, apiKeys, provider, model, customBaseURL, customModel, shortcut, popupShortcut, terminalShortcut, sourceLang, targetLang, autoStart, enhanceEnabled, enhanceShortcut, voiceEnabled, voiceShortcut, voiceOriginalShortcut, voiceAutoStop, voiceHoldToTalk, voicePopupPosition, voiceSoundEnabled, micAutoGain, voiceSttEngine, voiceLiveMode, voiceCleanup, voiceMaxMinutes, voiceSilenceSec, micDeviceId, voiceCorrections, uiFont, uiScale, soundEnabled, loadingEnabled, autoUpdateCheck, skippedUpdateVersion, prefs]);

  return { save };
}
