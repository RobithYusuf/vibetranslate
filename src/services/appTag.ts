import { getVersion } from '@tauri-apps/api/app';
import { isLinux, isMac } from '@/utils/helpers';

let tag = '';
void getVersion().then((v) => { tag = `${v}/${isMac() ? 'macos' : isLinux() ? 'linux' : 'windows'}`; }).catch(() => { /* said without it */ });

/** Which version runs on which system, for our own server: it counts them, so that we know which old ones are still in use. */
export const appHeader = (): Record<string, string> => (tag ? { 'X-App': tag } : {});
