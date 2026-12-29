/**
 * worker.js — RDP pembantu (RDP 2, RDP 3, ...).
 *
 * Peran RDP ini HANYA menerima task dan mengerjakannya. Tidak ada UI, tidak
 * ada upload mandiri. Semua pembagian diatur main server lewat Socket.IO.
 *
 * Cara jalan (di RDP 2):
 *   1. Salin folder project ke RDP 2.
 *   2. Isi .env lokal: WORKER_ID, WORKER_MAX_THREADS, MAIN_SERVER_URL,
 *      WORKER_SECRET (HARUS sama dengan main), dan MONGO_DB_URI yang
 *      menunjuk ke MongoDB yang bisa diakses dari RDP 2.
 *   3. node worker.js
 *
 * Alur:
 *   connect → worker-register → terima worker-config (main menimpa setting)
 *   → assign-job (chunk) → kerjakan → laporkan per akun + per chunk.
 *
 * Penting: token hasil bypass ditulis LANGSUNG ke MongoDB bersama oleh
 * utils/bypassAccount.js, jadi RDP 2 tidak mengirim token ke main server.
 */

'use strict';

// ============================================================================
// PERINGATAN KODE BASI — DIPASANG PALING AWAL (perbaikan 2026-10-16)
//
// 🔴 MASALAH ARKAN: "tapi ini apaan dha masih aja ada ini" + lampiran
// `double_lock_node_lain` yang sudah DIBUANG di commit 55697f9. Gejala lama
// terus muncul karena node itu masih menjalankan kode LAMA, dan tidak ada cara
// melihat versinya — log hanya berkata "[rdp5] mulai".
//
// KENAPA DI SINI, SEBELUM require APA PUN: kalau `require('dotenv')` gagal
// (node_modules tidak lengkap / dipindah), worker mati sebelum sempat
// memperingatkan — dan pemiliknya hanya melihat error modul yang menyesatkan.
// Peringatan harus muncul lebih dulu, dan hanya memakai modul bawaan Node.
// ============================================================================
try {
  const fsAwal = require('fs');
  const pathAwal = require('path');
  const kandidatRuntimeAwal = [
    pathAwal.join(__dirname, 'services', 'WorkerRuntime.js'),
    pathAwal.join(__dirname, '..', 'services', 'WorkerRuntime.js')
  ];
  const basiAwal = [];
  for (const berkas of kandidatRuntimeAwal) {
    try {
      if (!fsAwal.existsSync(berkas)) continue;
      const isiBerkas = fsAwal.readFileSync(berkas, 'utf8');
      if (/double_lock_node_lain|gembok\.kunciAkun/.test(isiBerkas)) basiAwal.push(berkas);
    } catch (_) {}
  }
  if (basiAwal.length) {
    console.log('╔═══════════════════════════════════════════════════════════════════');
    console.log('║ ⛔ KODE INI MASIH VERSI LAMA — jalur "gembok" sudah DIBUANG pada  ');
    console.log('║    commit 55697f9, TETAPI berkas berikut di node ini masih memuat-');
    console.log('║    nya. Akibatnya akun bisa DITOLAK "double_lock_node_lain" dan   ');
    console.log('║    proses mandek (mis. 11/13 accounts processed).                 ');
    for (const b of basiAwal) console.log(`║    - ${b}`);
    console.log('║    PERBAIKAN:  node tools/update --force   lalu RESTART worker.   ');
    console.log('╚═══════════════════════════════════════════════════════════════════');
  }
} catch (_) { /* peringatan saja; jangan pernah menghentikan worker */ }

require('dotenv').config();

