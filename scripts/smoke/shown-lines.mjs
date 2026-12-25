/**
 * The film of shown.mjs and subtitles.mjs, and of scripts/test-shown.mjs, which proves without a window
 * that its subtitles can be found: what is said, a subtitle as somebody else would write it in
 * Indonesian, and how our own translator puts it. The last one is only shown: nobody says it, so when it
 * is translated it was read.
 */
export const FILM = [
  ['The train to the coast leaves at seven in the morning.', 'Kereta ke pantai berangkat jam tujuh pagi.', 'Kereta menuju pantai berangkat pukul tujuh pagi.'],
  ['My sister has already packed her bags and her camera.', 'Adikku sudah mengemasi tas dan kameranya.', 'Kakakku sudah mengemasi tas dan kameranya.'],
  ['We will buy bread and cheese at the station.', 'Nanti kita beli roti dan keju di stasiun.', 'Kami akan membeli roti dan keju di stasiun.'],
  ['The weather should be warm, but take a jacket with you.', 'Cuacanya mungkin hangat, tapi bawalah jaket.', 'Cuaca harus hangat, tapi mengambil jaket dengan Anda.'],
  ['Your uncle is waiting for us in his small white house.', 'Pamanmu menunggu kita di rumah putihnya yang kecil.', 'Pamanmu sedang menunggu kami di rumah putih kecilnya.'],
  ['He has not seen the children for almost three years.', 'Sudah hampir tiga tahun dia tak bertemu anak-anak.', 'Dia belum melihat anak-anak selama hampir tiga tahun.'],
  ['After lunch we can walk along the beach to the old lighthouse.', 'Habis makan siang kita bisa jalan di pantai ke mercusuar tua.', 'Setelah makan siang kita bisa berjalan di sepanjang pantai ke mercusuar tua.'],
  ['From up there you can see the ships and the islands.', 'Dari atas sana kelihatan kapal-kapal dan pulau-pulau.', 'Dari atas sana Anda bisa melihat kapal dan pulau-pulau.'],
  ['In the evening there is music in the village square.', 'Malamnya ada musik di alun-alun desa.', 'Di malam hari ada musik di alun-alun desa.'],
];
export const UNSAID = ['The last boat goes back before midnight.', 'Kapal terakhir pulang sebelum tengah malam.'];
/** Words of ours for that one, and of nothing else in the film. */
export const READ = /tengah malam/i;
