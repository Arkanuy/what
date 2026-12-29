const express = require('express');
const session = require('express-session');
const MongoStoreModule = require('connect-mongo');
const MongoStore = MongoStoreModule.default || MongoStoreModule;
require('dotenv').config();

const { connectDatabase } = require('./config/database');
const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const userRoutes = require('./routes/user');
const growRoutes = require('./routes/grow');
const { createDefaultAdmin } = require('./controllers/authController');
const { createTable } = require('./utils/database');
const GlobalQueueManager = require('./services/GlobalQueueManager');
const WorkerRegistry = require('./services/WorkerRegistry');
const http = require('http');
const socketIO = require('socket.io');

const ensureEnv = (key, fallbackValue) => {
  if (process.env[key] === undefined || process.env[key] === null || process.env[key] === '') {
    process.env[key] = String(fallbackValue);
  }
};

// Main server runtime defaults for high-thread launches.
ensureEnv('BROWSER_LAUNCH_TIMEOUT_MS', '60000');
ensureEnv('BROWSER_LAUNCH_RETRY_COUNT', '1');
ensureEnv('BROWSER_LAUNCH_CONCURRENCY', '4');
ensureEnv('BROWSER_LAUNCH_QUEUE_TIMEOUT_MS', '180000');
ensureEnv('BROWSER_INIT_TIMEOUT_MS', '180000');
ensureEnv('BYPASS_GOTO_TIMEOUT_MS', '60000');
ensureEnv('BYPASS_NAVIGATION_WAIT_MS', '15000');
ensureEnv('WORKER_BATCH_DELAY_MS', '0');
ensureEnv('MAX_ACTIVE_BROWSERS', '8');
ensureEnv('BROWSER_SLOT_QUEUE_TIMEOUT_MS', '240000');
// 2026-09-24: CloakBrowser sebagai engine default + proxy native (tanpa tunnel.exe)
ensureEnv('BROWSER_ENGINE', 'cloakbrowser');
ensureEnv('BROWSER_PROXY_MODE', 'socks5');
// Proxy health (403/407 -> cooldown, hindari exit-IP mati dipakai ulang)
ensureEnv('PROXY_HEALTH_ENABLED', 'true');
ensureEnv('PROXY_COOLDOWN_MS', '120000');
// Cache config Growtopia + meta (hapus overhead Mongo/HTTP per akun)
ensureEnv('GROWTOPIA_CONFIG_CACHE_MS', '300000');
ensureEnv('META_CACHE_TTL_MS', '600000');
// Smart pembagi lintas-RDP (mode default): 1 upload dipecah per slot thread
ensureEnv('SMART_DISPATCH', 'true');
ensureEnv('SMART_STANDBY_SLOTS', '0');
ensureEnv('REMOTE_CHUNK_TIMEOUT_MS', '2700000');

const app = express();
const PORT = process.env.PORT || 3000;

connectDatabase();

const globalQueueManager = new GlobalQueueManager();
app.set('globalQueueManager', globalQueueManager);

const server = http.createServer(app);
const io = socketIO(server);
// Referensi global: dipakai controller untuk mengirim ULANG setelan ke worker
// yang sedang terhubung (worker-config normalnya hanya dikirim saat connect).
global.__hermesIO = io;

app.set('io', io);
globalQueueManager.setSocketIO(io);

// Remote worker registry
const workerRegistry = new WorkerRegistry();
// Referensi global supaya controller bisa mengirim ulang setelan ke worker
// yang SEDANG terhubung (worker-config normalnya hanya dikirim saat connect).
global.__hermesWorkerRegistry = workerRegistry;
globalQueueManager.setWorkerRegistry(workerRegistry);
app.set('workerRegistry', workerRegistry);

const WORKER_SECRET = process.env.WORKER_SECRET || 'worker-secret-changeme';

const { handleScreeningConnection } = require('./controllers/screeningController');
handleScreeningConnection(io, globalQueueManager);

(async () => {
    await createTable();
    await createDefaultAdmin();
})();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
    secret: process.env.SESSION_SECRET || 'cf329b2e5ada63442b770823f2ecc00f',
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({
      mongoUrl: process.env.MONGO_DB_URI.replace('/bypass_db', '/website_db')
  }),
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.COOKIE_SECURE === 'true',
      maxAge: 24 * 60 * 60 * 1000
    }
}));

app.use('/', authRoutes);
app.use('/', growRoutes);
app.use('/admin', adminRoutes);
app.use('/user', userRoutes);

