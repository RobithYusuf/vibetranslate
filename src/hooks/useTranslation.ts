import { useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { diag, errorKind } from '@/services/diag';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { useAppStore } from '@/stores/appStore';
import { useClipboard } from './useClipboard';
import { useKeyboard } from './useKeyboard';
import { translateText, enhanceText } from '@/services/openai';
import { AI_PROVIDERS, MAX_TRANSLATE_CHARS } from '@/utils/constants';
import { engineInUse } from '@/services/engine';
import { foregroundContext, recordHistory, type ForegroundContext } from '@/services/history';
import { beginning, endLoading, hideLoading, setLoading, showLoading, showLoadingIfSlow, type LoadingState } from '@/services/loading';
import { openPopup, updatePopup, type PopupData } from '@/services/popup';
import { screenshotDirection } from './useScreenshotTranslate';
import { copySelection, copyTerminalSelection } from '@/services/selection';
import { detectAppType, isMacTerminalApp, isTerminalApp, sanitizeForTerminal, type AppType } from '@/utils/targetApp';
import { captureForegroundHwnd, debugTerminalInfo, offerText, type Landed } from '@/services/keyboard';
import type { TranslationKey } from '@/i18n';

// Debug mode - set to false in production to hide sensitive logs
const DEBUG_MODE = import.meta.env.DEV;

// Safe logging - only shows content in dev mode, shows length in production
function logContent(tag: string, label: string, content: string | null | undefined) {
  if (!content) {
    console.log(`[${tag}] ${label}: (empty)`);
  } else if (DEBUG_MODE) {
    console.log(`[${tag}] ${label}: "${content.substring(0, 50)}..." (${content.length} chars)`);
  } else {
    console.log(`[${tag}] ${label}: ${content.length} chars`);
  }
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Map a raw failure to an ACTIONABLE notification: a clear title/body for the system
// notification, and a short `hint` shown on the loading overlay (which is always visible and
// needs no OS notification permission — system notifications alone are easily missed/denied).
// For missing Accessibility permission, also open the exact System Settings pane (once per
// session) so the user lands where the fix is.
let accessibilityPaneOpened = false;
async function reportFailure(context: 'Translation' | 'Enhance', msg: string, saidElsewhere = false): Promise<TranslationKey> {
  const st = useAppStore.getState();
  diag('translate', `${context.toLowerCase()} failed: ${errorKind(msg)} provider=${st.provider} model=${st.provider === 'custom' ? 'custom' : st.model}`);
  let title = `${context} Failed`;
  let body = msg.substring(0, 120);
  let hint: TranslationKey = 'leOther';
  if (/accessibility permission|not allowed assistive/i.test(msg)) {
    title = 'Permission Required';
    body = 'Enable VibeTranslate in System Settings › Privacy & Security › Accessibility, then try again.';
    hint = 'leAccess';
    if (!accessibilityPaneOpened) {
      accessibilityPaneOpened = true;
      try { await invoke('open_accessibility_settings'); } catch { /* */ }
    }
  } else if (/daily free quota/i.test(msg)) {
    title = 'Daily Free Limit Reached';
    body = msg.substring(0, 200);
    hint = 'leQuota';
  } else if (/server busy|too many requests|rate limit/i.test(msg)) {
    title = 'Server Busy';
    body = msg.substring(0, 160);
    hint = 'leBusy';
  } else if (/server unavailable|unreachable|failed to fetch|load failed|network error|connection error|timed? ?out/i.test(msg)) {
    title = 'Server Unreachable';
    body = "The translation server can't be reached. Check your connection, or set your own API key in Settings.";
    hint = 'leUnreachable';
  } else if (/invalid api key/i.test(msg)) {
    hint = 'leBadKey';
  } else if (/text too long/i.test(msg)) {
    title = 'Text Too Long';
    hint = 'leTooLong';
  } else if (/no text selected/i.test(msg)) {
    return 'leNoSelection'; // said by a notification already
  } else if (/terminal replace failed|paste failed/i.test(msg)) {
    title = 'Paste Failed';
    hint = 'lePaste';
  } else if (/copy failed/i.test(msg)) {
    title = 'Copy Failed';
    hint = 'leCopy';
  }
  if (!saidElsewhere) await notify(title, body);
  return hint;
}

// No engine configured is a setup problem, not a runtime failure, so it gets its own path.
// It also happens BEFORE the loading overlay is shown, which is why this puts one up itself:
// the old code called setError() into a store no mounted component renders, and release
// builds strip console.error — so pressing the shortcut on a fresh install did nothing at
// all, visibly indistinguishable from a broken app.
async function reportMissingEngine(loadingEnabled: boolean): Promise<void> {
  await notify(
    'No translation engine selected',
    'Open Settings and choose Free (built-in), or add your own API key.',
  );
  if (!loadingEnabled) return;
  const state: LoadingState = { status: 'error', note: 'leNoEngine' };
  await showLoading(state);
  await endLoading(state);
  await hideLoading();
}

/**
 * Which way to translate a text that is only read. "From" is automatic for most people, and text
 * already in the target language came back as a copy of itself: as for a screenshot, it then goes
 * to the other language. A language chosen in Settings stands, unless that is the case.
 */
async function readingDirection(text: string, source: string, target: string): Promise<{ from: string; to: string }> {
  const found = await invoke<string>('text_language', { text }).catch(() => '');
  return screenshotDirection(source === 'auto' || found === target ? found : '', source, target);
}

// Send system notification for errors/warnings
async function notify(title: string, body: string) {
  try {
    let permissionGranted = await isPermissionGranted();
    if (!permissionGranted) {
      const permission = await requestPermission();
      permissionGranted = permission === 'granted';
    }
    if (permissionGranted) {
      // Prepend app name to title for clarity (especially in dev mode)
      sendNotification({ title: `VibeTranslate: ${title}`, body });
    }
  } catch (e) {
    console.warn('[Notify] Failed to send notification:', e);
  }
}

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

// Platform detection (cached at module level to avoid repeated checks)
const IS_MAC = typeof navigator !== 'undefined' && navigator.platform.toUpperCase().indexOf('MAC') >= 0;
const PLATFORM = IS_MAC ? 'macOS' : 'Windows';

export function useTranslation() {
  const { read: readClipboard, write: writeClipboard } = useClipboard();
  const { simulateCopy, simulatePaste } = useKeyboard();

  const {
    apiKeys,
    provider,
    model,
    customBaseURL,
    customModel,
    sourceLang,
    targetLang,
    isTranslating,
    translationStatus,
    currentTranslation,
    error,
    soundEnabled,
    loadingEnabled,
    setTranslating,
    setEnhancing,
    setTranslationStatus,
    setTranslation,
    setError,
    reset,
    setAbortController,
  } = useAppStore();
  
  const apiKey = apiKeys[provider];
  // Not simply the chosen one: without a key the free server does the work (engineInUse).
  const isServerProvider = AI_PROVIDERS[engineInUse(provider, apiKey)]?.isServer;
  const hasValidKey = !!apiKey || isServerProvider;

  // Test API Key
  const testApiKey = useCallback(async () => {
    console.log('[Test] Testing API key...');
    if (!hasValidKey) {
      console.error('[Test] No API key set!');
      return { success: false, error: 'No API key' };
    }
    try {
      const result = await translateText({
        text: 'Hello',
        sourceLang: 'en',
        targetLang: 'id',
        apiKey: apiKey || '',
        provider,
        model: (provider === 'custom' ? customModel : model) === 'auto' ? undefined : (provider === 'custom' ? customModel : model),
        baseURL: provider === 'custom' ? customBaseURL : undefined,
      });
      console.log(`[Test] API Key OK! (${result.translatedText.length} chars returned)`);
      return { success: true, result: result.translatedText };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[Test] API Key failed:', msg);
      return { success: false, error: msg };
    }
  }, [apiKey, provider, model, customBaseURL, customModel, hasValidKey]);

  // Test Clipboard Read
  const testClipboard = useCallback(async () => {
    console.log('[Test] Reading clipboard...');
    try {
      const text = await readClipboard();
      logContent('Test', 'Clipboard content', text);
      return { success: true, text };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[Test] Clipboard read failed:', msg);
      return { success: false, error: msg };
    }
  }, [readClipboard]);

  // Test Simulate Copy
  const testSimulateCopy = useCallback(async () => {
    console.log('[Test] Testing simulate copy (AppleScript)...');
    try {
      await simulateCopy();
      console.log('[Test] Simulate copy OK!');
      await sleep(200);
      const text = await readClipboard();
      logContent('Test', 'Copied text', text);
      return { success: true, text };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[Test] Simulate copy failed:', msg);
      return { success: false, error: msg };
    }
  }, [simulateCopy, readClipboard]);

  // Translate from clipboard (no simulate copy)
  const translateFromClipboard = useCallback(async () => {
    console.log('[Translate] Starting from clipboard...');
    
    if (!hasValidKey) {
      console.error('[Translate] No API key!');
      setError('No API key');
      return;
    }

    if (isTranslating) return;

    setTranslating(true);
    setError(null);

    try {
      console.log('[Translate] Reading clipboard...');
      const textToTranslate = await readClipboard();
      logContent('Translate', 'Text', textToTranslate);

      if (!textToTranslate?.trim()) {
        const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
        setError(`Clipboard empty. Copy text first with ${isMac ? 'Cmd+C' : 'Ctrl+C'}`);
        reset();
        return;
      }

      console.log('[Translate] Calling API...');
      setTranslationStatus('translating');
      const result = await translateText({
        text: textToTranslate,
        sourceLang,
        targetLang,
        apiKey: apiKey || '',
        provider,
        model: (provider === 'custom' ? customModel : model) === 'auto' ? undefined : (provider === 'custom' ? customModel : model),
        baseURL: provider === 'custom' ? customBaseURL : undefined,
      });
      logContent('Translate', 'Result', result.translatedText);

      setTranslation({
        original: textToTranslate,
        translated: result.translatedText,
        sourceLang: result.detectedLang || sourceLang,
        targetLang,
      });

      await writeClipboard(result.translatedText);
      setTranslationStatus('done');
      console.log('✅ [Translate] SUCCESS! Result copied to clipboard');

    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[Translate] ERROR:', msg);
      setError(msg);
      reset();
    } finally {
      setTranslating(false);
    }
  }, [apiKey, provider, model, customBaseURL, customModel, sourceLang, targetLang, isTranslating, hasValidKey, readClipboard, writeClipboard, setTranslating, setTranslationStatus, setTranslation, setError, reset]);

  // Full translate with simulate copy/paste
  // forcePopup: if true, show popup instead of replacing text
  // forceTerminal: if true, use terminal-specific paste (Ctrl+C to clear, then Ctrl+V)
  // fallback: the app cannot take a replacement, so the window shows it and says why
  const translate = useCallback(async (forcePopup = false, forceTerminal = false, fallback = false) => {
    const effectiveMode = forcePopup ? 'popup' : 'replace';
    
    console.log('🚀 [Translate] ====== START ======');
    console.log(`[Translate] Platform: ${PLATFORM} | Mode: ${effectiveMode}`);
    console.log(`[Translate] Provider: ${provider} | ServerOnly: ${isServerProvider}`);
    
    if (!hasValidKey) {
      console.error('❌ [Translate] ERROR: No API key!');
      setError('No API key');
      await reportMissingEngine(loadingEnabled);
      return;
    }

    if (isTranslating) {
      console.warn('[Translate] Already translating, skipping...');
      return;
    }

    // Create abort controller for cancellation
    const abortController = new AbortController();
    setAbortController(abortController);

    setTranslating(true);
    setEnhancing(false); // Mark as translate operation
    setError(null);

    // IMPORTANT: Hide popup first to prevent focus issues
    // If popup is open, it steals focus and Ctrl+C goes to wrong window
    try {
      await invoke('hide_popup');
    } catch (e) {
      // Ignore - popup might not be open
    }

    // Play start sound for feedback (this doesn't steal focus)
    if (soundEnabled) {
      try {
        await invoke('play_sound', { soundType: 'start' });
      } catch (e) {
        console.warn('[Translate] Could not play sound:', e);
      }
    }

    // The window with the result, once it is open: it shows the text while it is being translated.
    let popup: PopupData | null = null;
    let contextPromise: Promise<ForegroundContext> = Promise.resolve({ app: '', window: '' });
    // Puts the indicator away that stands in for that window when copying takes long.
    let copied: () => Promise<void> = async () => {};

    try {
      setTranslationStatus('copying');
      
      let textToTranslate: string | null = null;
      
      // Check clipboard BEFORE copy
      const clipboardBefore = await readClipboard();
      logContent('Translate', '▶️ Clipboard BEFORE', clipboardBefore);
      
      // Step 0: Capture foreground HWND FIRST (this must happen before anything else!)
      // The background tracker should have the correct HWND, but we refresh it here
      console.log('▶️ [Translate] Step 0: Capture foreground HWND...');
      let capturedApp = '';
      try {
        capturedApp = await captureForegroundHwnd();
        console.log(`✅ [Translate] Captured foreground: "${capturedApp}"`);
      } catch (e) {
        console.warn('[Translate] Could not capture foreground:', e);
      }
      // Where this happens, for the history entry (read now, while that app is still in front).
      contextPromise = foregroundContext();

      // Show the loading overlay NOW - instant feedback that the shortcut fired. It is
      // non-activating (focused(false) + overlay level), so it can no longer steal the
      // copy's focus - which was the old reason to defer it until after the copy. On slow
      // copies (long selection, busy terminal) the user used to stare at nothing for 1-2s
      // and assume the shortcut was dead.
      const appDetection = capturedApp ? detectAppType(capturedApp) : { type: 'replaceable' as AppType, reason: '' };
      if (loadingEnabled) {
        // In popup mode the window itself follows at once, so only a slow copy needs it.
        if (effectiveMode === 'popup' || appDetection.type === 'non_replaceable') copied = showLoadingIfSlow({ status: 'loading', what: 'translate' });
        else await showLoading({ status: 'loading', what: 'translate' });
      }
      
      // Check if target app is non-replaceable (PDF viewers, etc.)
      // For browsers, ALWAYS try replace first - verification will catch failures
      const isBrowser = ['chrome', 'firefox', 'brave', 'safari', 'edge', 'opera', 'arc'].some(
        b => capturedApp.toLowerCase().includes(b)
      );
      
      // Terminal detection - ONLY for replace mode, NOT for popup mode
      // Popup mode just needs to copy text, no special terminal handling needed
      const isTerminal_detected = (effectiveMode === 'replace') ? await isTerminalApp(capturedApp) : false;
      
      if (effectiveMode === 'replace' && capturedApp && !isTerminal_detected) {
        if (appDetection.type === 'non_replaceable') {
          // Only force popup for truly non-replaceable apps (PDF, image viewers)
          console.warn(`⚠️ [Translate] Non-replaceable app detected: ${capturedApp}`);
          console.warn(`⚠️ [Translate] Reason: ${appDetection.reason}`);
          await copied();
          console.log('[Translate] Switching to Popup mode...');
          // await: a bare return let this call's finally run immediately and clear the abort
          // controller the popup run had just installed, so Esc/Cancel stopped working.
          return await translate(true, false, true); // forcePopup = true
        }
        // For browsers (readonly or editable), try replace with verification fallback
        if (isBrowser) {
          console.log(`[Translate] Browser detected: ${capturedApp} - will try replace with verification fallback`);
        }
      }
      
      // Terminal mode: ONLY if forced via shortcut OR (replace mode AND detected terminal)
      // Never auto-enable terminal mode for popup - just use normal copy
      const isTerminal = forceTerminal || (effectiveMode === 'replace' && isTerminal_detected);
      if (isTerminal) {
        console.log(`[Translate] Terminal mode ENABLED (forced: ${forceTerminal}, detected: ${isTerminal_detected})`);
        // Debug: Show detailed terminal detection info
        try {
          const debugInfo = await debugTerminalInfo();
          console.log('[Translate] DEBUG TERMINAL:\n' + debugInfo);
        } catch (e) {
          console.warn('[Translate] Debug info failed:', e);
        }
      }
      
      // Step 1: Read the selection. (A Mac terminal copies with Cmd+C like any other app.)
      if (isTerminal && !IS_MAC) {
        textToTranslate = await copyTerminalSelection(clipboardBefore);
        logContent('Translate', 'Selected in the terminal', textToTranslate);
        // Also on the clipboard, as after a normal copy.
        if (textToTranslate.trim()) await writeClipboard(textToTranslate);
      } else {
        // For normal apps: use Cmd/Ctrl+C (standard copy).
        console.log('▶️ [Translate] Step 1: Copy the selection...');
        try {
          textToTranslate = await copySelection(clipboardBefore, IS_MAC ? 1500 : 800);
        } catch (copyErr) {
          const msg = copyErr instanceof Error ? copyErr.message : String(copyErr);
          console.error('❌ [Translate] Copy FAILED: ' + msg);
          throw new Error(`Copy failed: ${msg}`);
        }
        logContent('Translate', 'Copied', textToTranslate);
        // In a Mac terminal "nothing was copied" usually means it had already copied the
        // selection by itself (copy on select): what was on the clipboard IS the selection.
        // Anywhere else an unchanged clipboard is old text, never to be pasted over anything.
        if (!textToTranslate && isMacTerminalApp(capturedApp) && clipboardBefore?.trim()) {
          textToTranslate = clipboardBefore;
        }
      }


      if (!textToTranslate?.trim()) {
        console.error('❌ [Translate] ERROR: Clipboard is empty! Nothing was copied.');
        // Provide helpful message based on detected app
        let notifyMessage = 'Please select some text before pressing the shortcut.';
        if (capturedApp) {
          const detection = detectAppType(capturedApp);
          if (detection.type === 'non_replaceable' || detection.type === 'browser_readonly') {
            notifyMessage = 'Text selection not detected. This app may not support copy. Try using Popup mode (Ctrl+Alt+P).';
          }
        }
        if (!loadingEnabled) await notify('No Text Detected', notifyMessage);
        throw new Error('No text selected');
      }

      // Check character limit
      if (textToTranslate.length > MAX_TRANSLATE_CHARS) {
        console.error(`❌ [Translate] ERROR: Text too long! ${textToTranslate.length} > ${MAX_TRANSLATE_CHARS}`);
        throw new Error(`Text too long (${textToTranslate.length}/${MAX_TRANSLATE_CHARS} chars)`);
      }

      const { from, to } = effectiveMode === 'popup'
        ? await readingDirection(textToTranslate, sourceLang, targetLang)
        : { from: sourceLang, to: targetLang };
      if (effectiveMode === 'popup') {
        if (abortController.signal.aborted) throw new Error('Cancelled');
        const inPlace = !fallback && (appDetection.type === 'replaceable' || appDetection.type === 'browser_editable') && !(await isTerminalApp(capturedApp));
        const data: PopupData = {
          stage: 'translating',
          original: textToTranslate,
          translated: '',
          sourceLang: from,
          targetLang: to,
          replaceable: inPlace,
          note: fallback ? 'popupNotReplaced' : undefined,
        };
        await openPopup(data);
        popup = data;
        await copied();
      } else if (loadingEnabled) {
        void setLoading({ status: 'loading', what: 'translate', text: beginning(textToTranslate) });
      }

      // Step 3: Translate
      console.log('▶️ [Translate] Step 3: API call...');
      setTranslationStatus('translating');
      const result = await translateText({
        text: textToTranslate,
        sourceLang: from,
        targetLang: to,
        apiKey: apiKey || '',
        provider,
        model: (provider === 'custom' ? customModel : model) === 'auto' ? undefined : (provider === 'custom' ? customModel : model),
        baseURL: provider === 'custom' ? customBaseURL : undefined,
        signal: abortController.signal,
      });
      logContent('Translate', '✅ API Result', result.translatedText);
      void contextPromise.then((ctx) => recordHistory({
        kind: effectiveMode === 'popup' ? 'popup' : 'translate',
        source: textToTranslate,
        result: result.translatedText,
        sourceLang: result.detectedLang || from,
        targetLang: to,
        app: capturedApp || ctx.app,
        window: ctx.window,
      }));
      
      // Check if source and target language are the same
      const detectedLang = result.detectedLang || from;
      const same = detectedLang === to || result.translatedText.trim() === textToTranslate.trim();
      if (same) {
        console.warn(`⚠️ [Translate] Same language detected: ${detectedLang} → ${to}`);
        if (!popup && !loadingEnabled) await notify('Already in Target Language', `Text is already in ${to.toUpperCase()}. No translation needed, or change target language in Settings.`);
      }

      setTranslation({
        original: textToTranslate,
        translated: result.translatedText,
        sourceLang: detectedLang,
        targetLang: to,
      });
      // Closed, or cancelled: what is on the clipboard stays as it is.
      if (abortController.signal.aborted) throw new Error('Cancelled');

      // Step 4: Write to clipboard. For terminal mode, sanitize first so a newline in the
      // (untrusted) translation can't execute as a command when pasted into a shell.
      console.log('▶️ [Translate] Step 4: Write translated text to clipboard...');
      // For a paste into an app it is offered, so that it is known whether a text field took it.
      if (isTerminal) await writeClipboard(sanitizeForTerminal(result.translatedText));
      else if (effectiveMode === 'replace') await offerText(result.translatedText);
      else await writeClipboard(result.translatedText);
      let landed: Landed = null;
      console.log('✅ [Translate] Clipboard updated with translation');

      if (effectiveMode === 'replace') {
        if (isTerminal) {
          // Terminal: Send Escape to clear line, then Ctrl+V to paste
          console.log('▶️ [Translate] Step 5: Terminal mode - Escape + Ctrl+V...');
          setTranslationStatus('pasting');
          
          // IMPORTANT: Hide loading BEFORE terminal replace!
          // Otherwise Escape key gets captured by loading overlay's cancel handler
          if (loadingEnabled) {
            console.log('[Translate] Hiding loading before terminal replace...');
            await hideLoading();
          }
          
          await sleep(150);
          try {
            // clearChars: lets the Rust side backspace the original text away even in prompts
            // whose keymap ignores Ctrl+U (Claude Code mid-task, some AI TUIs).
            await invoke('simulate_terminal_replace', { clearChars: textToTranslate.length });
            console.log('✅ [Translate] Terminal replace OK');
          } catch (pasteErr) {
            const msg = pasteErr instanceof Error ? pasteErr.message : String(pasteErr);
            console.error('❌ [Translate] Terminal replace FAILED: ' + msg);
            throw new Error(`Terminal replace failed: ${msg}`);
          }
        } else {
          // Step 5: Simulate paste
          console.log('▶️ [Translate] Step 5: Simulate paste (Ctrl+V)...');
          setTranslationStatus('pasting');
          await sleep(150);
          try {
            landed = await simulatePaste();
            console.log('✅ [Translate] Paste OK');
            // Text on a page that is only for reading: nothing took the translation, so show it.
            if (landed === 'untaken') {
              await openPopup({
                original: textToTranslate,
                translated: result.translatedText,
                sourceLang: detectedLang,
                targetLang,
                copied: true,
                note: 'popupNotReplaced',
              });
              setTranslationStatus('done');
              setTranslating(false);
              return;
            }
            
            // FALLBACK CHECK - verify paste worked for apps that may lose selection
            // Verify for: read-only browser pages and messaging apps
            // And for any other browser built on Chromium: it took the text, but not surely into a field.
            const needsVerification = (isBrowser && appDetection.type === 'browser_readonly') || appDetection.type === 'messaging_app'
              || (landed === 'unsure' && appDetection.type !== 'browser_editable');
            // The text is on the page by now: say so before looking a second time.
            if (loadingEnabled) void setLoading({ status: 'done', what: 'translate', note: same ? 'lnSame' : landed === 'unsure' && !needsVerification ? 'lnUnsure' : undefined, text: beginning(result.translatedText) });
            if (needsVerification) {
              console.log('[Translate] Verifying paste (may lose selection)...');
              await sleep(400);
              await simulateCopy();
              await sleep(300);
              const clipboardAfterPaste = await readClipboard();
              
              // Paste failed if we got the ORIGINAL text back (means nothing was replaced)
              const pasteDefinitelyFailed = clipboardAfterPaste === textToTranslate;
              if (pasteDefinitelyFailed) {
                console.log('[Translate] Paste FAILED - got original text, showing popup');
                await writeClipboard(result.translatedText);
                await openPopup({
                  original: textToTranslate,
                  translated: result.translatedText,
                  sourceLang: detectedLang,
                  targetLang,
                  copied: true,
                  note: 'popupNotReplaced',
                });
                console.log('✅ [Translate] Fallback to popup');
                setTranslationStatus('done');
                setTranslating(false);
                return;
              } else {
                console.log('[Translate] Paste verification OK');
                landed = null; // the text that was selected is gone, so it was replaced
              }
            } else if (isBrowser) {
              console.log('[Translate] Editable browser field - skipping verification');
            }
          } catch (pasteErr) {
            const msg = pasteErr instanceof Error ? pasteErr.message : String(pasteErr);
            console.error('❌ [Translate] Paste FAILED: ' + msg);
            throw new Error(`Paste failed: ${msg}`);
          }
        }
        console.log('✅ [Translate] ====== REPLACE SUCCESS ======');
        setTranslationStatus('done');
        setTimeout(() => reset(), 2000);
      } else {
        // Popup mode: the translation takes the place of the text in the open window
        console.log('▶️ [Translate] Step 5: Into the popup window...');
        setTranslationStatus('done');
        if (popup) await updatePopup({ ...popup, stage: undefined, translated: result.translatedText, sourceLang: detectedLang, copied: true, note: same ? 'popupSame' : popup.note });
      }
      
      console.log('✅ [Translate] ====== POPUP SUCCESS ======');
      // Play success sound
      if (soundEnabled) {
        try {
          await invoke('play_sound', { soundType: 'success' });
        } catch (e) {
          console.warn('[Translate] Could not play sound:', e);
        }
      }
      // Say that it worked. (In popup mode the window with the result does.)
      if (loadingEnabled && effectiveMode === 'replace') {
        const done: LoadingState = { status: 'done', what: 'translate', note: same ? 'lnSame' : landed === 'unsure' ? 'lnUnsure' : undefined, text: beginning(result.translatedText) };
        if (isTerminal) await showLoading(done); // it was put away before the keys were pressed
        await endLoading(done);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isCancelled = msg.includes('cancelled') || msg.includes('Cancelled') || abortController.signal.aborted;
      
      if (isCancelled) {
        console.log('⚠️ [Translate] ====== CANCELLED BY USER ======');
        setError('Cancelled');
      } else {
        console.error('❌ [Translate] ====== FAILED ======');
        console.error('❌ [Translate] Error: ' + msg);
        setError(msg);
        // Actionable notification + short reason on the loading overlay (linger so it's readable
        // before finally{} hides it — the overlay needs no OS notification permission).
        const hint = await reportFailure('Translation', msg, !!popup);
        // Play error sound only for real errors
        if (soundEnabled) {
          try {
            await invoke('play_sound', { soundType: 'error' });
          } catch (e) {
            console.warn('[Translate] Could not play sound:', e);
          }
        }
        reset(); // before the message, so that trying again need not wait for it to go
        await copied();
        if (popup) {
          // Said in the window, which has the text and can try once more.
          await updatePopup({ ...popup, stage: 'failed', note: hint, from: { kind: 'popup', ...(await contextPromise) } });
        } else if (loadingEnabled) {
          const state: LoadingState = { status: 'error', note: hint };
          if (effectiveMode === 'popup') await showLoading(state);
          await endLoading(state);
        }
        return;
      }
      if (popup) await invoke('hide_popup').catch(() => {});
      reset();
    } finally {
      await copied();
      // Clear abort controller, unless the shortcut was pressed again while the message was read
      const latest = useAppStore.getState().abortController === abortController;
      if (latest) setAbortController(null);
      
      // Hide loading indicator if enabled
      if (loadingEnabled) {
        await hideLoading();
      }
      
      if (latest && effectiveMode !== 'replace') {
        setTranslating(false);
      }
    }
  }, [apiKey, provider, model, customBaseURL, customModel, sourceLang, targetLang, isTranslating, hasValidKey, isServerProvider, soundEnabled, loadingEnabled, simulateCopy, simulatePaste, readClipboard, writeClipboard, setTranslating, setEnhancing, setTranslationStatus, setTranslation, setError, reset, setAbortController]);

  // Translate with popup - always shows popup regardless of mode setting
  const translatePopup = useCallback(async () => {
    return translate(true);
  }, [translate]);

  // Translate for terminal - same as normal but uses terminal paste
  const translateTerminal = useCallback(async () => {
    return translate(false, true); // forcePopup=false, forceTerminal=true
  }, [translate]);

  const copyResult = useCallback(async () => {
    if (currentTranslation?.translated) {
      await writeClipboard(currentTranslation.translated);
      return true;
    }
    return false;
  }, [currentTranslation, writeClipboard]);

  // Enhance text (improve/rewrite)
  // forcePopup: if true, show popup instead of replacing text
  // fallback: see translate
  const enhance = useCallback(async (forcePopup = false, fallback = false) => {
    const effectiveMode = forcePopup ? 'popup' : 'replace';
    
    console.log('🚀 [Enhance] ====== START ======');
    console.log(`[Enhance] Platform: ${PLATFORM} | Mode: ${effectiveMode}`);
    console.log(`[Enhance] Provider: ${provider} | ServerOnly: ${isServerProvider}`);
    
    if (!hasValidKey) {
      console.error('❌ [Enhance] ERROR: No API key!');
      setError('No API key');
      await reportMissingEngine(loadingEnabled);
      return;
    }

    if (isTranslating) {
      console.warn('[Enhance] Already processing, skipping...');
      return;
    }

    // Create abort controller for cancellation
    const abortController = new AbortController();
    setAbortController(abortController);

    setTranslating(true);
    setEnhancing(true); // Mark as enhance operation
    setError(null);

    // IMPORTANT: Hide popup first to prevent focus issues
    // If popup is open, it steals focus and Ctrl+C goes to wrong window
    try {
      await invoke('hide_popup');
    } catch (e) {
      // Ignore - popup might not be open
    }

    // Play start sound for feedback (this doesn't steal focus)
    if (soundEnabled) {
      try {
        await invoke('play_sound', { soundType: 'start' });
      } catch (e) {
        console.warn('[Enhance] Could not play sound:', e);
      }
    }

    // See translate.
    let popup: PopupData | null = null;
    let contextPromise: Promise<ForegroundContext> = Promise.resolve({ app: '', window: '' });
    let copied: () => Promise<void> = async () => {};

    try {
      setTranslationStatus('copying');
      
      let textToEnhance: string | null = null;
      
      // Check clipboard BEFORE copy
      const clipboardBefore = await readClipboard();
      logContent('Enhance', '▶️ Clipboard BEFORE', clipboardBefore);
      
      // Step 0: Capture foreground HWND FIRST (this must happen before anything else!)
      console.log('▶️ [Enhance] Step 0: Capture foreground HWND...');
      let capturedApp = '';
      try {
        capturedApp = await captureForegroundHwnd();
        console.log(`✅ [Enhance] Captured foreground: "${capturedApp}"`);
      } catch (e) {
        console.warn('[Enhance] Could not capture foreground:', e);
      }
      contextPromise = foregroundContext();

      // Show the loading overlay NOW - instant feedback that the shortcut fired. It is
      // non-activating (focused(false) + overlay level), so it can no longer steal the
      // copy's focus - which was the old reason to defer it until after the copy. On slow
      // copies (long selection, busy terminal) the user used to stare at nothing for 1-2s
      // and assume the shortcut was dead.
      const appDetection = capturedApp ? detectAppType(capturedApp) : { type: 'replaceable' as AppType, reason: '' };
      if (loadingEnabled) {
        if (effectiveMode === 'popup' || appDetection.type === 'non_replaceable') copied = showLoadingIfSlow({ status: 'loading', what: 'enhance' });
        else await showLoading({ status: 'loading', what: 'enhance' });
      }
      
      // Detect if target is a terminal app - use terminal methods even for replace/popup mode
      const isTerminal_detected = await isTerminalApp(capturedApp);
      
      // Check if target app is non-replaceable (PDF viewers, etc.)
      // For browsers, ALWAYS try replace first - verification will catch failures
      const isBrowser_enhance = ['chrome', 'firefox', 'brave', 'safari', 'edge', 'opera', 'arc'].some(
        b => capturedApp.toLowerCase().includes(b)
      );
      
      if (effectiveMode === 'replace' && capturedApp && !isTerminal_detected) {
        if (appDetection.type === 'non_replaceable') {
          // Only force popup for truly non-replaceable apps (PDF, image viewers)
          console.warn(`⚠️ [Enhance] Non-replaceable app detected: ${capturedApp}`);
          await copied();
          return await enhance(true, true); // forcePopup = true (await: see translate)
        }
        // For browsers (readonly or editable), try replace with verification fallback
        if (isBrowser_enhance) {
          console.log(`[Enhance] Browser detected: ${capturedApp} - will try replace with verification fallback`);
        }
      }
      
      const isTerminal = isTerminal_detected;
      
      // Step 1: Read the selection. (A Mac terminal copies with Cmd+C like any other app.)
      if (isTerminal && !IS_MAC) {
        textToEnhance = await copyTerminalSelection(clipboardBefore);
        logContent('Enhance', 'Selected in the terminal', textToEnhance);
        // Also on the clipboard, as after a normal copy.
        if (textToEnhance.trim()) await writeClipboard(textToEnhance);
      } else {
        // For normal apps: use Cmd/Ctrl+C (standard copy).
        console.log('▶️ [Enhance] Step 1: Copy the selection...');
        try {
          textToEnhance = await copySelection(clipboardBefore, IS_MAC ? 1500 : 800);
        } catch (copyErr) {
          const msg = copyErr instanceof Error ? copyErr.message : String(copyErr);
          console.error('❌ [Enhance] Copy FAILED: ' + msg);
          throw new Error(`Copy failed: ${msg}`);
        }
        logContent('Enhance', 'Copied', textToEnhance);
        // In a Mac terminal "nothing was copied" usually means it had already copied the
        // selection by itself (copy on select): what was on the clipboard IS the selection.
        // Anywhere else an unchanged clipboard is old text, never to be pasted over anything.
        if (!textToEnhance && isMacTerminalApp(capturedApp) && clipboardBefore?.trim()) {
          textToEnhance = clipboardBefore;
        }
      }


      if (!textToEnhance?.trim()) {
        console.error('❌ [Enhance] ERROR: Clipboard is empty! Nothing was copied.');
        // Provide helpful message based on detected app
        let notifyMessage = 'Please select some text before pressing the shortcut.';
        if (capturedApp) {
          const detection = detectAppType(capturedApp);
          if (detection.type === 'non_replaceable' || detection.type === 'browser_readonly') {
            notifyMessage = 'Text selection not detected. This app may not support copy. Try using Popup mode (Ctrl+Alt+Shift+E).';
          }
        }
        if (!loadingEnabled) await notify('No Text Detected', notifyMessage);
        throw new Error('No text selected');
      }

      // Check character limit
      if (textToEnhance.length > MAX_TRANSLATE_CHARS) {
        console.error(`❌ [Enhance] ERROR: Text too long! ${textToEnhance.length} > ${MAX_TRANSLATE_CHARS}`);
        throw new Error(`Text too long (${textToEnhance.length}/${MAX_TRANSLATE_CHARS} chars)`);
      }

      if (effectiveMode === 'popup') {
        if (abortController.signal.aborted) throw new Error('Cancelled');
        const data: PopupData = {
          stage: 'translating',
          original: textToEnhance,
          translated: '',
          sourceLang: 'auto',
          targetLang,
          improved: true,
          replaceable: !fallback && !isTerminal && (appDetection.type === 'replaceable' || appDetection.type === 'browser_editable'),
          note: fallback ? 'popupNotReplaced' : undefined,
        };
        await openPopup(data);
        popup = data;
        await copied();
      } else if (loadingEnabled) {
        void setLoading({ status: 'loading', what: 'enhance', text: beginning(textToEnhance) });
      }

      // Step 3: Enhance
      console.log('▶️ [Enhance] Step 3: API call...');
      console.log(`[Enhance] Target language: ${targetLang}`);
      setTranslationStatus('translating');
      const result = await enhanceText({
        text: textToEnhance,
        targetLang,
        apiKey: apiKey || '',
        provider,
        model: (provider === 'custom' ? customModel : model) === 'auto' ? undefined : (provider === 'custom' ? customModel : model),
        baseURL: provider === 'custom' ? customBaseURL : undefined,
        signal: abortController.signal,
      });
      logContent('Enhance', '✅ API Result', result.translatedText);
      void contextPromise.then((ctx) => recordHistory({
        kind: 'enhance',
        source: textToEnhance,
        result: result.translatedText,
        targetLang,
        app: capturedApp || ctx.app,
        window: ctx.window,
      }));
      
      // Check if text was unchanged (nothing to enhance)
      const same = result.translatedText.trim() === textToEnhance.trim();
      if (same) {
        console.warn('⚠️ [Enhance] Text unchanged after enhancement');
        if (!popup && !loadingEnabled) await notify('No Changes', 'Text is already well-written. No enhancement needed.');
      }
      if (abortController.signal.aborted) throw new Error('Cancelled');

      setTranslation({
        original: textToEnhance,
        translated: result.translatedText,
        sourceLang: 'auto',
        targetLang, // was hardcoded 'en' — use the actual target so state matches the popup
      });

      // Step 4: Write to clipboard. Terminal mode → sanitize so an embedded newline can't
      // execute as a command when pasted into a shell.
      console.log('▶️ [Enhance] Step 4: Write enhanced text to clipboard...');
      // For a paste into an app it is offered, so that it is known whether a text field took it.
      if (isTerminal) await writeClipboard(sanitizeForTerminal(result.translatedText));
      else if (effectiveMode === 'replace') await offerText(result.translatedText);
      else await writeClipboard(result.translatedText);
      let landed: Landed = null;
      console.log('✅ [Enhance] Clipboard updated with enhanced text');

      // Step 5: Popup or Replace
      if (effectiveMode === 'popup') {
        // Popup mode - into the window that is open, don't paste
        if (popup) await updatePopup({ ...popup, stage: undefined, translated: result.translatedText, copied: true, note: same ? 'lnSame' : popup.note });
        console.log('✅ [Enhance] Popup shown');
      } else if (isTerminal) {
        // Terminal: Ctrl+A to select line, then Ctrl+V to paste
        console.log('▶️ [Enhance] Step 5: Terminal mode - Ctrl+A then paste...');
        // IMPORTANT: Hide loading BEFORE terminal replace!
        if (loadingEnabled) {
          await hideLoading();
        }
        setTranslationStatus('pasting');
        await sleep(150);
        try {
          await invoke('simulate_terminal_replace', { clearChars: textToEnhance.length });
          console.log('✅ [Enhance] Terminal replace OK');
        } catch (pasteErr) {
          const msg = pasteErr instanceof Error ? pasteErr.message : String(pasteErr);
          console.error('❌ [Enhance] Terminal replace FAILED: ' + msg);
          throw new Error(`Terminal replace failed: ${msg}`);
        }
        console.log('✅ [Enhance] ====== REPLACE SUCCESS ======');
      } else {
        // Replace mode - simulate paste
        console.log('▶️ [Enhance] Step 5: Simulate paste (Ctrl+V)...');
        setTranslationStatus('pasting');
        await sleep(150);
        try {
          landed = await simulatePaste();
          console.log('✅ [Enhance] Paste OK');
          // See translate: nothing took it, so show it.
          if (landed === 'untaken') {
            await openPopup({
              original: textToEnhance,
              translated: result.translatedText,
              sourceLang: 'auto',
              targetLang,
              improved: true,
              copied: true,
              note: 'popupNotReplaced',
            });
            setTranslationStatus('done');
            setTranslating(false);
            return;
          }
          
          // FALLBACK CHECK - verify paste worked for apps that may lose selection
          // Verify for: read-only browser pages and messaging apps
          // And for any other browser built on Chromium: it took the text, but not surely into a field.
          const needsVerification_enhance = (isBrowser_enhance && appDetection.type === 'browser_readonly') || appDetection.type === 'messaging_app'
            || (landed === 'unsure' && appDetection.type !== 'browser_editable');
          // The text is on the page by now: say so before looking a second time.
          if (loadingEnabled) void setLoading({ status: 'done', what: 'enhance', note: same ? 'lnSame' : landed === 'unsure' && !needsVerification_enhance ? 'lnUnsure' : undefined, text: beginning(result.translatedText) });
          if (needsVerification_enhance) {
            console.log('[Enhance] Verifying paste (may lose selection)...');
            await sleep(400);
            await simulateCopy();
            await sleep(300);
            const clipboardAfterPaste = await readClipboard();
            
            // Paste failed if we got the ORIGINAL text back
            const pasteDefinitelyFailed = clipboardAfterPaste === textToEnhance;
            if (pasteDefinitelyFailed) {
              console.log('[Enhance] Paste FAILED - got original text, showing popup');
              await writeClipboard(result.translatedText);
              await openPopup({
                original: textToEnhance,
                translated: result.translatedText,
                sourceLang: 'auto',
                targetLang,
                improved: true,
                copied: true,
                note: 'popupNotReplaced',
              });
              console.log('✅ [Enhance] Fallback to popup');
              setTranslationStatus('done');
              setTranslating(false);
              return;
            } else {
              console.log('[Enhance] Paste verification OK');
              landed = null; // the text that was selected is gone, so it was replaced
            }
          } else if (isBrowser_enhance) {
            console.log('[Enhance] Editable browser field - skipping verification');
          }
        } catch (pasteErr) {
          const msg = pasteErr instanceof Error ? pasteErr.message : String(pasteErr);
          console.error('❌ [Enhance] Paste FAILED: ' + msg);
          throw new Error(`Paste failed: ${msg}`);
        }
        console.log('✅ [Enhance] ====== REPLACE SUCCESS ======');
      }
      setTranslationStatus('done');
      setTimeout(() => reset(), 2000);
      
      // Play success sound
      if (soundEnabled) {
        try {
          await invoke('play_sound', { soundType: 'success' });
        } catch (e) {
          console.warn('[Enhance] Could not play sound:', e);
        }
      }
      // Say that it worked. (In popup mode the window with the result does.)
      if (loadingEnabled && effectiveMode === 'replace') {
        const done: LoadingState = { status: 'done', what: 'enhance', note: same ? 'lnSame' : landed === 'unsure' ? 'lnUnsure' : undefined, text: beginning(result.translatedText) };
        if (isTerminal) await showLoading(done); // it was put away before the keys were pressed
        await endLoading(done);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isCancelled = msg.includes('cancelled') || msg.includes('Cancelled') || abortController.signal.aborted;
      
      if (isCancelled) {
        console.log('⚠️ [Enhance] ====== CANCELLED BY USER ======');
        setError('Cancelled');
      } else {
        console.error('❌ [Enhance] ====== FAILED ======');
        console.error('❌ [Enhance] Error: ' + msg);
        setError(msg);
        // Actionable notification + short reason on the loading overlay (see the Translate catch).
        const hint = await reportFailure('Enhance', msg, !!popup);
        // Play error sound only for real errors
        if (soundEnabled) {
          try {
            await invoke('play_sound', { soundType: 'error' });
          } catch (e) {
            console.warn('[Enhance] Could not play sound:', e);
          }
        }
        reset(); // before the message, so that trying again need not wait for it to go
        await copied();
        if (popup) {
          await updatePopup({ ...popup, stage: 'failed', note: hint, from: { kind: 'enhance', ...(await contextPromise) } });
        } else if (loadingEnabled) {
          const state: LoadingState = { status: 'error', note: hint };
          if (effectiveMode === 'popup') await showLoading(state);
          await endLoading(state);
        }
        return;
      }
      if (popup) await invoke('hide_popup').catch(() => {});
      reset();
    } finally {
      await copied();
      // Clear abort controller, unless the shortcut was pressed again while the message was read
      const latest = useAppStore.getState().abortController === abortController;
      if (latest) setAbortController(null);
      
      // Hide loading indicator if enabled
      if (loadingEnabled) {
        await hideLoading();
      }
      
      // Note: setTranslating(false) is handled by reset() after success/error
    }
  }, [apiKey, provider, model, customBaseURL, customModel, targetLang, isTranslating, hasValidKey, isServerProvider, soundEnabled, loadingEnabled, simulateCopy, simulatePaste, readClipboard, writeClipboard, setTranslating, setEnhancing, setTranslationStatus, setTranslation, setError, reset, setAbortController]);

  return {
    translate,
    translatePopup,
    translateTerminal,
    enhance,
    translateFromClipboard,
    testApiKey,
    testClipboard,
    testSimulateCopy,
    copyResult,
    isTranslating,
    translationStatus,
    currentTranslation,
    error,
  };
}
