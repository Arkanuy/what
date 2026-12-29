/**
 * WorkerRuntime — sisi RDP pembantu.
 *
 * Menerima CHUNK akun dari main server, mengerjakannya dengan batas thread
 * sendiri (WORKER_MAX_THREADS), lalu melaporkan progres + hasil per akun.
 *
 * ============================================================================
 * PENTING (fix 2026-09-26):
 * Sebelumnya modul ini memakai `services/ThreadManager`, yang di dalamnya
 * memanggil `utils/loginGoogle` — HANYA login Google. Akibatnya akun yang
 * dikerjakan RDP2 dilaporkan "sukses" TANPA bypass Growtopia dan TANPA token
 * tersimpan (loginGoogle.js tidak menyentuh bypassAccount/insertOrUpdate sama
 * sekali). Diam-diam hasilnya hilang sambil statistik tetap naik.
 *
 * Sekarang worker memanggil fungsi yang SAMA dengan RDP utama:
 * `utils/account_processor_bot` (login Google + bypass Growtopia + simpan token
 * ke MongoDB). Jadi RDP2 benar-benar mengerjakan task yang sama, hanya tanpa
 * website.
 * ============================================================================
 *
 * Token & device info ditulis LANGSUNG ke MongoDB bersama oleh
 * `utils/bypassAccount.js` (saveTokenToDatabase) di RDP2, jadi main server
 * hanya menerima status (untuk statistik & batch admin).
 */

'use strict';

const processAccount = require('../utils/account_processor_bot');

// ==========================================================================
// PERCOBAAN ULANG PER AKUN — DIBACA SAAT DIPAKAI, BUKAN SAAT MODUL DIMUAT.
//
// 🔴 BUG NYATA (2026-10-09, dilaporkan Arkan): "kenapa masih login 3/3, kan gua
// udah set ACCOUNT_RETRY_ATTEMPTS=1 di node main".
//
// Versi sebelumnya memakai `const` di level modul:
//     const ACCOUNT_RETRY_ATTEMPTS = (() => { ...process.env... })();
// `worker.js` memuat modul ini SAAT START, sementara setelan dari RDP utama baru
// datang BELAKANGAN lewat `worker-config` -> `applyConfig()`. Jadi nilainya
// TERBEKU di bawaan (5) sebelum setelan sebenarnya tiba.
//
// Ini pola yang SUDAH TERCATAT di skill ("const dibaca saat modul dimuat") dan
// saya mengulanginya. Fungsi di bawah membaca process.env SETIAP KALI dipanggil,
// jadi setelan dari main selalu terpakai apa pun urutan waktunya.
// ==========================================================================
function ambilAccountRetryAttempts() {
  const v = parseInt(process.env.ACCOUNT_RETRY_ATTEMPTS, 10);
  return Number.isFinite(v) ? Math.min(10, Math.max(1, v)) : 5;
}


/**
 * Klasifikasi pesan gagal -> kategori yang dipakai UI.
 *
 * Disamakan dengan pemetaan di GlobalQueueManager.updateStats() supaya hasil dari
 * RDP worker dan RDP utama menghasilkan kategori yang SAMA.
 * Dipakai untuk mengisi stats.captcha / twoFA / challengeLogin / notFound /
 * wrongPassword / alreadyConnected / alreadyInDatabase / rejectedGoogle.
 */