// ==========================================================================
// workerConfig — SETELAN YANG DIKIRIM KE WORKER.
//
// DIANGKAT KE LEVEL MODUL (2026-10-09) supaya bisa dipakai DUA JALUR:
//   1. saat worker connect (perilaku lama)
//   2. saat setelan diubah dari web, di-push ULANG ke worker yang SEDANG
//      berjalan (fitur baru — sebelumnya hanya snapshot saat connect)
//
// Sebelumnya blok ini ditulis langsung di dalam handler register, sehingga
// hanya bisa dipakai sekali dan jalur push ulang harus menyalin daftarnya
// sendiri — cara yang pasti bikin daftar menyimpang antar jalur.
// ==========================================================================
const workerConfig = {
  DB:                    process.env.DB,
  COLLECTION:            process.env.COLLECTION,
  MONGO_DB_URI:          process.env.MONGO_DB_URI,
  CHANGE_PASSWORD:       process.env.CHANGE_PASSWORD,
  NEW_PASSWORD:          process.env.NEW_PASSWORD,
  USE_PROXY_FOR_LOGIN_LINK: process.env.USE_PROXY_FOR_LOGIN_LINK,
  USE_PROXY_FOR_GOOGLE_LOGIN: process.env.USE_PROXY_FOR_GOOGLE_LOGIN,
  USE_PROXY_FOR_BROWSER: process.env.USE_PROXY_FOR_BROWSER,
  USE_SAME_PROXY_FOR_FULL_FLOW: process.env.USE_SAME_PROXY_FOR_FULL_FLOW,
  CHECK_CONNECTION:      process.env.CHECK_CONNECTION,
  PROXY_PER_THREAD:      process.env.PROXY_PER_THREAD,
  FAKE_FAILURE_RATE:     process.env.FAKE_FAILURE_RATE || '10',
  WORKER_BATCH_DELAY_MS: process.env.WORKER_BATCH_DELAY_MS,
  BROWSER_INIT_TIMEOUT_MS: process.env.BROWSER_INIT_TIMEOUT_MS,
  BROWSER_LAUNCH_TIMEOUT_MS: process.env.BROWSER_LAUNCH_TIMEOUT_MS,
  BROWSER_LAUNCH_RETRY_COUNT: process.env.BROWSER_LAUNCH_RETRY_COUNT,
  BROWSER_LAUNCH_CONCURRENCY: process.env.BROWSER_LAUNCH_CONCURRENCY,
  BROWSER_LAUNCH_QUEUE_TIMEOUT_MS: process.env.BROWSER_LAUNCH_QUEUE_TIMEOUT_MS,
  BROWSER_PRUNE_PROFILE_CACHE: process.env.BROWSER_PRUNE_PROFILE_CACHE,
  PLAYWRIGHT_USE_SYSTEM_CHROME: process.env.PLAYWRIGHT_USE_SYSTEM_CHROME,
  PLAYWRIGHT_BROWSER_CHANNEL: process.env.PLAYWRIGHT_BROWSER_CHANNEL,
  MAX_ACTIVE_BROWSERS: process.env.MAX_ACTIVE_BROWSERS,
  BROWSER_SLOT_QUEUE_TIMEOUT_MS: process.env.BROWSER_SLOT_QUEUE_TIMEOUT_MS,
  BROWSER_ENGINE: process.env.BROWSER_ENGINE,
  BROWSER_PROXY_MODE: process.env.BROWSER_PROXY_MODE,
  CLOAKBROWSER_HUMANIZE: process.env.CLOAKBROWSER_HUMANIZE,
  PROXY_HEALTH_ENABLED: process.env.PROXY_HEALTH_ENABLED,
  PROXY_COOLDOWN_MS: process.env.PROXY_COOLDOWN_MS,
  GROWTOPIA_CONFIG_CACHE_MS: process.env.GROWTOPIA_CONFIG_CACHE_MS,
  META_CACHE_TTL_MS: process.env.META_CACHE_TTL_MS,
  MAX_THREAD: process.env.MAX_THREAD,
  // ── Smart pembagi lintas-RDP ──
  SMART_DISPATCH: process.env.SMART_DISPATCH,
  // WORKER_MAX_THREADS SENGAJA TIDAK DIKIRIM ke worker (perbaikan 2026-10-15).
  // Itu IDENTITAS NODE milik worker sendiri: kapasitas thread yang dihitung
  // dari mesinnya (juga dipakai saat worker mendaftar SEBELUM menerima config).
  // Kalau server utama ikut mengirim nilainya dari .env utama, kapasitas worker
  // akan TERTIMPA dengan milik server utama — worker berjalan bukan dengan
  // kapasitasnya sendiri, dan pembagian beban jadi salah.
  // Dijaga oleh uji 14 di scripts/test_push_config_worker.js.
  PER_ACCOUNT_TIMEOUT_MS: process.env.PER_ACCOUNT_TIMEOUT_MS,
  // ── Timeout per akun + AUTO RETRY ON TIMEOUT (2026-10-09) ──
  // ACCOUNT_TIMEOUT_MS sudah ada di kode GQM sejak lama tapi TIDAK pernah
  // dikirim ke worker, jadi worker memakai nilai bawaan yang bisa beda dari
  // RDP utama. Empat kunci retry dibuat baru 2026-10-09 — tanpa ikut
  // dikirim, worker tidak akan mengulang timeout sama sekali padahal
  // RDP utama melakukannya (gejala: "kenapa cuma RDP utama yang retry").
  ACCOUNT_TIMEOUT_MS: process.env.ACCOUNT_TIMEOUT_MS,
  OVERALL_PROCESS_TIMEOUT_MS: process.env.OVERALL_PROCESS_TIMEOUT_MS,
  TIMEOUT_RETRY_LIMIT: process.env.TIMEOUT_RETRY_LIMIT,
  TIMEOUT_RETRY_DELAY_MS: process.env.TIMEOUT_RETRY_DELAY_MS,
  TIMEOUT_ORPHAN_GRACE_MS: process.env.TIMEOUT_ORPHAN_GRACE_MS,
  // Percobaan ulang per akun. WAJIB dikirim: kalau tidak, worker tetap
  // memakai bawaannya (5) sementara RDP utama memakai setelan .env —
  // satu batch jadi berperilaku beda tergantung node mana yang mengerjakan.
  ACCOUNT_RETRY_ATTEMPTS: process.env.ACCOUNT_RETRY_ATTEMPTS,
  // Percobaan ulang LANGKAH LOGIN di dalam satu akun (beda dari
  // ACCOUNT_RETRY_ATTEMPTS yang mengulang AKUN dari luar). Wajib ikut:
  // kalau tidak, worker tetap 3 percobaan sementara RDP utama sudah 1.
  LOGIN_RETRY_ATTEMPTS: process.env.LOGIN_RETRY_ATTEMPTS,
  // Jeda antar percobaan (kecepatan). Wajib ikut: kalau tidak, worker
  // tetap memakai jeda lama 5 dtk sementara RDP utama sudah cepat.
  RETRY_DELAY_MS: process.env.RETRY_DELAY_MS,
  // ── Sumber proxy tunggal (2026-10-09) — proxy.txt diganti auto-generate ──
  // WAJIB ikut terkirim. Tanpa ini worker tetap membaca proxy.txt lokalnya
  // sendiri: RDP utama pakai provider baru, worker pakai yang lama, dan
  // gejalanya persis seperti kasus-kasus sebelumnya (beda perilaku antar node).
  PROXY_TEMPLATE: process.env.PROXY_TEMPLATE,
  PROXY_PORT_MIN: process.env.PROXY_PORT_MIN,
  PROXY_PORT_MAX: process.env.PROXY_PORT_MAX,
  PROXY_COUNT: process.env.PROXY_COUNT,
  PROXY_FROM_FILE: process.env.PROXY_FROM_FILE,
  // ── User-agent (2026-10-09) ──
  // UA sudah HARDCODE di utils/userAgent.js — tidak ada env yang perlu
  // dikirim ke worker, semua node otomatis memakai nilai yang sama.
  // USER-AGENT TIDAK DIKIRIM — sudah HARDCODE di utils/userAgent.js
  LOGIN_TIMEOUT_MS: process.env.LOGIN_TIMEOUT_MS,
  // Setelan GLOBAL: worker harus patuh pada tombol yang sama
  // ==========================================================================
  // JANGAN KIRIM NILAI KOSONG (perbaikan 2026-10-15).
  //
  // BUG NYATA (Arkan): "auto solve captcha nya padahal di nyalain tpi gk nge
  // solve" — padahal main server melaporkan ON.
  //
  // SEBABNYA BERANTAI:
  //   1. `AUTO_SOLVE_CAPTCHA` TIDAK ADA di .env (dikonfirmasi: grep tidak
  //      menemukan apa pun). Nilainya murni berasal dari setelan global admin
  //      yang tersimpan di database.
  //   2. Saat boot, app.js memuat setelan itu ke process.env — jadi di MAIN
  //      nilainya benar.
  //   3. TETAPI `workerConfig` dibentuk dari `process.env.AUTO_SOLVE_CAPTCHA`
  //      pada saat modul dimuat, dan bisa `undefined`.
  //   4. Di sisi worker, `applyConfig()` MELEWATI nilai kosong:
  //        if (value === undefined || value === null || value === '') continue;
  //      Jadi kuncinya dibuang tanpa jejak. Worker tetap memakai .env-nya
  //      sendiri yang juga TIDAK punya kunci ini -> gerbang solver tidak pernah
  //      menerima jawaban tegas dari server utama.
  //
  // Akibatnya toggle ON/OFF di dashboard admin bisa terlihat berhasil di main
  // tetapi TIDAK sampai ke worker mana pun.
  //
  // PERBAIKAN: nilainya SELALU dikirim sebagai 'true'/'false' eksplisit
  // (pengganti wajar: nyala), sehingga `continue` di atas tidak pernah
  // membuangnya. Setelan yang tersimpan di database tetap dihormati karena
  // app.js sudah memuatnya ke process.env saat boot.
  // ==========================================================================
  AUTO_SOLVE_CAPTCHA: (String(process.env.AUTO_SOLVE_CAPTCHA || '').toLowerCase() === 'false'
    || String(process.env.AUTO_SOLVE_CAPTCHA || '') === '0'
    || String(process.env.AUTO_SOLVE_CAPTCHA || '').toLowerCase() === 'off')
    ? 'false' : 'true',
  BYPASS_TOKEN_TIMEOUT_MS: process.env.BYPASS_TOKEN_TIMEOUT_MS,
  STUCK_THRESHOLD_MINUTES: process.env.STUCK_THRESHOLD_MINUTES,
  BROWSER_LOCALE: process.env.BROWSER_LOCALE,
  BROWSER_TIMEZONE: process.env.BROWSER_TIMEZONE,
  HEADLESS: process.env.HEADLESS,
  FORCE_HEADLESS: process.env.FORCE_HEADLESS,
  TUNNEL_PORT_MIN: process.env.TUNNEL_PORT_MIN,
  TUNNEL_PORT_MAX: process.env.TUNNEL_PORT_MAX,
  SCREENSHOT_INTERVAL_MS: process.env.SCREENSHOT_INTERVAL_MS,
  // ── Kunci yang sebelumnya TERLEWAT (ditemukan 2026-09-29) ──
  // Tanpa ini, node worker memakai nilai BAWAAN yang berbeda dari RDP utama,
  // sehingga perilakunya tidak sinkron (browser, profil, tunnel, typing).
  HUMANIZE: process.env.HUMANIZE,
  HUMAN_TYPE_MIN_DELAY_MS: process.env.HUMAN_TYPE_MIN_DELAY_MS,
  GROWTOPIA_TOKEN_LENGTH: process.env.GROWTOPIA_TOKEN_LENGTH,
  // ── Kunci solver captcha WAJIB ikut, kalau tidak worker tidak bisa
  //    menyelesaikan captcha (fallback-nya: akun dibuang).
  CAPMONSTER_API: process.env.CAPMONSTER_API || process.env.CAPMONSTER_API_KEY || process.env.CAPSOLVER_API_KEY,
  CAPSOLVER_API_KEY: process.env.CAPSOLVER_REAL_KEY || '',
  CAPMONSTER_POLL_INTERVAL_MS: process.env.CAPMONSTER_POLL_INTERVAL_MS,
  CAPMONSTER_MAX_POLL_ATTEMPTS: process.env.CAPMONSTER_MAX_POLL_ATTEMPTS,
  CAPSOLVER_POLL_INTERVAL_MS: process.env.CAPSOLVER_POLL_INTERVAL_MS,
  CAPSOLVER_MAX_POLL_ATTEMPTS: process.env.CAPSOLVER_MAX_POLL_ATTEMPTS,
  TUNNEL_STARTUP_TIMEOUT_MS: process.env.TUNNEL_STARTUP_TIMEOUT_MS,
  TUNNEL_CHECK_INTERVAL_MS: process.env.TUNNEL_CHECK_INTERVAL_MS,
  BROWSER_PROBE_TTL_MS: process.env.BROWSER_PROBE_TTL_MS,
  BROWSER_CLOSE_TIMEOUT_MS: process.env.BROWSER_CLOSE_TIMEOUT_MS,
  TUNNEL_CLOSE_GRACE_MS: process.env.TUNNEL_CLOSE_GRACE_MS,
  BROWSER_MOBILE_PROFILE: process.env.BROWSER_MOBILE_PROFILE,
  BROWSER_MOBILE_USER_AGENT: process.env.BROWSER_MOBILE_USER_AGENT,
  BROWSER_PROFILE_ROOT: process.env.BROWSER_PROFILE_ROOT,
  BROWSER_PROFILE_MODE: process.env.BROWSER_PROFILE_MODE,
  PRESERVE_BROWSER_PROFILE: process.env.PRESERVE_BROWSER_PROFILE
};