// ============================================================================
// .env KHUSUS WORKER (permintaan Arkan 2026-10-01: "pisahkan project untuk
// worker, .env nya juga")
//
// Kalau `.env.worker` ADA, isinya MENIMPA `.env`. Dengan begitu worker punya
// setelan sendiri (kapasitas mesin, koneksi ke RDP utama) tanpa mengubah .env
// milik RDP utama — dan tidak ikut tertimpa saat RDP utama di-update.
//
// Kalau `.env.worker` TIDAK ada: pakai `.env` seperti sebelumnya.
//
// ============================================================================
// ⚠️ PENTING: FILE MANA YANG DIBACA (kejadian nyata 2026-10-16)
//
// Arkan mengubah WORKER_ID di `Desktop\bypass\.env` (root, dekat `tools/`),
// tetapi worker dijalankan dari `Desktop\bypass\worker-paket\` → yang dibaca
// adalah `worker-paket\.env`, yang MASIH berisi `WORKER_ID=rdp2` (baris 339).
// Akibatnya log tetap `[rdp2] mulai` dan server menolak:
//   "WORKER_ID rdp2 sudah dipakai node lain yang masih hidup".
// Bukan bug kode — file yang diubah bukan file yang dibaca.
//
// Karena itu file yang BENAR-BENAR dipakai sekarang DICETAK di awal, lengkap
// dengan WORKER_ID yang terbaca. Kalau ada dua `.env` dan WORKER_ID-nya
// BERBEDA, itu diperingatkan keras supaya tidak lagi menebak-nebak.
// ============================================================================
const BERKAS_ENV_DIPAKAI = [];
{
  const fs = require('fs');
  const path = require('path');
  // ========================================================================
  // JEJAK SUMBER WORKER_ID (diagnostik, 2026-10-16)
  //
  // Arkan: "kagak ajg gw ubah di worker paket, ini ketarik dari server main ajg".
  //
  // Jejak ini mencetak NILAI WORKER_ID dari setiap sumber SEBELUM apa pun
  // dijalankan, supaya sumbernya terlihat — bukan ditebak.
  // ========================================================================
  const jejak = [];
  jejak.push(`env OS (shell/PM2/RDP session) : ${JSON.stringify(process.env.WORKER_ID ?? null)}`);

  const berkasWorker = path.join(__dirname, '.env.worker');
  const berkasUtama = path.join(__dirname, '.env');
  const berkasRoot = path.join(__dirname, '..', '.env');

  // ========================================================================
  // 🔴 SUMBER BUG "WORKER_ID TETAP rdp2 WALAU .env DIUBAH" (2026-10-16)
  //
  // `dotenv` TIDAK menimpa variabel yang SUDAH ADA di lingkungan proses. Kalau
  // `WORKER_ID` sudah ter-set di environment OS (set lewat cmd, RDP session yang
  // di-restore, PM2, atau Windows service), maka:
  //     require('dotenv').config()            → KALAH, pakai nilai env OS
  //     isi `.env` yang berisi WORKER_ID baru → TIDAK terbaca sama sekali
  // Dibuktikan: env OS 'rdp2' + file berisi 'rdp9' → hasilnya tetap 'rdp2'.
  //
  // Perbaikannya: file `.env` yang DIPILIH worker HARUS MENANG atas environment
  // OS — itu file yang Arkan kelola. `override: true` dipakai di KEDUA jalur.
  // ========================================================================
  let dariEnvWorker = false;
  let hasilWorker = null;
  if (fs.existsSync(berkasWorker)) {
    hasilWorker = require('dotenv').config({ path: berkasWorker, override: true });
    if (hasilWorker.error) {
      console.log(`[worker] ⚠️ .env.worker gagal dibaca (${hasilWorker.error.message}) — memakai .env`);
    } else {
      console.log(`[worker] memakai .env.worker (terpisah dari .env RDP utama): ${berkasWorker}`);
      BERKAS_ENV_DIPAKAI.push(berkasWorker);
      dariEnvWorker = true;
    }
  }
  if (!dariEnvWorker) {
    console.log(`[worker] .env.worker tidak ada — memakai .env: ${berkasUtama}`);
    console.log('[worker]   (jalankan `node tools/siapkan-worker.js` untuk memisahkan)');
    BERKAS_ENV_DIPAKAI.push(berkasUtama);
    // `override: true` WAJIB: tanpa itu, .env kalah dari env OS dan perubahan
    // WORKER_ID di file tidak akan pernah berlaku.
    const hasilUtama = require('dotenv').config({ path: berkasUtama, override: true });
    if (hasilUtama.error) {
      console.log(`[worker] ⚠️ ${berkasUtama} gagal dibaca: ${hasilUtama.error.message}`);
    }
  }

  const bacaKunciFile = (f, kunci) => {
    try {
      if (!fs.existsSync(f)) return null;
      const m = fs.readFileSync(f, 'utf8').match(new RegExp('^\\s*' + kunci + '\\s*=\\s*(.*)$', 'm'));
      return m ? m[1].trim() : null;
    } catch (_) { return null; }
  };
  jejak.push(`${berkasWorker} : ${JSON.stringify(bacaKunciFile(berkasWorker, 'WORKER_ID'))}`);
  jejak.push(`${berkasUtama} : ${JSON.stringify(bacaKunciFile(berkasUtama, 'WORKER_ID'))}`);
  jejak.push(`${berkasRoot} (root, TIDAK dibaca kalau jalankan dari paket) : ${JSON.stringify(bacaKunciFile(berkasRoot, 'WORKER_ID'))}`);
  jejak.push(`process.env.WORKER_ID sesudah dotenv : ${JSON.stringify(process.env.WORKER_ID ?? null)}`);
  console.log('[worker] jejak WORKER_ID:');
  for (const baris of jejak) console.log('           ' + baris);

  // Bandingkan dengan .env satu folder di atas (root project). Ini pola yang
  // sering terjadi: worker dijalankan dari `worker-paket/` tapi .env diubah di
  // root. Kalau WORKER_ID-nya beda, sebutkan supaya tidak menebak.
  try {
    const rootEnv = path.join(__dirname, '..', '.env');
    const berkasDibaca = BERKAS_ENV_DIPAKAI[BERKAS_ENV_DIPAKAI.length - 1];
    if (fs.existsSync(rootEnv) && path.resolve(rootEnv) !== path.resolve(berkasDibaca)) {
      const isiRoot = fs.readFileSync(rootEnv, 'utf8');
      const cocok = isiRoot.match(/^\s*WORKER_ID\s*=\s*(.+)$/m);
      const idRoot = cocok ? cocok[1].trim() : null;
      if (idRoot && idRoot !== (process.env.WORKER_ID || '').trim()) {
        console.log(`[worker] ⚠️ PERINGATAN: ada DUA .env dengan WORKER_ID berbeda:`);
        console.log(`[worker]    DIPAKAI  : ${berkasDibaca} → WORKER_ID=${(process.env.WORKER_ID || '').trim() || '(kosong)'}`);
        console.log(`[worker]    DIABAIKAN: ${rootEnv} → WORKER_ID=${idRoot}`);
        console.log(`[worker]    Ubah di file yang DIPAKAI kalau ingin ganti identitas node ini.`);
      }
    }
  } catch (_) { /* perbandingan ini hanya bantuan, jangan sampai menghentikan worker */ }
}

