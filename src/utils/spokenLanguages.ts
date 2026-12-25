/** The languages that can be listened to on this computer, each with its small model
 *  (src-tauri/src/stt.rs) and the size of that in MB. Some share one. */
export const HEARD = {
  en: ['live-en', 35], id: ['live-id', 33], ja: ['live-ja', 41], ko: ['live-ko', 40], zh: ['live-zh', 39], es: ['live-es', 34],
  pt: ['live-es', 34], fr: ['live-fr', 34], de: ['live-fr', 34], ru: ['live-en', 35], ar: ['live-ar', 33],
} as const satisfies Record<string, readonly [model: string, mb: number]>;

export type Spoken = keyof typeof HEARD;
export const SPOKEN = Object.keys(HEARD) as Spoken[];
export const isSpoken = (code: unknown): code is Spoken => typeof code === 'string' && (SPOKEN as string[]).includes(code);

/** The voice (Supertonic 3) speaks all of them but Chinese. */
export const canSay = (lang: Spoken) => lang !== 'zh';