function classifyForUi(message) {
  const m = String(message || '').toLowerCase();
  if (m.includes('email_not_found') || m.includes('not_found')) return 'notFound';
  if (m.includes('wrong_password') || m.includes('incorrect_password')) return 'wrongPassword';
  if (m.includes('already_connected')) return 'alreadyConnected';
  if (m.includes('already_in_database')) return 'alreadyInDatabase';
  if (m.includes('recaptcha') || m.includes('captcha')) return 'captcha';
  if (m.includes('otp_required') || m.includes('2fa')) return 'twoFA';
  if (
    m.includes('challenge') || m.includes('recovery') ||
    m.includes('unexpected_final_url') || m.includes('challenge_login')
  ) return 'challengeLogin';
  if (m.includes('skip')) return 'skipped';
  // Token didapat tapi TIDAK tersimpan di database (audit 2026-09-27)
  if (m.includes('token_not_persisted') || m.includes('not_persisted')) return 'tokenNotPersisted';

  // ============================================================================
  // DISEMBAUNGKAN DENGAN GlobalQueueManager.updateStats() (FIX 2026-10-05)
  //
  // Keluhan Arkan: "failed banyak banget ... gk tau failed apa aja" — karena
  // pesan-pesan berikut tidak dikenal klasifier worker sehingga jatuh ke
  // 'failed' semua, lalu di-skip oleh SmartDispatcher. Sekarang punya
  // kategori sendiri, sama seperti jalur RDP utama.
  // ============================================================================
  if (m.includes('akun_diblokir_google') || m.includes('rejected')) return 'rejectedGoogle';
  if (m.includes('email_already_in_use')) return 'emailAlreadyInUse';
  if (
    m.includes('registrasi selesai tanpa token') ||
    m.includes('growtopia_name_registration_failed') ||
    m.includes('retry_needed_new_link') ||
    m.includes('logon_name_input_not_found') ||
    m.includes('needs_registration') ||
    m.includes('registrasi growid gagal')
  ) return 'registrasiGagal';
  if (m.includes('timeout') || m.includes('timed out')) return 'timeoutGagal';
  if (m.includes('proxy') || m.includes('403') || m.includes('ip_limit')) return 'proxyGagal';
  if (m.includes('browser') || m.includes('slot')) return 'browserGagal';

  return 'failed';
}

/** Semaphore sederhana: batasi jumlah akun paralel di RDP ini. */
class LocalSemaphore {
  constructor(max) {
    this.max = Math.max(1, parseInt(max, 10) || 1);
    this.count = 0;
    this.waiters = [];
  }
  tryAcquire() {
    if (this.count < this.max) { this.count++; return true; }
    return false;
  }
  release() {
    if (this.waiters.length > 0) {
      const next = this.waiters.shift();
      next();
      return;
    }
    this.count = Math.max(0, this.count - 1);
  }
  async wait() {
    if (this.count < this.max) { this.count++; return; }
    await new Promise(resolve => this.waiters.push(resolve));
  }
}

class WorkerRuntime {
  /**
   * @param {object} opts
   * @param {object} opts.mainSocket  socket.io-client yang tersambung ke main
   * @param {string} opts.workerId    identitas RDP ini
   * @param {number} opts.maxThreads  batas akun paralel di RDP ini
   */
  constructor({ mainSocket, workerId, maxThreads = 8, onLog = null }) {
    this.mainSocket = mainSocket;
    this.workerId = workerId;
    this.maxThreads = Math.max(1, parseInt(maxThreads, 10) || 8);
    this.sem = new LocalSemaphore(this.maxThreads);
    this.onLog = onLog || (() => {});

    /** @type {Map<string, {processorId:string, canceled:boolean, threads:number, startedAt:number}>} */
    this.chunks = new Map();
    this.activeThreads = 0;

    // Browser yang sedang hidup di RDP ini (untuk cleanup)
    this.activeBrowsers = new Map(); // processorId -> Set

    this.reportTimer = null;
    this.startReporting();
  }

  setMaxThreads(n) {
    const parsed = Math.max(1, parseInt(n, 10) || this.maxThreads);
    this.maxThreads = parsed;
    if (this.sem) {
      this.sem.max = parsed;
      while (this.sem.count < this.sem.max && this.sem.waiters && this.sem.waiters.length > 0) {
        const next = this.sem.waiters.shift();
        this.sem.count++;
        next();
      }
    }
  }

  // ── Pelaporan berkala ke main server ────────────────────────────────────

  startReporting() {
    if (this.reportTimer) return;
    // Setiap 2 detik: kabari main server berapa thread kita yang terpakai,
    // supaya smart pembagi tahu kapan harus menambah/menahan kiriman.
    this.reportTimer = setInterval(() => { this.reportThreads(); }, 2000);
    this.reportTimer.unref && this.reportTimer.unref();
  }

  stopReporting() {
    if (this.reportTimer) { clearInterval(this.reportTimer); this.reportTimer = null; }
  }

  reportThreads() {
    if (!this.mainSocket || !this.mainSocket.connected) return;
    this._emit('worker-thread-update', {
      workerId: this.workerId,
      activeThreads: this.activeThreads,
      maxThreads: this.maxThreads
    });
  }