/**
 * Kunci yang adalah IDENTITAS / KAPASITAS MESIN WORKER — TIDAK BOLEH dikirim
 * dari server utama.
 *
 * 🔴 BUG NYATA (Arkan, 2026-10-16): "jangan push WORKER_ID=rdp2 dari main
 * server ke worker idiot ajg, semua worker jadinya pake worker id rdp 2 babi".
 *
 * Penyebabnya fungsi `ambilWorkerConfigTerkini()` di bawah: ia menyalin SEMUA
 * kunci yang nilainya ada di `process.env` — dan `.env` server utama memuat
 * `WORKER_ID=rdp2` (sisa salinan yang sama di semua RDP). Akibatnya setiap
 * worker yang reconnect menerima `WORKER_ID=rdp2` dari main dan MENIMPA
 * identitasnya sendiri saat `applyConfig()` menulis `process.env[key]`.
 *
 * Efek berantainya persis yang terlihat di log:
 *   - semua RDP mendaftar dengan ID yang sama → server menolak semua kecuali
 *     satu ("ID sudah dipakai node lain yang masih hidup");
 *   - worker lain jadi tidak mendapat tugas;
 *   - status proses / statistik menempel ke satu ID saja.
 *
 * Aturan: identitas dan kapasitas mesin adalah MILIK WORKER. Server utama
 * mengirim PERILAKU (timeout, retry, captcha, proxy, browser), bukan siapa
 * dirinya. Daftar ini dipakai `ambilWorkerConfigTerkini()` untuk memastikan
 * nilai dari `process.env` TIDAK PERNAH dipakai menimpa milik worker.
 */
const KUNCI_IDENTITAS_WORKER = [
  'WORKER_ID',
  'WORKER_MAX_THREADS',
  'WORKER_MAX_ACTIVE_BROWSERS',
  'MAX_ACTIVE_BROWSERS',
  'BROWSER_LAUNCH_CONCURRENCY',
  'MAX_THREAD'
];

/**
 * Bangun isi `worker-config` dari process.env SAAT DIPANGGIL.
 *
 * KENAPA FUNGSI (perbaikan 2026-10-16): `workerConfig` di bawah adalah objek
 * yang dievaluasi SEKALI saat modul dimuat. Setelan global (auto solve captcha)
 * dimuat app.js dari database secara ASINKRON — kadang setelah worker pertama
 * terhubung. Akibatnya push-ulang bisa membawa nilai lama/kosong, worker
 * melaporkan "17 kunci pengatur TIDAK diterima dari main", dan pemrosesan
 * kembali memakai .env lokal RDP (captcha tetap diselesaikan padahal tombol web
 * sudah OFF — laporan Arkan proses 1ba16d).
 *
 * ⚠️ Batasnya: HANYA kunci yang sudah ada di daftar `workerConfig`. Kalau
 * `process.env` punya kunci di luar daftar itu (mis. WORKER_ID), nilainya TIDAK
 * ikut — lihat `KUNCI_IDENTITAS_WORKER`.
 */
function ambilWorkerConfigTerkini() {
  const isi = { ...workerConfig };
  for (const [kunci, nilaiLama] of Object.entries(isi)) {
    if (nilaiLama === undefined || nilaiLama === null || nilaiLama === '') continue;
    // Kunci identitas mesin TIDAK diambil dari process.env server utama.
    if (KUNCI_IDENTITAS_WORKER.includes(kunci)) continue;
    const dariEnv = process.env[kunci];
    if (dariEnv !== undefined && dariEnv !== null && dariEnv !== '') isi[kunci] = dariEnv;
  }
  // Buang juga kalau daftar dasar `workerConfig` ternyata memuatnya (jaga-jaga:
  // satu kunci baru ditambahkan di masa depan lalu lupa diperiksa).
  for (const kunci of KUNCI_IDENTITAS_WORKER) delete isi[kunci];
  // Kunci boolean WAJIB dikirim eksplisit 'true'/'false' — jangan pernah
  // mentransfer process.env mentah (bisa undefined → worker memakai .env lokal).
  const nilaiCaptcha = String(process.env.AUTO_SOLVE_CAPTCHA || '').toLowerCase();
  isi.AUTO_SOLVE_CAPTCHA = ['false', '0', 'off'].includes(nilaiCaptcha) ? 'false' : 'true';
  return isi;
}

/**
 * Kirim ULANG setelan ke SEMUA worker yang SEDANG terhubung.
 *
 * KENAPA ADA (permintaan Arkan 2026-10-09, opsi B):
 *   `worker-config` hanya dikirim saat worker CONNECT — sifatnya snapshot, bukan
 *   siaran. Akibatnya setelan yang diubah dari web TIDAK sampai ke worker yang
 *   sudah berjalan, dan gejalanya menyesatkan (pernah kejadian: mematikan auto
 *   solve captcha di web, worker tetap menyala).
 *
 *   Sebelumnya jalur push-ulang dibuat khusus dan hanya mengirim SATU kunci
 *   (AUTO_SOLVE_CAPTCHA), ditulis terpisah dari daftar workerConfig — cara yang
 *   pasti membuat dua daftar menyimpang. Sekarang keduanya memakai daftar yang
 *   SAMA.
 *
 * @param {object} [tambahan] kunci tambahan di luar daftar bawaan
 * @returns {{jumlah:number, daftar:string[]}} worker yang menerima
 */
