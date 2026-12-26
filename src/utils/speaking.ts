/** What a browser says about a voice of the computer. */
interface VoiceLike { name: string; lang: string; voiceURI: string; localService: boolean; default: boolean }

// The one meant when only the language is known.
const REGION: Record<string, string> = { en: 'en-us', zh: 'zh-cn', pt: 'pt-br', es: 'es-es', fr: 'fr-fr' };

/**
 * The best voice of the computer for `lang` ('' when none speaks it). macOS has joke voices (Bells,
 * Bad News) and robot ones (Eddy, Grandma) in the same list as the good ones, and offers better
 * versions for download. A voice that sends the text to a server is never taken.
 */
export function bestVoice<V extends VoiceLike>(voices: V[], lang: string): V | undefined {
  const tag = (v: V) => v.lang.toLowerCase().replace('_', '-');
  const rank = (v: V) => {
    const id = `${v.voiceURI} ${v.name}`.toLowerCase();
    if (/eloquence|speech\.synthesis\.voice/.test(id)) return 0;
    return (/premium/.test(id) ? 8 : /enhanced/.test(id) ? 6 : /super-compact/.test(id) ? 2 : 3)
      + (tag(v) === (REGION[lang] ?? '') ? 2 : 0) + (v.default ? 1 : 0);
  };
  return voices
    .filter((v) => v.localService !== false && !!lang && tag(v).split('-')[0] === lang)
    .sort((a, b) => rank(b) - rank(a))[0];
}

interface Heard { kind: string; source: string; result: string; sourceLang: string; targetLang: string }

/** The languages an entry of the history can be listened to in: its own two, that of the app, and English. */
export function listenLanguages(e: Heard, ui: string): string[] {
  const own = e.source && e.source !== e.result ? [e.targetLang, e.sourceLang] : [];
  return [...new Set([...own, ui, 'en'])].filter((l) => l && l !== 'auto').slice(0, 3);
}

/** Which of its texts is the one in `lang`: the original when that is its language, else what came of it. */
export const heardAs = (e: Heard, lang: string): string => (e.source && lang === e.sourceLang && lang !== e.targetLang ? e.source : e.result);

/** Text in pieces of a few sentences: a long one at once cannot be stopped at once everywhere. */
export function spokenParts(text: string, most = 400): string[] {
  const parts: string[] = [];
  for (const line of text.split(/\n+/)) {
    let now = '';
    for (const sentence of line.trim().match(/[^.!?。！？]+[.!?。！？]*\s*|[.!?。！？]+\s*/gu) ?? []) {
      if (now && now.length + sentence.length > most) {
        parts.push(now);
        now = '';
      }
      now += sentence;
      while (now.length > most) {
        const space = now.lastIndexOf(' ', most);
        const at = space > most / 2 ? space : most;
        parts.push(now.slice(0, at));
        now = now.slice(at);
      }
    }
    if (now) parts.push(now);
  }
  // Without a letter or a digit there is nothing to say.
  return parts.map((p) => p.trim()).filter((p) => /[\p{L}\p{N}]/u.test(p));
}