  _emit(event, payload) {
    // `connected !== false` (bukan `=== true`): socket tiruan di uji otomatis
    // tidak punya properti `connected`, dan sebelumnya event LEPAS begitu saja
    // tanpa pesan — membuat uji dan debugging sulit. Socket nyata dari
    // socket.io selalu punya `connected: true/false`.
    if (!this.mainSocket) return;
    if (this.mainSocket.connected === false) return;
    try { this.mainSocket.emit(event, payload); } catch (_) {}
  }

  // ── Pelacakan browser (dipakai account_processor_bot untuk cleanup) ─────

  registerBrowser(processorId, browser) {
    if (!browser) return;
    if (!this.activeBrowsers.has(processorId)) this.activeBrowsers.set(processorId, new Set());
    this.activeBrowsers.get(processorId).add(browser);
  }

  unregisterBrowser(processorId, browser) {
    const set = this.activeBrowsers.get(processorId);
    if (!set) return;
    set.delete(browser);
    if (set.size === 0) this.activeBrowsers.delete(processorId);
  }

  async closeTrackedBrowsers(processorId) {
    const set = this.activeBrowsers.get(processorId);
    if (!set || set.size === 0) return;
    for (const browser of Array.from(set)) {
      try { await browser.close(); } catch (_) {}
    }
    this.activeBrowsers.delete(processorId);
  }

  // ── Eksekusi chunk ─────────────────────────────────────────────────────