function pushConfigKeWorker(tambahan = null) {
  const hasil = { jumlah: 0, daftar: [] };
  // Baca LANGSUNG dari global (app.js yang menaruhnya) — jangan require('../app').
  const reg = global.__hermesWorkerRegistry;
  if (!reg || !reg.workers || reg.workers.size === 0) {
    console.log('[worker-config push] tidak ada worker terhubung');
    return hasil;
  }
  // ==========================================================================
  // BUANG KUNCI BERNILAI KOSONG (perbaikan 2026-10-15)
  //
  // Dulu `workerConfig` dikirim apa adanya, termasuk kunci yang nilainya
  // undefined. Di sisi worker semuanya DILEWATI tanpa satu pun pesan — jadi
  // setelan yang gagal sampai tidak bisa dibedakan dari setelan yang memang
  // sama dengan .env lokal. Inilah yang membuat bug "captcha di nyalain tapi
  // worker tidak menyelesaikan captcha" sulit ditemukan.
  //
  // Sekarang kunci kosong DIBUANG DI SINI dan dicatat, sehingga:
  //   - worker menerima daftar kunci yang benar-benar bermakna;
  //   - log main langsung menunjukkan kunci mana yang tidak punya nilai;
  //   - worker.js bisa melaporkan kunci pengatur yang TIDAK diterima.
  // ==========================================================================
  const gabung = tambahan ? { ...workerConfig, ...tambahan } : ambilWorkerConfigTerkini();
  const isi = {};
  const dibuang = [];
  for (const [k, v] of Object.entries(gabung)) {
    // `false` dan `0` adalah nilai SAH (mis. TIMEOUT_RETRY_LIMIT=0 mematikan
    // retry) — jangan pernah dibuang. Hanya null/undefined/'' yang dibuang.
    if (v === undefined || v === null || v === '') { dibuang.push(k); continue; }
    isi[k] = v;
  }
  if (dibuang.length) {
    console.log(`[worker-config push] ${dibuang.length} kunci dibuang karena bernilai kosong: ${dibuang.join(', ')}`);
  }
  for (const [id, w] of reg.workers.entries()) {
    try {
      if (w && w.socket && typeof w.socket.emit === 'function') {
        w.socket.emit('worker-config', isi);
        hasil.jumlah++;
        hasil.daftar.push(id);
      }
    } catch (e) {
      console.log(`[worker-config push] gagal ke ${id}: ${e.message}`);
    }
  }
  console.log(`[worker-config push] dikirim ke ${hasil.jumlah} worker: ${hasil.daftar.join(', ') || '-'} (${Object.keys(isi).length} kunci)`);
  return hasil;
}

// Dipakai controller (mis. saat setelan global diubah dari web).
global.__hermesPushWorkerConfig = pushConfigKeWorker;

