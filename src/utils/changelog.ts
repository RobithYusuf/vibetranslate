// What changed, for the "What's New" panel, the updater's notes and the website's changelog page.
// Newest first. Say what a person notices, in one short line each: one to three per release, no
// causes, measurements or file names. Older releases are grouped, `version` is then a range.
//
// scripts/changelog-notes.mjs reads the newest entries as text: keep every change on one line,
// as { en: '…', id: '…' } with single quotes (use ’ inside the text).

export interface Change {
  en: string;
  id: string;
}

export interface ChangelogEntry {
  version: string;
  date: string; // ISO yyyy-mm-dd, for a range the last one
  changes: Change[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '1.0.161',
    date: '2027-01-02',
    changes: [
      { en: 'An offline model that fails no longer goes online by itself; you can allow it in the settings', id: 'Model offline yang gagal tidak lagi otomatis pindah ke online; bisa diizinkan di pengaturan' },
      { en: 'If it fails, another model on your computer is tried first', id: 'Kalau gagal, model lain di komputermu dicoba dulu' },
      { en: 'Small repairs around signing in and the account menu', id: 'Perbaikan kecil di bagian masuk dan menu akun' },
    ],
  },
  {
    version: '1.0.160',
    date: '2027-01-02',
    changes: [
      { en: 'A shorter first page for new users, tried out right there', id: 'Halaman awal lebih singkat, bisa langsung dicoba di situ' },
      { en: 'Mac: clearer permissions, and ⌘ no longer acts as if held after translating', id: 'Mac: izin lebih jelas, dan ⌘ tidak lagi seperti tertahan setelah menerjemahkan' },
      { en: 'Usage numbers help us improve, without text or voice; switch them off under About', id: 'Hitungan pemakaian untuk perbaikan, tanpa teks atau suara; bisa dimatikan di Tentang' },
    ],
  },
  {
    version: '1.0.159',
    date: '2027-01-01',
    changes: [
      { en: 'One update now brings everything at once', id: 'Satu update sekarang membawa semuanya sekaligus' },
    ],
  },
  {
    version: '1.0.158',
    date: '2027-01-01',
    changes: [
      { en: 'The menu says more clearly which languages each speech model is for', id: 'Menu model suara lebih jelas: untuk bahasa apa saja' },
      { en: 'What is fetched beside the app now renews itself', id: 'Bagian yang diunduh terpisah kini memperbarui diri sendiri' },
    ],
  },
  {
    version: '1.0.157',
    date: '2026-12-31',
    changes: [
      { en: 'Light mode is easier to read: softer white, clearer text', id: 'Mode terang lebih nyaman: putihnya lembut, teksnya lebih jelas' },
    ],
  },
  {
    version: '1.0.156',
    date: '2026-12-31',
    changes: [
      { en: 'Pages fit at every text size', id: 'Halaman pas di semua ukuran teks' },
      { en: 'Small repairs to the account and its page', id: 'Perbaikan kecil di akun dan halamannya' },
    ],
  },
  {
    version: '1.0.155',
    date: '2026-12-31',
    changes: [
      { en: 'Messages from your computer now speak your language', id: 'Pemberitahuan di komputermu sekarang memakai bahasa pilihanmu' },
      { en: 'What you have left shows today and the month of your plan together', id: 'Sisa jatah menampilkan hari ini dan paket bulananmu sekaligus' },
      { en: 'Letting go of the mascot after moving it no longer opens the app', id: 'Melepas maskot setelah digeser tidak lagi membuka aplikasi' },
    ],
  },
  {
    version: '1.0.154',
    date: '2026-12-31',
    changes: [
      { en: 'On a Mac, all three permissions now stand together, with a button for each', id: 'Di Mac, ketiga izin sekarang tampil bersama, masing-masing dengan tombolnya' },
    ],
  },
  {
    version: '1.0.153',
    date: '2026-12-31',
    changes: [
      { en: 'One switch at the bottom left turns the whole app on or off', id: 'Satu sakelar di kiri bawah untuk menyalakan atau mematikan aplikasi' },
      { en: 'The backup of your settings says in one line what it is for', id: 'Keterangan backup pengaturan lebih ringkas dan jelas' },
    ],
  },
  {
    version: '1.0.152',
    date: '2026-12-31',
    changes: [
      { en: 'Fixed: the bird of the theme was cut off when it jumped and turned', id: 'Diperbaiki: burung tema terpotong saat melompat dan berputar' },
      { en: 'The mascot’s habits are picked in one box, like the settings around them', id: 'Kebiasaan maskot dipilih dalam satu kotak, seragam dengan pengaturan lain' },
    ],
  },
  {
    version: '1.0.151',
    date: '2026-12-31',
    changes: [
      { en: 'Mac: checked by Apple, so it opens without the warning about an unknown developer', id: 'Mac: sudah diperiksa Apple, jadi terbuka tanpa peringatan pembuat tidak dikenal' },
      { en: 'Mac: after this update, allow the microphone and Accessibility once more', id: 'Mac: setelah update ini, izinkan lagi mikrofon dan Aksesibilitas satu kali' },
    ],
  },
  {
    version: '1.0.150',
    date: '2026-12-31',
    changes: [
      { en: 'The live text comes out of the recording popup and folds back into it, and its words flow in', id: 'Teks langsung keluar dari popup rekaman lalu melipat kembali, dan kata-katanya masuk dengan halus' },
      { en: 'Fixed: the app could stand still at the moment a dictation ended', id: 'Diperbaiki: aplikasi bisa macet tepat saat dikte selesai' },
      { en: 'The window of a translation appears gently, already in its place', id: 'Jendela terjemahan muncul dengan lembut, langsung di tempatnya' },
    ],
  },
  {
    version: '1.0.149',
    date: '2026-12-30',
    changes: [
      { en: 'With large text the settings fit again: History shows its texts, and no button is cut off', id: 'Dengan teks besar, pengaturan muat lagi: Riwayat menampilkan teksnya, dan tidak ada tombol yang terpotong' },
      { en: 'The first page no longer asks about usage numbers', id: 'Beranda tidak lagi menanyakan soal hitungan pemakaian' },
    ],
  },
  {
    version: '1.0.148',
    date: '2026-12-30',
    changes: [
      { en: 'Voice to text: the popup always listens, also after the app was not used for some minutes', id: 'Suara ke teks: popup selalu mendengarkan, juga setelah aplikasinya beberapa menit tidak dipakai' },
    ],
  },
  {
    version: '1.0.147',
    date: '2026-12-30',
    changes: [
      { en: 'History: the map fits its window at every text size, and long names of topics can be read', id: 'Riwayat: peta pas di jendelanya di semua ukuran teks, dan nama topik yang panjang terbaca utuh' },
    ],
  },
  {
    version: '1.0.146',
    date: '2026-12-29',
    changes: [
      { en: 'History: the map stands beside list and cards, and a word can be pulled to another topic, corrected or hidden', id: 'Riwayat: peta ada di samping daftar dan kartu, dan kata bisa ditarik ke topik lain, dibetulkan, atau disembunyikan' },
      { en: 'All words that were probably misheard on one page: correct or ignore them, also all at once', id: 'Semua kata yang mungkin salah dengar di satu halaman: betulkan atau abaikan, bisa sekaligus' },
      { en: 'New timeline: when you talked about what', id: 'Garis waktu baru: kapan kamu membicarakan apa' },
    ],
  },
  {
    version: '1.0.145',
    date: '2026-12-29',
    changes: [
      { en: 'Subtitles: fewer choices over the film, the rest is under More', id: 'Subtitle: pilihan di atas film lebih ringkas, sisanya ada di Lainnya' },
      { en: 'Overlay: the sample text is marked, can be switched off, and stops when you speak', id: 'Overlay: teks contoh diberi tanda, bisa dimatikan, dan berhenti saat kamu bicara' },
      { en: 'If you agree, the app tells us how often each feature is used, as numbers only', id: 'Kalau kamu setuju, aplikasi memberi tahu kami seberapa sering tiap fitur dipakai, hanya angkanya' },
    ],
  },
  {
    version: '1.0.144',
    date: '2026-12-28',
    changes: [
      { en: 'Overlay: words appear sooner, and sentences are no longer cut in the middle on a slow computer', id: 'Overlay: kata-kata tampil lebih cepat, dan kalimat tidak lagi terpotong di komputer yang lambat' },
      { en: 'Overlay: a translation that was just downloaded is used at once', id: 'Overlay: terjemahan yang baru di-download langsung dipakai' },
      { en: 'On a Mac the window buttons no longer cover the choice of styles', id: 'Di Mac, tombol jendela tidak lagi menimpa pilihan gaya' },
    ],
  },
  {
    version: '1.0.142',
    date: '2026-12-28',
    changes: [
      { en: 'Overlay: Google Chrome can listen instead, if yours comes late or mishears; it stops for as long as you dictate elsewhere', id: 'Overlay: kalau telat atau salah dengar, Google Chrome bisa jadi pendengarnya; saat kamu mendikte di aplikasi lain, overlay berhenti dulu' },
      { en: 'Lighter: the mascot sleeps when nobody touches it, and About shows how much the app takes', id: 'Lebih ringan: maskot tidur kalau tidak disentuh, dan halaman Tentang menunjukkan pemakaian memori dan prosesor' },
      { en: 'Overlay: it no longer stops when you change its choices quickly', id: 'Overlay: tidak lagi berhenti saat pilihannya diganti dengan cepat' },
    ],
  },
  {
    version: '1.0.141',
    date: '2026-12-28',
    changes: [
      { en: 'New page “Subtitles”: switch them on for videos and meetings and set them up in one place; the overlay for your own voice is there, too', id: 'Halaman baru “Subtitle”: nyalakan dan atur subtitle untuk video dan rapat di satu tempat; overlay untuk suaramu juga di sana' },
    ],
  },
  {
    version: '1.0.140',
    date: '2026-12-28',
    changes: [
      { en: 'Overlay: the text no longer flickers, and sentences that are over do not come back', id: 'Overlay: teksnya tidak berkedip lagi, dan kalimat yang sudah selesai tidak muncul ulang' },
      { en: 'New versions are found on time and announced in a notification, also on a MacBook that is often closed', id: 'Versi baru dicek tepat waktu dan diberitahukan lewat notifikasi, juga di MacBook yang sering ditutup' },
      { en: 'Your history and settings are kept safer from one version to the next', id: 'Riwayat dan pengaturanmu lebih aman saat pindah versi' },
    ],
  },
  {
    version: '1.0.139',
    date: '2026-12-28',
    changes: [
      { en: 'Overlay: try it by speaking right in the app, and choose the style beside a large preview, wide or upright', id: 'Overlay: coba langsung dengan bicara di aplikasi, dan pilih gayanya di samping pratinjau besar, mendatar atau tegak' },
      { en: 'Overlay: pull the text to any place, or let it float over your own screen', id: 'Overlay: tarik teksnya ke mana saja, atau biarkan melayang di layarmu' },
      { en: 'Overlay: one address for every streaming program', id: 'Overlay: satu alamat untuk semua aplikasi live' },
    ],
  },
  {
    version: '1.0.138',
    date: '2026-12-28',
    changes: [
      { en: 'New page “Overlay”: what you say appears as moving subtitles in OBS, in fourteen styles, translated too if you like', id: 'Halaman baru “Overlay”: ucapanmu tampil sebagai subtitle bergerak di OBS, dengan 14 gaya, bisa sekalian diterjemahkan' },
      { en: 'History has a map of what you talk about: put misheard words right for good, and make sentences you repeat a quick text', id: 'Riwayat punya peta ucapanmu: betulkan kata yang salah dengar untuk seterusnya, dan simpan kalimat yang sering diulang' },
      { en: 'Recordings are translated better by an AI and can be saved as a subtitle file (SRT); live subtitles come in three looks, and a fan or wind disturbs the live text far less', id: 'Terjemahan rekaman lebih baik dengan AI dan bisa disimpan sebagai file subtitle (SRT); subtitle langsung punya tiga tampilan, dan kipas atau angin jauh lebih jarang mengganggu teks langsung' },
    ],
  },
  {
    version: '1.0.137',
    date: '2026-12-27',
    changes: [
      { en: 'Shake the mascot, or click it again and again, and it gets dizzy', id: 'Goyang maskotnya atau klik berkali-kali, dan ia jadi pusing' },
      { en: 'At the edge of the screen the mascot can sit in black, in a see-through panel or in nothing at all', id: 'Di tepi layar, latar maskot bisa hitam, transparan, atau tanpa latar' },
      { en: 'The mascot keeps still while you speak: the popup already moves with your voice', id: 'Maskot diam saat kamu bicara, karena popup sudah bergerak mengikuti suaramu' },
    ],
  },
  {
    version: '1.0.136',
    date: '2026-12-27',
    changes: [
      { en: 'The mascot no longer gets lost or cut off when you change its size, and “Call it here” brings it to the screen you are at', id: 'Maskot tidak lagi hilang atau terpotong saat ukurannya diubah, dan “Panggil ke sini” membawanya ke layar tempat kamu berada' },
      { en: 'Its buttons keep their distance from every costume, and it can look about freely instead of watching the mouse', id: 'Tombolnya tidak lagi menempel di burungnya, dan ia bisa melihat ke mana saja tanpa mengikuti kursor' },
      { en: 'Themes are much lighter: Settings rests when you leave it alone or work in another app', id: 'Tema jauh lebih ringan: Pengaturan istirahat saat ditinggal atau saat kamu bekerja di aplikasi lain' },
    ],
  },
  {
    version: '1.0.135',
    date: '2026-12-27',
    changes: [
      { en: 'A dictation that ends by itself no longer cuts you off with the soft microphone of a laptop, when your voice gets softer, or after a knock on the table', id: 'Dikte yang selesai otomatis tidak lagi memotong ucapanmu di mic laptop yang pelan, saat suaramu mengecil, atau setelah ada ketukan di meja' },
      { en: 'Settings tells you by name what was saved, and after choosing a theme you decide what else wears it: popups, mascot, messages', id: 'Pengaturan menyebut apa yang baru tersimpan, dan setelah memilih tema kamu menentukan apa saja yang ikut: popup, maskot, notifikasi' },
      { en: 'The mascot no longer jumps away or gets stuck with several displays; and when nobody spoke, whoever rides on your wave falls out of the popup', id: 'Maskot tidak lagi melompat atau macet di beberapa monitor; dan kalau tidak ada suara, penunggang gelombangmu jatuh keluar dari popup' },
    ],
  },
  {
    version: '1.0.134',
    date: '2026-12-27',
    changes: [
      { en: 'A mascot for your screen, off until you want it: it flies, does tricks, melts into an edge like a notch, and a click opens the app (Mac and Windows, Settings › Appearance)', id: 'Maskot melayang di layar, mati sampai kamu nyalakan: bisa terbang, beratraksi, menyatu di tepi seperti notch, dan sekali klik membuka aplikasi (Mac dan Windows, Pengaturan › Tampilan)' },
      { en: 'Live text can follow the language you speak, the translating popup can wear the animation of the voice popup, and the menu of the tray has icons', id: 'Teks selagi bicara bisa ikut bahasa yang kamu ucapkan, popup menerjemahkan bisa ikut animasi bicara, dan menu tray kini bergambar dan berbahasa Indonesia' },
      { en: 'Safer: text from an AI cannot run a command in a terminal, and an update must carry the version it was signed for', id: 'Lebih aman: teks dari AI tidak bisa menjalankan perintah di terminal, dan update wajib sesuai versi yang ditandatangani' },
    ],
  },
  {
    version: '1.0.133',
    date: '2026-12-27',
    changes: [
      { en: 'The menus for the AI model, live text and the microphone are easier to read', id: 'Menu model AI, teks selagi bicara, dan mikrofon lebih mudah dibaca' },
      { en: 'The history has page numbers, so you can go straight to an older page', id: 'Riwayat punya nomor halaman, jadi bisa langsung ke halaman yang lebih lama' },
      { en: 'A dictation that ends by itself no longer stops while you are still talking, and you can set the pause yourself', id: 'Dikte dengan selesai otomatis tidak lagi berhenti saat kamu masih bicara, dan lama jedanya bisa diatur sendiri' },
    ],
  },
  {
    version: '1.0.132',
    date: '2026-12-27',
    changes: [
      { en: 'Instant dictation makes about a third fewer mistakes: every sentence is read a second time while you go on speaking', id: 'Dikte Langsung salahnya berkurang sekitar sepertiga: tiap kalimat dibaca ulang selagi kamu masih bicara' },
      { en: 'A translated file is shown at once, beside the original, and can be opened in its own app before you save it', id: 'File terjemahan langsung tampil, bisa dibandingkan dengan aslinya, dan bisa dibuka di aplikasinya sebelum disimpan' },
      { en: 'Esc while you wait for the text no longer loses your words: they are in the history', id: 'Menekan Esc saat menunggu teks tidak lagi menghilangkan ucapanmu: tersimpan di Riwayat' },
    ],
  },
  {
    version: '1.0.131',
    date: '2026-12-27',
    changes: [
      { en: 'Three new animations while you speak: a dragon that breathes fire at a loud word, a rocket that lands on its tail, and a roller coaster on the hills of your voice', id: 'Tiga animasi baru saat berbicara: naga yang menyembur api saat suaramu keras, roket yang mendarat tegak, dan roller coaster di atas bukit suaramu' },
      { en: 'New installations start with the Onest font; you can change it under Appearance', id: 'Pemasangan baru memakai font Onest; bisa diganti di Tampilan' },
    ],
  },
  {
    version: '1.0.130',
    date: '2026-12-27',
    changes: [
      { en: 'Dictation is as quick as before again: 1.0.128 made some people wait for Whisper. Whoever wants Whisper chooses it once more', id: 'Dikte kembali secepat dulu: di 1.0.128 sebagian orang jadi menunggu Whisper. Yang memang mau Whisper tinggal memilihnya sekali lagi' },
      { en: 'With your own API key: models that are being switched off are gone, and yours is exchanged for its successor by itself', id: 'Pakai API key sendiri: model yang akan dimatikan sudah dihapus, dan pilihanmu otomatis diganti penerusnya' },
      { en: 'The light bearer flies along with your voice, and the history shows the AI model and how long it took', id: 'Pembawa cahaya terbang mengikuti suaramu, dan Riwayat menampilkan model AI serta lama prosesnya' },
    ],
  },
  {
    version: '1.0.129',
    date: '2026-12-27',
    changes: [
      { en: 'The history has a sturdier home on your computer: it stays quick however much is in it, and what you delete is really gone. What you had is moved by itself', id: 'Riwayat kini disimpan dengan cara yang lebih kokoh di komputermu: tetap cepat walau isinya banyak, dan yang dihapus benar-benar hilang. Riwayat lama dipindahkan otomatis' },
    ],
  },
  {
    version: '1.0.128',
    date: '2026-12-27',
    changes: [
      { en: 'The history shows how each result was made: which model, on your computer or on a server, and how long it took', id: 'Riwayat kini menunjukkan cara tiap hasil dibuat: model apa, di komputermu atau di server, dan berapa lama' },
      { en: 'Subtitles can be kept too: one entry for each film or meeting, with everything that was said, to search and copy (off until you switch it on, History › settings)', id: 'Subtitle juga bisa disimpan: satu catatan untuk tiap tontonan atau rapat, lengkap dengan ucapannya, bisa dicari dan disalin (nyalakan dulu di Riwayat › pengaturan)' },
      { en: 'Mac: a video that plays on your computer no longer gets into the first words of a dictation', id: 'Mac: suara video yang sedang diputar tidak lagi ikut tertulis di awal dikte' },
    ],
  },
  {
    version: '1.0.127',
    date: '2026-12-27',
    changes: [
      { en: 'New engine “Instant”: pastes the live text the moment you stop, without internet or a daily limit (Settings › Voice to text); when the free server is full, dictation goes on by itself on your computer', id: 'Mesin baru “Langsung”: teks langsung ditempel begitu kamu selesai bicara, tanpa internet dan tanpa jatah harian (Pengaturan › Suara ke teks); kalau server gratis penuh, dikte lanjut sendiri di komputermu' },
      { en: 'Fewer thank-yous nobody said, live text that rests when the computer is busy, and on a Mac you choose where you are after dictating: back in that app, or where you went', id: 'Jauh lebih jarang muncul “Terima kasih” yang tidak diucapkan, teks langsung istirahat saat komputer berat, dan di Mac bisa dipilih setelah dikte: kembali ke aplikasi tadi atau tetap di tempat' },
      { en: 'The birds of the themes are real 3D: they look at your mouse, beat their wings and go round when you click', id: 'Burung di tiap tema kini 3D sungguhan: menoleh ke arah mouse, mengepakkan sayap, dan berputar saat diklik' },
    ],
  },
  {
    version: '1.0.126',
    date: '2026-12-27',
    changes: [
      { en: 'The popups wear the theme too: Santa flies past, lanterns swing, fireworks go off at a loud word, and whoever rides on your voice is dressed for it', id: 'Popup ikut bertema: Santa lewat di langit, lentera bergoyang, kembang api meledak saat suaramu keras, dan yang meluncur di atas suaramu memakai kostumnya' },
      { en: 'The loudspeaker in the History has a much better voice, the same as for live subtitles; it is downloaded once (145 MB)', id: 'Ikon speaker di Riwayat memakai suara yang jauh lebih jelas, sama seperti di subtitle langsung; diunduh sekali saja (145 MB)' },
      { en: 'Good news is green in every theme, and the microphone check stands beside the microphone', id: 'Status yang baik selalu hijau di semua tema, dan Cek mic kini ada di samping pilihan mikrofon' },
    ],
  },
  {
    version: '1.0.125',
    date: '2026-12-27',
    changes: [
      { en: 'Mac: dictate into fields that close at a touch, such as the name of a tab or a file; the voice popup no longer takes the keyboard away from your app', id: 'Mac: bisa mendikte ke kolom yang gampang tertutup, misalnya nama tab atau nama file; popup suara tidak lagi merebut keyboard dari aplikasi Anda' },
      { en: 'A text size of your own in pixels, and small moving pictures on the buttons for the theme and the animation (Settings › Appearance)', id: 'Ukuran teks bisa diatur sendiri dalam piksel, dan tombol tema serta animasi kini punya gambar kecil yang bergerak (Pengaturan › Tampilan)' },
    ],
  },
  {
    version: '1.0.124',
    date: '2026-12-26',
    changes: [
      { en: 'Themes for the whole app: ocean, sunset, blossom, black and gold, Christmas, New Year and Ramadan, with moving pictures and a bird in costume (Settings › Appearance)', id: 'Tema untuk seluruh aplikasi: Samudra, Senja, Sakura, Hitam Emas, Natal, Tahun Baru, dan Ramadan, dengan gambar bergerak dan burung berkostum (Pengaturan › Tampilan)' },
      { en: 'Settings arranged by what they are for: Translation and Voice to text, with free or your own API key on top of the first page and clear words when a key is refused', id: 'Pengaturan disusun menurut fungsinya: Terjemahan dan Suara ke teks, dengan pilihan Gratis atau API key sendiri di atas Beranda dan pesan yang jelas kalau key ditolak' },
      { en: 'Hear how a word is said: a loudspeaker in the History, in your language or in English, slowly too', id: 'Dengar cara mengucapkannya: ikon speaker di Riwayat, dalam bahasa Indonesia atau Inggris, bisa pelan juga' },
    ],
  },
  {
    version: '1.0.123',
    date: '2026-12-26',
    changes: [
      { en: 'On a Mac the voice popup and the translation now also show over apps in full screen', id: 'Di Mac, popup suara dan terjemahan sekarang juga muncul di atas aplikasi layar penuh' },
      { en: 'The voice popup comes in Small, Medium and Large, and who rides on your voice does tricks: small ones when you speak, big ones when you get loud', id: 'Popup suara punya ukuran Kecil, Sedang, dan Besar, dan yang main di atas suaramu bisa beratraksi: kecil saat bicara biasa, besar saat suaramu keras' },
      { en: 'A page of its own for the AI: free, or with your own key, in one place for translations and voice', id: 'Halaman Mesin AI: pilih gratis atau API key sendiri di satu tempat, untuk terjemahan dan suara' },
    ],
  },
  {
    version: '1.0.122',
    date: '2026-12-26',
    changes: [
      { en: 'Choose what moves while you speak: a skateboard, a dirt bike, a surfer or wings on the wave of your voice (Settings › Appearance)', id: 'Pilih animasi saat bicara: skateboard, motor trail, peselancar, atau sayap di atas gelombang suaramu (Pengaturan › Tampilan)' },
      { en: 'The wave follows how loud you really are, and the microphone check goes by the words it understood', id: 'Gelombang mengikuti kerasnya suaramu yang sebenarnya, dan cek mic menilai dari kata yang terbaca' },
      { en: 'A short guide that explains one thing at a time, and clearer names such as “Voice to text”', id: 'Panduan yang ringkas, satu hal dalam satu waktu, dan nama yang lebih jelas seperti “Suara ke teks”' },
    ],
  },
  {
    version: '1.0.121',
    date: '2026-12-26',
    changes: [
      { en: 'A translation keeps the form of your text: no added asterisks, quotation marks or empty lines, also when it is pasted', id: 'Terjemahan mengikuti bentuk teksmu: tidak ada lagi bintang, tanda kutip, atau baris kosong tambahan, juga saat ditempel' },
      { en: 'Text from an AI chat is easy to read in the popup: bold, headings, lists and code look as they are meant', id: 'Teks dari chat AI enak dibaca di popup: huruf tebal, judul, daftar, dan kode tampil sebagaimana mestinya' },
      { en: 'A word or line selected with the space or line end behind it no longer sticks to the next one', id: 'Kata atau baris yang terblok bersama spasi atau baris baru di belakangnya tidak lagi menempel ke yang berikutnya' },
    ],
  },
  {
    version: '1.0.120',
    date: '2026-12-26',
    changes: [
      { en: 'Translate a screenshot: choose whether it takes an area or the whole window, and pick an area afterwards when the window was too much', id: 'Terjemahkan screenshot: pilih mau mengambil area atau seluruh jendela, dan area masih bisa dipilih sesudahnya kalau jendelanya kebanyakan' },
      { en: 'The first page is calmer: the features most people use first, the others behind an arrow, each with an icon of its own', id: 'Beranda lebih ringkas: fitur yang paling sering dipakai lebih dulu, sisanya di balik panah, dan tiap fitur punya ikon sendiri' },
    ],
  },
  {
    version: '1.0.119',
    date: '2026-12-26',
    changes: [
      { en: 'The subtitle of a film is found much sooner, also when it is translated differently from ours', id: 'Subtitle bawaan film jauh lebih cepat ditemukan, juga kalau terjemahannya berbeda dari terjemahan kita' },
      { en: 'Without a subtitle in the film, the text now comes in short lines that are easy to read, one after the other', id: 'Kalau filmnya tidak punya subtitle, teksnya sekarang muncul per baris pendek yang enak dibaca, satu per satu' },
    ],
  },
  {
    version: '1.0.118',
    date: '2026-12-26',
    changes: [
      { en: 'The translated voice finishes its sentences: the last words are no longer swallowed, and it does not jump to the next one halfway', id: 'Suara terjemahan menuntaskan kalimatnya: kata terakhir tidak lagi hilang, dan tidak melompat ke kalimat berikutnya di tengah jalan' },
      { en: '“Try it” on the first page: run a feature right there and see what it does', id: 'Tombol “Coba” di Beranda: jalankan fiturnya langsung di situ dan lihat gunanya' },
      { en: 'The page for files is now called “Translate files” and shows which kinds it can read', id: 'Halaman File sekarang bernama “Terjemah file” dan menampilkan jenis file yang bisa dibaca' },
    ],
  },
  {
    version: '1.0.117',
    date: '2026-12-25',
    changes: [
      { en: 'Does the film show a subtitle itself? Live subtitles can follow it now: the translation comes almost at once instead of after the sentence', id: 'Filmnya punya subtitle sendiri? Subtitle langsung sekarang bisa mengikutinya: terjemahannya muncul hampir seketika, tidak menunggu kalimatnya selesai' },
      { en: 'The subtitle options are no longer cut off, the buttons no longer cover the words, and the text stays while you switch the voice on or off', id: 'Pilihan subtitle tidak lagi terpotong, tombolnya tidak lagi menutupi tulisan, dan teks tetap tampil saat suara dinyalakan atau dimatikan' },
      { en: 'What subtitles need is downloaded by itself, and the recording popup goes back into the notch when you drag it there (Mac)', id: 'Yang dibutuhkan subtitle terunduh sendiri, dan popup rekaman kembali masuk ke notch saat ditarik ke sana (Mac)' },
    ],
  },
  {
    version: '1.0.116',
    date: '2026-12-25',
    changes: [
      { en: 'Live subtitles are easier to move: take them anywhere, not just by the words, and drag', id: 'Subtitle langsung lebih mudah digeser: pegang di bagian mana saja, tidak harus tepat di tulisannya, lalu tarik' },
      { en: 'They open exactly where you left them; until now they stood a little farther to the right every time', id: 'Subtitle muncul persis di tempat terakhir Anda meletakkannya; sebelumnya bergeser sedikit ke kanan setiap kali dibuka' },
      { en: 'The translated voice on YouTube no longer stops when a few words were misheard, and the film is loud again while no voice comes', id: 'Suara terjemahan di YouTube tidak lagi terputus saat beberapa kata salah terdengar, dan suara video kembali normal selama tidak ada terjemahan' },
    ],
  },
  {
    version: '1.0.115',
    date: '2026-12-25',
    changes: [
      { en: 'Subtitles keep up with the film: the text no longer waits for the voice, and a busy Mac no longer holds it up', id: 'Subtitle mengikuti filmnya: teks tidak lagi menunggu suara, dan Mac yang sibuk tidak lagi membuatnya terlambat' },
      { en: 'Subtitles like those of a film: drag an edge or a corner to resize them; the buttons only show when the mouse is near (Mac)', id: 'Tampilan subtitle seperti di film: tarik tepi atau sudutnya untuk mengubah ukuran; tombolnya hanya muncul saat kursor mendekat (Mac)' },
      { en: 'Dictated words now go back to the right tab in Safari too (Mac)', id: 'Hasil dikte sekarang juga kembali ke tab yang tepat di Safari (Mac)' },
    ],
  },
  {
    version: '1.0.114',
    date: '2026-12-25',
    changes: [
      { en: 'Dictated words go back to the very tab or session you started in, even when another one opened meanwhile (Mac: Orca, Chrome)', id: 'Hasil dikte kembali ke tab atau sesi tempat kamu mulai, walau halaman lain terbuka di tengah jalan (Mac: Orca, Chrome)' },
      { en: 'The recording popup stays in the notch with “Can be moved” on; pull it down to put it anywhere', id: 'Popup rekaman tetap di notch walau “Bisa dipindah” menyala; tarik keluar kalau mau ditaruh di tempat lain' },
      { en: 'The computer’s sound always comes back after a dictation, even if the app crashes or your headphones change meanwhile', id: 'Suara komputer selalu menyala lagi setelah mendikte, juga kalau aplikasinya macet atau headphone-nya berganti di tengah jalan' },
    ],
  },
  {
    version: '1.0.113',
    date: '2026-12-25',
    changes: [
      { en: 'Subtitles: on a Mac choose the app they listen to, so music does not mix with the film; Indonesian keeps one word for “you”, and the thin line around them is gone', id: 'Subtitle: di Mac pilih aplikasi yang didengarkan, jadi musik tidak tercampur dengan film; sapaannya konsisten, dan garis tipis di pinggirnya hilang' },
      { en: 'The recording popup is large by default, History opens as a list, and the first page fits the window', id: 'Popup rekaman kini besar sejak awal, Riwayat tampil sebagai daftar, dan Beranda muat dalam satu jendela' },
      { en: 'Files lets you choose the language first; About shows updates and what is sent', id: 'Di halaman File bahasanya bisa dipilih dulu; Tentang menampilkan update dan data apa yang dikirim' },
    ],
  },
  {
    version: '1.0.112',
    date: '2026-12-25',
    changes: [
      { en: 'Live subtitles for any video or call on Mac and Windows, translated on your computer; on a Mac the translation can also be spoken', id: 'Subtitle langsung untuk video atau panggilan apa pun di Mac dan Windows, diterjemahkan di komputermu; di Mac terjemahannya bisa diucapkan juga' },
      { en: 'New Files page: translate PDF and Word files, and turn recordings into text or subtitles', id: 'Halaman File baru: terjemahkan file PDF dan Word, dan ubah rekaman jadi teks atau subtitle' },
      { en: 'Microphone check with a score, a recording popup you can move, copy text from the screen, read aloud, and quick texts', id: 'Cek mic dengan nilai, popup rekaman yang bisa dipindah, salin teks dari layar, bacakan teks, dan teks cepat' },
    ],
  },
  {
    version: '1.0.111',
    date: '2026-12-25',
    changes: [
      { en: 'Settings open on Home: every feature with its keys and a short example, and separate languages for text and voice', id: 'Pengaturan terbuka di Beranda: semua fitur dengan tombol dan contohnya, dan bahasa untuk teks dan suara kini terpisah' },
      { en: 'Translate & replace also works in terminals and AI agents such as Claude Code; the separate terminal shortcut is gone', id: 'Terjemahkan & ganti juga jalan di terminal dan agen AI seperti Claude Code; pintasan khusus terminal dihapus' },
      { en: 'The recording popup can be Large, with a wide wave of your voice: choose it in Appearance', id: 'Popup rekaman bisa dibuat Besar, dengan gelombang suara yang lebar: pilih di Tampilan' },
    ],
  },
  {
    version: '1.0.110',
    date: '2026-12-25',
    changes: [
      { en: 'The notch gets small while you dictate, so your tabs stay visible and clickable; point at it for its buttons', id: 'Notch mengecil saat kamu mendikte, jadi tab tetap terlihat dan bisa diklik; arahkan kursor ke sana untuk tombolnya' },
    ],
  },
  {
    version: '1.0.109',
    date: '2026-12-24',
    changes: [
      { en: 'The translation popup opens at once, fits its text, and can replace the text you selected', id: 'Popup terjemahan langsung terbuka, pas dengan teksnya, dan bisa mengganti teks yang kamu pilih' },
      { en: 'Windows: translate the text in a picture with Ctrl+Alt+O', id: 'Windows: terjemahkan teks di dalam gambar dengan Ctrl+Alt+O' },
      { en: 'Paste the last result again with a shortcut, and fix a misheard word once in History', id: 'Tempel lagi hasil terakhir dengan pintasan, dan betulkan kata yang salah dengar sekali saja di Riwayat' },
    ],
  },
  {
    version: '1.0.108',
    date: '2026-12-24',
    changes: [
      { en: 'Voice models come from a second server when the first one is down', id: 'Model suara diunduh dari server kedua kalau yang pertama sedang gangguan' },
      { en: 'Safer dictation: invisible control characters are removed before pasting', id: 'Dikte lebih aman: karakter kendali yang tak terlihat dibuang sebelum ditempel' },
    ],
  },
  {
    version: '1.0.107',
    date: '2026-12-24',
    changes: [
      { en: 'See how many free translations and dictations you have left today, at the bottom left of Settings', id: 'Lihat sisa terjemahan dan dikte gratis hari ini di kiri bawah Pengaturan' },
    ],
  },
  {
    version: '1.0.106',
    date: '2026-12-23',
    changes: [
      { en: 'Windows: words dictated while the VibeTranslate window is in front no longer get lost', id: 'Windows: hasil dikte tidak lagi hilang saat jendela VibeTranslate sedang di depan' },
      { en: 'A voice model download tries again by itself when the connection drops', id: 'Unduhan model suara mencoba lagi sendiri kalau koneksi terputus' },
    ],
  },
  {
    version: '1.0.105',
    date: '2026-12-23',
    changes: [
      { en: 'The translate shortcuts always translate: the “Always improve” switch, which made them only tidy the text, is gone. Improving text keeps its own shortcut', id: 'Pintasan terjemahan selalu menerjemahkan: sakelar “Selalu perbaiki”, yang membuatnya hanya merapikan teks, sudah dihapus. Memperbaiki teks tetap punya pintasan sendiri' },
      { en: 'When you change a shortcut, a keyboard shows the keys you press', id: 'Saat Anda mengubah pintasan, gambar keyboard menunjukkan tombol yang Anda tekan' },
      { en: 'A new opening animation when the app starts', id: 'Animasi pembuka baru saat aplikasi dinyalakan' },
    ],
  },
  {
    version: '1.0.104',
    date: '2026-12-23',
    changes: [
      { en: 'Live dictation can stick to one language, Indonesian or English, so the text no longer turns into another one while you speak (Settings, Voice)', id: 'Dikte langsung bisa dipatok ke satu bahasa, Indonesia atau Inggris, jadi teksnya tidak lagi berubah ke bahasa lain saat Anda bicara (Pengaturan, Suara)' },
      { en: 'With one language, the words change less while you speak, the download is only about 35 MB, and dictation needs far less memory', id: 'Dengan satu bahasa, kata-katanya lebih tenang saat Anda bicara, unduhannya hanya sekitar 35 MB, dan memori yang dipakai jauh lebih kecil' },
    ],
  },
  {
    version: '1.0.103',
    date: '2026-12-23',
    changes: [
      { en: 'A small keyboard shows which keys to press, one after the other, in the Guide and when you first open the app', id: 'Gambar keyboard menunjukkan tombol yang harus ditekan satu per satu, di Panduan dan saat aplikasi pertama kali dibuka' },
      { en: 'VibeTranslate’s own sounds can be softer or louder, from 10% to 200%, without touching your computer’s volume (Settings, Voice)', id: 'Bunyi VibeTranslate bisa dipelankan atau dikencangkan, 10% sampai 200%, tanpa mengubah volume laptop (Pengaturan, Suara)' },
      { en: 'Mac: the Guide shows every permission the app needs, each with a button that opens the right setting', id: 'Mac: Panduan menampilkan semua izin yang dibutuhkan, masing-masing dengan tombol ke pengaturannya' },
    ],
  },
  {
    version: '1.0.102',
    date: '2026-12-23',
    changes: [
      { en: 'Larger popups: one says how it ended, the other shows long translations in easy paragraphs, lists and tables', id: 'Popup lebih besar: memberi tahu hasil akhirnya, dan terjemahan panjang tampil dalam paragraf, daftar, dan tabel yang enak dibaca' },
      { en: 'Much shorter waits when the internet connection gets stuck', id: 'Tidak lagi menunggu lama saat koneksi internet tersendat' },
      { en: 'Mac: a translated screenshot now shows its picture and always says what it is doing; after a dictation Orca returns to your terminal', id: 'Mac: hasil terjemah screenshot kini menampilkan gambarnya dan prosesnya selalu terlihat; selesai dikte Orca kembali ke terminal Anda' },
    ],
  },
  {
    version: '1.0.101',
    date: '2026-12-23',
    changes: [
      { en: 'Dictated with no text field in front? The popup now says so: your words are copied, click a field and paste (not yet in Chrome and Edge)', id: 'Selesai dikte tapi tidak ada kolom teks? Popup kini memberi tahu: teks sudah tersalin, tinggal klik kolomnya lalu tempel (belum di Chrome dan Edge)' },
      { en: 'AI no longer changes your dictated words unless you switch on “Fix misheard words”', id: 'AI tidak lagi mengubah kata-kata hasil dikte, kecuali Anda menyalakan “Perbaiki salah dengar”' },
    ],
  },
  {
    version: '1.0.100',
    date: '2026-12-22',
    changes: [
      { en: 'Windows: the recording popup can be a notch at the top of the screen, like on a MacBook (Settings, Appearance)', id: 'Windows: popup rekaman bisa berbentuk notch di tepi atas layar, seperti di MacBook (Pengaturan, Tampilan)' },
      { en: 'Windows: the popup comes up sooner while the computer is very busy', id: 'Windows: popup muncul lebih cepat saat laptop sedang berat' },
    ],
  },
  {
    version: '1.0.99',
    date: '2026-12-22',
    changes: [
      { en: 'Mac: dictation goes back to the field you started in, even if you opened something else in the same window meanwhile', id: 'Mac: hasil dikte kembali ke kolom tempat Anda mulai bicara, walau sempat membuka halaman lain di jendela yang sama' },
      { en: 'Orca: the text goes to the terminal you started in without switching pages', id: 'Orca: teks langsung masuk ke terminal tempat Anda mulai, tanpa berpindah halaman' },
    ],
  },
  {
    version: '1.0.98',
    date: '2026-12-22',
    changes: [
      { en: 'Long translations are never cut short, and the newest OpenAI models work with your own key', id: 'Terjemahan panjang tidak lagi terpotong, dan model OpenAI terbaru bisa dipakai dengan kunci sendiri' },
      { en: 'What you dictate is never lost when its translation fails, and settings and history survive a sudden shutdown', id: 'Ucapan Anda tidak hilang walau terjemahannya gagal, dan pengaturan serta riwayat aman walau komputer tiba-tiba mati' },
      { en: 'Windows: a one-key shortcut keeps working after you lock the screen, and small windows get round corners on Windows 11', id: 'Windows: shortcut satu tombol tetap berfungsi setelah layar dikunci, dan jendela kecil bersudut bulat di Windows 11' },
    ],
  },
  {
    version: '1.0.97',
    date: '2026-12-22',
    changes: [
      { en: 'Windows and Linux: dictation works again, and text is replaced more reliably', id: 'Windows dan Linux: dikte berfungsi lagi, dan penggantian teks lebih andal' },
      { en: 'Improve text keeps your language instead of translating', id: 'Perbaiki teks tetap memakai bahasa aslinya, tidak ikut menerjemahkan' },
      { en: 'Smoother listening bar, the app you are in stays in front, and the translation window no longer gets stuck on “Translating…”', id: 'Bar suara lebih halus, aplikasi yang sedang dipakai tetap di depan, dan jendela terjemahan tidak lagi macet di “Menerjemahkan…”' },
    ],
  },
  {
    version: '1.0.96',
    date: '2026-12-22',
    changes: [
      { en: 'Shortcuts and the listening bar no longer open late when your Mac is busy', id: 'Pintasan dan bar suara tidak lagi terlambat terbuka saat Mac sedang sibuk' },
      { en: 'First steps for new users: select a sentence, press the shortcut and see it translated', id: 'Langkah awal untuk pengguna baru: blok satu kalimat, tekan pintasannya, lalu lihat hasilnya' },
      { en: 'Open it again from the Guide with “Try it here”', id: 'Bisa dibuka lagi dari Panduan lewat “Latihan di sini”' },
    ],
  },
  {
    version: '1.0.94',
    date: '2026-12-22',
    changes: [
      { en: 'Edit by voice: select text, press its shortcut and say what to change', id: 'Edit pakai suara: blok teks, tekan pintasannya, lalu ucapkan perubahannya' },
      { en: '“Fix misheard words” understands more English terms, and uses the names in My words', id: '“Perbaiki salah dengar” mengenali lebih banyak istilah Inggris, dan memakai nama di Kamus saya' },
      { en: 'Settings are regrouped, with shorter texts and a new About page', id: 'Pengaturan ditata ulang, teksnya lebih singkat, dan ada halaman Tentang' },
    ],
  },
  {
    version: '1.0.93',
    date: '2026-12-22',
    changes: [
      { en: 'Settings shows how many free dictations you used today, and you are told when they run out', id: 'Pengaturan menampilkan pemakaian dikte gratis hari ini, dan kamu diberi tahu saat habis' },
      { en: 'Text is pasted a little sooner on a Mac', id: 'Teks ditempel sedikit lebih cepat di Mac' },
    ],
  },
  {
    version: '1.0.92',
    date: '2026-12-22',
    changes: [
      { en: 'Shortcuts and the microphone start sooner on a Mac', id: 'Pintasan dan mikrofon mulai lebih cepat di Mac' },
      { en: 'Long dictations come back faster', id: 'Hasil dikte panjang keluar lebih cepat' },
    ],
  },
  {
    version: '1.0.89 – 1.0.91',
    date: '2026-12-22',
    changes: [
      { en: 'A new look for Settings and the ⋯ menu', id: 'Tampilan baru untuk Pengaturan dan menu ⋯' },
      { en: 'Pressing shortcuts quickly no longer freezes the recording popup', id: 'Menekan pintasan cepat-cepat tidak lagi membuat popup rekaman macet' },
      { en: 'Fixed shortcuts that did nothing in 1.0.89 and 1.0.90', id: 'Memperbaiki pintasan yang tidak berfungsi di 1.0.89 dan 1.0.90' },
    ],
  },
  {
    version: '1.0.85 – 1.0.88',
    date: '2026-12-20',
    changes: [
      { en: 'Translate a whole window with one press, without dragging', id: 'Terjemahkan satu jendela penuh dengan sekali tekan, tanpa menyeret' },
      { en: 'One modifier key, such as the right ⌥, can be a shortcut', id: 'Satu tombol saja, misalnya ⌥ kanan, bisa jadi pintasan' },
      { en: 'Uses much less memory when idle', id: 'Memori saat diam jauh lebih kecil' },
    ],
  },
  {
    version: '1.0.77 – 1.0.84',
    date: '2026-12-19',
    changes: [
      { en: 'Screenshot translation keeps tables, titles and paragraphs, and shows the picture beside the result', id: 'Terjemahan screenshot menjaga tabel, judul, dan paragraf, dengan gambarnya di samping hasil' },
      { en: 'A lighter audio engine, and every microphone listed by name', id: 'Mesin audio yang lebih ringan, dan semua mikrofon tampil dengan namanya' },
      { en: 'Live text appears sooner while you speak', id: 'Teks langsung muncul lebih cepat selagi bicara' },
    ],
  },
  {
    version: '1.0.73 – 1.0.76',
    date: '2026-12-18',
    changes: [
      { en: 'Fixed a Mac that could freeze while VibeTranslate was running', id: 'Memperbaiki Mac yang bisa macet saat VibeTranslate berjalan' },
      { en: 'Recording starts sooner, and other sound stops right away', id: 'Rekaman mulai lebih cepat, dan suara lain langsung berhenti' },
      { en: 'Choose whether dictation ends with a full stop', id: 'Pilih apakah hasil dikte diakhiri titik' },
    ],
  },
  {
    version: '1.0.70 – 1.0.72',
    date: '2026-12-18',
    changes: [
      { en: 'Translate any part of the screen on a Mac', id: 'Terjemahkan bagian mana pun dari layar di Mac' },
      { en: 'History: find earlier translations again, kept only on your computer', id: 'Riwayat: cari lagi terjemahan lama, tersimpan hanya di komputermu' },
      { en: 'Check for updates from the menu bar', id: 'Cek update dari menu bar' },
    ],
  },
  {
    version: '1.0.69',
    date: '2026-12-17',
    changes: [
      { en: 'Redesigned throughout, with smoother motion', id: 'Desain baru di seluruh aplikasi, dengan gerakan lebih halus' },
      { en: 'More accurate voice: silence and invented words are left out', id: 'Suara lebih akurat: jeda diam dan kata karangan dibuang' },
      { en: 'New address: vibetranslate.web.id', id: 'Alamat baru: vibetranslate.web.id' },
    ],
  },
  {
    version: '1.0.56 – 1.0.68',
    date: '2026-10-06',
    changes: [
      { en: 'On a MacBook, the recording popup can grow out of the notch', id: 'Di MacBook, popup rekaman bisa muncul dari notch' },
      { en: 'Text goes to the exact window you were typing in', id: 'Teks masuk ke jendela yang tepat, tempat kamu mengetik' },
      { en: 'A guide in Settings, and problem reports in one click', id: 'Panduan di Pengaturan, dan laporan masalah dengan sekali klik' },
    ],
  },
  {
    version: '1.0.50 – 1.0.55',
    date: '2026-10-01',
    changes: [
      { en: 'Correct live text with the keyboard while you speak', id: 'Perbaiki teks langsung dengan keyboard selagi bicara' },
      { en: 'Mac permissions stay on after an update', id: 'Izin di Mac tetap aktif setelah update' },
      { en: 'Copy and paste work with non-Latin keyboards on Windows', id: 'Salin dan tempel berfungsi dengan keyboard non-Latin di Windows' },
    ],
  },
  {
    version: '1.0.48 – 1.0.49',
    date: '2026-09-05',
    changes: [
      { en: 'VibeTranslate for Linux', id: 'VibeTranslate untuk Linux' },
      { en: 'Hold the shortcut to talk', id: 'Tahan pintasan untuk bicara' },
    ],
  },
  {
    version: '1.0.40 – 1.0.47',
    date: '2026-08-11',
    changes: [
      { en: 'Live dictation: your words appear while you speak, made on your computer', id: 'Dikte langsung: kata-katamu tampil selagi bicara, diproses di komputermu' },
      { en: 'Settings shows which Mac permissions are missing', id: 'Pengaturan menunjukkan izin Mac yang belum aktif' },
    ],
  },
  {
    version: '1.0.33 – 1.0.39',
    date: '2026-08-08',
    changes: [
      { en: 'VibeTranslate is open source', id: 'VibeTranslate menjadi open source' },
      { en: 'Works right after installing, without an API key', id: 'Langsung bisa dipakai setelah dipasang, tanpa API key' },
      { en: 'API keys are kept in the system’s secure storage', id: 'API key disimpan di penyimpanan aman milik sistem' },
    ],
  },
  {
    version: '1.0.29 – 1.0.32',
    date: '2026-08-04',
    changes: [
      { en: 'Mouse buttons as shortcuts', id: 'Tombol mouse sebagai pintasan' },
      { en: 'Choose the microphone and the longest recording', id: 'Pilih mikrofon dan lama rekaman terpanjang' },
      { en: 'Popups open on the screen you are working on', id: 'Popup terbuka di layar yang sedang kamu pakai' },
    ],
  },
  {
    version: '1.0.22 – 1.0.28',
    date: '2026-06-25',
    changes: [
      { en: 'Voice input: speak, and the text or its translation is pasted', id: 'Input suara: bicara, lalu teks atau terjemahannya ditempel' },
      { en: 'Updates from inside the app', id: 'Update langsung dari aplikasi' },
      { en: 'Interface in Indonesian', id: 'Tampilan bahasa Indonesia' },
    ],
  },
];
