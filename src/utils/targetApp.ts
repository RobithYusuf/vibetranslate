import { invoke } from '@tauri-apps/api/core';
import { isMac } from '@/utils/helpers';

// What kind of program the captured text came from: it decides how to copy and how to put the
// result back. Names are the program's own ("Google Chrome"), never a window title.

// Terminal app patterns for detection
const TERMINAL_PATTERNS = ['powershell', 'cmd', 'terminal', 'command prompt', 'conhost'];

/**
 * Detects if the captured app is a terminal application.
 * Used to determine if terminal-specific copy/paste methods should be used.
 */
// macOS terminal apps (by frontmost-process name).
const MAC_TERMINAL_PATTERNS = ['terminal', 'iterm', 'warp', 'alacritty', 'kitty', 'wezterm', 'hyper', 'tabby', 'ghostty', 'orca'];
// Names that are too ordinary to look for inside another one. Warp's program is called "stable".
const MAC_TERMINALS_EXACTLY = ['rio', 'cmux', 'termius', 'stable', 'wave', 'waveterm', 'termy', 'contour', 'black box'];
export function isMacTerminalApp(capturedApp: string): boolean {
  const appLower = capturedApp.toLowerCase().trim();
  return MAC_TERMINALS_EXACTLY.includes(appLower) || MAC_TERMINAL_PATTERNS.some(pattern => appLower.includes(pattern));
}

// Terminal detection for BOTH platforms. In a terminal, plain paste can't replace the selection
// (it just types at the cursor → duplicated text), so replace mode auto-routes to the terminal
// strategy (clear the input line, then paste). The dedicated terminal shortcut stays as a manual
// override for terminals this list doesn't recognize.
// Windows and Linux ask Rust, which knows the captured window's program; its name is only a
// fallback if that call fails.
export async function isTerminalApp(capturedApp: string): Promise<boolean> {
  if (isMac()) return isMacTerminalApp(capturedApp);
  try {
    return await invoke<boolean>('target_is_terminal');
  } catch {
    const appLower = capturedApp.toLowerCase();
    return TERMINAL_PATTERNS.some(pattern => appLower.includes(pattern));
  }
}

// Terminal paste-injection guard. The text we paste is an LLM translation of arbitrary
// (untrusted, possibly prompt-injected) source, and a terminal without bracketed-paste
// protection executes an embedded newline as a command. For terminal mode only, flatten
// newlines to spaces and strip other control chars. Normal paste keeps full formatting.
export function sanitizeForTerminal(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\r\n]+/g, ' ').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
}

/**
 * Dictated text without the characters that act instead of being shown: a speech model writes
 * bytes, and Escape or a change of text direction must not come out of one. Line breaks and tabs stay,
 * and so do the joiners and marks that Arabic, Persian and Hindi are written with.
 */
export function withoutActingChars(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');
}

/**
 * Detects the type of app for translation behavior.
 * Returns:
 * - 'non_replaceable': Cannot paste (PDF, image viewer, etc.) → force popup
 * - 'browser_editable': Browser with editable pattern (AI chat, docs) → try replace with fallback
 * - 'browser_readonly': Browser viewing article → force popup
 * - 'messaging_app': WhatsApp, Telegram, etc. → try replace with verification fallback
 * - 'replaceable': Normal app that supports replace
 */
export type AppType = 'non_replaceable' | 'browser_editable' | 'browser_readonly' | 'messaging_app' | 'replaceable';

export function detectAppType(capturedApp: string): { type: AppType; reason: string } {
  const appLower = capturedApp.toLowerCase();
  
  // PDF readers - selection is never replaceable
  const pdfReaders = ['acrobat', 'acrord', 'pdf', 'foxit', 'sumatra', 'evince'];
  if (pdfReaders.some(p => appLower.includes(p))) {
    return {
      type: 'non_replaceable',
      reason: 'PDF reader - text cannot be replaced. Use Popup mode (Ctrl+Alt+P) instead.'
    };
  }
  
  // Image viewers
  const imageViewers = ['photos', 'irfanview', 'xnview', 'picasa', 'lightroom'];
  if (imageViewers.some(v => appLower.includes(v))) {
    return {
      type: 'non_replaceable',
      reason: 'Image viewer - no text to replace. Use Popup mode.'
    };
  }
  
  // Media players
  const mediaPlayers = ['vlc', 'mpv', 'media player', 'wmplayer', 'spotify', 'youtube'];
  if (mediaPlayers.some(m => appLower.includes(m))) {
    return {
      type: 'non_replaceable',
      reason: 'Media player - no text to replace. Use Popup mode.'
    };
  }
  
  // Messaging apps - try replace first, fallback to popup if it fails
  // Some messaging apps lose selection after copy (chat history), but text input fields work fine
  const messagingApps = ['whatsapp', 'telegram', 'discord', 'slack', 'messenger', 'signal', 'line', 'wechat'];
  if (messagingApps.some(m => appLower.includes(m))) {
    return {
      type: 'messaging_app',
      reason: 'Messaging app - will try replace, fallback to popup if selection lost.'
    };
  }
  
  // Web browsers detection
  const browsers = ['chrome', 'firefox', 'edge', 'brave', 'opera', 'safari', 'vivaldi', 'arc'];
  const isBrowser = browsers.some(b => appLower.includes(b));
  
  if (isBrowser) {
    // Check if browser window title suggests editable content
    const editablePatterns = [
      'compose', 'edit', 'write', 'draft', 'new message', 'reply',
      'docs.google', 'notion', 'mail', 'gmail', 'outlook', 'email',
      // AI chat interfaces - these have editable prompt boxes
      'chatgpt', 'claude', 'gemini', 'bard', 'copilot', 'perplexity',
      'openai', 'anthropic', 'chat.openai', 'poe.com', 'you.com',
      'aistudio', 'ai studio', 'deepseek', 'mistral', 'huggingface',
      // Code editors / IDEs in browser
      'codepen', 'codesandbox', 'stackblitz', 'replit', 'github.dev',
      'vscode', 'codespace'
    ];
    
    if (editablePatterns.some(p => appLower.includes(p))) {
      return {
        type: 'browser_editable',
        reason: 'Browser with editable content - will try replace with fallback to popup.'
      };
    }
    
    return {
      type: 'browser_readonly',
      reason: 'Browser viewing article - text cannot be replaced. Use Popup mode (Ctrl+Alt+P) instead.'
    };
  }
  
  return { type: 'replaceable', reason: '' };
}