io.on('connection', (socket) => {
  // Remote worker connection
  if (socket.handshake.auth?.secret === WORKER_SECRET) {
    socket.on('worker-register', ({ workerId, maxCapacity, activeThreads }) => {
      // ====================================================================
      // TOLAK ID WORKER YANG BERTABRAKAN (perbaikan 2026-10-15)
      //
      // BUG NYATA (Arkan): "jangan sampe putus putus worker nya, kenapa? apakah
      // karena id worker nya sama semua? 'rdp2'" — BENAR.
      //
      // `WorkerRegistry` memakai workerId sebagai KEY, jadi 5 RDP ber-ID sama
      // hanya menyisakan 1 entri. Kalau tetap didaftarkan, socket baru MENIMPA
      // socket lama secara diam-diam: node sehat kehilangan slotnya dan
      // tampak "putus-putus" padahal koneksinya baik.
      //
      // Sekarang pendaftaran yang bertabrakan DITOLAK dan worker diberi tahu
      // supaya memakai WORKER_ID berbeda. Perhatikan: kalau socket lama SUDAH
      // MATI (worker restart), penggantian tetap diizinkan — itu kasus normal.
      // ====================================================================
      const hasilDaftar = workerRegistry.register(socket, workerId, maxCapacity);
      if (hasilDaftar && hasilDaftar.ok === false) {
        console.log(`[App] ⛔ pendaftaran worker DITOLAK: ${workerId} (${hasilDaftar.alasan}) — worker harus memakai WORKER_ID lain`);
        socket.emit('worker-id-ditolak', {
          workerId,
          alasan: hasilDaftar.alasan,
          pesan: `WORKER_ID "${workerId}" sudah dipakai node lain yang masih hidup. ` +
                 `Setiap RDP wajib punya WORKER_ID berbeda — ubah WORKER_ID di .env RDP ini lalu jalankan ulang.`
        });
        return;
      }
      if (Number.isFinite(parseInt(activeThreads, 10))) {
        workerRegistry.updateThreads(workerId, parseInt(activeThreads, 10));
      }
      socket.workerId = workerId;
      console.log(`[App] Worker registered: ${workerId} (max ${maxCapacity} thread)`);

      // FIX (2026-09-26): beri tahu SmartDispatcher bahwa ada node baru.
      // Tanpa ini, process yang sudah berjalan (mis. hasil RECOVERY) tidak akan
      // membagi task ke RDP yang baru tersambung sampai process berikutnya.
      try { globalQueueManager.notifyThreadUpdate(workerId, parseInt(activeThreads, 10) || 0); } catch (_) {}
      console.log(`[App] Worker ${workerId} dilaporkan ke dispatcher (process berjalan akan ikut memakai slotnya)`);

      // Push main server config so worker inherits all settings
      // Kirim setelan lengkap saat worker mendaftar.
      // Daftarnya dari blok workerConfig di atas — satu sumber, dipakai juga
      // oleh jalur push-ulang saat setelan diubah dari web.
      //
      // BUG NYATA (2026-10-16, laporan Arkan proses 1ba16d): worker terhubung
      // BERKALI-KALI (transport close lalu reconnect). Push pertama mengirim 59
      // kunci, push berikutnya hanya 1 kunci (AUTO_SOLVE_CAPTCHA) — sisanya
      // dilaporkan "17 kunci pengatur TIDAK diterima dari main". Karena setelan
      // captcha global dimuat app.js dari DB secara ASINKRON, push-ulang yang
      // terjadi sebelum setelan selesai dimuat mengirimkan keadaan lama dan
      // worker kembali memakai .env lokalnya (captcha tetap diselesaikan walau
      // tombol di web sudah OFF). Sekarang setiap worker SELALU menerima
      // `workerConfig` TERBARU hasil `pushConfigKeWorker()` (yang membaca
      // process.env saat dipanggil, bukan saat modul dimuat).
      try {
        const terbaru = ambilWorkerConfigTerkini();
        socket.emit('worker-config', terbaru);
        console.log(`[App] Config pushed to worker ${workerId} (${Object.keys(terbaru).length} kunci)`);
      } catch (e) {
        socket.emit('worker-config', workerConfig);
        console.log(`[App] Config pushed to worker ${workerId} (fallback: ${e.message})`);
      }
    });

    // Proxy GQM events from worker to all frontend clients
    socket.on('worker-io-event', ({ workerId, event, args }) => {
      io.emit(event, ...args);
    });

    // Worker real-time thread count
    socket.on('worker-thread-update', ({ workerId, activeThreads }) => {
      const updated = workerRegistry.updateThreads(workerId, activeThreads);
      if (updated === null) return; // worker tidak dikenal (sudah disconnect)
      // Bangunkan SmartDispatcher supaya slot yang baru kosong langsung terisi.
      globalQueueManager.notifyThreadUpdate(workerId, updated);
    });

    // ── SMART DISPATCH (2026-09-26): chunk per-akun lintas RDP ─────────────
    // Satu file upload bisa dikerjakan beberapa RDP sekaligus. Worker
    // melaporkan tiap akun selesai dan tiap chunk selesai.
    socket.on('worker-account-result', (payload) => {
      const { processorId, email, status, passwordChanged, counts } = payload || {};
      if (!processorId) return;

      globalQueueManager.updateProcessorHeartbeat(processorId);
      if (counts && counts.processed !== undefined) {
        globalQueueManager.updateProcessorStats(processorId, {
          remoteProcessedCount: counts.processed,
          remoteSuccessCount: counts.success,
          remoteFailedCount: counts.failed
        });
      }

      // ==================================================================
      // BREAKDOWN DARI WORKER (permintaan Arkan 2026-09-30).
      //
      // Sebelumnya main hanya menerima angka mentah (processed/success/failed),
      // sehingga kategori kegagalan dari worker TIDAK masuk breakdown website.
      // Sekarang pesannya diklasifikasikan dengan aturan yang SAMA seperti jalur
      // lokal, lalu penghitungnya dinaikkan.
      // ==================================================================
      // ==================================================================
      // SUKSES PER AKUN DARI WORKER (perbaikan 2026-10-09).
      //
      // BUG NYATA (tertemu di test_smart_pembagi): "success total = 0"
      // padahal RDP2 menyelesaikan 88 akun. Penyebabnya `stats.success` hanya
      // dinaikkan SEKALI di akhir chunk (SmartDispatcher), sedangkan per akun
      // hanya menaikkan `remoteSuccessCount` di MEMORI — tidak pernah masuk DB.
      // Akibatnya dashboard menampilkan Success 0 selama proses masih berjalan,
      // dan kalau proses berhenti di tengah (cancel/timeout) angka sukses dari
      // worker HILANG sama sekali.
      //
      // Sekarang sukses dihitung per akun, sama seperti jalur lokal. Penjaga
      // dedup (incrementProcessorStats) memakai email, jadi satu akun tidak
      // mungkin dihitung dua kali walau laporannya berulang.
      // ==================================================================
      if (status === 'success') {
        try {
          // ================================================================
          // CATAT SUKSES (angka + EMAIL) — perbaikan 2026-10-15.
          //
          // BUG NYATA (Arkan): "success count nya selalu lebih 1 padahal di list
          // email gk begitu". Laporan 9f09e6: Success 4, daftar cuma 3.
          //
          // Dulu di sini hanya penghitung yang dinaikkan; EMAIL-nya tidak pernah
          // dicatat. Akun yang dikerjakan RDP menambah kotak "Success" tapi
          // tidak muncul di "Success Results" — dan karena Arkan memakai 5 RDP,
          // hampir semua sukses datang dari worker sementara daftarnya kosong.
          //
          // Sekarang satu fungsi bersama: menaikkan angka dan mencatat email
          // tidak bisa lagi terpisah. Dipakai juga oleh jalur lokal.
          // ================================================================
          // tanpa `await`: handler socket ini BUKAN async, dan tidak boleh
          // menahan event loop. Kegagalannya ditangkap .catch di bawah supaya
          // tidak jadi unhandled rejection.
          globalQueueManager.catatSukses(processorId, email)
            .catch(e => console.log(`[App] gagal mencatat sukses worker ${email}: ${e.message}`));
        } catch (e) {
          console.log(`[App] gagal mencatat sukses worker ${email}: ${e.message}`);
        }
      }

      if (status === 'failed' && payload.message) {
        try {
          // ============================================================
          // ATURAN KLASIFIKASI DIPINDAH KE SATU TEMPAT (2026-10-09).
          //
          // Dulu daftar if/else ini DITULIS ULANG di sini dan menyimpang dari
          // jalur lokal (GlobalQueueManager.updateStats). Akibatnya
          // `account_deleted`, `account_disabled`, dan
          // `challenge_login_account_rejected` dikenali jalur lokal tetapi
          // TIDAK di sini — hasil worker jatuh ke "Kegagalan Lain" dan
          // breakdown tidak sinkron dengan Failed (keluhan Arkan: process
          // ab6ba6).
          //
          // Sekarang keduanya memakai GlobalQueueManager.klasifikasiGagal().
          // Menambah kategori baru cukup di SATU tempat.
          // ============================================================
          // ================================================================
          // CATAT GAGAL — satu pintu (perbaikan 2026-10-15).
          //
          // BUG NYATA (Arkan, laporan 98f7f0): Total 28, Processed 5, Failed 5,
          // padahal kategori total 22 + Skipped 6 = 28 (semua akun sebenarnya
          // terhitung). Penyebabnya kesalahanku sendiri: waktu membuang
          // kenaikan BORONGAN di SmartDispatcher (penyebab "6 dari 3"),
          // stats.processed & stats.failed untuk akun gagal WORKER ikut hilang.
          // Sukses punya catatSukses(), gagal tidak punya padanannya.
          //
          // Sekarang satu fungsi catatGagal(): counter (processed/failed/
          // kategori/accountFailed/remaining) + daftar (failedEmails,
          // processedEmails) + failedReasons, dan dedup per email.
          // ================================================================
          const klas = globalQueueManager.klasifikasiGagal(payload.message);
          globalQueueManager.catatGagal(processorId, email, klas, payload.message)
            .catch(e => console.log(`[App] gagal mencatat kegagalan ${email}: ${e.message}`));
        } catch (e) {
          console.log(`[App] gagal mengklasifikasi hasil worker: ${e.message}`);
        }
      }

      // ==================================================================
      // SKIPPED: masuk proses TERHITUNG (permintaan Arkan 2026-10-15):
      // "yg skipped in db masuk processed lah harusnya" — jalur lokal sudah
      // menghitung skipped di stats.processed, jalur worker BELUM. Sekarang
      // disamakan. Skipped juga tidak masuk failed.
      // ==================================================================
      if (status === 'skipped') {
        try {
          globalQueueManager.incrementProcessorStats(processorId, {
            'stats.processed': 1,
            'stats.skipped': 1,
            accountRemaining: -1,
            'stats.remaining': -1
          }, email);
        } catch (_) {}
      }

      // Teruskan ke frontend (dashboard) supaya progres lintas RDP terlihat.
      io.emit('processor-log', {
        processorId,
        message: `${status === 'success' ? '✓' : status === 'skipped' ? '⏭️' : '✗'} [${payload.workerId}] ${email}${passwordChanged ? ' (password changed)' : ''}`,
        type: status === 'success' ? 'info' : 'warning',
        timestamp: new Date()
      });
    });

    // ==========================================================================
    // AKUN DITUNDA WORKER — DIKEMBALIKAN KE ANTREAN (tanpa gembok, 2026-10-16)
    //
    // Gembok DB sudah DIBUANG. Dedup sekarang di TITIK ASSIGNMENT main server
    // (`gqm.processingAccounts` + `SmartScheduler.plan()`): satu email hanya
    // berada di SATU chunk pada satu waktu. Karena itu kejadian "akun ditunda
    // karena diperebutkan" seharusnya tidak muncul lagi — pembagian sudah
    // memastikan tidak ada dua node menerima email yang sama.
    //
    // Handler ini tetap dipertahankan sebagai jalur pengaman: kalau worker
    // memang tidak bisa mengerjakan akun (mis. thread dibatalkan), akun
    // dikembalikan ke sisa-beban proses supaya dijadwalkan ulang — TIDAK dicap
    // skipped, karena belum pernah dikerjakan siapa pun.
    // ==========================================================================
    socket.on('worker-account-requeue', (payload = {}) => {
      const { processorId, email, alasan } = payload;
      if (!processorId || !email) return;
      globalQueueManager.updateProcessorHeartbeat(processorId);

      globalQueueManager.kembalikanAkunKeAntrean(processorId, email, alasan)
        .then(() => {
          io.emit('processor-log', {
            processorId, message: `↩️ [${payload.workerId || 'worker'}] ${email} dikembalikan ke antrean (${alasan || 'tidak bisa dikerjakan'}) — akan dijadwalkan ulang`,
            type: 'info', timestamp: new Date()
          });
        })
        .catch(() => {});
    });

    socket.on('worker-chunk-canceled', (payload) => {
      // Worker mengonfirmasi TIDAK ada chunk aktif untuk processor itu
      // (sinyal batal datang setelah pekerjaan selesai — race normal).
      // Tanpa ini, main akan mengirim sinyal batal berulang tiap 5 detik.
      const { workerId, processorId, note } = payload || {};
      if (processorId) {
        globalQueueManager.updateProcessorHeartbeat(processorId);
        io.emit('processor-log', {
          processorId,
          message: `ℹ️ [${workerId}] batal diakui: ${note || 'tidak ada chunk aktif'}`,
          type: 'info',
          timestamp: new Date()
        });
      }
    });

    socket.on('worker-chunk-complete', async (payload) => {
      try {
        const { workerId, processorId, chunkId } = payload || {};
        if (workerId) workerRegistry.jobComplete(workerId, processorId);

        // Kalau chunk ini sedang ditunggu SmartDispatcher, biarkan dia yang
        // menyelesaikan promise + menulis hasil ke DB (sekali saja, pemilik chunk).
        // Kalau tidak ada yang menunggu (mis. job level lama), catat di sini.
        if (chunkId && globalQueueManager.hasPendingChunk(chunkId)) {
          globalQueueManager.resolvePendingChunk(chunkId, payload);
        } else {
          const { applyRemoteChunkResult } = require('./services/SmartDispatcher');
          await applyRemoteChunkResult(globalQueueManager, payload);
        }
      } catch (err) {
        console.error('[App] worker-chunk-complete error:', err.message);
      }
    });

    // Worker finished a job
    socket.on('worker-job-complete', ({ workerId, processorId, success, error, successData, changePassword }) => {
      workerRegistry.jobComplete(workerId, processorId);
      globalQueueManager.onRemoteJobComplete(processorId, successData, changePassword);
      if (!success) {
        console.error(`[App] Worker ${workerId} failed job ${processorId}: ${error}`);
      } else if (successData && successData.length > 0) {
        console.log(`[App] Worker ${workerId} completed job ${processorId} with ${successData.length} success accounts`);
      }
    });

    // Worker forwarded an upload from its web interface
    socket.on('worker-upload', async ({ workerId, userId, username, fileName, accounts, options }, callback) => {
      try {
        console.log(`[App] Received upload from worker ${workerId}: ${fileName} (user: ${username})`);
        
        // Validate accounts array (worker already parsed the file)
        if (!Array.isArray(accounts) || accounts.length === 0) {
          const error = 'No valid accounts found in file';
          console.error(`[App] ${error}`);
          if (callback) callback({ error });
          return;
        }

        // Get proxy from proxy_source if present, otherwise fallback to proxy.txt
        let proxyText = '';
        try {
          const { loadProxyText } = require('./utils/proxy_source');
          proxyText = await loadProxyText();
          if (!proxyText) console.warn('[App] proxy_source mengembalikan daftar kosong');
        } catch (proxyError) {
          try {
            const fsSync = require('fs');
            const pathSync = require('path');
            const proxyFilePath = pathSync.join(__dirname, 'proxy.txt');
            if (fsSync.existsSync(proxyFilePath)) {
              proxyText = fsSync.readFileSync(proxyFilePath, 'utf8').trim();
            }
          } catch (fallbackErr) {
            console.error(`[App] Gagal memuat proxy: ${fallbackErr.message}`);
          }
        }

        // Add proxy to options
        options.proxy = proxyText;

        // Enqueue command (round-robin will decide where to process)
        const processorId = await globalQueueManager.enqueueCommand(
          accounts,
          options,
          userId,
          username,
          fileName
        );

        console.log(`[App] Upload from worker ${workerId} queued as ${processorId} (${accounts.length} accounts)`);
        
        // Send acknowledgement back to worker
        if (callback) {
          callback({ 
            processorId,
            message: 'Upload queued successfully' 
          });
        }

      } catch (error) {
        console.error(`[App] Error processing worker upload:`, error);
        if (callback) callback({ error: error.message });
      }
    });

    // Worker forwarded a cancel request
    socket.on('worker-cancel-process', async ({ workerId, processorId, userId }) => {
      try {
        console.log(`[App] Received cancel request from worker ${workerId}: ${processorId}`);
        
        // Verify ownership
        const Process = require('./models/Process');
        const process = await Process.findOne({ processorId });
        
        if (!process) {
          socket.emit('worker-cancel-error', { error: 'Process not found' });
          return;
        }
        
        if (process.userId.toString() !== userId) {
          socket.emit('worker-cancel-error', { error: 'Unauthorized' });
          return;
        }

        // Cancel the process
        const canceled = globalQueueManager.cancelTask(processorId);
        
        if (canceled) {
          console.log(`[App] Process ${processorId} canceled (requested by worker ${workerId})`);
          socket.emit('worker-cancel-success', { processorId });
        } else {
          socket.emit('worker-cancel-error', { error: 'Process not found or already completed' });
        }

      } catch (error) {
        console.error(`[App] Error canceling process:`, error);
        socket.emit('worker-cancel-error', { error: error.message });
      }
    });

    socket.on('disconnect', async () => {
      if (!socket.workerId) return;
      const workerId = socket.workerId;
      workerRegistry.unregister(workerId);

      // ====================================================================
      // LEPASKAN CHUNK YANG SEDANG DIKERJAKAN NODE INI (perbaikan 2026-10-15)
      //
      // BUG NYATA (Arkan): "putus putus ke main server dan tidak menjalankan
      // tugas". Worker putus lalu tersambung lagi dalam 3 detik, tetapi tugas
      // tidak jalan lagi.
      //
      // Chunk milik worker yang terputus tetap tertahan di `pendingChunks`
      // sampai `REMOTE_CHUNK_TIMEOUT_MS` (bawaan 45 MENIT). Selama itu akun di
      // chunk tersebut tidak pernah dilaporkan tuntas dan slotnya tidak bisa
      // dipakai lagi — proses tampak berjalan padahal tidak ada yang dikerjakan.
      // Worker yang tersambung ulang juga tidak bisa melanjutkan chunk lamanya.
      //
      // Sekarang chunk-nya dilepas SEGERA. Akun yang belum tuntas akan dibagi
      // ulang oleh pembagian berikutnya.
      // ====================================================================
      // SUMBER INSTANCE: `app.get('globalQueueManager')` — instance yang SAMA
      // dengan yang dipakai controller (didaftarkan di `app.set`, baris ~56).
      //
      // CATATAN: sebelumnya sempat ditulis `global.__hermesGlobalQueueManager`,
      // tetapi nama itu TIDAK PERNAH didaftarkan di mana pun (sudah dicek di
      // seluruh repo). Akibatnya perbaikannya diam-diam tidak pernah jalan.
      // Pakai `app.get(...)` supaya benar-benar instance yang hidup.
      try {
        const gqm = app.get('globalQueueManager');
        if (gqm && typeof gqm.releasePendingChunksForNode === 'function') {
          const dilepas = gqm.releasePendingChunksForNode(workerId, 'worker-disconnect');
          if (dilepas > 0) {
            console.log(`[App] worker ${workerId} terputus — ${dilepas} chunk dilepas supaya akunnya dibagi ulang`);
          }
        }
      } catch (e) {
        console.error(`[App] gagal melepas chunk worker ${workerId}:`, e.message);
      }

      // ====================================================================
      // (TIDAK ADA PELEPASAN GEMBOK DI SINI — gembok DB sudah dibuang)
      //
      // Sebelumnya blok ini melepas `processing_locks` milik worker yang
      // terputus. Itu hanya menambal gejala: akar masalahnya adalah gembok
      // memang menahan pekerjaan SETELAH pembagian dibuat, jadi setiap kali
      // tebakannya salah ia berubah jadi penghambat (chunk dilepas tapi gembok
      // tertinggal → semua node ditolak sampai TTL 30 menit → "stay processing").
      //
      // 2026-10-16 (keputusan Arkan): gembok DIBUANG. Dedup dijaga di TITIK
      // ASSIGNMENT lewat `gqm.processingAccounts` + `SmartScheduler.plan()` —
      // satu email hanya ada di SATU chunk pada satu waktu. Lihat
      // `releasePendingChunksForNode()` di atas: chunk worker yang terputus
      // tetap dilepas, dan akunnya dibagi ulang tanpa hambatan.
      // ====================================================================
    });

    return; // Don't handle this socket as a screening client
  }

  console.log('Admin connected to screening');
});