  /**
   * Jalankan satu chunk akun.
   * @param {object} job
   * @param {string} job.processorId
   * @param {string} [job.chunkId]
   * @param {Array}  job.emailList
   * @param {object} job.options      (options.proxy = porsi proxy khusus RDP ini)
   * @param {number} [job.startIndex]
   * @param {number} [job.totalAccounts]
   */
  async runChunk(job) {
    const { processorId, chunkId, emailList, options = {}, startIndex = 0, totalAccounts = 0 } = job;
    const key = chunkId || `${processorId}:${startIndex}`;
    const accounts = Array.isArray(emailList) ? emailList : [];

    if (accounts.length === 0) {
      this._emit('worker-chunk-complete', {
        workerId: this.workerId, processorId, chunkId, success: true,
        successData: [], failedEmails: [], processedEmails: [], failedData: [],
        counts: { processed: 0, success: 0, failed: 0, skipped: 0 }
      });
      return;
    }

    const state = { processorId, chunkId, canceled: false, threads: 0, startedAt: Date.now() };
    this.chunks.set(key, state);

    // ========================================================================
    // SETELAN CAPTCHA SOLVER PER-PENGGUNA — DIJALUR WORKER (perbaikan 2026-10-09)
    //
    // 🔴 BUG NYATA (laporan Arkan): "worker masih solve captcha padahal user
    // tersebut captchanya off".
    //
    // Penyebabnya: nilai `autoSolveCaptcha` MEMANG ikut terkirim dari RDP utama
    // (SmartDispatcher menyebar `{...options}` ke assign-job), TAPI di sisi
    // worker nilainya tidak pernah dipakai. Jalur utama sudah menjalankan
    // prosesnya di dalam konteks setelan (utils/captchaPref), jalur worker belum
    // — jadi gerbang solver selalu jatuh ke setelan GLOBAL yang masih nyala.
    //
    // Fungsi di bawah memasang konteks setelan untuk SELURUH chunk, sehingga
    // setiap pembacaan di dalamnya (termasuk pemanggil yang tidak menerima
    // `options`) melihat nilai yang benar.
    // ========================================================================
    const nilaiCaptcha = (options && options.autoSolveCaptcha !== undefined)
      ? options.autoSolveCaptcha
      : null;
    const { jalankanDenganSetelan } = require('../utils/captchaPref');
    this.onLog(`[${processorId}] captcha solver untuk chunk ini: ${nilaiCaptcha === false ? 'OFF' : nilaiCaptcha === true ? 'ON' : 'ikut setelan global'}`);

    return await jalankanDenganSetelan(processorId, nilaiCaptcha, async () => {
    this.onLog(`[${processorId}] chunk ${chunkId || '-'} dimulai: ${accounts.length} akun (startIndex ${startIndex})`);

    // Proxy: pakai porsi yang dikirim main; kalau kosong, baca proxy.txt lokal RDP.
    let proxyList = [];
    try {
      const raw = options.proxy && String(options.proxy).trim();
      if (raw) {
        proxyList = raw.split('\n').filter(l => l.trim()).map(p => {
          const parts = p.trim().split(':').map(s => s.trim());
          const [ip, port, uname, pass, type] = parts;
          return { ip, port, username: uname, password: pass, type: type || 'socks5' };
        });
      } else {
        const { loadProxyList } = require('../utils/helpers');
        const arr = (await loadProxyList()) || [];
        proxyList = arr.map(p => ({
          ip: p.ip, port: p.port, username: p.username, password: p.password, type: p.type || 'socks5'
        }));
        if (proxyList.length) this.onLog(`[${processorId}] proxy lokal (proxy_source) dipakai (${proxyList.length} proxy)`);
      }
    } catch (e) {
      this.onLog(`[${processorId}] load proxy gagal: ${e.message}`);
    }

    const perAccountTimeoutMs = Math.max(
      60000,
      parseInt(process.env.PER_ACCOUNT_TIMEOUT_MS || '1260000', 10)
    );

    const counts = { processed: 0, success: 0, failed: 0, skipped: 0 };
    const successData = [];
    const failedEmails = [];
    const failedData = [];   // email + ALASAN gagal (agar UI bisa tampilkan keterangan)
    const processedEmails = [];

    // ========================================================================
    // DEDUP DI SISI WORKER — TANPA GEMBOK DB (keputusan Arkan 2026-10-16)
    //
    // "gausah pake gembok klo masih cacad gini, pastiin aja gk duplicate tiap
    //  akun yg di assign ke worker"
    //
    // Gembok `processing_locks` DIBUANG dari sini. Bahayanya terbukti di
    // lapangan, bukan teori: gembok menahan pekerjaan SETELAH pembagian dibuat,
    // jadi begitu tebakannya salah ia menghambat alih-alih melindungi —
    //   - worker terputus → main melepas chunk-nya, gemboknya tertinggal
    //     (worker mati tidak menjalankan `finally`) → semua node ditolak
    //     sampai TTL 30 menit: "di main udh kelar tpi di worker blm pada kelar".
    //   - node pemegang masih hidup tapi akunnya sudah tuntas → ditolak juga.
    //
    // Penggantinya: dedup di TITIK ASSIGNMENT (main server) lewat
    // `gqm.processingAccounts` + `SmartScheduler.plan()` — satu email hanya
    // berada di SATU chunk pada satu waktu. Di sisi worker hanya tersisa
    // penjaga LOKAL untuk email yang muncul dua kali dalam satu chunk
    // (`emailSedangDipegang`), yaitu file dengan baris ganda.
    //
    // Konsekuensi yang disengaja: chunk yang dikirim tetap DIKERJAKAN
    // (tidak ditunda lagi), sehingga tidak ada akun yang menggantung karena
    // gembok yatim — persis keluhan "stay processing".
    // ========================================================================

    /**
     * Kembalikan akun yang TIDAK jadi dikerjakan node ini ke antrean main
     * (tanpa gembok, ini hanya dipakai kalau chunk benar-benar tidak bisa
     * dijalankan — mis. semua thread dibatalkan).
     */
    const tundaKeAntrean = (daftar, alasan) => {
      for (const acc of daftar) {
        this.onLog(`[${processorId}] ⏭️ ${acc.email} ditunda — ${alasan} (bukan hasil kerja node ini)`);
        this._emit('worker-account-requeue', {
          workerId: this.workerId,
          processorId,
          chunkId,
          email: acc.email,
          alasan
        });
      }
    };

    // Penjaga urutan di dalam SATU chunk: jangan sampai dua akun dengan email
    // sama (file duplikat) diperebutkan dua thread di node ini sekaligus.
    const emailSedangDipegang = new Set();

    const tasks = accounts.map((account, i) => (async () => {
      await this.sem.wait();
      this.activeThreads = this.sem.count;
      const st = this.chunks.get(key);
      if (!st || st.canceled) {
        this.sem.release();
        this.activeThreads = this.sem.count;
        return;
      }
      st.threads = this.sem.count;

      // ── PENJAGA DUPLIKAT (tanpa gembok DB) ──────────────────────────────
      //
      // KEPUTUSAN ARKAN 2026-10-16: "gausah pake gembok klo masih cacad gini,
      // pastiin aja gk duplicate tiap akun yg di assign ke worker".
      //
      // Gembok DB (`processing_locks`) DIBUANG dari jalur pemrosesan. Alasannya
      // nyata, bukan teoretis: gembok adalah lapisan yang menahan pekerjaan
      // SETELAH keputusan pembagian dibuat, jadi setiap kali ia salah tebak ia
      // berubah dari pelindung menjadi penghambat:
      //   - worker terputus → main melepas chunk-nya, tapi gemboknya tertinggal
      //     (worker mati tidak pernah menjalankan `finally`) → SEMUA node
      //     ditolak sampai TTL 30 menit ("di main udh kelar tpi di worker blm").
      //   - node pemegang masih hidup tapi akun sudah tuntas → ditolak juga.
      //
      // Penjaga yang BENAR ada di titik ASSIGNMENT (main server), bukan di titik
      // eksekusi: satu email hanya boleh berada di SATU chunk pada satu waktu.
      // Tempat itu bernama `gqm.processingAccounts` + `SmartScheduler` dan sudah
      // dipakai sejak awal. Yang tersisa di sini hanya penjaga LOKAL untuk email
      // duplikat dalam satu chunk (file dengan baris ganda).
      const kunciEmail = String(account.email || '').trim().toLowerCase();
      if (emailSedangDipegang.has(kunciEmail)) {
        this.sem.release();
        this.activeThreads = this.sem.count;
        this.onLog(`[${processorId}] ⏭️ ${account.email} duplikat di chunk ini — dikerjakan oleh thread lain`);
        return;
      }
      emailSedangDipegang.add(kunciEmail);

      // Index MUTLAK akun dalam file → dipakai account_processor_bot untuk
      // memilih proxy (index % proxyList.length). Ditambah baseIndex supaya
      // tiap akun di RDP ini memakai exit-IP berbeda (round-robin).
      const accountIndex = (options.proxyBaseIndex || 0) + startIndex + i;

      let result;
      try {
        const work = processAccount(
          account.email,
          account.password,
          proxyList,
          accountIndex,
          // Dulu hardcode 5 — setelan .env tidak berpengaruh.
          // Sekarang dibaca SAAT DIPAKAI lewat fungsi, bukan dari konstanta modul:
          // setelan dari RDP utama tiba belakangan (worker-config), jadi konstanta
          // modul akan beku di bawaan sebelum setelan sebenarnya datang.
          ambilAccountRetryAttempts(),
          {
            ...options,
            isCanceled: () => {
              const cur = this.chunks.get(key);
              return !cur || cur.canceled;
            },
            getCancelReason: () => null,
            registerBrowser: (b) => this.registerBrowser(key, b),
            unregisterBrowser: (b) => this.unregisterBrowser(key, b)
          },
          account.backupCode1 || null,
          account.backupCode2 || null,
          account.recoveryEmail || null,
          account.secretKey || null,
          account.twoFactorUrl || null
        );

        let accountTimer = null;
        try {
          result = await Promise.race([
            work,
            new Promise((_, reject) => {
              accountTimer = setTimeout(() => reject(new Error(`Per-account timeout after ${perAccountTimeoutMs}ms`)), perAccountTimeoutMs);
            })
          ]);
        } finally {
          if (accountTimer) clearTimeout(accountTimer);
        }
      } catch (err) {
        result = { status: false, message: err.message };
      } finally {
        this.sem.release();
        this.activeThreads = this.sem.count;
        emailSedangDipegang.delete(kunciEmail);
      }

      // ==================================================================
      // (GEMBOK LAMA DI SINI SUDAH DIPINDAH KE ATAS)
      //
      // Sebelum 2026-10-16 gembok diambil DI SINI — yaitu SETELAH
      // `processAccount()` selesai. Akibatnya dua node tetap mengerjakan akun
      // yang sama lebih dulu; gembok hanya menolak pencatatan hasilnya di
      // belakang, lalu menaikkan skipped+processed padahal node ini tidak
      // melakukan apa pun (laporan 1ba16d: Processed 7/13, Success 0, skipped 5).
      // Sekarang gembok dipegang SEBELUM pekerjaan dimulai (lihat blok di atas);
      // node yang kalah hanya menunda akun lewat `tundaKeAntrean()`.
      // ==================================================================

      let finalStatus = 'failed';
      let finalMessage = (result && result.message) || null;
      counts.processed++;
      processedEmails.push(account.email);

      if (result && result.status) {
        let persisted = false;
        try {
          const { verifyTokenStored } = require('../utils/database');
          const expect = (result && result.token) ? String(result.token) : null;
          persisted = await verifyTokenStored(account.email, expect);
        } catch (e) {
          persisted = false;
          this.onLog(`[${processorId}] verifikasi token GAGAL DIJALANKAN untuk ${account.email}: ${e.message} — akun dihitung gagal (tidak ada bukti token tersimpan)`);
        }

        if (!persisted) {
          this.onLog(`[${processorId}] ⚠️ ${account.email} dilaporkan sukses tapi token TIDAK ada di database — dihitung GAGAL`);
          finalStatus = 'failed';
          finalMessage = 'token_not_persisted';
          counts.failed++;
          failedEmails.push(account.email);
          failedData.push({
            email: account.email,
            message: 'token_not_persisted',
            errorType: 'tokenNotPersisted'
          });
        } else {
          finalStatus = 'success';
          counts.success++;
          successData.push({
            email: account.email,
            hasBackupCode: !!(account.backupCode1 || account.backupCode2),
            userId: options.userId || null,
            passwordChanged: !!result.passwordChanged
          });
        }
      } else {
        finalStatus = (result && result.skipped) ? 'skipped' : 'failed';
        counts.failed++;
        failedEmails.push(account.email);
        failedData.push({
          email: account.email,
          message: (result && result.message) || 'unknown',
          errorType: classifyForUi(result && result.message)
        });
      }

      // Lapor per akun: ringan, hanya delta + identitas akun.
      this._emit('worker-account-result', {
        workerId: this.workerId,
        processorId,
        chunkId,
        email: account.email,
        status: finalStatus,
        message: finalMessage,
        passwordChanged: finalStatus === 'success' ? !!(result && result.passwordChanged) : false,
        counts: { ...counts }
      });

      // Slot langsung dilaporkan bebas begitu satu akun selesai -> main server
      // bisa segera mengirim akun berikutnya ke slot ini (tanpa menunggu 2s).
      this.reportThreads();
    })());

    try {
      await Promise.allSettled(tasks);
    } finally {
      this.chunks.delete(key);
      await this.closeTrackedBrowsers(key);
    }

    const canceled = state.canceled;
    const payload = {
      workerId: this.workerId,
      processorId,
      chunkId,
      success: !canceled,
      canceled,
      successData,
      failedEmails,
      failedData,
      processedEmails,
      counts,
      elapsedMs: Date.now() - state.startedAt
    };

    this.onLog(`[${processorId}] chunk ${chunkId || '-'} selesai: ok=${counts.success} gagal=${counts.failed} skip=${counts.skipped}${canceled ? ' (DIBATALKAN)' : ''}`);
    this._emit('worker-chunk-complete', payload);
    this.reportThreads();
    }); // ── end konteks setelan captcha per-pengguna ────────────────────
  }

