import type { Skin } from '../skins';
import type { Book, Source } from './relief';

// Made by handover/mascot/bake.py from the picture of each bird: the parts of it, their backs and how thick they are.
const BOOKS = import.meta.glob<Book>('./relief/*.json', { eager: true, import: 'default' });
const FILES = import.meta.glob<string>('./relief/*.{webp,png}', { eager: true, query: '?url', import: 'default' });

export const bookOf = (skin: Skin): Book => BOOKS[`./relief/${skin}.json`];
export const fileOf: Source = (file) => FILES[`./relief/${file}.${file.endsWith('.z') ? 'png' : 'webp'}`];