// ── Pemeliharaan folder profiles (profileCleaner) ───────────────────────────
// Dua lapis:
//   1) tiap akun: profile dihapus tepat setelah browser ditutup (di
//      account_processor_bot, tahan-gagal: proses zombie dimatikan dulu).
//   2) sweep berkala: membersihkan sisa dari run yang mati mendadak / gagal hapus.
// Folder yang MASIH dipakai proses tidak pernah dihapus, jadi aman saat produksi.
const pathModule = require('path');
const PROFILE_ROOT = pathModule.join(__dirname, 'profiles');
const PROFILE_SWEEP_INTERVAL_MS = Math.max(60000, parseInt(process.env.PROFILE_SWEEP_INTERVAL_MS, 10) || 30 * 60 * 1000);
const PROFILE_RETENTION_MS = Math.max(600000, parseInt(process.env.PROFILE_RETENTION_HOURS, 10) * 3600000 || 6 * 3600000);

async function sweepProfiles(reason = 'periodic') {
  try {
    const { pruneStaleProfiles } = require('./helpers/profileCleaner');
    const keep = [];  // nama folder yang tidak boleh dihapus (mis. '_cloaktest')
    const s = await pruneStaleProfiles({
      root: PROFILE_ROOT,
      retentionMs: PROFILE_RETENTION_MS,
      keep,
      onLog: (m) => console.log(`[ProfileSweep] ${m}`)
    });
    console.log(`[ProfileSweep] (${reason}) dipindai=${s.scanned} dihapus=${s.deleted} masih-dipakai=${s.skippedBusy} masih-baru=${s.skippedFresh} gagal=${s.failed}`);
    return s;
  } catch (err) {
    console.error(`[ProfileSweep] gagal: ${err.message}`);
    return null;
  }
}

