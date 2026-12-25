import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** A model of src-tauri/src/stt.rs, with its size in MB. */
export interface ModelNeed { id: string; mb: number }

export async function missingModels(models: ModelNeed[]): Promise<ModelNeed[]> {
  const there = await Promise.all(models.map((m) => invoke<boolean>('stt_model_status', { modelId: m.id })));
  return models.filter((_, i) => !there[i]);
}

/** One after the other; `onPart` hears how much of them all is there, from 0 to 1. */
export async function downloadModels(models: ModelNeed[], onPart: (part: number) => void): Promise<void> {
  const total = models.reduce((n, m) => n + m.mb, 0);
  let before = 0;
  const off = await listen<{ model: string; received: number; total: number }>('stt-download-progress', ({ payload: p }) => {
    const m = models.find((x) => x.id === p.model);
    if (m && p.total) onPart(Math.min(1, (before + (m.mb * p.received) / p.total) / total));
  });
  try {
    for (const m of models) {
      await invoke('download_stt_model', { modelId: m.id });
      before += m.mb;
    }
  } finally {
    off();
  }
}
