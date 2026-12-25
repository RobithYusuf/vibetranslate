import { loadAllApiKeys } from '@/services/secrets';
import { loadSettings } from '@/services/storage';
import { useAppStore } from '@/stores/appStore';
import type { AIProvider } from '@/types';

/**
 * Provider, key and model as they are set now, for a window that is made once and used again: its
 * store holds the settings from when it was first opened. 'auto' is resolved and the custom endpoint
 * passed on, as the main flow does; the raw 'auto' model made every such request with the user's own
 * key fail.
 */
export async function currentEngine(): Promise<{ apiKey: string; provider: AIProvider; model?: string; baseURL?: string }> {
  const { provider: was, model: wasModel, apiKeys } = useAppStore.getState();
  const saved = (await loadSettings().catch(() => null)) as
    | { provider?: AIProvider; model?: string; customBaseURL?: string; customModel?: string }
    | null;
  const keys = await loadAllApiKeys().catch(() => ({} as Record<string, string | null>));
  const provider = saved?.provider ?? was;
  const isCustom = provider === 'custom';
  const model = isCustom ? saved?.customModel : (saved?.model ?? wasModel);
  return {
    apiKey: keys[provider] || (provider === was ? apiKeys[was] : '') || '',
    provider,
    model: model && model !== 'auto' ? model : undefined,
    baseURL: isCustom ? saved?.customBaseURL : undefined,
  };
}
