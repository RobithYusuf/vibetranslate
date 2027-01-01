#!/usr/bin/env node
/**
 * What Settings says when something was changed (src/utils/savedNotice.ts): each by its name, nothing when nothing
 * changed, and never a value that is private. Run: node scripts/test-notice.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url);
registerHooks({ resolve: (name, from, next) => next(name.startsWith('@/') ? new URL(`${name.slice(2)}.ts`, src).href : name, from) });
const { savedNotice, snapshot } = await import('../src/utils/savedNotice.ts');
const words = ['en', 'id'].map((l) => readFileSync(new URL(`i18n/${l}.ts`, src), 'utf8')).join('\n'), code = readFileSync(new URL('utils/savedNotice.ts', src), 'utf8');
const known = new Set([...words.matchAll(/^ {2}(\w+): /gm)].map((m) => m[1]));
const t = (key) => { assert.ok(known.has(key), `no words for ${key}`); return key; };

const base = { provider: 'server', apiKey: '', model: 'a', uiFont: 'Onest', voiceEnabled: true, voiceSilenceSec: 2, voiceSttEngine: 'auto', prefs: { popupSize: 'medium', loadingRides: false, voiceLiveModel: 'auto' } };
const said = (change, prefs = {}) => savedNotice(snapshot(base), snapshot({ ...base, ...change, prefs: { ...base.prefs, ...prefs } }), t, 'id');
assert.equal(said({}), null, 'nothing changed, nothing said');
assert.equal(said({ provider: 'groq', model: 'b', apiKey: 'gsk_secret' }), 'accessTitle: providerOwnTitle\nsaved');
assert.equal(said({ model: 'b' }), null, 'the free server chose another model by itself');
assert.equal(said({ voiceEnabled: false }), 'voiceInput: noticeOff\nsaved');
assert.equal(said({ voiceSilenceSec: 2.5 }), 'voiceSilenceLabel: 2,5 voiceSilenceSeconds\nsaved');
assert.equal(said({}, { popupSize: 'big' }), 'sectionVoicePopup: sizeBig\nsaved');
assert.equal(said({ voiceEnabled: false, uiFont: 'Inter' }), 'noticeSeveral');
const own = { ...base, provider: 'groq' };
assert.equal(savedNotice(snapshot(own), snapshot({ ...own, apiKey: 'gsk_secret' }), t, 'id'), 'apiKeyLabel\nsaved', 'the key itself is never shown');
// Every name it may say exists, in both languages.
for (const [, key] of code.matchAll(/(?:label: |t\(|\? |: )'(\w{4,})'/g)) if (known.has(key) || /^[a-z]+[A-Z]/.test(key)) assert.equal([...words.matchAll(new RegExp(`^ {2}${key}: `, 'gm'))].length, 2, `${key} in both languages`);
console.log('notice: each change by its name, nothing for what the app does itself, no key in it');
