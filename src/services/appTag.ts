import { getVersion } from '@tauri-apps/api/app';
import { isLinux, isMac } from '@/utils/helpers';
import { sessionHeader } from './account';

let tag = '';
void getVersion().then((v) => { tag = `${v}/${isMac() ? 'macos' : isLinux() ? 'linux' : 'windows'}`; }).catch(() => { /* said without it */ });

/** For our own server only. Which version runs on which system: it counts them, so that we know which old ones are still in
 *  use. And this computer's token, for somebody who has signed in. */
export const appHeader = (): Record<string, string> => ({ ...(tag ? { 'X-App': tag } : {}), ...sessionHeader() });
