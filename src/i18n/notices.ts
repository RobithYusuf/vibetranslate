// What the system's own notifications say, in both languages: a title and a sentence. `{x}` is filled in.
import type { Language } from './index';

const NOTICES = {
  en: {
    failedTranslate: ['Translation failed', '{why}'], failedEnhance: ['Text could not be improved', '{why}'],
    access: ['Permission needed', 'Switch VibeTranslate on in System Settings › Privacy & Security › Accessibility, then try again.'],
    quota: ['Today’s free allowance is used up', 'It is full again tomorrow. Until then you can use an API key of your own (Settings › General).'],
    busy: ['The server is busy', 'Try again in a moment.'],
    unreachable: ['No connection to the server', 'Check your internet connection, or use an API key of your own (Settings › General).'],
    tooLong: ['The text is too long', 'Select less of it, then try again.'],
    paste: ['Could not paste', 'The result is on the clipboard: paste it yourself.'], copy: ['Could not copy the selected text', 'Select the text once more, then press the shortcut again.'],
    noEngine: ['No translation service chosen', 'Open Settings and choose Free, or add your own API key.'],
    noText: ['No text is selected', 'Select some text first, then press the shortcut.'], noTextHere: ['No text was found', 'This app may not let its text be copied. Try the shortcut that translates in a popup.'],
    sameLanguage: ['Already in that language', 'The text is already in the language you translate into.'], noChange: ['Nothing to change', 'The text is already well written.'],
    voiceFailed: ['Dictation failed', '{why}'],
    quietMac: ['Your microphone barely hears you', 'Look at System Settings › Sound › Input: pick your microphone and watch the level while you speak. If it does not move at all, restart your Mac.'],
    quietPc: ['Your microphone barely hears you', 'Open your sound settings, pick your microphone and watch the level while you speak.'],
    silentMac: ['The microphone gives no sound', 'macOS blocks it for VibeTranslate. In System Settings › Privacy & Security › Microphone switch VibeTranslate off and on again, then retry.'],
    silentPc: ['The microphone gives no sound', 'It is muted or blocked. Check that it is on and that apps may use it, then retry.'],
    cannotPaste: ['VibeTranslate cannot paste yet', 'Allow it in System Settings › Privacy & Security › Accessibility. Until then your text is copied: paste it with ⌘V.'],
    copiedOnly: ['Text copied, not pasted', 'Paste it with ⌘V. To have it pasted for you, allow VibeTranslate in System Settings › Privacy & Security › Accessibility.'],
    notTranslated: ['Not translated, your words are copied', '{why} What you said is on the clipboard.'],
    otherMic: ['Using {to}', 'Your Mac listens to “{from}”, which is the computer’s own sound and not your voice. To choose for good: Settings › Speech to text › Microphone.'],
  },
  id: {
    failedTranslate: ['Gagal menerjemahkan', '{why}'], failedEnhance: ['Teksnya gagal diperbaiki', '{why}'],
    access: ['Perlu izin', 'Nyalakan VibeTranslate di System Settings › Privacy & Security › Accessibility, lalu coba lagi.'],
    quota: ['Jatah gratis hari ini habis', 'Besok penuh lagi. Sementara itu kamu bisa memakai API key sendiri (Pengaturan › Umum).'],
    busy: ['Servernya sedang sibuk', 'Coba lagi sebentar lagi.'],
    unreachable: ['Tidak terhubung ke server', 'Cek internetmu, atau pakai API key sendiri (Pengaturan › Umum).'],
    tooLong: ['Teksnya terlalu panjang', 'Blok lebih sedikit, lalu coba lagi.'],
    paste: ['Gagal menempel', 'Hasilnya ada di clipboard: tempel sendiri.'], copy: ['Teks terpilih gagal disalin', 'Blok teksnya sekali lagi, lalu tekan lagi shortcut-nya.'],
    noEngine: ['Belum ada layanan terjemahan', 'Buka Pengaturan, lalu pilih Gratis atau isi API key-mu.'],
    noText: ['Belum ada teks yang diblok', 'Blok teksnya dulu, lalu tekan shortcut-nya.'], noTextHere: ['Teksnya tidak ditemukan', 'Aplikasi ini mungkin tidak mengizinkan teksnya disalin. Coba shortcut yang menerjemahkan di popup.'],
    sameLanguage: ['Sudah dalam bahasa itu', 'Teksnya sudah dalam bahasa tujuanmu.'], noChange: ['Tidak ada yang perlu diubah', 'Teksnya sudah bagus.'],
    voiceFailed: ['Suara ke teks gagal', '{why}'],
    quietMac: ['Mikrofonmu hampir tidak mendengar', 'Buka System Settings › Sound › Input: pilih mikrofonmu dan lihat tingkat suaranya saat kamu bicara. Kalau tidak bergerak sama sekali, nyalakan ulang Mac-mu.'],
    quietPc: ['Mikrofonmu hampir tidak mendengar', 'Buka pengaturan suara, pilih mikrofonmu, lalu lihat tingkat suaranya saat kamu bicara.'],
    silentMac: ['Mikrofonnya tidak bersuara', 'macOS memblokirnya untuk VibeTranslate. Di System Settings › Privacy & Security › Microphone, matikan lalu nyalakan lagi VibeTranslate, lalu coba lagi.'],
    silentPc: ['Mikrofonnya tidak bersuara', 'Mikrofonnya dimatikan atau diblokir. Pastikan menyala dan boleh dipakai aplikasi, lalu coba lagi.'],
    cannotPaste: ['VibeTranslate belum bisa menempel', 'Izinkan di System Settings › Privacy & Security › Accessibility. Sementara itu teksmu disalin: tempel dengan ⌘V.'],
    copiedOnly: ['Teks disalin, belum ditempel', 'Tempel dengan ⌘V. Supaya ditempel otomatis, izinkan VibeTranslate di System Settings › Privacy & Security › Accessibility.'],
    notTranslated: ['Belum diterjemahkan, ucapanmu disalin', '{why} Ucapanmu ada di clipboard.'],
    otherMic: ['Memakai {to}', 'Mac-mu mendengarkan “{from}”, yaitu suara komputernya sendiri, bukan suaramu. Untuk memilih tetap: Pengaturan › Suara ke teks › Mikrofon.'],
  },
} as const satisfies Record<Language, Record<string, readonly [string, string]>>;

export type NoticeKey = keyof (typeof NOTICES)['en'];
export function noticeWords(language: Language, key: NoticeKey, fill: Record<string, string> = {}): [title: string, body: string] {
  const put = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => fill[k] ?? '');
  const [title, body] = (NOTICES[language] ?? NOTICES.en)[key];
  return [put(title), put(body)];
}
