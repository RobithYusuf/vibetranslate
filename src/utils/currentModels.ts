import type { AIProvider } from '@/types';

/**
 * Models their provider has switched off, or has said when it will, and what takes their place there. A
 * saved one would fail at every request, and with somebody's own key nothing on our side can help. Checked
 * on 2026-12-27 against the deprecation pages of OpenAI, Google and Groq and OpenRouter's own list. Never
 * to one that costs its owner more than the old one did, where there is a choice.
 */
const GROQ: Record<string, string> = {
  'llama-3.3-70b-versatile': 'openai/gpt-oss-120b', 'llama-3.1-8b-instant': 'openai/gpt-oss-20b', 'qwen/qwen3-32b': 'openai/gpt-oss-120b',
  'qwen/qwen3.6-27b': 'openai/gpt-oss-120b', 'meta-llama/llama-4-scout-17b-16e-instruct': 'openai/gpt-oss-120b',
};
const REPLACED: Partial<Record<AIProvider, Record<string, string>>> = {
  groq: GROQ,
  server: GROQ, // our free server asks Groq
  openai: {
    'gpt-4o-mini': 'gpt-6-luna', 'gpt-4o': 'gpt-6-luna', 'gpt-4.1': 'gpt-6-luna', 'gpt-4.1-mini': 'gpt-6-luna', 'gpt-4.1-nano': 'gpt-6-luna',
    'gpt-5-nano': 'gpt-6-luna', 'gpt-5.4-nano': 'gpt-6-luna', 'gpt-5-mini': 'gpt-6-luna', 'gpt-5': 'gpt-6.1-terra', 'gpt-5.1': 'gpt-6.1-terra',
  },
  gemini: {
    'gemini-2.0-flash': 'gemini-3.5-flash-lite', 'gemini-2.0-flash-lite': 'gemini-3.5-flash-lite', 'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.5-pro': 'gemini-3.8-flash', 'gemini-3-pro-preview': 'gemini-3.1-pro-preview', 'gemini-3.1-flash-lite-preview': 'gemini-3.1-flash-lite',
    'gemini-3.5-flash': 'gemini-3.6-flash', 'gemini-3.7-flash': 'gemini-3.8-flash',
  },
  openrouter: {
    'openai/gpt-oss-120b:free': 'google/gemma-4-31b-it:free', 'openai/gpt-oss-20b:free': 'google/gemma-4-31b-it:free',
    'meta-llama/llama-3.3-70b-instruct:free': 'google/gemma-4-31b-it:free',
  },
};

/** The model to ask: the saved one, or what took its place. A server of one's own may well go on serving an old one. */
export function currentModel(provider: AIProvider, model: string): string {
  const [, path, id] = /^(models\/)?(.*)$/.exec(model)!; // Google lists its own with that in front
  const gone = REPLACED[provider] ?? {}, name = id.replace(/-20\d\d-\d\d-\d\d$/, '');
  const next = Object.prototype.hasOwnProperty.call(gone, name) ? gone[name] : undefined;
  return next ? (path ?? '') + next : model;
}

/** One entry of a provider's /models, as far as it says whether it will stay. */
export interface Listed { id?: string; active?: boolean; shutdown_date?: unknown; expiration_date?: unknown }
export const willStay = (m: Listed): boolean => m.active !== false && !m.shutdown_date && !m.expiration_date;

/** OpenAI's models that think before they answer: they take no temperature, and no `max_tokens`. */
export const thinks = (model: string): boolean => /(^|\/)(gpt-([5-9]|\d\d)|o\d)/i.test(model);

/**
 * How long the model is to think. Unasked, the new ones think for seconds about a sentence. A translation needs
 * next to nothing of that: none where it can be switched off, else the least there is. `undefined`: it is not
 * to be asked, because it does not think or does the least by itself.
 */
export function effort(provider: AIProvider, model: string): 'none' | 'minimal' | 'low' | undefined {
  const id = model.replace(/^models\//, '');
  if (provider === 'openai' && thinks(id)) return /^gpt-(([6-9]|\d\d)(\.\d+)?-(luna|terra)|5\.4)/.test(id) ? 'none' : 'low';
  if (provider === 'gemini') return /^gemini-(helium|3\.6-flash$)/.test(id) ? 'minimal' : /^gemini-(4-|3\.8-flash$|3\.1-pro)/.test(id) ? 'low' : undefined;
  return undefined;
}
