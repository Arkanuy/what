/**
 * utils/growidName.js
 *
 * Generator nama GrowID.
 *
 * ============================================================================
 * KENAPA DIGANTI (2026-09-29)
 *
 * Generator lama menyusun huruf dengan pola konsonan-vokal bergantian:
 *     J + v + o + k + u + m + u + p + i + b   ->  "Jvokumupib"
 * Pola itu bisa menaruh konsonan di posisi mana pun, sehingga muncul gugus
 * yang tidak bisa diucapkan ("Jv", "Qpz") dan nama BERAKHIR konsonan.
 *
 * BUKTI DARI PRODUKSI (halaman registrasi asli yang dikirim Arkan):
 *     <li>What kind of name is that? Kids play this too, ya know.</li>
 *     optionChose('Jvokumupib', "failed", "[&quot;What kind of name is that?...&quot;]")
 * Jadi Growtopia punya filter nama; nama yang tampak gibberish DITOLAK.
 * Selama nama ditolak, alur akan terus meminta nama baru tanpa kemajuan —
 * inilah "harus regenerate GrowID terus".
 *
 * ============================================================================
 * ATURAN GENERATOR INI
 *   - disusun dari SUKU KATA yang bisa diucapkan (bukan huruf acak per posisi)
 *   - konsonan tidak pernah berdampingan lebih dari satu
 *   - SELALU berakhir dengan vokal
 *   - huruf alfabet saja, kapital hanya di huruf pertama, TANPA angka
 *   - TANPA pola dari email (mandat Arkan)
 *   - panjang dari .env GROWID_NAME_LENGTH (default 10, clamp 4-20)
 */

'use strict';

// Suku kata konsonan+vokal yang wajar diucapkan (2 huruf).
const CV = [
  'ba', 'be', 'bi', 'bo', 'bu',
  'ca', 'ce', 'ci', 'co', 'cu',
  'da', 'de', 'di', 'do', 'du',
  'fa', 'fe', 'fi', 'fo', 'fu',
  'ga', 'ge', 'gi', 'go', 'gu',
  'ha', 'he', 'hi', 'ho', 'hu',
  'ja', 'je', 'ji', 'jo', 'ju',
  'ka', 'ke', 'ki', 'ko', 'ku',
  'la', 'le', 'li', 'lo', 'lu',
  'ma', 'me', 'mi', 'mo', 'mu',
  'na', 'ne', 'ni', 'no', 'nu',
  'pa', 'pe', 'pi', 'po', 'pu',
  'ra', 're', 'ri', 'ro', 'ru',
  'sa', 'se', 'si', 'so', 'su',
  'ta', 'te', 'ti', 'to', 'tu',
  'va', 've', 'vi', 'vo', 'vu',
  'wa', 'we', 'wi', 'wo', 'wu',
  'ya', 'ye', 'yi', 'yo', 'yu',
  'za', 'ze', 'zi', 'zo', 'zu'
];

// Suku kata 3 huruf (vokal-konsonan-vokal) — dipakai kalau panjangnya ganjil.
// Bentuk ini wajar ("aro", "eli", "uno") dan tetap berakhir vokal.
const VCV = [
  'aba', 'abe', 'abo', 'ada', 'ade', 'ado', 'ala', 'ale', 'alo', 'ama', 'ame', 'ami',
  'ana', 'ane', 'ano', 'ara', 'are', 'ari', 'aro', 'asa', 'ase', 'aso', 'ata', 'ate',
  'avo', 'eba', 'ede', 'ela', 'ele', 'elo', 'ema', 'ena', 'ene', 'era', 'ere', 'eri',
  'ero', 'esa', 'eta', 'iba', 'ida', 'ila', 'ima', 'ina', 'ino', 'ira', 'iri', 'isa',
  'ita', 'iva', 'oba', 'oda', 'ola', 'olo', 'oma', 'ona', 'ora', 'oso', 'ota', 'ova',
  'uba', 'ude', 'ula', 'uma', 'una', 'ura', 'usa', 'uta', 'uva'
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Panjang nama dari .env, clamp 4-20 (bawaan 10). */
function getNameLength() {
  const raw = parseInt(process.env.GROWID_NAME_LENGTH || '10', 10);
  return Number.isFinite(raw) ? Math.min(20, Math.max(4, raw)) : 10;
}

/**
 * Buat satu nama GrowID yang bisa diucapkan.
 * @returns {string} contoh: "Kaloravi", "Benitura", "Maroda"
 */
function generateGrowtopiaName(lengthOverride) {
  const target = Number.isFinite(Number(lengthOverride))
    ? Math.min(20, Math.max(4, parseInt(lengthOverride, 10)))
    : getNameLength();

  let name = '';

  // Panjang ganjil: mulai dengan satu suku kata 3 huruf supaya sisanya genap.
  if (target % 2 === 1) {
    name += pick(VCV);
  }
  // Hindari suku kata yang sama berurutan (hasilnya jadi aneh seperti
  // "Wiciciruce"); pilih ulang maksimal beberapa kali.
  while (name.length < target) {
    let syl = pick(CV);
    for (let tries = 0; tries < 5 && name.endsWith(syl); tries++) syl = pick(CV);
    name += syl;
  }

  // Jaga-jaga: potong kalau kelebihan (seharusnya tidak terjadi).
  name = name.slice(0, target);

  // Jaminan terakhir: kalau karena satu hal berakhir konsonan, tukar jadi vokal.
  if (/[bcdfghjklmnpqrstvwxyz]$/i.test(name)) {
    name = name.slice(0, -1) + pick(['a', 'e', 'i', 'o', 'u']);
  }

  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

module.exports = { generateGrowtopiaName, getNameLength };