  /** Batalkan chunk yang sedang jalan (atau semua). */
  cancel(processorId = null, chunkId = null) {
    let hit = 0;
    for (const [, state] of this.chunks.entries()) {
      const matchProcessor = !processorId || state.processorId === processorId;
      const matchChunk = !chunkId || state.chunkId === chunkId;
      if (matchProcessor && matchChunk) { state.canceled = true; hit++; }
    }

    // Kalau tidak ada chunk yang cocok, kemungkinan sinyal batal datang SETELAH
    // pekerjaan kita selesai (race). Main server perlu tahu supaya tidak
    // mengirim sinyal berulang tiap detik: kirim konfirmasi "sudah tidak ada".
    if (hit === 0 && processorId && this.mainSocket && this.mainSocket.connected) {
      try {
        this.mainSocket.emit('worker-chunk-canceled', {
          workerId: this.workerId,
          processorId,
          chunkId: chunkId || null,
          matched: 0,
          note: 'tidak ada chunk aktif untuk processor ini (sudah selesai / belum pernah diterima)'
        });
      } catch (_) {}
    }

    this.onLog(`cancel diproses: ${hit} chunk ditandai berhenti (processor=${processorId || 'semua'})`);
    return hit;
  }

  /** Hentikan semuanya (dipakai saat force-disconnect / shutdown). */
  stopAll() {
    this.cancel(null, null);
    this.stopReporting();
  }

  getStatus() {
    return {
      workerId: this.workerId,
      maxThreads: this.maxThreads,
      activeThreads: this.activeThreads,
      freeSlots: Math.max(0, this.maxThreads - this.activeThreads),
      activeChunks: this.chunks.size
    };
  }
}

module.exports = { WorkerRuntime, LocalSemaphore, classifyForUi };
