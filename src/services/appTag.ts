import { getVersion } from '@tauri-apps/api/app';
import { isLinux, isMac } from '@/utils/helpers';
import { sessionHeader } from './account';

let tag = '';
void getVersion().then((v) => { tag = `${v}/${isMac() ? 'macos' : isLinux() ? 'linux' : 'windows'}`; }).catch(() => { /* said without it */ });

/** Which version on which system, and nothing about who it is: for what must not be tied to an account (services/counts.ts). `version`:
 *  another one than this, for what it counted before the update. */
export const versionHeader = (version = ''): Record<string, string> => (tag ? { 'X-App': version ? tag.replace(/^[^/]*/, version) : tag } : {});

/** For our own server only. Which version runs on which system: it counts them, so that we know which old ones are still in
 *  use. And this computer's token, for somebody who has signed in. */
export const appHeader = (): Record<string, string> => ({ ...versionHeader(), ...sessionHeader() });
