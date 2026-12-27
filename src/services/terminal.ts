import { invoke } from '@tauri-apps/api/core';
import { copySelection, copyTerminalSelection } from '@/services/selection';
import { isMac } from '@/utils/helpers';
import { isTerminalApp } from '@/utils/targetApp';
import { endsPrompt, onScreen, typedText } from '@/utils/terminalPrompt';

// "Translate and replace" in a terminal, in an agent such as Claude Code, and in the terminal of a
// code editor. The user does the same as everywhere: select the text, press the shortcut.

/** Text from a terminal, and what is needed to put another in its place. */
export interface Typed {
  text: string;
  /** How many times Backspace takes it back. */
  keys: number;
  /** False when it cannot be taken back: it is an answer further up, or in the middle of the prompt. */
  replaceable: Promise<boolean>;
}

interface Seen { screen: string | null; selected: string | null }
const NOTHING: Seen = { screen: null, selected: null };
const look = () => invoke<Seen>('terminal_seen').catch(() => NOTHING);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const seenThere = (screen: string | null, text: string) => !!screen?.trim() && !!text.trim() && onScreen(screen, text);

const typed = (copied: string, seen: Promise<Seen>): Typed => {
  const { text, keys } = typedText(copied);
  return { text, keys, replaceable: seen.then((s) => endsPrompt(s.screen, text)) };
};

/** Selected in the app in front. `typed` is there when that is a terminal; text is '' when nothing is. */
export interface Selected { text: string; typed: Typed | null }
const inTerminal = (copied: string, seen: Promise<Seen>): Selected => {
  const t = typed(copied, seen);
  return { text: t.text, typed: t };
};

/** Reads what is selected in `app`, the app in front. `before` is what the clipboard holds. */
export async function selectedText(app: string, before: string): Promise<Selected> {
  if (await isTerminalApp(app)) return selectedInTerminal(app, before);
  const text = await copySelection(before, isMac() ? 1500 : 800);
  // The terminal inside VS Code and the like shows only in what it copied. It cannot be read, so
  // there is only the user to go by.
  const editor = text.trim() && (await invoke<boolean>('copied_in_editor_terminal', { app }).catch(() => false));
  return editor ? inTerminal(text, Promise.resolve(NOTHING)) : { text, typed: null };
}

async function selectedInTerminal(app: string, before: string): Promise<Selected> {
  const seen = look();
  const told = (await Promise.race([seen, sleep(isMac() ? 150 : 1600).then(() => NOTHING)])).selected;
  if (told?.trim()) return inTerminal(told, seen);
  if (!isMac()) {
    const { screen } = await seen;
    return inTerminal(screen ? (seenThere(screen, before) ? before : '') : await copyTerminalSelection(), seen);
  }
  // Orca is a terminal with chats and editors beside it. Those are text boxes like any other.
  const copied = async (text: string): Promise<Selected> => {
    const box = app.toLowerCase() === 'orca' && (await invoke<boolean>('copied_from_page').catch(() => false)) && !seenThere((await seen).screen, text);
    return box ? { text, typed: null } : inTerminal(text, seen);
  };
  const quick = await copySelection(before, 500, 1);
  if (quick) return copied(quick);
  // An agent that takes the mouse itself copies what is selected in it at once. Then nothing is
  // selected for the terminal, and the text is on the clipboard already. That it can be seen on the
  // screen tells it from something copied long ago, which must not be sent anywhere.
  const { screen } = await seen;
  if (seenThere(screen, before)) return inTerminal(before, seen);
  const slow = await copySelection(before, 1500, 1);
  // A terminal that does not show its screen: what is on the clipboard may be a password copied long ago.
  return slow ? copied(slow) : inTerminal('', seen);
}

/** Puts what is on the clipboard in the place of `t`. */
export async function replaceTyped(t: Typed): Promise<void> {
  await invoke('simulate_terminal_replace', { clearChars: t.keys });
}