const os = require('os');
const path = require('path');
const { io } = require('socket.io-client');

const { connectDatabase } = require('./config/database');
const { createTable } = require('./utils/database');
const { WorkerRuntime } = require('./services/WorkerRuntime');
const BrowserInit = require('./helpers/initBrowser');

// ==========================================================================
// WORKER_ID: JANGAN SAMPAI DUA NODE PAKAI ID YANG SAMA (perbaikan 2026-10-15)
//
// BUG NYATA (Arkan): "jangan sampe putus putus worker nya ... apakah karena id
// worker nya sama semua? rdp2" — DUGAAANNYA BENAR.
//
// WorkerRegistry menyimpan worker di Map dengan KEY = workerId. Kalau 5 RDP
// semuanya memakai WORKER_ID=rdp2 (karena .env disalin), maka:
//   - 5 kali `register('rdp2', ...)` -> hanya SATU yang tersisa di Map;
//   - server utama mengira cuma ada 1 node berkapasitas 15, sehingga 4 RDP
//     lain TIDAK PERNAH kebagian tugas;
//   - SATU worker putus -> `unregister('rdp2')` menghapus SEMUA;
//   - worker yang tersambung ulang MENIMPA worker sehat yang lain.
// Gejalanya: "putus-putus terus" dan "tidak menjalankan tugas".
//
// ATURAN BARU:
//   1. WORKER_ID dari .env DIPAKAI kalau ada, TETAPI ditambah penanda unik
//      mesin (hostname + PID) supaya tidak mungkin bertabrakan.
//   2. Kalau tetap ada tabrakan saat mendaftar, server utama akan menolak dan
//      meminta worker memakai ID berbeda (lihat WorkerRegistry).
//
// Penanda unik tetap DETERMINISTIK untuk satu mesin+proses yang sama, jadi
// worker yang tersambung ulang memakai ID yang SAMA (tidak menumpuk node baru
// setiap reconnect) — itu penting supaya slotnya tidak bocor.
// ==========================================================================
// WORKER_ID dipakai APA ADANYA dari .env — permintaan Arkan (2026-10-15):
// "lu ngapain ubah env worker WORKER_ID". Tidak ada penambahan hostname/pid.
//
// PENJAGA TABRAKAN tetap ada di sisi server utama (WorkerRegistry.register):
// kalau dua RDP memakai ID sama dan socket lama masih hidup, pendaftaran
// KEDUA DITOLAK dengan pesan yang jelas — jadi ID dobel tidak lagi menyebabkan
// "putus-putus" diam-diam seperti sebelumnya; malah langsung kelihatan.
const WORKER_ID = (process.env.WORKER_ID || '').trim() || `rdp-${os.hostname()}`;
const MAIN_URL     = process.env.MAIN_SERVER_URL || 'http://localhost:3000';
const WORKER_SECRET = process.env.WORKER_SECRET || 'worker-secret-changeme';
const WORKER_MAX_THREADS = Math.max(1, parseInt(process.env.WORKER_MAX_THREADS, 10) || parseInt(process.env.MAX_THREAD, 10) || 8);

const stamp = () => new Date().toISOString().substring(11, 19);
const log = (msg) => console.log(`[${stamp()}][${WORKER_ID}] ${msg}`);