// Endpoint manual untuk admin: lihat status / jalankan sweep
app.get('/api/profiles/status', (req, res) => {
  const secret = req.query.secret || req.headers['x-worker-secret'];
  if (secret !== WORKER_SECRET) return res.status(403).json({ error: 'Unauthorized' });
  (async () => {
    try {
      const { listProfileDirs } = require('./helpers/profileCleaner');
      const dirs = await listProfileDirs(PROFILE_ROOT);
      const now = Date.now();
      const stale = dirs.filter(d => now - d.mtimeMs > PROFILE_RETENTION_MS);
      res.json({
        success: true,
        root: PROFILE_ROOT,
        total: dirs.length,
        stale: stale.length,
        retentionHours: PROFILE_RETENTION_MS / 3600000,
        sweepIntervalMs: PROFILE_SWEEP_INTERVAL_MS,
        oldest: dirs
          .slice()
          .sort((a, b) => a.mtimeMs - b.mtimeMs)
          .slice(0, 10)
          .map(d => ({ name: d.name, ageHours: +((now - d.mtimeMs) / 3600000).toFixed(1) })),
        staleNames: stale.slice(0, 50).map(d => d.name)
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  })();
});

app.post('/api/profiles/sweep', (req, res) => {
  const secret = req.query.secret || req.headers['x-worker-secret'];
  if (secret !== WORKER_SECRET) return res.status(403).json({ error: 'Unauthorized' });
  sweepProfiles('manual').then(s => res.json({ success: !!s, summary: s }));
});

// ── Daftar email SUDAH CONNECTED (POST-only, permintaan Arkan 2026-09-29) ───
// HANYA POST yang menghasilkan daftar. Method lain dibalas 405 dengan tegas
// (bukan dibiarkan melihat data). Sengaja tidak didaftarkan sebagai GET supaya
// endpoint ini tidak bisa dibuka lewat URL/browser biasa atau ter-cache.
// Isinya daftar email akun — tidak ditulis ke console log.
try {
  const { listAlreadyConnected } = require('./controllers/alreadyConnectedController');
  app.all('/api/already-connected',
    express.json(),
    express.urlencoded({ extended: true }),
    listAlreadyConnected
  );
} catch (err) {
  console.warn(`[App] Optional controller alreadyConnectedController not loaded: ${err.message}`);
}

// ── Cluster status (smart pembagi) ─────────────────────────────────────────
app.get('/api/cluster/status', (req, res) => {
  const secret = req.query.secret || req.headers['x-worker-secret'];
  if (secret !== WORKER_SECRET) return res.status(403).json({ error: 'Unauthorized' });
  try {
    res.json({ success: true, cluster: globalQueueManager.getClusterStatus() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Code Sync Endpoint (for remote workers to download latest code) ────────
//
// DIPERBAIKI 2026-09-29: endpoint ini SELALU gagal 500 sebelumnya.
// Penyebab: `archiver` v8 mengubah API-nya jadi ESM (`export class ZipArchive`),
// sementara kode ini memanggilnya dengan gaya lama `archiver('zip', ...)` →
// "TypeError: archiver is not a function" → worker TIDAK PERNAH bisa sinkron kode.
//
// Sekarang memakai ZIP BAWAAN Windows (Compress-Archive / tar), jadi tidak
// bergantung pada paket yang API-nya berubah. Jalur archiver tetap ada sebagai
// cadangan kalau lingkungannya bukan Windows.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

// Daftar berkas/folder yang TIDAK boleh ikut (rahasia & berat).
const SYNC_EXCLUDE_DIRS = [
  'node_modules', '.git', 'profiles', 'uploads', 'manual-chrome-profile',
  'docs', 'scripts', 'backups', 'data', 'email_folder', 'tools',
  'AppData', '$RECYCLE.BIN', 'System Volume Information'
];
const SYNC_EXCLUDE_EXT = ['.log', '.bat', '.md', '.7z', '.rar', '.zip'];
// Setelan GLOBAL (auto solve captcha) — dibaca saat boot dan dikirim ke worker.
(async () => {
  try {
    const { getSystemSettings, terapkanKeEnv } = require('./utils/systemSettings');
    const s = await getSystemSettings();
    terapkanKeEnv(s);
    console.log(`[GlobalSettings] Auto solve captcha: ${s.autoSolveCaptcha ? 'ON' : 'OFF'}`);
  } catch (e) {
    console.log(`[GlobalSettings] gagal memuat (${e.message}) — memakai bawaan .env`);
  }
})();

const SYNC_EXCLUDE_FILES = ['proxy.txt', 'settings.json', 'deploy_key', 'deploy_key.pub',
  'bypass_db_export.json', 'tunnel.exe'];

/** Kumpulkan daftar berkas yang boleh dikirim, relatif terhadap projectRoot. */
function kumpulkanBerkas(projectRoot, base = '', out = []) {
  const dir = path.join(projectRoot, base);
  let isi = [];
  try { isi = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const ent of isi) {
    const rel = base ? `${base}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      if (SYNC_EXCLUDE_DIRS.includes(ent.name)) continue;
      if (ent.name.startsWith('_bak')) continue;
      kumpulkanBerkas(projectRoot, rel, out);
    } else {
      if (SYNC_EXCLUDE_FILES.includes(ent.name)) continue;
      if (ent.name.startsWith('.env')) continue;
      if (ent.name.startsWith('direct-test-result-')) continue;
      if (ent.name.startsWith('getloginurl-private-results-')) continue;
      if (ent.name.startsWith('test-') && ent.name.endsWith('-results.json')) continue;
      if (SYNC_EXCLUDE_EXT.includes(path.extname(ent.name))) continue;
      if (ent.name.includes('.bak_') || ent.name.includes('.bak-') || ent.name.includes('.backup-')) continue;
      out.push(rel);
    }
  }
  return out;
}

const serveCodeSync = (req, res) => {
  const secret = req.query.secret || req.headers['x-worker-secret'];
  if (secret !== WORKER_SECRET) return res.status(403).json({ error: 'Unauthorized' });

  console.log('[Sync] Worker requested code sync download');

  const projectRoot = __dirname;
  const daftar = kumpulkanBerkas(projectRoot);
  if (!daftar.length) return res.status(500).json({ error: 'tidak ada berkas untuk dikirim' });

  // Windows: Compress-Archive dari folder STAGING.
  //
  // KENAPA STAGING: `Compress-Archive -LiteralPath <daftar file>` menyimpan
  // berkas dengan NAMA SAJA (struktur folder hilang) → `utils/database.js`
  // mendarat jadi `database.js` di root. Kode yang diekstrak jadi kacau.
  // Solusinya: salin dulu ke folder staging DENGAN struktur yang sama, lalu
  // kompres isi staging (`staging\*`) — struktur folder ikut terbawa.
  if (process.platform === 'win32') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
    const stage = path.join(tmpDir, 'stage');
    const outZip = path.join(tmpDir, 'project-sync.zip');

    try {
      for (const rel of daftar) {
        const src = path.join(projectRoot, rel.replace(/\//g, path.sep));
        const dst = path.join(stage, rel.replace(/\//g, path.sep));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
      }
    } catch (e) {
      console.error('[Sync] staging gagal:', String(e.message).slice(0, 200));
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      return res.status(500).json({ error: 'gagal menyiapkan berkas' });
    }

    const ps = `Compress-Archive -Path '${path.join(stage, '*').replace(/'/g, "''")}' -DestinationPath '${outZip.replace(/'/g, "''")}' -CompressionLevel Optimal -Force`;
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'pipe', timeout: 300000 });
    } catch (e) {
      console.error('[Sync] Compress-Archive gagal:', String(e.message).slice(0, 200));
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      return res.status(500).json({ error: 'gagal membuat arsip' });
    }

    res.attachment('project-sync.zip');
    const stream = fs.createReadStream(outZip);
    stream.pipe(res);
    stream.on('close', () => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      console.log(`[Sync] selesai — ${daftar.length} berkas dikirim`);
    });
    stream.on('error', (err) => {
      console.error('[Sync] stream error:', err.message);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      if (!res.headersSent) res.status(500).json({ error: 'gagal mengirim arsip' });
    });
    return;
  }

  // Non-Windows: kirim sebagai tar (tar bawaan OS).
  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
    const outTar = path.join(tmpDir, 'project-sync.tar');
    execFileSync('tar', ['-cf', outTar, '-C', projectRoot, ...daftar], { stdio: 'pipe', timeout: 180000 });
    res.attachment('project-sync.tar');
    const stream = fs.createReadStream(outTar);
    stream.pipe(res);
    stream.on('close', () => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      console.log(`[Sync] selesai — ${daftar.length} berkas dikirim`);
    });
  } catch (e) {
    console.error('[Sync] tar gagal:', String(e.message).slice(0, 200));
    if (!res.headersSent) res.status(500).json({ error: 'gagal membuat arsip' });
  }
};

// Worker sync: URL lama (/api/sync/download) tetap dilayani + alias pendek.
app.get('/api/sync/download', serveCodeSync);
app.get('/sync/download', serveCodeSync);

server.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);

  // Refresh token Growtopia tiap 5 jam (TOKEN_REFRESH_HOURS untuk ubah).
  try {
    require("./services/tokenRefresher").scheduleTokenRefresher();
  } catch (e) {
    console.log(`[token-refresh] tidak aktif: ${e.message}`);
  }
  console.log(`Default admin: username=${process.env.ADMIN_USERNAME || 'arkandanzan'}, password=*******`);
  
  // Demo browser test for RDP visibility verification
  if (process.env.DEMO_BROWSER === 'true') {
    console.log('\n🧪 DEMO_BROWSER mode: Testing browser visibility...');
    try {
      const { chromium } = require('playwright');
      const demoOptions = {
        headless: false,
        // --no-sandbox dihapus (permintaan Arkan 2026-10-02)
        args: ['--start-maximized']
      };
      
      if (process.env.PLAYWRIGHT_USE_SYSTEM_CHROME === 'true' || (process.platform === 'win32' && process.env.PLAYWRIGHT_USE_SYSTEM_CHROME !== 'false')) {
        demoOptions.channel = process.env.PLAYWRIGHT_BROWSER_CHANNEL || 'chrome';
      }
      
      const demoBrowser = await chromium.launch(demoOptions);
      const demoContext = await demoBrowser.newContext();
      const demoPage = await demoContext.newPage();
      
      console.log('✅ Demo browser launched successfully');
      console.log('   Keep this window open for 10 seconds to verify visibility on RDP...');
      
      await demoPage.goto('https://www.google.com', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await new Promise(resolve => setTimeout(resolve, 10000));
      
      await demoBrowser.close();
      console.log('✅ Demo browser closed - visibility test completed\n');
    } catch (demoErr) {
      console.error('❌ Demo browser test failed:', demoErr.message);
      console.error('   This indicates a browser visibility issue in your RDP environment.\n');
    }
  }
  
  // Auto-recover incomplete processes after server starts
  console.log('');
  console.log('🔄 Starting auto-recovery system...');
  try {
    await globalQueueManager.recoverIncompleteProcesses();
    console.log('✅ Auto-recovery completed');
  } catch (error) {
    console.error('❌ Auto-recovery failed:', error.message);
  }
  console.log('');

  // Sweep pertama setelah server siap (tunggu 2 menit agar tidak berebut I/O
  // dengan recovery), lalu berkala.
  setTimeout(() => { sweepProfiles('startup'); }, 120000).unref?.();
  const profileSweepTimer = setInterval(() => { sweepProfiles('periodic'); }, PROFILE_SWEEP_INTERVAL_MS);
  profileSweepTimer.unref?.();
  console.log(`🧹 Profile sweep: tiap ${(PROFILE_SWEEP_INTERVAL_MS / 60000).toFixed(0)} menit, retensi ${(PROFILE_RETENTION_MS / 3600000).toFixed(0)} jam (root: ${PROFILE_ROOT})`);

  // PREFLIGHT ENGINE (2026-09-26): gagal jelas di awal, bukan 5× retry per akun.
  // Tanpa ini, node tanpa cloakbrowser tampak "sibuk" (semua slot dipakai retry)
  // padahal nol akun dikerjakan — dan smart pembagi mengalihkan semua task ke
  // RDP lain. Sekarang ditolak di detik pertama dengan pesan yang bisa ditindak.
  try {
    const pf = await require('./helpers/initBrowser').preflightEngine();
    if (pf.ok) {
      console.log(`✅ engine browser siap: ${pf.message}`);
    } else {
      console.error(`❌ ${pf.message}`);
      if (pf.hint) console.error(`   → ${pf.hint}`);
      console.error('   Server berhenti. Perbaiki dulu, lalu jalankan lagi.');
      process.exit(1);
    }
  } catch (err) {
    console.error(`❌ preflight engine error: ${err.message}`);
    process.exit(1);
  }
});

let appShutdownInProgress = false;

// ── JARING PENGAMAN PROSES (2026-09-26) ────────────────────────────────────
// KEJADIAN NYATA: satu akun gagal → cleanup browser menghasilkan
//   "browserContext.unroute: Target page, context or browser has been closed"
// yang jadi unhandledRejection → SELURUH SERVER MATI (Node ≥15 default
// `unhandled-rejections=throw`). Semua thread hilang hanya karena 1 akun.
//
// Sumbernya sudah diperbaiki (unroute/detach kini .catch()), tapi ini tetap
// dipasang sebagai jaring terakhir: lebih baik 1 akun gagal daripada seluruh
// server jatuh. Yang TIDAK dilakukan: menelan error diam-diam — selalu dicatat.
process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  const benign = /Target page, context or browser has been closed|Target closed|browser has been closed|Protocol error|Session closed|has been closed/i.test(msg);
  if (benign) {
    // Wajar: terjadi saat browser ditutup sementara ada operasi async menyusul.
    console.warn(`[App] unhandledRejection (diabaikan, browser sudah ditutup): ${msg}`);
    return;
  }
  console.error(`[App] ⚠️ unhandledRejection: ${msg}`);
  if (reason && reason.stack) console.error(reason.stack.split('\n').slice(0, 6).join('\n'));
});

process.on('uncaughtException', (err) => {
  const msg = err && err.message ? err.message : String(err);
  const benign = /Target page, context or browser has been closed|Target closed|browser has been closed|Protocol error|Session closed/i.test(msg);
  if (benign) {
    console.warn(`[App] uncaughtException (diabaikan, browser sudah ditutup): ${msg}`);
    return;
  }
  console.error(`[App] ❌ uncaughtException: ${msg}`);
  if (err && err.stack) console.error(err.stack.split('\n').slice(0, 8).join('\n'));
  // Jangan exit: server tetap hidup supaya operator bisa membatalkan/merapikan.
  // (Tidak ada state yang bisa "diperbaiki" dengan mematikan seluruh antrean.)
});

async function shutdownApp(reason) {
  if (appShutdownInProgress) return;
  appShutdownInProgress = true;

  console.log(`\n[App] Shutting down (${reason})...`);

  try {
    await globalQueueManager.shutdown(reason);
  } catch (err) {
    console.error(`[App] Cleanup error: ${err.message}`);
  }

  try {
    await new Promise((resolve) => io.close(resolve));
  } catch (_) {}

  await new Promise((resolve) => {
    server.close(() => {
      console.log('[App] Closed');
      resolve();
    });
  });

  process.exit(0);
}

process.once('SIGTERM', () => shutdownApp('SIGTERM'));
process.once('SIGINT', () => shutdownApp('SIGINT'));