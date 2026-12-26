import { INSTANT_ENGINE, OFFLINE_ENGINES } from '@/services/onThisComputer';

/**
 * Until 1.0.127 an offline engine was never used while live text was on: the live text was pasted, at once.
 * Since then it is, and everybody with those two settings suddenly waited five seconds for what had been there
 * immediately. They keep what they had, under its own name, until they choose the engine themselves (`meant`).
 */
export const engineAsBefore = (engine: string, live: boolean, meant: boolean): string =>
  live && !meant && OFFLINE_ENGINES.includes(engine) ? INSTANT_ENGINE : engine;