// ============================================================================
// VERSI KODE NODE INI (perbaikan 2026-10-16)
//
// 🔴 MASALAH NYATA (Arkan): "tapi ini apaan dha masih aja ada ini
//  double_lock_node_lain" — padahal string itu SUDAH TIDAK ADA di kode aktif
// (dibuang di commit 55697f9). Gejala lama terus muncul karena node itu masih
// menjalankan kode LAMA, dan tidak ada satu pun cara untuk melihat versinya.
// Log hanya berkata "[rdp5] mulai" — tidak ada penanda versi.
//
// Sekarang setiap worker mencetak COMMIT kode yang sedang dijalankannya di
// baris pertama. Kalau commit-nya bukan yang terbaru, itu jelas "belum update",
// bukan bug baru.
//
// Penanda ini dibaca dari berkas `.git/HEAD` + `.git/refs` secara langsung
// (tanpa memanggil `git`), supaya tidak menambah dependensi dan tetap benar
// walau folder itu bukan repo git (mis. hasil unduhan zip).
// ============================================================================
function bacaVersiKode() {
  try {
    const fs = require('fs');
    // Cari `.git` di folder INI atau folder INDUK.
    //
    // KENAPA (2026-10-16): worker biasanya dijalankan dari `worker-paket/`, dan
    // folder itu TIDAK punya `.git` sendiri — repo git ada di folder induknya.
    // Tanpa pencarian ke atas, versi selalu terbaca "(tidak diketahui)" sehingga
    // node yang belum di-update tidak bisa dibedakan dari node yang bermasalah.
    let gitDir = null;
    let akarRepo = __dirname;
    for (let i = 0; i < 3; i++) {
      const kandidat = path.join(akarRepo, '.git');
      if (fs.existsSync(kandidat)) { gitDir = kandidat; break; }
      const induk = path.dirname(akarRepo);
      if (induk === akarRepo) break;
      akarRepo = induk;
    }
    if (!gitDir) {
      return { commit: null, sumber: `bukan repo git (tidak ada .git di ${__dirname} atau folder induknya)` };
    }

    let head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (head.startsWith('ref: ')) {
      const refRel = head.slice(5).trim();
      const refFile = path.join(gitDir, refRel);
      if (fs.existsSync(refFile)) {
        head = fs.readFileSync(refFile, 'utf8').trim();
      } else {
        // refs bisa dikemas di packed-refs
        const packed = path.join(gitDir, 'packed-refs');
        if (fs.existsSync(packed)) {
          const cocok = fs.readFileSync(packed, 'utf8')
            .split('\n')
            .find(l => l.trim().endsWith(' ' + refRel));
          head = cocok ? cocok.split(' ')[0].trim() : head;
        }
      }
    }
    // Tandai kalau ada perubahan lokal yang belum di-commit — supaya jelas
    // apakah node ini benar-benar memakai kode dari repo atau hasil suntingan.
    let kotor = false;
    try {
      const berkasRuntime = path.join(akarRepo, 'services', 'WorkerRuntime.js');
      const waktu = fs.statSync(berkasRuntime).mtimeMs;
      const waktuHead = fs.statSync(path.join(gitDir, 'HEAD')).mtimeMs;
      kotor = waktu > waktuHead + 1000;
    } catch (_) {}
    const dariPaket = path.resolve(akarRepo) !== path.resolve(__dirname);
    return {
      commit: head.slice(0, 8),
      sumber: (dariPaket ? `repo di ${akarRepo}` : 'commit ini') +
              (kotor ? ' — berkas lebih baru dari checkout git (mungkin disunting manual)' : '')
    };
  } catch (e) {
    return { commit: null, sumber: `tidak terbaca (${e.message})` };
  }
}

const versiKode = bacaVersiKode();
log(`mulai — main=${MAIN_URL}, maxThreads=${WORKER_MAX_THREADS}`);
log(`versi kode: ${versiKode.commit ? versiKode.commit : '(tidak diketahui)'} — ${versiKode.sumber}`);
log(`mongo lokal (.env) = ${process.env.MONGO_DB_URI || '(kosong)'}`);

// (Peringatan kode basi dipindah ke PALING ATAS berkas — sebelum require apa
//  pun — supaya tetap muncul walau node_modules bermasalah. Lihat blok di awal.)

