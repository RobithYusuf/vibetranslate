import { apiKeysKnown } from '@/services/secrets';
import type { AIProvider } from '@/types';
import { AI_PROVIDERS } from '@/utils/constants';

/**
 * The engine that does the work. "My own API key" without a key goes on with the free server, as
 * dictation always did: one click on that card used to stop every translation until a key was
 * filled in. Settings says so next to the empty field.
 *
 * Not for a custom endpoint, chosen on purpose for where the text goes; and not while the
 * keychain could not be read, because then there may well be a key.
 */
export function engineInUse(chosen: AIProvider, key: string | null | undefined): AIProvider {
  if (AI_PROVIDERS[chosen]?.isServer || chosen === 'custom') return chosen;
  return key?.trim() || !apiKeysKnown() ? chosen : 'server';
}