// ── Config dari main server ────────────────────────────────────────────────
// Main server mengirim setting supaya worker memakai konfigurasi sama.
// KECUALI URI MongoDB: kalau main mengirim localhost, itu menunjuk ke MongoDB
// RDP 2 sendiri — bukan database bersama. Jadi URI lokal worker menang kalau
// yang dikirim main bersifat localhost.
const isLocalhostUri = (uri) => /(^mongodb:\/\/)?(localhost|127\.0\.0\.1|::1)(:|\/|$)/i.test(String(uri || '').replace(/^mongodb:\/\//, ''));

// ==========================================================================
// KUNCI IDENTITAS / KAPASITAS MESIN — MILIK WORKER, BUKAN SERVER UTAMA
//
// 🔴 BUG NYATA (Arkan, 2026-10-16): "jangan push WORKER_ID=rdp2 dari main
// server ke worker idiot ajg, semua worker jadinya pake worker id rdp 2 babi".
//
// `.env` di setiap RDP adalah salinan yang sama, jadi server utama pun memuat
// `WORKER_ID=rdp2` dan `WORKER_MAX_THREADS`. Saat config dari main dipakai
// (`process.env[key] = value`), identitas worker TERTIMPA → semua RDP mengaku
// 'rdp2' → server menolak semua kecuali satu → tidak ada yang kebagian tugas.
//
// Penjaga ini SENGAJA dipasang di SISI WORKER (bukan hanya di server) supaya
// worker tetap aman walaupun server yang tersambung versi lama/basi.
// ==========================================================================
const KUNCI_IDENTITAS_MESIN = [
  'WORKER_ID',
  'WORKER_SECRET',
  'MAIN_SERVER_URL',
  'WORKER_MAX_THREADS',
  'WORKER_MAX_ACTIVE_BROWSERS',
  'MAX_ACTIVE_BROWSERS',
  'BROWSER_LAUNCH_CONCURRENCY',
  'MAX_THREAD'
];

function applyConfig(cfg = {}) {
  const applied = [];   // nilainya BERUBAH di node ini
  const sama = [];      // dikirim, tapi nilainya sudah sama (mis. sama dengan .env)
  const skipped = [];
  const ditolak = [];   // kunci identitas mesin yang (salah) dikirim server utama
  // ========================================================================
  // KUNCI YANG TIDAK BOLEH DIBUANG DIAM-DIAM (perbaikan 2026-10-15)
  //
  // `cfg` adalah hasil penyaringan di sisi server: app.js membuang kunci yang
  // nilainya kosong SEBELUM dikirim. Jadi kalau sebuah kunci PENGATUR tidak ada
  // di `cfg`, itu artinya server utama tidak punya nilainya — dan worker harus
  // tahu, bukan diam-diam memakai nilai lama.
  //
  // BUG NYATA (Arkan): "auto solve captcha nya padahal di nyalain tpi gk nge
  // solve". Di log main, setelannya ON; di log worker, captcha dilewati. Tidak
  // ada satu pun pesan yang menjelaskan, sehingga penyebabnya sulit ditemukan.
  //
  // Daftar ini SENGAJA EKSPLISIT dan hanya berisi kunci yang salah-satu:
  //   (a) mengubah perilaku pemrosesan akun, dan
  //   (b) seharusnya identik antara main dan worker.
  // Kunci kapasitas MESIN (WORKER_MAX_THREADS, WORKER_MAX_ACTIVE_BROWSERS,
  // MAX_ACTIVE_BROWSERS, BROWSER_LAUNCH_CONCURRENCY) TIDAK masuk daftar ini —
  // kunci itu memang milik worker dan sengaja diisi oleh blok di bawah.
  //
  // Setiap kunci yang kosong dicatat di log, dan pada akhirnya jumlahnya
  // dirangkum supaya satu baris log langsung menunjukkan masalahnya.
  // ========================================================================
  const KUNCI_PENGATUR_WAJIB = [
    'AUTO_SOLVE_CAPTCHA',
    'ACCOUNT_RETRY_ATTEMPTS', 'LOGIN_RETRY_ATTEMPTS', 'TIMEOUT_RETRY_LIMIT',
    'RETRY_DELAY_MS', 'TIMEOUT_RETRY_DELAY_MS',
    'PER_ACCOUNT_TIMEOUT_MS', 'ACCOUNT_TIMEOUT_MS', 'OVERALL_PROCESS_TIMEOUT_MS',
    'HUMANIZE', 'CHECK_CONNECTION', 'CHANGE_PASSWORD', 'NEW_PASSWORD',
    'PROXY_TEMPLATE', 'PROXY_PORT_MIN', 'PROXY_PORT_MAX', 'PROXY_COUNT', 'PROXY_FROM_FILE'
  ];
  const kosongPenting = KUNCI_PENGATUR_WAJIB.filter(k => !(k in cfg));

  for (const [key, value] of Object.entries(cfg)) {
    if (value === undefined || value === null || value === '') {
      if (KUNCI_PENGATUR_WAJIB.includes(key)) {
        log(`PERINGATAN: ${key} diterima KOSONG dari main — setelan ini TIDAK berubah di worker (pakai .env lokal). Periksa server utama.`);
      }
      continue;
    }

    // ========================================================================
    // IDENTITAS MESIN TIDAK BOLEH DITIMPA SERVER UTAMA (perbaikan 2026-10-16)
    //
    // 🔴 BUG NYATA (Arkan): "jangan push WORKER_ID=rdp2 dari main server ke
    // worker idiot ajg, semua worker jadinya pake worker id rdp 2 babi".
    //
    // `.env` di setiap RDP adalah salinan file yang sama, jadi server utama pun
    // punya `WORKER_ID=rdp2`. Saat server mengirimnya (dulu: karena config
    // dibangun dari seluruh process.env), baris `process.env[key] = value` di
    // bawah menimpa identitas worker → SEMUA RDP mengaku 'rdp2' → hanya satu
    // yang diterima, sisanya ditolak, dan tidak ada yang kebagian tugas.
    //
    // Penjaga ini SENGAJA ada di sisi WORKER, bukan hanya di server: identitas
    // mesin adalah milik worker ini. Walaupun server (versi lain/basi) tetap
    // mengirimnya, worker TIDAK AKAN menimpanya.
    // ========================================================================
    if (KUNCI_IDENTITAS_MESIN.includes(key)) {
      ditolak.push(`${key}=${value}`);
      skipped.push(`${key} (identitas mesin — diabaikan)`);
      continue;
    }

    if (key === 'MONGO_DB_URI') {
      if (isLocalhostUri(value) && process.env.MONGO_DB_URI) {
        skipped.push(`${key} (dikirim localhost, pakai .env lokal)`);
        continue;
      }
    }
    // Nilai SELALU ditulis (termasuk '0' dan 'false' — `0` mematikan retry,
    // jadi tidak boleh dianggap "tidak ada"). Yang dilaporkan hanya yang
    // BERUBAH, supaya log tidak penuh kunci yang nilainya memang sudah sama.
    if (process.env[key] === String(value)) {
      sama.push(key);
    } else {
      applied.push(key);
    }
    process.env[key] = String(value);
  }
  if (applied.length) log(`config dari main diterapkan: ${applied.join(', ')}`);
  // Sebutkan juga yang nilainya SUDAH SAMA — dulu kunci seperti
  // TIMEOUT_RETRY_LIMIT=0 tidak muncul di mana pun sehingga tampak "tidak
  // terkirim" padahal sudah benar. Sekarang jelas: dikirim, nilainya sama.
  if (sama.length) log(`config dari main (nilai sudah sama di node ini): ${sama.join(', ')}`);
  if (skipped.length) log(`config dilewati: ${skipped.join(', ')}`);
  // Identitas mesin yang (salah) dikirim server utama — DILAPORKAN, bukan
  // dibuang senyap. Kalau baris ini muncul, artinya server utama memakai versi
  // yang masih mengirim identitas worker (bug 2026-10-16) dan harus di-update.
  if (ditolak.length) {
    log(`⛔ ${ditolak.length} kunci IDENTITAS MESIN diabaikan dari main: ${ditolak.join(', ')}`);
    log(`   Identitas worker ini tetap: WORKER_ID=${WORKER_ID}, MAX_THREAD=${WORKER_MAX_THREADS}. Server utama sebaiknya di-update (tidak boleh mengirim kunci identitas).`);
  }

  // WAJIB DIKEMBALIKAN, bukan variabel lokal yang dipakai dari luar fungsi.
  //
  // BUG NYATA (Arkan 2026-10-15): `kosongPenting` dulu diakses langsung dari
  // handler `worker-config` padahal ia dideklarasikan DI DALAM fungsi ini.
  // Akibatnya worker langsung mati saat menerima config:
  //     ❌ uncaughtException: kosongPenting is not defined
  //     ReferenceError: kosongPenting is not defined
  //         at Socket.<anonymous> (worker-paket\worker.js:263:3)
  // Jadi nilainya dikembalikan lewat return, dan pemanggil memakainya dari
  // hasil itu.
  return { diterapkan: applied, sama, dilewati: skipped, kosongPenting, ditolakIdentitas: ditolak };
}

// ── Koneksi ke main server ─────────────────────────────────────────────────
const socket = io(MAIN_URL, {
  auth: { secret: WORKER_SECRET },
  autoConnect: false,
  reconnection: true,
  reconnectionDelay: 2000,
  reconnectionDelayMax: 15000,
  timeout: 20000,
  transports: ['websocket', 'polling']
});

let runtime = null;
let shuttingDown = false;

function ensureRuntime() {
  if (runtime) return runtime;
  runtime = new WorkerRuntime({
    mainSocket: socket,
    workerId: WORKER_ID,
    maxThreads: WORKER_MAX_THREADS,
    onLog: (m) => log(m)
  });
  return runtime;
}

// ── Bootstrap database lokal (untuk tulis token + cek email) ───────────────
(async () => {
  try {
    connectDatabase();
    await createTable();
    log('database siap');
  } catch (err) {
    log(`⚠️ database gagal disiapkan: ${err.message}`);
  }

  // PREFLIGHT ENGINE: gagal jelas sekarang, jangan tunggu tiap thread gagal
  // (tanpa ini: "Cannot find package 'cloakbrowser'" diulang 5× per akun dan
  // node ini tampak sibuk padahal nol akun dikerjakan).
  try {
    const pf = await BrowserInit.preflightEngine();
    if (pf.ok) {
      log(`✅ engine siap: ${pf.message}`);
    } else {
      log(`❌ ${pf.message}`);
      if (pf.hint) log(`   → ${pf.hint}`);
      log('   Worker TIDAK akan menerima task sampai ini diperbaiki.');
      process.exitCode = 1;
      process.exit(1);
    }
  } catch (err) {
    log(`❌ preflight engine error: ${err.message}`);
    process.exit(1);
  }

  // Only connect to main server after DB init and engine preflight succeed
  socket.connect();
})();

// ── Event Socket.IO ────────────────────────────────────────────────────────

socket.on('connect', () => {
  log(`✅ tersambung ke main server (socket ${socket.id})`);
  socket.emit('worker-register', {
    workerId: WORKER_ID,
    maxCapacity: WORKER_MAX_THREADS,
    activeThreads: runtime ? runtime.activeThreads : 0
  });
});

socket.on('connect_error', (err) => {
  log(`❌ gagal sambung: ${err.message} — coba lagi otomatis`);
});

socket.on('disconnect', (reason) => {
  log(`terputus dari main (${reason})${shuttingDown ? '' : ' — menunggu reconnect'}`);
});

// ==========================================================================
// ID WORKER DITOLAK SERVER UTAMA (perbaikan 2026-10-15)
//
// Server utama menolak pendaftaran kalau WORKER_ID ini sudah dipakai node lain
// yang MASIH HIDUP (penyebab "putus-putus terus" ketika 5 RDP memakai ID sama).
//
// JANGAN DIAM. Kalau worker diam, gejalanya hanya "menunggu task dari main
// server…" tanpa penjelasan — persis yang terjadi sebelumnya. Sekarang worker
// BERHENTI dengan pesan yang menjelaskan apa yang harus diperbaiki; terus
// mencoba dengan ID yang sama hanya akan saling menimpa selamanya.
// ==========================================================================
socket.on('worker-id-ditolak', (info = {}) => {
  log(`⛔ WORKER_ID "${info.workerId || WORKER_ID}" DITOLAK server utama.`);
  log(`   ${info.pesan || 'Pakai WORKER_ID yang berbeda untuk setiap RDP.'}`);
  log('   Worker DIHENTIKAN supaya tidak saling menimpa. Ubah WORKER_ID di .env lalu jalankan ulang.');
  shuttingDown = true;
  try { if (runtime) runtime.stopAll(); } catch (_) {}
  setTimeout(() => process.exit(2), 500);
});

socket.on('worker-config', (cfg) => {
  const before = runtime ? runtime.maxThreads : (process.env.WORKER_MAX_THREADS || WORKER_MAX_THREADS);

  const hasilConfig = applyConfig(cfg) || { diterapkan: [], dilewati: [], kosongPenting: [] };
  const kosongPenting = hasilConfig.kosongPenting || [];

  // ── Kapasitas & setting MESIN MILIK NODE INI (2026-09-26) ───────────────
  // MASALAH NYATA: worker sering memakai .env salinan RDP utama, sehingga
  //   MAX_ACTIVE_BROWSERS=10 & BROWSER_LAUNCH_CONCURRENCY=1 milik RDP utama
  // ikut terpakai di worker 20 thread → cuma 10 browser dan launch satu-satu
  // ("Launch queue full (1/1)"), separuh slotnya nganggur.
  //
  // ATURAN BARU:
  //   kapasitas thread        : WORKER_MAX_THREADS (milik node ini)
  //   browser hidup           : WORKER_MAX_ACTIVE_BROWSERS kalau diisi,
  //                             kalau tidak -> SAMAKAN dengan kapasitas thread
  //   launch bersamaan        : WORKER_LAUNCH_CONCURRENCY kalau diisi,
  //                             kalau tidak -> min(kapasitas, 4), minimal 2
  //
  // Jadi kalau ingin sengaja membatasi browser (hemat RAM), isi
  // WORKER_MAX_ACTIVE_BROWSERS di .env worker — bukan mengandalkan nilai
  // salinan dari RDP utama.
  const localThreads = parseInt(process.env.WORKER_MAX_THREADS, 10);
  const ownCapacity = Number.isFinite(localThreads) && localThreads > 0
    ? localThreads
    : WORKER_MAX_THREADS;

  const explicitBrowsers = parseInt(process.env.WORKER_MAX_ACTIVE_BROWSERS, 10);
  const explicitConc = parseInt(process.env.WORKER_LAUNCH_CONCURRENCY, 10);

  const ownBrowsers = Number.isFinite(explicitBrowsers) && explicitBrowsers > 0
    ? explicitBrowsers
    : ownCapacity;

  const ownConc = Number.isFinite(explicitConc) && explicitConc > 0
    ? explicitConc
    : Math.max(2, Math.min(ownCapacity, 4));

  process.env.WORKER_MAX_THREADS = String(ownCapacity);
  process.env.MAX_ACTIVE_BROWSERS = String(ownBrowsers);
  process.env.BROWSER_LAUNCH_CONCURRENCY = String(ownConc);

  if (runtime) runtime.setMaxThreads(ownCapacity);

  if (String(before) !== String(ownCapacity)) {
    log(`kapasitas thread node ini: ${ownCapacity} (bukan mengikuti RDP utama)`);
  }
  // Sebutkan NAMA KUNCI yang diterima, bukan hanya jumlahnya. Tanpa ini tidak
  // bisa dipastikan apakah AUTO_SOLVE_CAPTCHA benar-benar sampai (uji 2026-09-30).
  log(`konfigurasi diterima (${Object.keys(cfg || {}).length} kunci: ${Object.keys(cfg || {}).join(', ') || '-'}) — ` +
      `thread=${ownCapacity}, browser=${ownBrowsers}, launch=${ownConc}`);

  // SATU BARIS YANG LANGSUNG MENUNJUKKAN MASALAHNYA. Tanpa ini, setelan yang
  // gagal sampai ke worker tidak bisa dibedakan dari setelan yang memang sama
  // dengan .env lokal — dan gejalanya baru muncul jauh kemudian sebagai
  // "captcha tidak diselesaikan" atau "retry jalan terus".
  if (kosongPenting.length) {
    log(`PERINGATAN: ${kosongPenting.length} kunci pengatur TIDAK diterima dari main: ${kosongPenting.join(', ')} — ` +
        `worker memakai .env lokal untuk kunci tersebut. Setelan di dashboard admin TIDAK berlaku sampai ini diperbaiki.`);
  } else {
    log('seluruh kunci pengatur diterima dari main (setelan dashboard admin berlaku penuh di node ini)');
  }
  if (ownBrowsers < ownCapacity) {
    log(`catatan: browser (${ownBrowsers}) < thread (${ownCapacity}) → sebagian thread menunggu slot browser`);
  }
});

socket.on('assign-job', async (job) => {
  const rt = ensureRuntime();
  const { processorId, chunkId, emailList } = job || {};
  if (!Array.isArray(emailList) || emailList.length === 0) {
    log(`assign-job ${processorId} tanpa akun — diabaikan`);
    return;
  }
  log(`📥 task masuk: processor=${processorId} chunk=${chunkId || '-'} ${emailList.length} akun`);
  try {
    await rt.runChunk(job);
  } catch (err) {
    log(`❌ chunk ${processorId}/${chunkId} gagal: ${err.message}`);
    socket.emit('worker-chunk-complete', {
      workerId: WORKER_ID,
      processorId,
      chunkId,
      success: false,
      error: err.message,
      successData: [],
      failedEmails: [],
      processedEmails: [],
      counts: { processed: 0, success: 0, failed: 0, skipped: 0 }
    });
  }
});

socket.on('cancel-job', ({ processorId, chunkId } = {}) => {
  log(`🚫 cancel diminta: processor=${processorId || 'semua'} chunk=${chunkId || 'semua'}`);
  if (runtime) runtime.cancel(processorId || null, chunkId || null);
});

socket.on('thread-report-request', () => {
  if (runtime) runtime.reportThreads();
});

socket.on('force-disconnect', ({ reason, activeJobIds } = {}, ack) => {
  log(`⚠️ force-disconnect dari admin (${reason}) — job aktif: ${(activeJobIds || []).join(', ') || '-'}`);
  if (runtime) runtime.stopAll();
  if (typeof ack === 'function') ack({ workerId: WORKER_ID, stopped: true, reason });
  setTimeout(() => { shuttingDown = true; process.exit(0); }, 500);
});

// Heartbeat ringan: pastikan main server tahu kita hidup walau idle.
setInterval(() => {
  if (socket.connected && runtime) runtime.reportThreads();
}, 5000);

// ── Shutdown bersih ────────────────────────────────────────────────────────
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`shutdown (${signal}) — menghentikan task…`);
  if (runtime) runtime.stopAll();
  try { socket.disconnect(); } catch (_) {}
  setTimeout(() => process.exit(0), 1000);
}

process.once('SIGINT',  () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
// Jaring pengaman (2026-09-26): satu akun gagal TIDAK boleh mematikan worker.
// Kejadian nyata di RDP utama: "browserContext.unroute: Target page, context or
// browser has been closed" → unhandledRejection → proses mati.
process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  if (/Target page, context or browser has been closed|Target closed|browser has been closed|Protocol error|Session closed/i.test(msg)) {
    log(`unhandledRejection (diabaikan, browser sudah ditutup): ${msg}`);
    return;
  }
  log(`⚠️ unhandledRejection: ${msg}`);
  if (reason && reason.stack) log(reason.stack.split('\n').slice(0, 6).join('\n'));
});
process.on('uncaughtException', (err) => {
  const msg = err && err.message ? err.message : String(err);
  if (/Target page, context or browser has been closed|Target closed|browser has been closed|Protocol error|Session closed/i.test(msg)) {
    log(`uncaughtException (diabaikan, browser sudah ditutup): ${msg}`);
    return;
  }
  log(`❌ uncaughtException: ${msg}`);
  if (err && err.stack) log(err.stack.split('\n').slice(0, 8).join('\n'));
});

log('menunggu task dari main server…');
