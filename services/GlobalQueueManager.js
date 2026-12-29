const { v4: uuidv4 } = require('uuid');
const Process = require('../models/Process');
const SuccessBatch = require('../models/SuccessBatch');
const User = require('../models/User');
const ThreadManager = require('./ThreadManager');
const { execFile } = require('child_process');
const fs = require('fs').promises;
const path = require('path');

const MAX_THREAD                = parseInt(process.env.MAX_THREAD) || 10;
const PROXY_PER_THREAD          = parseInt(process.env.PROXY_PER_THREAD) || 3;
const MAX_CONCURRENT_PROCESSORS = parseInt(process.env.MAX_CONCURRENT_PROCESSORS) || 1;
// Batas waktu PEMROSESAN SATU AKUN (ms).
//
// SELARAS dengan PER_ACCOUNT_TIMEOUT_MS (.env, default 21 menit) — permintaan
// Arkan 2026-10-06: "atau ya timeout nya di lama in". Dulu race di sini hard-code
// 5 MENIT sementara .env mendesain login 20 menit + pembungkus akun 21 menit —
// race menang duluan, jadi akun dipotong jauh sebelum batas resminya, "masih
// lanjut diproses di belakang", lalu di-upload ulang jadi SKIP.
//
// Urutan: ACCOUNT_TIMEOUT_MS = env eksplisit > PER_ACCOUNT_TIMEOUT_MS > 21 menit.
const ACCOUNT_TIMEOUT_MS = parseInt(process.env.ACCOUNT_TIMEOUT_MS, 10) ||
  parseInt(process.env.PER_ACCOUNT_TIMEOUT_MS, 10) || 1260000;
// ==========================================================================
// AUTO RETRY ON TIMEOUT (permintaan Arkan 2026-10-09: "auto retry on timeout
// sama kek error lain retry nya").
//
// Angka dashboard proses 2b2db4: 23 dari 89 akun dicap "timeout" begitu saja
// tanpa pernah diulang, padahal kegagalan sementara lain tetap diulang.
// Sekarang timeout ikut diulang sebanyak TIMEOUT_RETRY_LIMIT kali (jadi total
// percobaan bisa 1 + 2 = 3), dengan jeda TIMEOUT_RETRY_DELAY_MS antar percobaan
// supaya browser percobaan sebelumnya sempat melepas slot-nya.
// ==========================================================================
const TIMEOUT_RETRY_LIMIT  = (() => {
  const v = parseInt(process.env.TIMEOUT_RETRY_LIMIT, 10);
  return Number.isFinite(v) ? Math.max(0, v) : 2;   // 0 harus bisa = MATIKAN retry
})();
const TIMEOUT_RETRY_DELAY_MS = (() => {
  const v = parseInt(process.env.TIMEOUT_RETRY_DELAY_MS, 10);
  // Bawaan 10 dtk -> 3 dtk (permintaan Arkan 2026-10-09: kecepatan).
  // Tetap ada jeda (bukan 0) karena browser percobaan sebelumnya perlu waktu
  // melepas slot; 3 dtk sudah cukup dan menghemat 7 dtk tiap percobaan ulang.
  return Number.isFinite(v) ? Math.max(0, v) : 3000;
})();
// Batas menunggu proses timeout yang masih jalan di belakang (tanpa ini retry
// bisa menghasilkan dua browser untuk akun yang sama).
// ==========================================================================
// PERCOBAAN ULANG PER AKUN (permintaan Arkan 2026-10-09).
//
// SEBELUMNYA HARDCODE `5` di dua tempat (di sini dan services/WorkerRuntime.js).
// Akibatnya setelan .env tidak berpengaruh sama sekali: Arkan menyetel
// MAX_LOGIN_ATTEMPTS=1 tapi log tetap "Sudah diulang 5 kali" — karena kunci itu
// memang TIDAK PERNAH dibaca jalur produksi (hanya dipakai index.js, CLI basi).
//
// Angka ini menentukan berapa kali SATU akun dicoba ulang sebelum dicap gagal:
//   1 = tanpa percobaan ulang (satu akun -> satu hasil, angka paling bersih)
//   3 = bawaan lama-ish, 5 = perilaku lama (hardcode)
//
// BERKAITAN DENGAN ANGKA DASHBOARD: setiap percobaan ulang mengirim laporan ke
// panel. Penjaga dedup per-akun (incrementProcessorStats) membuat kategori tetap
// dihitung SEKALI, tapi percobaan ulang tetap memakan waktu & kuota captcha —
// jadi kalau ingin cepat, kecilkan angka ini.
// ==========================================================================
const ACCOUNT_RETRY_ATTEMPTS = (() => {
  const v = parseInt(process.env.ACCOUNT_RETRY_ATTEMPTS, 10);
  return Number.isFinite(v) ? Math.min(10, Math.max(1, v)) : 5;
})();

const ORPHAN_GRACE_MS = (() => {
  const v = parseInt(process.env.TIMEOUT_ORPHAN_GRACE_MS, 10);
  // 60 dtk -> 20 dtk (kecepatan). Fungsinya hanya menunggu sisa proses yang
  // masih memegang browser, dan normalnya selesai jauh di bawah 20 dtk.
  return Number.isFinite(v) ? Math.max(0, v) : 20000;
})();
const MAX_WORKERS_PER_PROCESSOR = MAX_THREAD;

const NODE_ID   = process.env.WORKER_ID || 'main';
const IS_WORKER = !!process.env.WORKER_ID;

/**
 * Kunci anti-duplikat email: selalu dibandingkan dalam bentuk ternormalisasi.
 * Tanpa ini, `A@x.com` (dari process 1) dan `a@x.com` (dari process 2)
 * dianggap dua akun berbeda, lalu dikerjakan dua mesin bersamaan.
 */
const normEmail = (e) => String(e == null ? '' : e).trim().toLowerCase();

console.log(`[GlobalQueueManager] NODE_ID = ${NODE_ID} (${IS_WORKER ? 'WORKER' : 'MAIN'})`);

// =============================================================================
// Semaphore
// A proper counting semaphore. All permit operations are serialised through
// an internal queue, making it impossible for two concurrent callers to both
// see "slots available" and both increment past the limit.
// =============================================================================
class Semaphore {
  constructor(max) {
    this._max     = max;
    this._count   = 0;      // currently held permits
    this._waiting = [];     // pending acquire() resolvers
  }

  get count()   { return this._count; }
  get max()     { return this._max; }
  get waiting() { return this._waiting.length; }

  /**
   * Acquire one permit.
   * Resolves immediately if a slot is free; otherwise waits until one is released.
   */
  acquire() {
    if (this._count < this._max) {
      this._count++;
      return Promise.resolve();
    }
    return new Promise(resolve => this._waiting.push(resolve));
  }

  /**
   * Try to acquire without blocking.
   * Returns true + increments if a slot is free; false if full.
   */
  tryAcquire() {
    if (this._count < this._max) {
      this._count++;
      return true;
    }
    return false;
  }

  /**
   * Release one permit.
   * If waiters exist the permit is handed directly to the next one (count stays).
   */
  release() {
    if (this._waiting.length > 0) {
      const next = this._waiting.shift();
      next(); // count stays the same — permit transferred
    } else {
      this._count = Math.max(0, this._count - 1);
    }
  }

  /**
   * Force-decrement without waking waiters.
   * Used when a processor is killed externally and its slot must be freed.
   */
  forceRelease() {
    this._count = Math.max(0, this._count - 1);
    // Wake waiters if there's now room
    while (this._count < this._max && this._waiting.length > 0) {
      this._count++;
      const next = this._waiting.shift();
      next();
    }
  }

  /** Wake and discard all pending waiters (shutdown / kill). */
  drainWaiters() {
    while (this._waiting.length > 0) {
      const next = this._waiting.shift();
      try { next(); } catch (_) {}
    }
  }

  reset() {
    this._count = 0;
    this._waiting = [];
  }
}

// =============================================================================
// GlobalQueueManager
// =============================================================================
class GlobalQueueManager {
  constructor(maxProcessors = MAX_CONCURRENT_PROCESSORS, maxWorkersPerProcessor = MAX_WORKERS_PER_PROCESSOR) {
    // ── Two semaphores replace the old plain integer counters ──────────────
    //
    //  processorSem  — limits how many file-upload processors run concurrently.
    //                  Was: this.activeThreads++ / activeThreads--
    //
    //  workerSem     — limits how many account workers run concurrently across
    //                  ALL processors on this node.
    //                  Was: this.globalActiveAccountWorkers++ / --
    //
    // Because tryAcquire() and release() are synchronous and non-reentrant,
    // two callers can never both see "slots free" and both increment past the cap.
    this.processorSem = new Semaphore(maxProcessors);
    this.workerSem    = new Semaphore(maxWorkersPerProcessor);

    // Keep these for backward-compat with any code that reads them
    this.maxThreads             = maxProcessors;
    this.maxWorkersPerProcessor = maxWorkersPerProcessor;

    this.queue           = [];
    this.isProcessing    = false;
    this.activeTasks     = new Map();
    this.processors      = new Map();
    this.activeProcesses = new Map();
    this.io              = null;
    this.processorStats  = new Map();
    this.activeBatchIdPasswordChanged   = null;
    this.activeBatchIdPasswordUnchanged = null;

    // processQueue mutex + pending re-run flag
    this._processQueueRunning = false;
    this._processQueuePending = false;
    this._shuttingDown = false;
    this._shutdownPromise = null;

    console.log(`[GlobalQueueManager] Initialized: maxProcessors=${maxProcessors}, maxWorkers=${maxWorkersPerProcessor}`);

    // Proxy pool
    this.proxyPool      = new Map();
    this.proxyWaitQueue = [];
    this.proxyPerThread = PROXY_PER_THREAD;

    // Email dedup / per-processor lock
    this.processingAccounts = new Set();
    this.processorEmails    = new Map();
    this.batchAddLock       = new Map();

    // Browser tracking for cleanup on force kill
    this.activeBrowsers = new Map(); // processorId -> Set of browser instances

    // Remote worker registry
    this.workerRegistry = null;
    this.onJobComplete  = null;

    // ── Smart dispatch lintas-RDP (2026-09-26) ─────────────────────────────
    // nodeId: identitas node ini (main atau WORKER_ID) untuk snapshot slot.
    // pendingChunks: chunkId -> {resolve, timer, meta}. Dipakai agar satu file
    // upload bisa menunggu beberapa kiriman ke RDP lain secara paralel.
    this.nodeId         = NODE_ID;
    this.pendingChunks  = new Map();

    // Nomor urut counter akun global. Dipakai agar tiap akun memakai exit-IP
    // berbeda (round-robin proxy) walau dikerjakan dari node berbeda — dan
    // tidak bertabrakan dengan process lain yang jalan bersamaan.
    this.accountIndexCounter = 0;

    // Listener perubahan jumlah thread di worker: dipakai SmartDispatcher untuk
    // segera mengisi slot yang baru kosong (tanpa menunggu polling).
    this.threadUpdateListeners = new Set();

    // Heartbeat / watchdog
    this.processorHeartbeats         = new Map();
    this.watchdogInterval            = null;
    const PROCESSOR_TIMEOUT_HOURS    = parseInt(process.env.PROCESSOR_TIMEOUT_HOURS) || 6;
    const STUCK_THRESHOLD_MINUTES    = parseInt(process.env.STUCK_THRESHOLD_MINUTES)  || 20;
    this.PROCESSOR_TIMEOUT_MS        = PROCESSOR_TIMEOUT_HOURS * 60 * 60 * 1000;
    this.HEARTBEAT_CHECK_INTERVAL_MS = 2 * 60 * 1000;
    this.STUCK_THRESHOLD_MS          = STUCK_THRESHOLD_MINUTES * 60 * 1000;
    this.AUTO_CANCEL_BY_SYSTEM       = process.env.AUTO_CANCEL_BY_SYSTEM === 'true';

    console.log(`[GlobalQueueManager] Watchdog: timeout=${PROCESSOR_TIMEOUT_HOURS}h, stuck=${STUCK_THRESHOLD_MINUTES}min`);
    console.log(`[GlobalQueueManager] AUTO_CANCEL_BY_SYSTEM = ${this.AUTO_CANCEL_BY_SYSTEM}`);

    this.initializeActiveBatch();
    this.startWatchdog();
  }

  // ── Convenience getters so existing log/status code still compiles ────────
  get activeThreads()              { return this.processorSem.count; }
  get globalActiveAccountWorkers() { return this.workerSem.count; }

  // ==================== BATCH MANAGEMENT ====================

  async initializeActiveBatch() {
    try {
      let bc = await SuccessBatch.findOne({ downloaded: false, batchType: 'password_changed' }).sort({ createdAt: -1 });
      if (!bc) {
        const batchId = uuidv4().substring(0, 8);
        bc = await SuccessBatch.create({ 
          batchId, 
          processIds: [], 
          totalSuccess: 0, 
          emails: [], 
          emailsWithBackupCode: [],
          emailsWithoutBackupCode: [],
          userSuccessMap: new Map(),
          batchType: 'password_changed' 
        });
        console.log('Created batch (password_changed):', batchId);
      }
      let bu = await SuccessBatch.findOne({ downloaded: false, batchType: 'password_unchanged' }).sort({ createdAt: -1 });
      if (!bu) {
        const batchId = uuidv4().substring(0, 8);
        bu = await SuccessBatch.create({ 
          batchId, 
          processIds: [], 
          totalSuccess: 0, 
          emails: [], 
          emailsWithBackupCode: [],
          emailsWithoutBackupCode: [],
          userSuccessMap: new Map(),
          batchType: 'password_unchanged' 
        });
        console.log('Created batch (password_unchanged):', batchId);
      }
      this.activeBatchIdPasswordChanged   = bc.batchId;
      this.activeBatchIdPasswordUnchanged = bu.batchId;
      console.log('Active batches:', { passwordChanged: bc.batchId, passwordUnchanged: bu.batchId });
    } catch (err) { console.error('initializeActiveBatch error:', err); }
  }

  /**
   * Add successful accounts to admin batch
   * NOTE: This is called for ALL successful accounts, including those marked as 
   * "fake failures" for users (risk management). Admins can see ALL successes here.
   * Fake failures are still saved to admin database but shown as "challenge login" to users.
   */
  async addToActiveBatch(processorId, successData, passwordChanged = false) {
    if (!successData || successData.length === 0) return;

    const normalized = successData
      .map(item => {
        if (!item) return null;
        if (typeof item === 'string') {
          return { email: item, hasBackupCode: false, userId: null, passwordChanged };
        }
        if (!item.email) return null;
        return {
          email: item.email,
          hasBackupCode: !!item.hasBackupCode,
          userId: item.userId || null,
          passwordChanged: typeof item.passwordChanged === 'boolean' ? item.passwordChanged : passwordChanged
        };
      })
      .filter(Boolean);

    const changedItems = normalized.filter(item => item.passwordChanged);
    const unchangedItems = normalized.filter(item => !item.passwordChanged);

    if (changedItems.length > 0) {
      await this._addToSpecificBatch(processorId, changedItems, true);
    }

    if (unchangedItems.length > 0) {
      await this._addToSpecificBatch(processorId, unchangedItems, false);
    }
  }

  async _addToSpecificBatch(processorId, successData, passwordChanged, retries = 0) {
    if (retries >= 2) {
      throw new Error(`[Batch] Exceeded max retries initializing active batch (passwordChanged=${passwordChanged})`);
    }
    const lockKey = `batch_${passwordChanged}`;
    while (this.batchAddLock.get(lockKey)) await new Promise(r => setTimeout(r, 10));
    this.batchAddLock.set(lockKey, true);

    try {
      const targetBatchId = passwordChanged ? this.activeBatchIdPasswordChanged : this.activeBatchIdPasswordUnchanged;

      if (!targetBatchId) {
        this.batchAddLock.delete(lockKey);
        await this.initializeActiveBatch();
        return this._addToSpecificBatch(processorId, successData, passwordChanged, retries + 1);
      }

      const batch = await SuccessBatch.findOne({ batchId: targetBatchId });
      if (!batch || batch.downloaded) {
        this.batchAddLock.delete(lockKey);
        await this.initializeActiveBatch();
        return this._addToSpecificBatch(processorId, successData, passwordChanged, retries + 1);
      }

      const successEmails = successData.map(item => item.email);
      const withBackup = successData.filter(item => item.hasBackupCode).map(item => item.email);
      const withoutBackup = successData.filter(item => !item.hasBackupCode).map(item => item.email);

      const uniqueEmails = [...new Set([...(batch.emails || []), ...successEmails])];
      const uniqueWithBackup = [...new Set([...(batch.emailsWithBackupCode || []), ...withBackup])];
      const uniqueWithoutBackup = [...new Set([...(batch.emailsWithoutBackupCode || []), ...withoutBackup])];
      const processIds = batch.processIds || [];
      if (!processIds.includes(processorId)) processIds.push(processorId);

      const userSuccessMap = batch.userSuccessMap || new Map();
      for (const item of successData) {
        if (!item.userId) continue;
        const existingUserEmails = userSuccessMap.get(item.userId) || [];
        if (!existingUserEmails.includes(item.email)) {
          userSuccessMap.set(item.userId, [...existingUserEmails, item.email]);
        }
      }

      await SuccessBatch.findOneAndUpdate({ batchId: targetBatchId }, {
        emails: uniqueEmails,
        emailsWithBackupCode: uniqueWithBackup,
        emailsWithoutBackupCode: uniqueWithoutBackup,
        totalSuccess: uniqueEmails.length,
        processIds,
        userSuccessMap
      });

      console.log(`Batch ${targetBatchId}: +${successEmails.length} (total ${uniqueEmails.length}, with backup: ${uniqueWithBackup.length}, without: ${uniqueWithoutBackup.length})`);
    } catch (err) {
      console.error('addToActiveBatch error:', err);
      throw err;
    } finally {
      this.batchAddLock.delete(lockKey);
    }
  }

  // ==================== WATCHDOG ====================

  startWatchdog() {
    if (this.watchdogInterval) clearInterval(this.watchdogInterval);
    this.watchdogInterval = setInterval(() => {
      this.checkStuckProcessors().catch(err => console.error('[Watchdog] error:', err));
      try { this.pruneProcessorStats(); } catch (err) { console.error('[Watchdog] prune error:', err.message); }
    }, this.HEARTBEAT_CHECK_INTERVAL_MS);
    console.log('[Watchdog] Started');
  }

  stopWatchdog() {
    if (this.watchdogInterval) { clearInterval(this.watchdogInterval); this.watchdogInterval = null; }
  }

  registerProcessorHeartbeat(processorId) {
    const now = new Date();
    this.processorHeartbeats.set(processorId, { lastHeartbeat: now, startTime: now });
  }

  updateProcessorHeartbeat(processorId) {
    const h = this.processorHeartbeats.get(processorId);
    if (h) h.lastHeartbeat = new Date();
  }

  unregisterProcessorHeartbeat(processorId) { this.processorHeartbeats.delete(processorId); }

  /**
   * Bersihkan statistik processor yang sudah lama selesai.
   * PERF/LEAK (2026-09-26): processorStats disimpan setelah process selesai
   * (untuk dashboard) tapi tidak pernah dibuang → tumbuh tanpa batas pada
   * proses panjang. Sekarang dibatasi umur + jumlah.
   */
  pruneProcessorStats({ maxAgeMs = 6 * 60 * 60 * 1000, maxEntries = 500 } = {}) {
    const now = Date.now();
    let removed = 0;

    for (const [processorId, stats] of this.processorStats.entries()) {
      if (this.activeTasks.has(processorId) || this.processors.has(processorId)) continue; // masih jalan
      const last = stats && stats.lastActivity ? new Date(stats.lastActivity).getTime() : 0;
      if (last && now - last > maxAgeMs) {
        this.processorStats.delete(processorId);
        removed++;
      }
    }

    if (this.processorStats.size > maxEntries) {
      const sorted = Array.from(this.processorStats.entries()).sort((a, b) => {
        const ta = a[1]?.lastActivity ? new Date(a[1].lastActivity).getTime() : 0;
        const tb = b[1]?.lastActivity ? new Date(b[1].lastActivity).getTime() : 0;
        return ta - tb;
      });
      const excess = this.processorStats.size - maxEntries;
      for (let i = 0; i < excess; i++) {
        const [id] = sorted[i];
        if (this.activeTasks.has(id) || this.processors.has(id)) continue;
        this.processorStats.delete(id);
        removed++;
      }
    }

    if (removed > 0) console.log(`[GQM] pruned ${removed} statistik processor lama (sisa ${this.processorStats.size})`);
    return removed;
  }

  /**
   * Lepaskan processor yang sudah lewat batas (runtime / tanpa heartbeat).
   * Tidak lagi bergantung pada AUTO_CANCEL_BY_SYSTEM.
   */
  async watchdogRelease(processorId, reason) {
    const reasonText = reason === 'timeout' ? 'melewati batas runtime'
                     : reason === 'no_heartbeat' ? 'tidak ada heartbeat (macet)'
                     : reason;

    console.error(`[Watchdog] 🧹 Melepas ${processorId} (${reasonText})`);
    this.emitProcessorLog(processorId, `🧹 Watchdog: melepas process (${reasonText})`, 'warning');

    // 1. Hentikan pekerjaan lokal
    const processor = this.processors.get(processorId);
    if (processor) {
      try { processor.cancel(`watchdog_${reason}`); } catch (_) {}
    }
    if (processor && typeof processor.setCanceledFlag === 'function') {
      try { processor.setCanceledFlag(true); } catch (_) {}
    }

    // 2. Lepaskan chunk remote milik processor ini supaya loop bisa ditutup
    //    (kalau tidak, SmartDispatcher menunggu selamanya).
    this.releasePendingChunksFor(processorId, `watchdog_${reason}`);

    // 3. Tutup browser yang masih hidup
    const browsers = this.activeBrowsers.get(processorId);
    if (browsers && browsers.size > 0) {
      await this.closeTrackedBrowsers(processorId, { force: true, timeoutMs: 5000 }).catch(() => {});
    }

    // 4. Bersihkan pelacakan
    const pe = this.processorEmails.get(processorId);
    if (pe) { for (const email of pe) this.processingAccounts.delete(normEmail(email)); }
    this.processorEmails.delete(processorId);
    this.processorHeartbeats.delete(processorId);
    this.activeTasks.delete(processorId);
    this.activeProcesses.delete(processorId);
    this.processors.delete(processorId);
    this.proxyWaitQueue = this.proxyWaitQueue.filter(w => {
      if (w.processorId !== processorId) return true;
      if (w.timeoutId) clearTimeout(w.timeoutId);
      try { w.resolve(null); } catch (_) {}
      return false;
    });

    // 5. Tandai "canceled" (bukan "failed") — ini penghentian, bukan error akun.
    //    Kalau process sebenarnya masih hidup, recovery bisa melanjutkannya.
    try {
      if (this.AUTO_CANCEL_BY_SYSTEM) {
        await Process.updateOne({ processorId, status: { $nin: ['completed', 'failed', 'canceled'] } },
          { status: 'canceled', endTime: new Date(), completedAt: new Date() });
      } else {
        await Process.updateOne({ processorId, status: { $nin: ['completed', 'failed', 'canceled'] } },
          { status: 'queue' });
      }
    } catch (err) {
      console.error(`[Watchdog] gagal update status ${processorId}: ${err.message}`);
    }

    // 6. Semaphore tidak boleh menggantung
    if (this.processorSem.count > 0) this.processorSem.forceRelease();
    console.log(`[Watchdog] ✅ ${processorId} dilepas. processorSem: ${this.processorSem.count}/${this.processorSem.max}`);
    setImmediate(() => this.processQueue());
  }

  async checkStuckProcessors() {
    const now = new Date();
    const stuck = [];
    for (const [processorId, hb] of this.processorHeartbeats.entries()) {
      const timeSince    = now - hb.lastHeartbeat;
      const totalRuntime = now - hb.startTime;
      if      (totalRuntime > this.PROCESSOR_TIMEOUT_MS) stuck.push({ processorId, reason: 'timeout' });
      else if (timeSince    > this.STUCK_THRESHOLD_MS)   stuck.push({ processorId, reason: 'no_heartbeat' });
    }

    // ========================================================================
    // JANGAN lepas process yang sedang RECOVERY (2026-09-26)
    //
    // Keluhan Arkan: "kalau lagi recovery terus aku connect-in RDP 2, dia gak
    // bagi task". Penyebabnya: setelah server restart, process dari database
    // dimasukkan kembali ke antrean lewat `queueExistingProcess`/`resumeProcess`
    // TANPA heartbeat. Watchdog lalu menganggapnya "no heartbeat (stuck)" dan
    // melepasnya (status -> queue) → process terus dilepas sebelum sempat
    // membagi task ke RDP worker.
    //
    // Sekarang: process yang masih di antrean (belum benar-benar mulai) diberi
    // heartbeat supaya tidak dianggap macet; yang benar-benar berjalan tetap
    // diawasi seperti biasa.
    // ========================================================================
    const queuedIds = new Set(this.queue.map(t => t.processorId));
    for (const { processorId, reason } of stuck) {
      if (queuedIds.has(processorId)) {
        // Belum mulai berjalan (kim masih di antrean) -> segarkan heartbeat,
        // jangan dilepas. Selama menunggu slot, tidak ada aktivitas yang wajar
        // dianggap "stuck".
        this.updateProcessorHeartbeat(processorId);
        continue;
      }
      await this.watchdogRelease(processorId, reason);
    }

    // ==========================================================================
    // PROSES YATIM DI DATABASE (fix Arkan 2026-10-06: "napa 0 success")
    //
    // BUKTI AUDIT: proses 439c45 berstatus 'running' selama 8 jam, logs kosong,
    // sementara 16 proses lain menumpuk di 'queue' dan 0 proses berubah dalam
    // 30 menit. Penyebabnya: setelah crash/restart, status 'running' tersisa
    // di database PADAHAL thread-nya sudah tidak ada di memori.
    //
    // Watchdog lama HANYA memeriksa yang ada di processorHeartbeats (memori),
    // jadi yatim ini tidak pernah terdeteksi — slot tersangkut, antrean macet
    // selamanya (forceKill juga off karena AUTO_CANCEL_BY_SYSTEM=false).
    //
    // Sekarang: 'running' di database tapi TIDAK ada di memori -> dilepas dan
    // dikembalikan ke antrean supaya sisa akunnya tetap diproses.
    // ==========================================================================
    if (!IS_WORKER) {
      try {
        const ymd = await Process.find({ status: 'running' }, { processorId: 1 }).lean();
        for (const p of ymd) {
          if (this.processors.has(p.processorId)) continue;   // masih hidup -> biarkan
          if (this.activeTasks && this.activeTasks.has(p.processorId)) continue;
          if (queuedIds.has(p.processorId)) continue;         // sudah di antrean
          console.warn(`[Watchdog] 🧟 ${p.processorId} status='running' tapi TIDAK ada di memori (yatim) -> dilepas`);
          this.emitProcessorLog(p.processorId, '🧹 Watchdog: process yatim (tidak ada di memori setelah restart) -> dikembalikan ke antrean', 'warning');
          await this.watchdogRelease(p.processorId, 'yatim (tidak ada di memori)');
        }
      } catch (e) {
        console.warn('[Watchdog] cek yatim gagal:', e.message);
      }
    }
  }

  async forceKillProcessor(processorId, reason) {
    if (!this.AUTO_CANCEL_BY_SYSTEM) {
      console.warn(`[Watchdog] forceKillProcessor skipped for ${processorId} because AUTO_CANCEL_BY_SYSTEM=false`);
      return;
    }
    try {
      const reasonText = reason === 'timeout'      ? 'exceeded max runtime'
                       : reason === 'no_heartbeat' ? 'no heartbeat (stuck)' : reason;

      console.error(`[Watchdog] 💀 Force killing ${processorId} (${reasonText})`);
      this.emitProcessorLog(processorId, `💀 Watchdog: Force killing (${reasonText})`, 'error');

      await Process.updateOne({ processorId }, { status: 'failed', endTime: new Date(), completedAt: new Date() });
      this.emitProcessorError(processorId, `Force killed: ${reasonText}`, 'watchdog_kill');

      // ── CRITICAL: Force close any stuck browsers ──
      const processor = this.processors.get(processorId);
      if (processor) {
        try { 
          processor.cancel(`watchdog_${reason}`); 
        } catch (e) { 
          console.error(`[Watchdog] Error calling processor.cancel(): ${e.message}`); 
        }
      }

      // Force close all tracked browsers for this processor
      const browsers = this.activeBrowsers.get(processorId);
      if (browsers && browsers.size > 0) {
        console.log(`[Watchdog] 🌐 Force closing ${browsers.size} stuck browser(s) for ${processorId}`);
        await this.closeTrackedBrowsers(processorId, { force: true, timeoutMs: 5000 });
      } else {
        console.log(`[Watchdog] No tracked browsers found for ${processorId}`);
      }

      const pe = this.processorEmails.get(processorId);
      if (pe) { for (const email of pe) this.processingAccounts.delete(normEmail(email)); }
      this.processorEmails.delete(processorId);

      this.activeTasks.delete(processorId);
      this.activeProcesses.delete(processorId);
      this.processors.delete(processorId);
      this.processorHeartbeats.delete(processorId);

      // Unblock any proxy waiters for this processor
      this.proxyWaitQueue = this.proxyWaitQueue.filter(w => {
        if (w.processorId === processorId) {
          if (w.timeoutId) clearTimeout(w.timeoutId);
          const first = Array.from(this.proxyPool.entries())[0];
          try { w.resolve(first ? { proxy: first[1].proxy, proxyKey: first[0] } : { proxy: null, proxyKey: 'local' }); } catch (_) {}
          return false;
        }
        return true;
      });

      // FIX: use forceRelease so we never leave a dangling held permit,
      // and wake any queue tasks that were waiting for a slot.
      this.processorSem.forceRelease();
      console.log(`[Watchdog] ✅ Killed ${processorId}. processorSem: ${this.processorSem.count}/${this.processorSem.max}`);

      setImmediate(() => this.processQueue());
    } catch (err) { console.error(`[Watchdog] Error killing ${processorId}:`, err); }
  }

  // ==================== THREAD SLOT WRAPPERS ====================

  /**
   * Non-blocking attempt to grab a processor slot.
   * Returns true if successful (semaphore atomically incremented), false if full.
   * Because tryAcquire() is synchronous, two concurrent callers can NEVER both
   * return true when only one slot remains.
   */
  requestThreadSlot() {
    const ok = this.processorSem.tryAcquire();
    if (ok) console.log(`[GQM] Processor slot acquired: ${this.processorSem.count}/${this.processorSem.max}`);
    return ok;
  }

  releaseThreadSlot() {
    this.processorSem.release();
    console.log(`[GQM] Processor slot released: ${this.processorSem.count}/${this.processorSem.max}`);
    if (!this._shuttingDown && this.queue.length > 0) setImmediate(() => this.processQueue());
  }

  // ==================== PROXY POOL ====================

  initializeProxyPool(proxyList) {
    const hasConcurrent = this.activeProcesses && this.activeProcesses.size > 1;
    if (!hasConcurrent) {
      this.proxyPool.clear();
    }
    if (proxyList.length === 0) {
      const localMaxCount = Math.max(1, this.maxWorkersPerProcessor || 1);
      if (!this.proxyPool.has('local')) {
        this.proxyPool.set('local', { proxy: null, activeCount: 0, maxCount: localMaxCount });
      }
      console.warn(`[GQM] No proxy list provided. Using local pool capacity ${localMaxCount} (worker max: ${this.maxWorkersPerProcessor})`);
      return;
    }
    proxyList.forEach(proxy => {
      const key = `${proxy.ip}:${proxy.port}`;
      const existing = this.proxyPool.get(key);
      if (existing) {
        existing.proxy = proxy;
        existing.maxCount = this.proxyPerThread;
      } else {
        this.proxyPool.set(key, { proxy, activeCount: 0, maxCount: this.proxyPerThread });
      }
    });
    console.log(`Proxy pool: ${proxyList.length} proxies × ${this.proxyPerThread}/proxy`);
  }

  /**
   * Ambil proxy untuk satu akun.
   *
   * PERF/STABILITY FIX 2026-09-24:
   *  - Sebelumnya selalu ambil proxy PERTAMA yang punya slot -> 8 thread sering
   *    dapat exit-IP yang sama -> 403 / IP-limit beruntun.
   *  - Sekarang: pilih proxy paling jarang dipakai (LRU) DAN lewati proxy yang
   *    sedang cooldown (kena 403/407) dari utils/proxyHealth.
   *  - Kalau semua proxy cooldown, tunggu singkat lalu coba lagi (bukan langsung
   *    fallback ke proxy mati).
   */
  async acquireProxy(accountIndex, processorId) {
    const proxyHealth = require('../utils/proxyHealth');
    const preferHealth = process.env.PROXY_HEALTH_ENABLED !== 'false';

    const pick = () => {
      if (preferHealth) {
        // 1) coba LRU (paling lama tidak dipakai) — sebar exit-IP antar thread
        const lru = proxyHealth.pickLeastRecentlyUsed(Array.from(this.proxyPool.values()).map(v => v.proxy).filter(Boolean));
        if (lru) {
          const key = `${lru.proxy.ip}:${lru.proxy.port}`;
          const info = this.proxyPool.get(key);
          if (info && info.activeCount < info.maxCount) {
            info.activeCount++;
            proxyHealth.touchProxy(lru.proxy);
            return { proxy: info.proxy, proxyKey: key };
          }
        }
        // 2) fallback: scan pool tapi tetap lewati yang cooldown
        for (const [proxyKey, info] of this.proxyPool.entries()) {
          if (info.activeCount >= info.maxCount) continue;
          if (info.proxy && proxyHealth.isProxyCooling(info.proxy)) continue;
          info.activeCount++;
          proxyHealth.touchProxy(info.proxy);
          return { proxy: info.proxy, proxyKey };
        }
      } else {
        for (const [proxyKey, info] of this.proxyPool.entries()) {
          if (info.activeCount < info.maxCount) {
            info.activeCount++;
            return { proxy: info.proxy, proxyKey };
          }
        }
      }
      return null;
    };

    const immediate = pick();
    if (immediate) return immediate;

    // Semua slot penuh ATAU semua proxy cooldown -> tunggu, lalu coba lagi.
    return new Promise(resolve => {
      let retry = null;
      const waiter = { resolve: null, accountIndex, processorId, timeoutId: null, settled: false };

      const resolver = (val) => {
        if (waiter.settled) return;
        waiter.settled = true;
        if (waiter.timeoutId) clearTimeout(waiter.timeoutId);
        if (retry) clearInterval(retry);
        const qi = this.proxyWaitQueue.findIndex(w => w === waiter);
        if (qi !== -1) this.proxyWaitQueue.splice(qi, 1);
        resolve(val);
      };
      waiter.resolve = resolver;

      waiter.timeoutId = setTimeout(() => {
        // Last resort: ambil apa saja yang masih punya slot
        for (const [proxyKey, info] of this.proxyPool.entries()) {
          if (info.activeCount < info.maxCount) {
            info.activeCount++;
            return resolver({ proxy: info.proxy, proxyKey });
          }
        }
        const first = Array.from(this.proxyPool.entries())[0];
        if (first) first[1].activeCount++;
        console.warn(`[${processorId}] Proxy wait timeout idx=${accountIndex}, fallback`);
        resolver(first ? { proxy: first[1].proxy, proxyKey: first[0] } : { proxy: null, proxyKey: 'local' });
      }, 180000);

      this.proxyWaitQueue.push(waiter);

      // Retry sejenis polling ringan supaya thread yang terblokir cooldown
      // bisa lanjut begitu ada proxy yang sembuh.
      retry = setInterval(() => {
        if (waiter.settled) { clearInterval(retry); return; }
        const got = pick();
        if (got) {
          resolver(got);
        }
      }, 1500);
      retry.unref && retry.unref();
    });
  }

  releaseProxy(proxyKey, accountIndex, processorId) {
    const info = this.proxyPool.get(proxyKey);
    if (!info) return;
    info.activeCount = Math.max(0, info.activeCount - 1);
    // Cari waiter yang belum ke-handle (yang sudah dapat proxy via retry poll
    // tidak boleh di-wake dua kali -> activeCount bisa drift).
    while (this.proxyWaitQueue.length > 0) {
      const w = this.proxyWaitQueue.shift();
      if (w.settled) continue;
      if (w.timeoutId) clearTimeout(w.timeoutId);
      info.activeCount++;
      w.resolve({ proxy: info.proxy, proxyKey });
      break;
    }
  }

  // ==================== ENQUEUE ====================

  async enqueueCommand(emailList, options, userId, username, fileName) {
    const smartMode = process.env.SMART_DISPATCH !== 'false';
    const mainFree   = this.processorSem.count < this.processorSem.max;
    const workerFree = this.workerRegistry && this.workerRegistry.hasAvailableWorker();

    let forceRemote = false, targetWorkerId = null;

    // SMART MODE (2026-09-26): pembagian ke RDP lain dilakukan oleh
    // SmartDispatcher berbasis slot, BUKAN dengan mengirim satu job utuh ke
    // satu node. Jadi jalur forceRemote di bawah sengaja dilewati — kalau
    // tidak, satu file langsung "dibuang" ke satu RDP dan RDP lain menganggur.
    if (!smartMode && workerFree) {
      const mainLoad = this.processorSem.count / this.processorSem.max;
      const lb = this.workerRegistry.getLeastBusy();
      if (lb) {
        const workerLoad = lb.worker.activeJobs.size / lb.worker.maxCapacity;
        // Assign to worker if worker is less busy OR main is full
        if (workerLoad < mainLoad || !mainFree) {
          forceRemote = true;
          targetWorkerId = lb.id;
        }
      }
    }

    console.log(`[GQM] New upload (${emailList.length} accounts) → ${forceRemote ? `worker ${targetWorkerId}` : (smartMode ? 'smart dispatch' : 'main')} (main: ${this.processorSem.count}/${this.processorSem.max})`);
    return this._createProcessorForChunk(emailList, options, userId, username, fileName, forceRemote, targetWorkerId);
  }

  /**
   * Tambah penghitung statistik kategori (dipakai untuk breakdown dari worker).
   *
   * PERMINTAAN ARKAN (2026-09-30): "breakdown dari worker belum masuk ke website
   * buat reject / already in used". Jalur lokal memakai $inc langsung di
   * bulkWrite; worker mengirim hasil per akun, jadi butuh helper terpisah.
   */
  /**
   * Tambah penghitung statistik kategori (jalur WORKER).
   *
   * ==========================================================================
   * PENJAGA HITUNG-GANDA PER AKUN (perbaikan 2026-10-09).
   *
   * BUKTI dari proses 114ee1 (Arkan): 29 akun, Failed 27, tapi
   * "Wrong Password 44" — kategori LEBIH BESAR dari jumlah akun yang gagal.
   * Itu mustahil: satu akun tidak bisa salah sandi 3x pada dashboard.
   *
   * SEBABNYA: worker mengirim `worker-account-result` SETIAP KALI sebuah akun
   * selesai dicoba — TERMASUK tiap percobaan ulang (login attempt 1/3, 2/3,
   * 3/3). Handler di app.js langsung memanggil fungsi ini tanpa dedup, jadi
   * kategori naik 3x untuk satu akun, sementara `stats.failed` hanya naik 1x
   * (jalur failed memakai `counts`, bukan per-event). Akibatnya breakdown
   * tidak sinkron dengan Total/Failed.
   *
   * Contoh nyata: 17 akun unik wrong_password x rata-rata 2,6 percobaan = 44.
   *
   * PERBAIKAN: satu akun hanya dihitung SEKALI per proses. `seenEmails` adalah
   * Set PER PROSES di memori node ini — bukan di DB, supaya tidak menambah
   * round-trip. Kalau proses di-resume setelah restart, pengulangan bisa
   * terhitung lagi; itu jauh lebih jarang daripada retry di dalam satu proses,
   * dan angka yang meleset sedikit karena restart masih jauh lebih baik
   * daripada kategori yang membengkak berkali-kali.
   *
   * Dipakai HANYA untuk jalur worker. Jalur lokal sudah memanggil updateStats
   * tepat sekali per akun (dijaga terpisah, lihat uji auto-retry).
   * ==========================================================================
   *
   * @param {string} processorId
   * @param {object} inc            field yang dinaikkan, mis. { 'stats.wrongPassword': 1 }
   * @param {string} [email]        akun yang menghasilkan inc ini (kunci dedup)
   * @returns {boolean} true kalau dihitung, false kalau dilewati (sudah pernah)
   */
  /**
   * Klasifikasi pesan kegagalan -> nama field statistik.
   *
   * ==========================================================================
   * SATU SUMBER UNTUK DUA JALUR (perbaikan 2026-10-09).
   *
   * BUG NYATA: jalur LOKAL (updateStats di bawah) dan jalur WORKER (handler
   * `worker-account-result` di app.js) memakai daftar aturan yang DITULIS
   * TERPISAH. Akibatnya keduanya menyimpang seiring waktu — mis. `account_deleted`,
   * `account_disabled`, dan `challenge_login_account_rejected` dikenali jalur
   * lokal tetapi TIDAK dikenali jalur worker, sehingga hasil dari RDP worker
   * jatuh ke "Kegagalan Lain" dan breakdown tidak sinkron dengan Failed
   * (keluhan Arkan pada process ab6ba6).
   *
   * Sekarang aturannya HANYA di sini. app.js memanggil fungsi ini, dan jalur
   * lokal memakai daftar yang sama supaya tidak bisa lagi berbeda.
   *
   * URUTAN PENTING: pola yang lebih spesifik diperiksa lebih dulu. Contoh:
   * "challenge_login_account_rejected" juga memuat kata "rejected", jadi harus
   * dicek SEBELUM pola 'rejected' yang lebih umum.
   * ==========================================================================
   *
   * @param {string} message pesan kegagalan
   * @returns {{field:string, kategori:string}} field statistik + nama kategori UI
   */
  /**
   * ==========================================================================
   * CATAT SUKSES — SATU TEMPAT UNTUK DUA JALUR (perbaikan 2026-10-15)
   *
   * BUG NYATA (Arkan): "success count nya selalu lebih 1 padahal di list email
   * gk begitu". Laporan proses 9f09e6: Success = 4, tapi Success Results = 3
   * (ivananasrullah744, latifsetyowati980, citrayuliana784).
   *
   * SEBABNYA: jalur WORKER menaikkan penghitung sukses TANPA mencatat emailnya.
   *   - jalur lokal  (GQM.updateStats)   : $inc stats.success  + $push successEmails
   *   - jalur worker (app.js, hasil RDP) : $inc stats.success  SAJA  <-- EMAIL HILANG
   *
   * Jadi akun yang dikerjakan RDP menambah angka "Success" tapi TIDAK muncul di
   * daftar "Success Results". Selisihnya persis sebanyak akun yang dikerjakan
   * worker — dan memang Arkan memakai 5 RDP, jadi hampir semua sukses datang
   * dari worker sementara daftarnya kosong.
   *
   * Akibat lanjutan: `successEmails` juga dipakai untuk daftar unduhan TXT/Excel
   * dan untuk `stats.processed`, sehingga berkas hasil tidak lengkap.
   *
   * Sekarang KEDUA jalur memakai fungsi ini. Menaikkan angka dan mencatat email
   * tidak bisa lagi terpisah.
   *
   * Penjaga ganda: `incrementProcessorStats` sudah men-dedup per email per
   * proses, dan di sini `$addToSet` dipakai (bukan `$push`) supaya email yang
   * sama tidak pernah tercatat dua kali walau laporan datang berulang.
   * ==========================================================================
   *
   * @param {string} processorId id proses
   * @param {string} email email akun yang sukses
   * @param {object} [extra] successAccounts yang mau ikut disimpan (opsional)
   * @param {object} [incTambahan] kenaikan statistik tambahan (mis. stats.processed)
   * @returns {Promise<boolean>} true kalau dicatat, false kalau sudah pernah
   */
  async catatSukses(processorId, email, extra = null, incTambahan = {}) {
    if (!processorId || !email) return false;
    if (!this._suksesTercatat) this._suksesTercatat = new Map();
    let perProc = this._suksesTercatat.get(processorId);
    if (!perProc) { perProc = new Set(); this._suksesTercatat.set(processorId, perProc); }
    const norm = String(email).trim().toLowerCase();
    if (perProc.has(norm)) return false;   // sudah dicatat jalur ini
    perProc.add(norm);

    // ATOMIK, 2 fase. Fase 1 mengklaim email; kalau akun BELUM pernah dihitung
    // sebagai processed, barulah counter dinaikkan. Tanpa ini satu akun bisa
    // masuk processed dua kali (kasus nyata: "173 / 154").
    const klaim = await Process.updateOne(
      { processorId, processedEmails: { $ne: email } },
      { $addToSet: { processedEmails: email, successEmails: email } }
    );
    if (!klaim || klaim.matchedCount === 0) {
      // email sudah pernah diproses: jangan naikkan processed, cukup tandai sukses
      const toSet2 = { successEmails: email };
      const u2 = { $addToSet: toSet2 };
      if (extra) u2.$addToSet.successAccounts = extra;
      await Process.updateOne({ processorId }, u2);
      return false;
    }

    const inc = { accountSuccess: 1, accountRemaining: -1, 'stats.processed': 1, 'stats.success': 1, 'stats.remaining': -1, ...incTambahan };
    const update = { $inc: inc };
    if (extra) update.$addToSet = { successAccounts: extra };

    await Process.updateOne({ processorId }, update);
    return true;
  }

  /**
   * ==========================================================================
   * CATAT GAGAL — SATU TEMPAT UNTUK DUA JALUR (perbaikan 2026-10-15)
   *
   * BUG NYATA (Arkan, laporan 98f7f0):
   *   Total 28 | Processed 5 | Failed 5
   *   TAPI kategori: notFound 1 + captcha 7 + twoFA 13 + challenge 1 = 22
   *   dan Skipped 6.  6 + 22 = 28 -> SEMUA akun sebenarnya terhitung,
   *   hanya counter processed/failed yang MACET di 5.
   *
   * SEBABNYA KESALAHANKU SENDIRI: saat membuang kenaikan BORONGAN di
   * SmartDispatcher (penyebab "6 dari 3"), kenaikan stats.processed dan
   * stats.failed untuk akun gagal WORKER ikut hilang. Sukses sudah punya
   * catatSukses(), GAGAL tidak punya padanannya:
   *     sukses worker -> catatSukses()  -> processed + success  ✅
   *     gagal worker  -> hanya kategori -> processed TIDAK naik  ❌
   *
   * AKIBAT LANJUTAN: status 'completed' diputuskan dari daftar
   * processedEmails (yang terisi dari ringkasan chunk), sedangkan progress
   * ditampilkan dari stats.processed (yang macet) -> proses terlihat
   * "completed 5/28 (17.9%)" — dua sumber yang tidak sinkron.
   *
   * Sekarang gagal punya satu pintu yang sama bentuknya dengan catatSukses:
   * menaikkan counter (processed/failed/kategori/accountFailed/remaining),
   * mencatat daftar (failedEmails, processedEmails) dan alasan (failedReasons)
   * dalam SATU panggilan, dengan penjaga dedup per email per proses.
   * ==========================================================================
   *
   * @param {string} processorId id proses
   * @param {string} email email akun yang gagal
   * @param {{field:string, kategori:string}} klas hasil klasifikasiGagal()
   * @param {string} [pesan] alasan asli (disimpan ke failedReasons)
   * @returns {Promise<boolean>} true kalau dicatat, false kalau sudah pernah
   */
  async catatGagal(processorId, email, klas, pesan = '') {
    if (!processorId || !email) return false;
    const field = klas && klas.field ? klas.field : 'otherFailures';
    if (!this._gagalTercatat) this._gagalTercatat = new Map();
    let perProc = this._gagalTercatat.get(processorId);
    if (!perProc) { perProc = new Set(); this._gagalTercatat.set(processorId, perProc); }
    const norm = String(email).trim().toLowerCase();
    if (perProc.has(norm)) return false;   // sudah dicatat jalur ini
    perProc.add(norm);

    // Akun yang SUDAH sukses tidak boleh ikut dihitung gagal (bisa terjadi kalau
    // percobaan pertama gagal lalu diulang dan sukses).
    const sudahSukses = await Process.findOne(
      { processorId, successEmails: norm },
      { projection: { _id: 1 } }
    ).catch(() => null);
    if (sudahSukses) return false;

    const klaimGagal = await Process.updateOne(
      { processorId, processedEmails: { $ne: email } },
      {
        $addToSet: { processedEmails: email, failedEmails: email },
        $push: { failedReasons: { email, reason: field, message: String(pesan || '').slice(0, 200) } },
        $inc: {
          accountFailed: 1,
          accountRemaining: -1,
          'stats.processed': 1,
          'stats.failed': 1,
          [`stats.${field}`]: 1,
          'stats.remaining': -1
        }
      }
    );
    if (klaimGagal && klaimGagal.matchedCount === 0) {
      // akun sudah dihitung sebelumnya: cukup catat alasannya, jangan naikkan counter
      await Process.updateOne(
        { processorId },
        { $push: { failedReasons: { email, reason: field, message: String(pesan || '').slice(0, 200) } } }
      );
      return false;
    }
    return true;
  }

  klasifikasiGagal(message) {
    const m = String(message || '').toLowerCase();
    const cocok = (pola) => pola.some(x => m.includes(x));

    // URUTAN: spesifik -> umum.
    if (cocok(['email_already_in_use']))                                    return { field: 'emailAlreadyInUse', kategori: 'Email Already in Use' };
    if (cocok(['already_connected']))                                       return { field: 'alreadyConnected', kategori: 'Already Connected' };
    if (cocok(['already_in_database']))                                     return { field: 'alreadyInDatabase', kategori: 'Already in DB' };
    if (cocok(['account_deleted', 'deletedaccount']))                       return { field: 'rejectedGoogle', kategori: 'Rejected Google' };
    if (cocok(['account_disabled', 'disabledaccount']))                     return { field: 'rejectedGoogle', kategori: 'Rejected Google' };
    if (cocok(['challenge_login_account_rejected']))                        return { field: 'rejectedGoogle', kategori: 'Rejected Google' };
    if (cocok(['akun_diblokir_google']))                                    return { field: 'rejectedGoogle', kategori: 'Rejected Google' };
    if (cocok(['wrong_password', 'incorrect_password']))                    return { field: 'wrongPassword', kategori: 'Wrong Password' };
    if (cocok(['email_not_found', 'not_found']))                            return { field: 'notFound', kategori: 'Not Found' };
    if (cocok(['otp_required', '2fa', 'two_fa']))                           return { field: 'twoFA', kategori: '2FA Required' };
    // PENTING: 'captcha' DIPERIKSA SEBELUM 'challenge'.
    // `recaptcha_challenge` memuat KEDUA kata. Kalau 'challenge' lebih dulu,
    // kegagalan captcha masuk ke kategori "Challenge Login" dan kotak "Captcha"
    // di dashboard tetap 0 padahal captcha gagal berkali-kali.
    // Ditemukan oleh uji kategori: 13 pesan nyata harus mendarat di kategori
    // yang benar, dan `recaptcha_challenge` sempat salah mendarat.
    if (cocok(['recaptcha', 'captcha']))                                    return { field: 'captcha', kategori: 'Captcha' };
    if (cocok(['challenge_login', 'challenge', 'recovery']))                return { field: 'challengeLogin', kategori: 'Challenge Login' };
    if (cocok(['registrasi selesai tanpa token', 'growtopia_name_registration_failed', 'nama_growid_ditolak',
               'retry_needed_new_link', 'logon_name_input_not_found', 'needs_registration',
               'registrasi growid gagal']))                                 return { field: 'registrasiGagal', kategori: 'Registrasi Gagal' };
    if (cocok(['timeout', 'timed out']))                                    return { field: 'timeoutGagal', kategori: 'Timeout' };
    if (cocok(['proxy', '403', 'ip_limit']))                                return { field: 'proxyGagal', kategori: 'Proxy Gagal' };
    if (cocok(['browser', 'slot']))                                         return { field: 'browserGagal', kategori: 'Browser Gagal' };
    // 'rejected' umum sengaja di BELAKANG supaya pola spesifik di atas tidak
    // tertelan (mis. "account_deleted ... rejected").
    if (cocok(['rejected']))                                                return { field: 'rejectedGoogle', kategori: 'Rejected Google' };
    if (cocok(['skip']))                                                    return { field: 'skipped', kategori: 'Skipped' };
    // PENAMPUNG WAJIB: apa pun yang belum punya kategori masuk ke sini, supaya
    // TOTAL kategori SELALU sama dengan stats.failed.
    return { field: 'otherFailures', kategori: 'Kegagalan Lain' };
  }

  incrementProcessorStats(processorId, inc = {}, email = null) {
    if (!processorId || !Object.keys(inc).length) return false;
    try {
      if (email) {
        const kunci = String(email).trim().toLowerCase();
        if (!this._kategoriSudahDihitung) this._kategoriSudahDihitung = new Map();
        let set = this._kategoriSudahDihitung.get(processorId);
        if (!set) { set = new Set(); this._kategoriSudahDihitung.set(processorId, set); }
        if (set.has(kunci)) {
          return false;   // akun ini sudah pernah dihitung untuk proses ini
        }
        set.add(kunci);
      }

      // Process sudah di-import di bagian atas berkas
      Process.updateOne({ processorId }, { $inc: inc }).catch(err =>
        console.error(`[${processorId}] stats worker err:`, err.message)
      );
      return true;
    } catch (e) {
      console.error('incrementProcessorStats err:', e.message);
      return false;
    }
  }

  async _createProcessorForChunk(emailList, options, userId, username, fileName, forceRemote = false, targetWorkerId = null) {
    const processorId = uuidv4().substring(0, 6);

    const newProcess = new Process({
      processorId, userId, username, fileName, nodeId: NODE_ID,
      accountTotal: emailList.length, accountSuccess: 0, accountFailed: 0,
      accountRemaining: emailList.length, chunkCount: 1, chunksCompleted: 0,
      stats: { total: emailList.length, processed: 0, success: 0, failed: 0, remaining: emailList.length, notFound: 0, wrongPassword: 0, alreadyConnected: 0, alreadyInDatabase: 0, captcha: 0, captchaRegister: 0, captchaLogin: 0, twoFA: 0, challengeLogin: 0, rejectedGoogle: 0, emailAlreadyInUse: 0, registrasiGagal: 0, timeoutGagal: 0, proxyGagal: 0, browserGagal: 0, otherFailures: 0, skipped: 0 },
      successEmails: [], alreadyConnectedEmails: [], alreadyInDatabaseEmails: [],
      originalAccounts: emailList, successAccounts: [], logs: [],
      options: options,  // <-- SAVE OPTIONS TO DATABASE
      status: 'queue', startTime: new Date(), createdAt: new Date(), canceled: false
    });
    await newProcess.save();
    console.log(`[${processorId}] Process created (nodeId: ${NODE_ID}, change_password: ${options.change_password || false})`);

    const task = { emailList, options, processorId, userId, username, fileName, canceled: false, forceRemote, targetWorkerId };
    this.queue.push(task);
    setImmediate(() => this.processQueue());
    return processorId;
  }

  // ==================== PROCESS QUEUE (mutex + pending-flag) ====================

  async processQueue() {
    if (this._shuttingDown) {
      this.isProcessing = false;
      return;
    }

    if (this._processQueueRunning) {
      // Don't skip silently — flag for re-run after current pass
      this._processQueuePending = true;
      return;
    }
    this._processQueueRunning = true;
    this._processQueuePending = false;

    try {
      let i = 0;
      while (i < this.queue.length) {
        const task = this.queue[i];

        // Drop canceled
        if (task.canceled) {
          this.queue.splice(i, 1);
          Process.updateOne(
            { processorId: task.processorId, status: { $ne: 'canceled' } },
            { status: 'canceled', endTime: new Date(), completedAt: new Date() }
          ).catch(err => console.error('Cancel DB error:', err.message));
          continue;
        }

        // Double-dispatch guard
        if (this.activeTasks.has(task.processorId)) {
          console.warn(`[GQM] ⚠️  ${task.processorId} already active, removing from queue`);
          this.queue.splice(i, 1);
          continue;
        }

        let dispatched = false;

        // 1. Explicit remote worker
        if (task.forceRemote && this.workerRegistry && this.workerRegistry.hasAvailableWorker()) {
          this.queue.splice(i, 1);
          dispatched = this.workerRegistry.assignJob(task, task.targetWorkerId || null);
          if (dispatched) {
            task.isRemote = true;
            this.activeTasks.set(task.processorId, task);
            console.log(`[GQM] 📤 ${task.processorId} → remote worker`);
          } else {
            this.queue.splice(i, 0, task); // put back
          }
        }

        // 2. Local — atomic slot grab via tryAcquire
        if (!dispatched) {
          const got = this.processorSem.tryAcquire();
          if (got) {
            this.queue.splice(i, 1);
            this.activeTasks.set(task.processorId, task);
            console.log(`[GQM] ▶️  ${task.processorId} → local (${this.processorSem.count}/${this.processorSem.max})`);
            // processUserRequest MUST release the slot in its finally block
            this.processUserRequest(task).catch(err => console.error(`[${task.processorId}] fatal:`, err));
            dispatched = true;
          }
        }

        // 3. Fallback remote worker — HANYA kalau smart dispatch dimatikan.
        //    Di mode smart, pengiriman ke RDP lain diatur SmartDispatcher
        //    berbasis slot thread (bukan satu job utuh per node).
        if (!dispatched && process.env.SMART_DISPATCH === 'false' && this.workerRegistry && this.workerRegistry.hasAvailableWorker()) {
          this.queue.splice(i, 1);
          dispatched = this.workerRegistry.assignJob(task);
          if (dispatched) {
            task.isRemote = true;
            this.activeTasks.set(task.processorId, task);
            console.log(`[GQM] 📤 ${task.processorId} → remote worker (fallback)`);
          } else {
            this.queue.splice(i, 0, task);
          }
        }

        if (!dispatched) i++;
      }

      this.isProcessing = this.processorSem.count > 0 || this.queue.length > 0;
    } finally {
      this._processQueueRunning = false;
      // Re-run if something was waiting while we held the lock
      if (this._processQueuePending) {
        this._processQueuePending = false;
        setImmediate(() => this.processQueue());
      }
    }
  }

  // ==================== CORE PROCESSING ====================

  async processUserRequest(task) {
    let { processorId, emailList, options, userId, username, fileName, isResume } = task;

    // =========================================================================
    // SETELAN CAPTCHA SOLVER PER-PENGGUNA (permintaan Arkan 2026-10-09).
    //
    // Setelan ini milik PENGGUNA yang meng-upload, jadi tidak boleh dititipkan
    // ke process.env: dua pengguna yang memproses bersamaan akan saling
    // menimpa nilai itu. Karena itu proses didaftarkan + dijalankan di dalam
    // konteks async miliknya sendiri (utils/captchaPref.js), dan seluruh
    // pembacaan di dalamnya (termasuk yang tidak menerima `options`) melihat
    // nilai yang benar.
    //
    // Nilai `null` diperlakukan sebagai "belum diatur" -> jatuh ke setelan
    // GLOBAL admin, sehingga mematikan solver secara global tetap berfungsi.
    // =========================================================================
    const { jalankanDenganSetelan } = require('../utils/captchaPref');
    const setelanCaptcha = options ? options.autoSolveCaptcha : null;
    console.log(`[${processorId}] captcha solver untuk proses ini: ${setelanCaptcha === false ? 'MATI' : setelanCaptcha === true ? 'NYALA' : 'ikut setelan global'}`);

    return await jalankanDenganSetelan(processorId, setelanCaptcha, async () => {

    // =========================================================================
    // SSRF/design fix (2026-09-24): kalau task datang TANPA options.proxy,
    // sebelumnya proxy pool diisi 'local' (semua thread pakai IP mesin yang
    // sama) — inilah yang bikin 403/IP-limit beruntun. Sekarang fallback baca
    // proxy.txt supaya thread tetap dapat exit-IP berbeda.
    // =========================================================================
    if (!options || !options.proxy) {
      try {
        const { loadProxyList } = require('../utils/helpers');
        const arr = (await loadProxyList()) || [];
        if (arr.length > 0) {
          const text = arr
            .map(p => `${p.ip}:${p.port}:${p.username || ''}:${p.password || ''}`)
            .join('\n');
          options = { ...(options || {}), proxy: text };
          console.log(`[${processorId}] 📋 options.proxy kosong → fallback proxy.txt (${arr.length} proxy)`);
        }
      } catch (e) {
        console.warn(`[${processorId}] fallback proxy.txt gagal: ${e.message}`);
      }
    }

    this.processorEmails.set(processorId, new Set());
    console.log(`[${processorId}] ${isResume ? '🔄 RESUMING' : 'Starting'} (${emailList.length} accounts) processorSem: ${this.processorSem.count}/${this.processorSem.max}`);
    this.emitProcessorLog(processorId, `${isResume ? 'Resuming' : 'Starting'} ${emailList.length} accounts`, 'info');

    // Hard backup timeout — in case finally somehow doesn't run
    const processorTimeout = setTimeout(async () => {
      console.error(`[${processorId}] ⚠️ HARD TIMEOUT`);
      try { await Process.updateOne({ processorId }, { status: 'failed', endTime: new Date(), completedAt: new Date() }); } catch (_) {}
      this.activeTasks.delete(processorId);
      this.activeProcesses.delete(processorId);
      this.processors.delete(processorId);
      this.unregisterProcessorHeartbeat(processorId);
      this.processorSem.forceRelease(); // never leave a dangling permit
      setImmediate(() => this.processQueue());
    }, this.PROCESSOR_TIMEOUT_MS);

    this.registerProcessorHeartbeat(processorId);

    try {
      const existingProcess = await Process.findOne({ processorId });
      if (!existingProcess) throw new Error(`Process ${processorId} not found`);

      // If options not provided in task (e.g., from recovery), get from database
      if (!options && existingProcess.options) {
        options = existingProcess.options;
        console.log(`[${processorId}] Using options from database: change_password=${options.change_password || false}`);
      }

      existingProcess.status  = 'running';
      existingProcess.startTime = new Date();
      existingProcess.nodeId  = NODE_ID;
      await existingProcess.save();

      this.activeProcesses.set(processorId, existingProcess);
      this.emitProcessorLog(processorId, 'Process started', 'info');

      const proxyList = options.proxy
        ? options.proxy.split('\n').filter(p => p.trim()).map(p => {
            const parts = p.trim().split(':').map(s => s.trim());
            const [ip, port, uname, pass, type] = parts;
            return { 
              ip, 
              port, 
              username: uname, 
              password: pass,
              type: type || 'socks5' // Default to socks5 if not specified
            };
          })
        : [];

      this.initializeProxyPool(proxyList);

      // ── PERF: saring akun yang sudah punya token, 1 query untuk seluruh file ─
      // Dulu: 1 query DB per akun (di sini) + 1 lagi di account_processor_bot.
      // Sekarang: 1 query batch di awal. Akun yang sudah ada token ditandai
      // skipped supaya hitungan tetap konsisten (processed + skipped = total).
      let filteredOut = 0;
      if (emailList.length > 1 && process.env.SKIP_EXISTING_BATCH !== 'false') {
        try {
          const { checkEmailsExistBatch } = require('../utils/database');
          const t0 = Date.now();
          const existing = await checkEmailsExistBatch(emailList.map(a => a.email));
          if (existing.size > 0) {
            const before = emailList.length;
            emailList = emailList.filter(a => !existing.has(String(a.email || '').trim().toLowerCase()));
            filteredOut = before - emailList.length;
            this.emitProcessorLog(
              processorId,
              `⏭️ ${filteredOut} akun SUDAH ADA + PUNYA TOKEN di database — dilewati (1 query batch ${Date.now() - t0}ms, sisa ${emailList.length})`,
              'warning'
            );
            // Daftar emailnya ikut dilaporkan supaya bisa DIPERIKSA — dulu hanya
            // jumlahnya, sehingga tidak bisa dibedakan "benar sudah ada token"
            // dari "cuma pernah diproses" (keluhan Arkan 2026-10-16).
            try {
              const contohSkip = Array.from(existing).slice(0, 10);
              this.emitProcessorLog(
                processorId,
                `   contoh akun yang sudah punya token: ${contohSkip.join(', ')}${existing.size > contohSkip.length ? ` (+${existing.size - contohSkip.length} lagi)` : ''}`,
                'info'
              );
            } catch (_) {}
            try {
              // ============================================================
              // 'stats.processed' TIDAK dinaikkan di sini (perbaikan 2026-10-15).
              //
              // BUG NYATA (Arkan): laporan proses 9f09e6 menampilkan
              // "Progress 11/10 (110.0%)" dan "Processed 11" dari "Total 10".
              //
              // Sebabnya: akun yang disaring karena SUDAH PUNYA TOKEN dihitung
              // 'processed' di sini, lalu juga dihitung 'processed' lagi saat
              // diproses normal. Satu penyaringan = dua kenaikan.
              //
              // ==================================================================
              // SKIPPED MASUK PROCESSED (perbaikan final 2026-10-15)
              //
              // PERMINTAAN ARKAN (berulang): "yg skipped in db masuk processed
              // lah harusnya", "💎 Skipped (In DB) langsung masukin ke
              // ⚙️ Processed". Ia BENAR — skipped = SUDAH DITANGANI (dilewati),
              // jadi harus ikut dihitung processed.
              //
              // Riwayat keputusan aku yang bolak-balik (maaf):
              //   - SEMULA: processed + skipped di sini  -> Processed > Total
              //     (laporan 9f09e6: Processed 11 dari Total 10)
              //   - LALU : aku hapus processed di sini -> Processed macet
              //     (laporan 98f7f0: Processed 5 dari 28; 3776ee: 7/13)
              //   - SEKARANG: dua-duanya dinaikkan, TAPI akun ini TIDAK AKAN
              //     dihitung lagi di jalur normal karena SUDAH dikeluarkan dari
              //     emailList (filter). Jadi tidak dobel.
              //
              // Kuncinya: 'processed' + 'skipped' + 'remaining' turun/dinaikkan
              // BARENG, dan email-body-nya dikeluarkan dari emailList sebelum
              // diproses — jadi tidak pernah masuk jalur pemrosesan normal lagi.
              // ==================================================================
              // ==================================================================
              // DIPISAH: "sudah ada di DB" vs "dilewati karena sebab lain"
              // (perbaikan 2026-10-16 — permintaan Arkan)
              //
              // 🔴 MASALAH ARKAN: "tpi yg kuliat ini cuma akun yg sekedar pernah
              // di process aja, bukan bener bener dh ada token dengan email
              // tersebut". Ia BENAR — dan sebabnya di DASHBOARD:
              // `views/user/processDetail.js` berlabel "💾 Skipped (In DB)" tetapi
              // menampilkan `stats.skipped`, yang diisi oleh TUJUH penyebab
              // berbeda (penjaga duplikat, cancel, pesan 'skip', email ganda di
              // file, akun dipakai proses lain, ...). Angkanya jadi campuran.
              //
              // Sekarang dipisah tegas:
              //   stats.skippedInDb → HANYA akun yang emailnya ADA di database
              //                       DAN punya token (definisi Arkan).
              //   stats.skipped     → dilewati karena sebab LAIN (bukan di DB).
              // Keduanya tetap menaikkan `processed` supaya processed = Total.
              // ==================================================================
              await Process.updateOne({ processorId }, {
                $inc: {
                  accountRemaining: -filteredOut,
                  'stats.processed': filteredOut,
                  'stats.skipped': filteredOut,
                  'stats.skippedInDb': filteredOut,
                  'stats.remaining': -filteredOut
                }
              });
            } catch (_) {}
            for (let k = 0; k < filteredOut; k++) this.incrementSkipped(processorId);
          }
        } catch (e) {
          this.emitProcessorLog(processorId, `batch filter gagal, lanjut per-akun: ${e.message}`, 'warning');
        }
      }

      if (emailList.length === 0) {
        this.emitProcessorLog(processorId, 'Semua akun sudah ada di database — tidak ada yang perlu diproses', 'info');
        await Process.updateOne({ processorId }, { status: 'completed', endTime: new Date(), completedAt: new Date() });
        return;
      }

      const totalProxySlots = Array.from(this.proxyPool.values()).reduce((sum, p) => sum + (p.maxCount || 0), 0);
      const effectiveConcurrency = Math.min(this.workerSem.max, totalProxySlots || this.workerSem.max);
      console.log(`[${processorId}] Concurrency plan => workerSem.max=${this.workerSem.max}, proxySlots=${totalProxySlots}, effective=${effectiveConcurrency}`);
      if (effectiveConcurrency <= 1) {
        console.warn(`[${processorId}] ⚠️ Effective concurrency is ${effectiveConcurrency}. Check MAX_THREAD, PROXY_PER_THREAD, and proxy list delivery.`);
      }

      const proxy  = proxyList.length > 0 ? proxyList[0] : null;
      const thread = new ThreadManager(processorId, proxy, this);
      this.processors.set(processorId, thread);
      this.updateProcessorStats(processorId, { status: 'processing', currentBatch: processorId });

      let successCount = 0, failedCount = 0;
      let detailStats  = { notFound: 0, wrongPassword: 0, alreadyConnected: 0, alreadyInDatabase: 0, captcha: 0, captchaRegister: 0, captchaLogin: 0, twoFA: 0, challengeLogin: 0, rejectedGoogle: 0, emailAlreadyInUse: 0, registrasiGagal: 0, timeoutGagal: 0, proxyGagal: 0, browserGagal: 0, otherFailures: 0, skipped: 0 };
      let currentIndex = 0;
      const activeWorkers = new Set();
      // Dipakai bersama oleh mode smart dispatch DAN mode lokal di bawah.
      const allWorkers = [];
      let consecutiveCriticalErrors = 0, consecutiveTimeouts = 0;
      const maxCritical = 15, maxTimeouts = 8;

      const isCriticalError = (msg) => {
        if (!msg) return false;
        const m = msg.toLowerCase();
        if (['recaptcha','captcha','wrong_password','incorrect_password','email_not_found','not_found','already_connected','already_in_database','otp_required','2fa','challenge','recovery_email'].some(e => m.includes(e))) return false;
        return ['browser','crash','exception','proxy','connection refused','econnrefused','network error'].some(e => m.includes(e));
      };

      // ── processOneAccount ──────────────────────────────────────────────────
      // NOTE: workerSem.tryAcquire() is called in the outer loop BEFORE this
      // is invoked. Always release in the inner finally block.
      const processOneAccount = async (account, actualIndex) => {
        // `sudahDihitung: false` → akun ini BELUM masuk statistik apa pun.
        // `updateStats()` akan menghitungnya sebagai skipped (processed + skipped
        // naik, accountRemaining turun) supaya `processed` selalu = Total.
        // Lihat blok 2026-10-16 di updateStats().
        if (thread.isCanceled) return { skipped: true, sudahDihitung: false };

        if (this.AUTO_CANCEL_BY_SYSTEM && (consecutiveCriticalErrors >= maxCritical || consecutiveTimeouts >= maxTimeouts)) {
          if (!thread.isCanceled) {
            const reason = `circuit_breaker(critical=${consecutiveCriticalErrors}/${maxCritical}, timeout=${consecutiveTimeouts}/${maxTimeouts})`;
            thread.cancelReason = reason;
            thread.isCanceled = true;
            console.error(`[${processorId}] ⚠️ Circuit breaker triggered: ${reason}`);
            this.emitProcessorLog(processorId, `⚠️ Auto-cancel triggered: ${reason}`, 'warning');
          }
          return { skipped: true, circuitBreaker: true, sudahDihitung: false };
        }

        if (this.processingAccounts.has(normEmail(account.email))) {
          console.log(`[${processorId}] Duplicate: ${account.email}`);
          // INILAH penyumbang "Already in DB (Skipped)" yang dulu tidak pernah
          // masuk statistik: akun di-skip karena penjaga duplikat, tetapi tidak
          // ada jalur lain yang menaikkan `processed`/menurunkan
          // `accountRemaining` untuknya. `sudahDihitung: false` membuat
          // updateStats() mencatatnya supaya `processed` tetap = Total.
          return { skipped: true, duplicate: true, sudahDihitung: false, account };
        }

        this.processingAccounts.add(normEmail(account.email));
        const pe = this.processorEmails.get(processorId);
        if (pe) pe.add(account.email);

        let proxyKey = null;
        // Disimpan di LUAR try supaya masih bisa diakses di catch. Penting untuk
        // timeout: Promise.race TIDAK membatalkan promise yang kalah, jadi
        // prosesnya masih jalan di belakang memegang browser + slot. Tanpa
        // menyimpannya, percobaan ulang bisa berjalan BERSAMAAN dengan sisa
        // proses lama = dua browser untuk akun yang sama.
        let prosesAkun = null;
        try {
          const pr = await this.acquireProxy(actualIndex, processorId);
          proxyKey  = pr.proxyKey;

          // ==========================================================================
          // TIMEOUT PER AKUN (permintaan Arkan/Hunter 2026-10-06):
          //   "atau ya timeout nya di lama in"
          //
          // Dulu hard-code 5 menit — terlalu pendek untuk alur yang melewati
          // login Google + challenge + CapMonster (sendiri bisa 3-5 menit),
          // sehingga akun sering timeout, "masih lanjut diproses di belakang",
          // lalu saat di-upload ulang jadi SKIP — akun tidak pernah masuk batch.
          //
          // Sekarang: default 10 menit, bisa diatur lewat env ACCOUNT_TIMEOUT_MS.
          // ==========================================================================
          prosesAkun = this.processAccount(thread, account, proxyList, actualIndex, { ...options, skipEmailCheck: true });
          const hasilAkun = await Promise.race([
            prosesAkun,
            new Promise((_, rej) => setTimeout(() => rej(new Error('Account processing timeout - exceeded ' + Math.round(ACCOUNT_TIMEOUT_MS / 60000) + ' minutes')), ACCOUNT_TIMEOUT_MS))
          ]);
          const result = hasilAkun;

          if (result.status) {
            consecutiveCriticalErrors = 0; consecutiveTimeouts = 0;
            try {
              // ============================================================
              // VERIFIKASI TOKEN TERSIMPAN (audit 2026-09-27)
              //
              // BUKTI NYATA: process 77b45d melaporkan 159 sukses di
              // successEmails, tapi hanya 49 yang benar-benar ADA di koleksi
              // accounts — selisihnya 110 (69%) HILANG tanpa jejak error.
              //
              // Penyebabnya: `result.status === true` dipercaya apa adanya.
              // Token disimpan di dalam bypassAccount (saveTokenToDatabase),
              // dan nilai baliknya bisa true walau tulisnya gagal; sedangkan
              // `account_processor_bot` juga menyimpan token hasil
              // `statusBypassing.token`. Kalau salah satu jalur gagal, akun
              // tetap dicatat SUKSES di sini.
              //
              // Sekarang: token WAJIB terbukti ada di database sebelum akun
              // dihitung sukses. Kalau tidak ada → dihitung GAGAL (dan tidak
              // masuk batch admin), supaya angka dashboard tidak berbohong.
              // ============================================================
              // ================================================================
              // TEGAS: TIDAK BOLEH SUKSES TANPA TOKEN TERBUKTI DI DATABASE
              // (permintaan Arkan 2026-09-29: "jangan cap sukses klo di db gk ada
              // tokennya").
              //
              // KENAPA DEFAULT-NYA GAGAL: verifikasi sebelumnya fail-open — kalau
              // pengecekan tidak bisa dijalankan (driver error / koneksi putus),
              // akun tetap dianggap sukses. Kalau DB-nya memang tidak bisa
              // dibaca, kita TIDAK PUNYA bukti tokennya tersimpan, jadi akun itu
              // tidak boleh dicap sukses. Salah menandai sukses = akun masuk batch
              // dan tidak pernah diproses ulang.
              // ================================================================
              let tokenPersisted = false;
              let verifyNote = '';
              try {
                const { verifyTokenStored } = require('../utils/database');
                const expect = result.token ? String(result.token) : null;
                tokenPersisted = await verifyTokenStored(account.email, expect);
              } catch (vErr) {
                tokenPersisted = false;
                verifyNote = ` (verifikasi gagal dijalankan: ${vErr.message})`;
                console.warn(`[${processorId}] verifikasi token error ${account.email}: ${vErr.message}`);
              }

              if (!tokenPersisted) {
                // Token tidak ada / tidak terbukti di database → akun TIDAK dicap sukses.
                // Ini menutup celah "sukses tapi tidak masuk database".
                Process.updateOne(
                  { processorId },
                  { $addToSet: { tokenNotPersistedEmails: account.email } }
                ).catch(() => {});
                this.emitProcessorLog(
                  processorId,
                  `⚠️ ${account.email} bypass sukses tapi token TIDAK tersimpan — dihitung GAGAL`,
                  'warning'
                );
                return {
                  success: false,
                  message: 'token_not_persisted',
                  account,
                  proxyKey,
                  actualIndex
                };
              }

              // Track backup code presence
              const hasBackupCode = !!(account.backupCode1 || account.backupCode2);
              const successData = [{
                email: account.email,
                hasBackupCode: hasBackupCode,
                userId: userId,
                passwordChanged: !!result.passwordChanged
              }];

              // ALWAYS add to admin batch (admin can see all successes)
              await this.addToActiveBatch(processorId, successData, options.change_password || false);

              console.log(`[${processorId}] ✅ Normal success: ${account.email}`);

              // Akun ini mungkin pernah gagal di percobaan sebelumnya. Supaya
              // failed = per AKUN (bukan per percobaan), tarik dari daftar gagal
              // dan koreksi counter kategori aslinya.
              try {
                const proc = await Process.findOne(
                  { processorId, failedEmails: account.email },
                  { projection: { failedReasons: 1 } }
                );
                if (proc) {
                  const alasan = (proc.failedReasons || []).filter(r => r.email === account.email);
                  const koreksi = { 'stats.failed': -1 };
                  for (const r of alasan) {
                    const f = r.reason || 'otherFailures';
                    koreksi[`stats.${f}`] = (koreksi[`stats.${f}`] || 0) - 1;
                    if (f === 'captchaLogin') koreksi['stats.captcha'] = (koreksi['stats.captcha'] || 0) - 1;
                  }
                  await Process.updateOne(
                    { processorId },
                    {
                      $pull: {
                        failedEmails: account.email,
                        failedReasons: { email: account.email }
                      },
                      $inc: koreksi
                    }
                  ).catch(() => {});
                }
              } catch (_) {}
              const successAccount = { ...account, passwordChanged: !!result.passwordChanged };
              // PERF: $push besar (successAccounts) tidak lagi ditunggu di jalur
              // kritis. Akuntansi angka tetap di updateStats (awaited) sehingga
              // tidak ada risiko drift; ini murni pencatatan riwayat.
              Process.updateOne({ processorId }, { $push: { successEmails: account.email, successAccounts: successAccount } })
                .catch(e => console.error(`[${processorId}] push success err:`, e.message));
              if (userId) {
                const mongoose = require('mongoose');
                if (mongoose.Types.ObjectId.isValid(String(userId))) {
                  const userInc = {
                    successMailCount: 1,
                    changedPassCount: result.passwordChanged ? 1 : 0,
                    unchangedPassCount: result.passwordChanged ? 0 : 1
                  };
                  User.updateOne({ _id: userId }, { $inc: userInc }).catch(e => console.error(`[${processorId}] User count err:`, e.message));
                }
              }
              return { success: true, account: successAccount, proxyKey, actualIndex, passwordChanged: !!result.passwordChanged };
            } catch (bErr) { 
              console.error(`[${processorId}] ❌ Batch err ${account.email}:`, bErr); 
              // If batch error, still return success
              return { success: true, account, proxyKey, actualIndex };
            }
          } else {
            if (isCriticalError(result.message)) consecutiveCriticalErrors++; else consecutiveCriticalErrors = 0;
            this.emitProcessorError(processorId, result.message || 'Failed', thread.getErrorType(result.message || 'unknown'));
            // ================================================================
            // AUTO RETRY ON TIMEOUT (permintaan Arkan 2026-10-09):
            //   "auto retry on timeout sama kek error lain retry nya"
            //
            // Sebelumnya TIMEOUT LANGSUNG DIHAPUS sebagai gagal. Jalurnya ada
            // DUA dan keduanya tanpa retry:
            //   (a) `utils/account_processor_bot` melempar "Overall process
            //       timeout" -> ditangkap processAccount() (baris ~1739) yang
            //       MENGEMBALIKAN {status:false}, jadi tidak pernah sampai ke
            //       catch di bawah dan tidak pernah kena Promise.race GQM;
            //   (b) Promise.race GQM (ACCOUNT_TIMEOUT_MS) yang reject ->
            //       catch di bawah, `timedOut` diset tapi TIDAK DIPAKAI.
            // Hasilnya: 23 akun dicap "timeout" begitu saja di dashboard proses
            // 2b2db4, padahal error SEMENTARA lain (recaptcha_challenge,
            // ip_limit_need_new_proxy, retry_needed_new_link) tetap diulang.
            //
            // Sekarang penanda `timedOut` ikut dikirim supaya pemanggilnya
            // (loop worker) mengulang akun itu dengan browser + proxy segar,
            // persis perlakuan untuk kegagalan sementara lainnya.
            // ================================================================
            const msgTimeout = String(result.message || '').toLowerCase();
            const resultTimedOut = msgTimeout.includes('timeout') || msgTimeout.includes('timed out');
            return { success: false, message: result.message, account, proxyKey, actualIndex, timedOut: resultTimedOut };
          }
        } catch (err) {
          // ================================================================
          // PEMBATALAN ≠ KEGAGALAN (perbaikan 2026-09-29).
          //
          // BUKTI LOG PRODUKSI: cancel dari admin (cancel_task_request) membuat
          // SELURUH akun berhenti, lalu ringkasan berkata `failed=10` padahal
          // nol akun benar-benar gagal. Akun yang dibatalkan diperlakukan sama
          // dengan kegagalan asli, sehingga statistik dashboard berbohong.
          // ================================================================
          const isCancel = /task canceled|presencetask canceled|cancel/i.test(err.message || '');
          if (isCancel) {
            return { success: false, canceled: true, message: 'canceled', account, proxyKey, actualIndex };
          }
          const isTimeout = err.message.includes('timeout');
          if (isTimeout)                      { consecutiveTimeouts++; consecutiveCriticalErrors++; }
          else if (isCriticalError(err.message)) consecutiveCriticalErrors++;
          this.emitProcessorError(processorId, err.message, isTimeout ? 'timeout' : 'exception');

          // ==================================================================
          // TUNGGU SISA PROSES LAMA SEBELUM RETRY (penting untuk auto-retry).
          //
          // Promise.race tidak membatalkan promise yang kalah. Jadi saat timeout
          // terjadi, `prosesAkun` MASIH jalan di belakang dengan browser-nya
          // sendiri. Kalau percobaan ulang langsung dimulai, dua alur untuk akun
          // yang sama berjalan bersamaan = dua browser + slot terpakai ganda, dan
          // itu terlihat sebagai "slot bocor".
          //
          // Di sini sisa prosesnya ditunggu dulu (batas ORPHAN_GRACE_MS) supaya
          // browser percobaan sebelumnya sempat ditutup dan slot-nya dilepas.
          // Kalau melebihi batas, ya dilanjut juga — lebih baik gagal timeout
          // daripada seluruh antrean berhenti menunggu satu akun.
          // ==================================================================
          if (isTimeout && prosesAkun && typeof prosesAkun.then === 'function') {
            this.emitProcessorLog(processorId, `Menunggu sisa proses timeout ${account.email} beres (maks ${Math.round(ORPHAN_GRACE_MS / 1000)}dtk) sebelum ulang...`, 'info');
            try {
              await Promise.race([
                prosesAkun.then(() => null, () => null),
                new Promise(r => setTimeout(r, ORPHAN_GRACE_MS))
              ]);
            } catch (_) { /* abaikan */ }
          }

          return { success: false, message: err.message, account, proxyKey, actualIndex, timedOut: isTimeout };
        } finally {
          if (proxyKey) { try { this.releaseProxy(proxyKey, actualIndex, processorId); } catch (_) {} }
          this.processingAccounts.delete(normEmail(account.email));
          const pe2 = this.processorEmails.get(processorId);
          if (pe2) pe2.delete(account.email);
        }
      };

      // ── updateStats ──────────────────────────────────────────────────────
      // PERF (2026-09-26): dulu 2–4 updateOne TERPISAH per akun (processedEmails,
      // email gagal, stats, plus array khusus) = 4–6 round-trip. Sekarang
      // digabung jadi SATU updateOne: $inc + $addToSet beberapa field sekaligus.
      const updateStats = async (result) => {
        // ==================================================================
        // SKIP WAJIB DIBEDAKAN: "sudah dihitung" vs "belum dihitung siapa pun"
        // (perbaikan 2026-10-16)
        //
        // 🔴 BUG NYATA (Arkan, proses 7f34c9): status `completed` tetapi
        // "Progress 11/13 (84.6%)" — 0 sukses + 6 gagal + 5 skipped = 11, sisa 2
        // akun tidak pernah tuntas DAN tidak pernah masuk statistik.
        //
        // SEBABNYA baris `if (result.skipped) return;` di bawah: ia keluar
        // SEBELUM apa pun, sehingga `accountRemaining` tidak pernah turun untuk
        // akun yang di-skip. Akibatnya `accountRemaining` mentok > 0 dan proses
        // tidak pernah masuk keadaan "tuntas" secara benar.
        //
        // TAPI tidak semua skip sama:
        //   (a) skip PRA-FILTER (akun sudah punya token di DB) — sudat dihitung
        //       lewat `$inc accountRemaining/-filteredOut` saat penyaringan
        //       (baris ~1351). Kalau ikut dihitung di sini = DOBEL.
        //   (b) skip `duplicate` (`processingAccounts` berisi email itu) dan
        //       skip `canceled`/`circuitBreaker` — TIDAK dihitung jalur mana pun.
        //       Inilah 5 "Already in DB (Skipped)" yang membuat angka mentok.
        //
        // Jadi: pra-filter (a) yang sudah ditandai `sudahDihitung` DILEWATI,
        // sisanya (b) DIHITUNG di sini supaya `processed` selalu = Total.
        // ==================================================================
        if (result.skipped) {
          if (result.sudahDihitung) return;   // (a) sudah dicatat jalur pra-filter
          const emailSkip = result.account?.email;
          // skipped TIDAK menaikkan stats.failed (dulu counter failed ikut naik
          // sehingga "Failed 3" padahal hanya skip).
          // klaim atom: satu akun hanya menaikkan processed SEKALI
          if (emailSkip) {
            const kl = await Process.updateOne(
              { processorId, processedEmails: { $ne: emailSkip } },
              { $addToSet: { processedEmails: emailSkip } }
            ).catch(() => null);
            if (kl && kl.matchedCount === 0) return;
          }
          const updateSkip = {
            $inc: { accountRemaining: -1, 'stats.processed': 1, 'stats.skipped': 1, 'stats.remaining': -1 }
          };
          detailStats.skipped++;
          try {
            await Process.updateOne({ processorId }, updateSkip);
          } catch (e) {
            console.error(`[${processorId}] stats skip err:`, e.message);
          }
          return;
        }

        const msg = result.message || '';
        const email = result.account?.email;

        // ==================================================================
        // PEMBATALAN: TIDAK dihitung sukses MAUPUN gagal (perbaikan 2026-09-29).
        //
        // Akunnya memang tidak selesai dikerjakan — bukan kegagalan akun. Dulu
        // ia jatuh ke keranjang "failed", sehingga cancel dari admin membuat
        // ringkasan berkata `failed=10` padahal nol akun gagal (bukti log
        // produksi). Bedakan agar statistik dashboard tidak berbohong.
        // ==================================================================
        if (result.canceled) {
          detailStats.skipped++;
          if (email) {
            const kl2 = await Process.updateOne(
              { processorId, processedEmails: { $ne: email } },
              { $addToSet: { processedEmails: email } }
            ).catch(() => null);
            if (kl2 && kl2.matchedCount === 0) return;
          }
          const cUpdate = {
            $inc: { accountRemaining: -1, 'stats.processed': 1, 'stats.skipped': 1, 'stats.remaining': -1 }
          };
          try {
            await Process.updateOne({ processorId }, cUpdate);
          } catch (e) {
            console.error(`[${processorId}] stats update err:`, e.message);
          }
          return;
        }

        if (result.success) {
          successCount++;
          this.incrementSuccess(processorId);
          if (email) {
            const kl3 = await Process.updateOne(
              { processorId, processedEmails: { $ne: email } },
              { $addToSet: { processedEmails: email } }
            ).catch(() => null);
            if (kl3 && kl3.matchedCount === 0) {
              // sudah dihitung sebelumnya: cukup pastikan email ada di successEmails
              await Process.updateOne(
                { processorId },
                { $addToSet: { successEmails: email } }
              ).catch(() => {});
              return;
            }
          }
          const update = {
            $inc: { accountSuccess: 1, accountRemaining: -1, 'stats.processed': 1, 'stats.success': 1, 'stats.remaining': -1 }
          };
          try {
            await Process.updateOne({ processorId }, update);
          } catch (e) {
            console.error(`[${processorId}] stats update err:`, e.message);
          }
          return;
        }

        // ==================================================================
        // ALUR BARU (permintaan Arkan, 2026-09-29): akun SUDAH CONNECTED
        // ------------------------------------------------------------------
        // Bukan sukses, bukan gagal. Tokennya sudah disimpan ke database oleh
        // bypassAccount, tapi akun TIDAK dicap sukses — masuk kategori sendiri
        // dan daftar sendiri (koleksi `already_connected`).
        //
        // Karena bukan kegagalan, akun ini TIDAK menaikkan stats.failed dan
        // TIDAK masuk failedEmails (kalau dicampur, daftar gagal jadi menyesatkan
        // dan "already connected" ikut terunduh bersama akun gagal).
        // ==================================================================
        if (msg.includes('already_connected')) {
          detailStats.alreadyConnected++;
          if (email) {
            try {
              require('../utils/database').recordAlreadyConnected(email, {
                processId: processorId, source: 'local'
              });
            } catch (_) {}
          }
          const acUpdate = {
            $inc: { accountRemaining: -1, 'stats.processed': 1, 'stats.alreadyConnected': 1, 'stats.remaining': -1 }
          };
          if (email) acUpdate.$addToSet = { processedEmails: email };
          try {
            await Process.updateOne({ processorId }, acUpdate);
          } catch (e) {
            console.error(`[${processorId}] stats update err:`, e.message);
          }
          return;
        }

        // ============================================================
        // KLAIM ATOM: satu akun hanya boleh menaikkan `stats.processed`
        // SEKALI, walau dua worker / retry balapan. Dulu tanpa ini hasilnya
        // "Processed 173 / Total 154".
        // ============================================================
        {
          const klaim = await Process.updateOne(
            { processorId, processedEmails: { $ne: email } },
            { $addToSet: { processedEmails: email } }
          ).catch(() => null);
          if (klaim && klaim.matchedCount === 0) {
            console.log(`[${processorId}] dobel-hitung dicegah: ${email}`);
            return;
          }
        }

        failedCount++;
        this.incrementFailed(processorId);
        const inc = { accountFailed: 1, accountRemaining: -1, 'stats.processed': 1, 'stats.failed': 1, 'stats.remaining': -1 };
        const setOps = {};
        if (email) setOps.processedEmails = email;

        if      (msg.includes('email_not_found') || msg.includes('not_found'))          { detailStats.notFound++;         inc['stats.notFound'] = 1; }
        else if (msg.includes('wrong_password')  || msg.includes('incorrect_password')) { detailStats.wrongPassword++;    inc['stats.wrongPassword'] = 1; }
        else if (msg.includes('already_in_database')) { detailStats.alreadyInDatabase++; inc['stats.alreadyInDatabase'] = 1; if (email) setOps.alreadyInDatabaseEmails = email; }
        // Blokir Google dicatat TERPISAH. Ini yang diminta Arkan:
        // "breakdown untuk rejected account google status".
        else if (msg.includes('akun_diblokir_google') || msg.includes('rejected'))      { detailStats.rejectedGoogle++;   inc['stats.rejectedGoogle'] = 1; }
        // Email sudah terhubung ke GrowID (permanen — permintaan Arkan 2026-09-30)
        else if (msg.includes('email_already_in_use'))                                   { detailStats.emailAlreadyInUse++; inc['stats.emailAlreadyInUse'] = 1; }
        // Captcha dipisah per tahap: di login Google TIDAK disolve (langsung
        // dikembalikan sebagai status), jadi angkanya harus terbaca sendiri.
        else if (msg.includes('captcha_register'))                                      { detailStats.captchaRegister++; inc['stats.captchaRegister'] = 1; }
        else if (msg.includes('captcha_login'))                                         { detailStats.captchaLogin++;    inc['stats.captchaLogin'] = 1; inc['stats.captcha'] = 1; }
        else if (msg.includes('recaptcha') || msg.includes('captcha'))                  { detailStats.captcha++;          inc['stats.captcha'] = 1; }
        else if (msg.includes('otp_required') || msg.includes('2fa'))                   { detailStats.twoFA++;            inc['stats.twoFA'] = 1; }
        // Verifikasi identitas (selfie/passkey/verify-yourself) = challenge, bukan captcha.
        else if (msg.includes('identity_verification') || msg.includes('speedbump'))    { detailStats.challengeLogin++;   inc['stats.challengeLogin'] = 1; }
        else if (msg.includes('challenge') || msg.includes('recovery'))                 { detailStats.challengeLogin++;   inc['stats.challengeLogin'] = 1; }
        // ── Kategori tambahan (perbaikan kesinkronan 2026-09-30) ──────────
        // Sebelumnya pesan-pesan ini TIDAK cocok pola mana pun, sehingga
        // stats.failed naik tapi kategori tidak → breakdown tidak sinkron.
        else if (msg.includes('registrasi selesai tanpa token') ||
                 msg.includes('nama_growid_ditolak') ||
                 msg.includes('growtopia_name_registration_failed') ||
                 msg.includes('retry_needed_new_link') ||
                 msg.includes('logon_name_input_not_found') ||
                 msg.includes('needs_registration') ||
                 msg.includes('registrasi growid gagal'))                       { detailStats.registrasiGagal++;  inc['stats.registrasiGagal'] = 1; }
        else if (msg.includes('timeout') || msg.includes('timed out'))          { detailStats.timeoutGagal++;     inc['stats.timeoutGagal'] = 1; }
        else if (msg.includes('proxy') || msg.includes('403') || msg.includes('ip_limit')) { detailStats.proxyGagal++; inc['stats.proxyGagal'] = 1; }
        else if (msg.includes('browser') || msg.includes('slot'))               { detailStats.browserGagal++;     inc['stats.browserGagal'] = 1; }
        else if (msg.includes('skip'))                                          { detailStats.skipped++;          inc['stats.skipped'] = 1; }
        // PENAMPUNG WAJIB: apa pun yang belum punya kategori masuk ke sini.
        // Dengan ini TOTAL kategori SELALU sama dengan stats.failed — angkanya
        // sinkron, dan alasan aslinya tetap tercatat untuk ditinjau.
        else {
          detailStats.otherFailures++;
          inc['stats.otherFailures'] = 1;
          if (email) setOps.otherFailureReasons = String(msg).slice(0, 120) + ' | ' + email;
        }
        if (email) setOps.failedEmails = email;
        const update = { $inc: inc };
        const addToSet = {};
        for (const [field, value] of Object.entries(setOps)) {
          if (value) addToSet[field] = value;
        }
        if (Object.keys(addToSet).length > 0) update.$addToSet = addToSet;

        try {
          await Process.updateOne({ processorId }, update);
        // Rincian per akun: email + alasan asli (untuk halaman user).
        if (email) {
          await Process.updateOne(
            { processorId },
            { $push: { failedData: { email, errorType: String(msg).slice(0, 120) } } }
          ).catch(() => {});
        }
        } catch (e) {
          console.error(`[${processorId}] stats update err:`, e.message);
        }
      };

      // ── SMART DISPATCH (2026-09-26, diperbaiki) ───────────────────────────
      // Dulu syaratnya `workerRegistry.size > 0` — artinya keputusan diambil
      // SEKALI di awal. Kalau saat itu belum ada RDP worker tersambung (kasus
      // RECOVERY: server baru nyala, worker belum connect), process masuk mode
      // lokal dan TIDAK PERNAH memakai worker yang muncul belakangan.
      // Gejala yang dilaporkan Arkan: "lagi recovery terus aku connect-in RDP 2,
      // dia gak bagi task".
      //
      // Sekarang: kalau SMART_DISPATCH aktif, SELALU lewat SmartDispatcher.
      // Dispatcher membaca daftar node SETIAP putaran (snapshotNodes()), jadi
      // RDP worker yang baru connect langsung ikut kebagian task tanpa restart.
      // Kalau tidak ada worker sama sekali, dispatcher otomatis mengerjakan
      // semuanya di node ini (jalur lokal tetap jalan seperti biasa).
      const useSmart = process.env.SMART_DISPATCH !== 'false' && !!this.workerRegistry;

      if (useSmart) {
        const { runSmartDistributed } = require('./SmartDispatcher');
        this.emitProcessorLog(
          processorId,
          this.workerRegistry.size > 0
            ? `🧠 Mode smart pembagi aktif (${this.workerRegistry.size} RDP worker tersambung)`
            : '🧠 Mode smart aktif (belum ada RDP worker — dikerjakan lokal, worker yang connect akan ikut otomatis)',
          'info'
        );
        await runSmartDistributed(this, {
          processorId, emailList, options, userId, username, fileName,
          thread, processOneAccount, updateStats, activeWorkers, allWorkers
        });

        // Tunggu sisa worker lokal (kalau ada) selesai.
        if (allWorkers.length > 0) {
          try {
            await Promise.race([
              Promise.allSettled(allWorkers),
              new Promise((_, rej) => setTimeout(() => rej(new Error('Completion timeout')), 1800000))
            ]);
          } catch (err) { console.error(`[${processorId}] Completion wait:`, err); }
        }
      } else {

      // ── Worker pool loop ──────────────────────────────────────────────────
      // KEY DESIGN:
      //   - workerSem.tryAcquire() atomically grabs a slot before spawning.
      //   - workerSem.release() is called inside the worker's own finally block,
      //     SYNCHRONOUSLY before the promise resolves, so the outer loop sees
      //     the updated count immediately on the next iteration.
      //   - This makes it impossible for the worker count to drift above the cap.
      const LOOP_WATCHDOG = 10 * 60 * 1000; // 10 minutes

      while (currentIndex < emailList.length || activeWorkers.size > 0) {
        this.updateProcessorHeartbeat(processorId);

        if (thread.isCanceled) {
          currentIndex = emailList.length;
          if (activeWorkers.size === 0) break;
        }

        // Spawn workers in batches of 10 with 8-second delays between batches
        let batchCount = 0;
        const BATCH_SIZE = 10;
        const BATCH_DELAY_RAW = parseInt(process.env.WORKER_BATCH_DELAY_MS || '0', 10);
        const BATCH_DELAY = Number.isFinite(BATCH_DELAY_RAW) ? Math.max(0, BATCH_DELAY_RAW) : 0;
        
        while (currentIndex < emailList.length && !thread.isCanceled) {
          // FIX: atomic tryAcquire — only proceeds if a slot is genuinely available
          if (!this.workerSem.tryAcquire()) break;

          const account     = emailList[currentIndex];
          const actualIndex = currentIndex;
          currentIndex++;
          batchCount++;

          const wp = (async () => {
            try {
              // ==============================================================
              // AUTO RETRY ON TIMEOUT (permintaan Arkan 2026-10-09).
              //
              // Dulu satu timeout = akun langsung masuk statistik "timeout"
              // dan tidak pernah dicoba lagi, padahal error sementara lain
              // (recaptcha, ip_limit, proxy limit) diulang sampai habis
              // percobaan. Sekarang timeout diperlakukan sama.
              //
              // updateStats() SENGAJA dipanggil SEKALI di akhir: kalau dipanggil
              // tiap percobaan, "processed" dan "failed" ikut terhitung berkali-
              // kali sehingga angka dashboard membengkak.
              //
              // Batas percobaan timeout = TIMEOUT_RETRY_LIMIT (env, default 2)
              // sehingga total percobaan akun bisa 3. Antar percobaan dijeda
              // TIMEOUT_RETRY_DELAY_MS (env, default 10 dtk) supaya browser
              // percobaan sebelumnya sempat dilepas dari slot.
              // ==============================================================
              let result = null;
              let timeoutTries = 0;
              for (;;) {
                result = await processOneAccount(account, actualIndex);
                if (!(result && result.timedOut)) break;
                if (thread.isCanceled) break;
                if (timeoutTries >= TIMEOUT_RETRY_LIMIT) {
                  console.log(`[${processorId}] Timeout retry habis (${timeoutTries}/${TIMEOUT_RETRY_LIMIT}) untuk ${account.email} — dicap gagal`);
                  break;
                }
                timeoutTries++;
                this.emitProcessorLog(
                  processorId,
                  `⏱️ Timeout — mengulang akun ${account.email} (percobaan timeout ${timeoutTries}/${TIMEOUT_RETRY_LIMIT})`,
                  'warning'
                );
                await new Promise(r => setTimeout(r, TIMEOUT_RETRY_DELAY_MS));
              }
              if (timeoutTries > 0 && result && result.timedOut === false) {
                // hasil percobaan ulang sudah tidak timeout; penanda tidak perlu
                // ikut terbawa ke updateStats (itu cuma untuk alur retry).
                delete result.timedOut;
              }
              await updateStats(result);
              return result;
            } catch (err) {
              console.error(`[${processorId}] Worker err (${account.email}):`, err);
              const fr = { success: false, message: err.message, account, actualIndex };
              try { await updateStats(fr); } catch (_) {}
              return fr;
            } finally {
              // FIX: release HERE — synchronous, before promise resolves,
              // so the outer loop's tryAcquire() sees the freed slot immediately
              this.workerSem.release();
              activeWorkers.delete(wp);
              console.log(`[${processorId}] Worker done. workerSem: ${this.workerSem.count}/${this.workerSem.max}`);
            }
          })();

          activeWorkers.add(wp);
          allWorkers.push(wp);
          
          // After spawning 10 threads, wait 8 seconds before next batch
          if (batchCount >= BATCH_SIZE && currentIndex < emailList.length && BATCH_DELAY > 0) {
            console.log(`[${processorId}] Batch of ${batchCount} threads spawned. Waiting ${BATCH_DELAY}ms before next batch...`);
            await new Promise(r => setTimeout(r, BATCH_DELAY));
            batchCount = 0;
          }
        }

        if (activeWorkers.size > 0) {
          try {
            await Promise.race([...Array.from(activeWorkers), new Promise(r => setTimeout(r, LOOP_WATCHDOG))]);
          } catch (err) { console.error(`[${processorId}] Race err:`, err); }
        } else if (currentIndex >= emailList.length) {
          break;
        }

        await new Promise(r => setTimeout(r, 10));
      }

      // Wait for all workers to settle (mode lokal tanpa worker RDP)
      if (allWorkers.length > 0) {
        try {
          await Promise.race([
            Promise.allSettled(allWorkers),
            new Promise((_, rej) => setTimeout(() => rej(new Error('Completion timeout')), 1800000))
          ]);
        } catch (err) { console.error(`[${processorId}] Completion wait:`, err); }
      }

      } // ── end else (mode lokal tanpa worker RDP) ────────────────────────────

      // Cleanup email locks
      const finalPe = this.processorEmails.get(processorId);
      if (finalPe && finalPe.size > 0) {
        console.warn(`[${processorId}] ${finalPe.size} leftover email locks, cleaning up`);
        for (const email of finalPe) this.processingAccounts.delete(normEmail(email));
      }
      this.processorEmails.delete(processorId);

      // Cleanup proxy waiters for this processor
      this.proxyWaitQueue = this.proxyWaitQueue.filter(w => {
        if (w.processorId === processorId) { if (w.timeoutId) clearTimeout(w.timeoutId); return false; }
        return true;
      });

      // ======================================================================
      // STATUS 'completed' TIDAK BOLEH DIPUTUSKAN DARI JUMLAH CHUNK
      // (perbaikan 2026-10-15)
      //
      // BUG NYATA (Arkan): laporan proses ffdac8 menampilkan
      //     "completed"  padahal  "Progress 7/28 (25.0%)"
      // Status proses dikatakan selesai padahal 21 akun belum dikerjakan.
      //
      // SEBABNYA: `chunkCount` di-set 1 saat proses dibuat (baris ~1030) dan
      // TIDAK PERNAH dinaikkan lagi. Jadi begitu SATU chunk selesai:
      //     1 >= 1  ->  allDone = true  ->  status = 'completed'
      // Padahal satu chunk hanya memuat sebagian akun; sisanya dipecah ke chunk
      // lain (apalagi dengan 5 RDP, satu proses bisa punya banyak chunk).
      //
      // UKURAN YANG BENAR adalah JUMLAH AKUN, bukan jumlah chunk. `accountRemaining`
      // dikurangi tepat satu setiap akun tuntas (sukses / gagal / skip / sudah
      // terkoneksi), jadi angka itulah yang menentukan pekerjaan benar-benar habis.
      // ======================================================================
      const updated = await Process.findOneAndUpdate(
        { processorId },
        { $inc: { chunksCompleted: 1 } },
        { new: true }
      );

      // `accountRemaining` sudah turun di atas. Kalau masih ada sisa, proses
      // JANGAN ditutup — statusnya dibiarkan apa adanya supaya chunk berikutnya
      // masih bisa jalan dan dasbor menampilkan progres yang sebenarnya.
      const sisaAkun = updated ? (updated.accountRemaining || 0) : 0;
      const totalAkun = updated ? (updated.stats ? updated.stats.total : 0) : 0;
      const akunTuntas = !updated || sisaAkun <= 0;
      const finalStatus = thread.isCanceled ? 'canceled' : (akunTuntas ? 'completed' : null);

      if (!akunTuntas) {
        this.emitProcessorLog(
          processorId,
          `chunk selesai — masih ada ${sisaAkun} dari ${totalAkun} akun yang belum tuntas, proses BELUM ditutup`,
          'info'
        );
      }

      if (finalStatus) await Process.updateOne({ processorId }, { status: finalStatus, endTime: new Date(), completedAt: new Date() });

      // (Tanpa penguncian akun: ownership dijaga di titik assignment
      //  lewat processingAccounts — lihat catatan di cancelTask.)

      this.emitProcessorLog(processorId, `${finalStatus || 'chunk done'} — success:${successCount} failed:${failedCount}`, 'info');
      console.log(`[${processorId}] Done. success=${successCount} failed=${failedCount}`, detailStats);

      this.activeProcesses.delete(processorId);
      this.processors.delete(processorId);

    } catch (err) {
      console.error(`[${processorId}] FATAL:`, err);
      this.emitProcessorError(processorId, err.message || 'Unknown', 'exception');
      try { await Process.updateOne({ processorId }, { status: 'failed', endTime: new Date(), completedAt: new Date() }); } catch (_) {}
    } finally {
      clearTimeout(processorTimeout);
      this.unregisterProcessorHeartbeat(processorId);

      // Chunk remote milik processor ini tidak boleh menggantung selamanya.
      for (const [chunkId, entry] of this.pendingChunks.entries()) {
        if (!entry.meta || entry.meta.processorId === processorId) {
          try { entry.resolve(null); } catch (_) {}
          this.pendingChunks.delete(chunkId);
        }
      }

      this.activeTasks.delete(processorId);
      this.activeProcesses.delete(processorId);
      this.processors.delete(processorId);

      // Bersihkan penjaga hitung-ganda proses ini supaya tidak menumpuk di memori.
      if (this._kategoriSudahDihitung) this._kategoriSudahDihitung.delete(processorId);
      if (this._suksesTercatat) this._suksesTercatat.delete(processorId);
      if (this._gagalTercatat) this._gagalTercatat.delete(processorId);

      const pe = this.processorEmails.get(processorId);
      if (pe && pe.size > 0) { for (const email of pe) this.processingAccounts.delete(normEmail(email)); }
      this.processorEmails.delete(processorId);

      if (this.onJobComplete) { try { this.onJobComplete(processorId, true); } catch (_) {} }

      // ── ALWAYS release the processor semaphore ─────────────────────────
      this.processorSem.release();
      console.log(`[${processorId}] processorSem released: ${this.processorSem.count}/${this.processorSem.max}`);
      
      // ── Trigger queue to process next file ───────────────────────────
      setImmediate(() => this.processQueue());
      console.log(`[${processorId}] Queue triggered for next file`);
    }
    }); // ── end konteks setelan captcha per-pengguna ─────────────────────
  }

  // ==================== BROWSER TRACKING ====================

  registerBrowser(processorId, browser) {
    if (!this.activeBrowsers.has(processorId)) {
      this.activeBrowsers.set(processorId, new Set());
    }
    this.activeBrowsers.get(processorId).add(browser);
    console.log(`[${processorId}] 🌐 Browser registered (total: ${this.activeBrowsers.get(processorId).size})`);
  }

  unregisterBrowser(processorId, browser) {
    const browsers = this.activeBrowsers.get(processorId);
    if (browsers) {
      browsers.delete(browser);
      console.log(`[${processorId}] 🌐 Browser unregistered (remaining: ${browsers.size})`);
      if (browsers.size === 0) {
        this.activeBrowsers.delete(processorId);
      }
    }
  }

  async killBrowserProcessesForProfile(profileDir) {
    if (!profileDir || process.platform !== 'win32') return false;

    const safeProfileDir = String(profileDir).replace(/'/g, "''");
    const script = [
      `$profile = '${safeProfileDir}';`,
      '$processes = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine -like ("*" + $profile + "*") };',
      'foreach ($process in $processes) { try { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }'
    ].join(' ');

    await new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], () => resolve());
    });

    return true;
  }

  async closeTrackedBrowsers(processorId, { force = false, timeoutMs = 5000 } = {}) {
    const browsers = this.activeBrowsers.get(processorId);
    if (!browsers || browsers.size === 0) return;

    for (const browser of Array.from(browsers)) {
      try {
        if (force) {
          await Promise.race([
            browser.close(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Browser close timeout')), timeoutMs))
          ]);
        } else {
          await browser.close();
        }
      } catch (browserErr) {
        console.warn(`[Shutdown] Browser close issue for ${processorId}: ${browserErr.message}`);

        const profileDir = browser && (browser.__profileDir || browser._profileDir || browser.profileDir);
        if (profileDir) {
          try {
            await this.killBrowserProcessesForProfile(profileDir);
            console.log(`[Shutdown] 💀 Killed browser processes for ${processorId}`);
          } catch (killErr) {
            console.error(`[Shutdown] Failed to kill browser processes for ${processorId}: ${killErr.message}`);
          }
        } else if (browser && typeof browser.process === 'function') {
          try {
            const proc = browser.process();
            if (proc && proc.kill) proc.kill('SIGKILL');
          } catch (killErr) {
            console.error(`[Shutdown] Failed to force-kill browser for ${processorId}: ${killErr.message}`);
          }
        }
      } finally {
        try { browsers.delete(browser); } catch (_) {}
      }
    }

    if (browsers.size === 0) {
      this.activeBrowsers.delete(processorId);
    }
  }

  async shutdown(reason = 'shutdown') {
    if (this._shutdownPromise) return this._shutdownPromise;

    this._shuttingDown = true;
    this._shutdownPromise = (async () => {
      console.log(`[GQM] Shutdown started: ${reason}`);

      this.stopWatchdog();

      const activeProcessorIds = Array.from(this.processors.keys());
      for (const processorId of activeProcessorIds) {
        try {
          const processor = this.processors.get(processorId);
          if (processor && typeof processor.cancel === 'function') {
            processor.cancel(reason);
          }
        } catch (err) {
          console.warn(`[GQM] Failed to cancel ${processorId} during shutdown: ${err.message}`);
        }
      }

      const browserProcessorIds = Array.from(this.activeBrowsers.keys());
      for (const processorId of browserProcessorIds) {
        await this.closeTrackedBrowsers(processorId, { force: true, timeoutMs: 5000 });
      }

      this.queue.length = 0;
      this.proxyWaitQueue = [];

      // Lepaskan semua chunk yang masih ditunggu supaya loop tidak menggantung.
      for (const [chunkId, entry] of this.pendingChunks.entries()) {
        try { entry.resolve(null); } catch (_) {}
        this.pendingChunks.delete(chunkId);
      }

      this.processorSem.drainWaiters();
      this.workerSem.drainWaiters();

      this.activeTasks.clear();
      this.processors.clear();
      this.activeProcesses.clear();
      this.processorStats.clear();
      this.processingAccounts.clear();
      this.processorEmails.clear();
      this.batchAddLock.clear();
      this.activeBrowsers.clear();
      this.processorHeartbeats.clear();
      this.proxyPool.clear();
      if (this._suksesTercatat) this._suksesTercatat.clear();
      if (this._gagalTercatat) this._gagalTercatat.clear();
      if (this._kategoriSudahDihitung) this._kategoriSudahDihitung.clear();

      this.processorSem.reset();
      this.workerSem.reset();

      this._processQueueRunning = false;
      this._processQueuePending = false;
      this.isProcessing = false;

      console.log(`[GQM] Shutdown complete: ${reason}`);
    })();

    return this._shutdownPromise;
  }

  // ==================== PROCESS ACCOUNT ====================

  async processAccount(thread, account, proxyList, index, options) {
    try {
      const process_account = require('../utils/account_processor_bot');
      if (!account.email || !account.password) return { status: false, message: 'Invalid account data' };
      
      const processorId = thread.threadId;
      
      return await process_account(
        account.email, account.password, proxyList, index, ACCOUNT_RETRY_ATTEMPTS,
        { 
          ...options, 
          isCanceled: () => thread.isCanceled,
          getCancelReason: () => thread.cancelReason || null,
          registerBrowser: (browser) => this.registerBrowser(processorId, browser),
          unregisterBrowser: (browser) => this.unregisterBrowser(processorId, browser)
        },
        account.backupCode1 || null, account.backupCode2 || null, account.recoveryEmail || null, account.secretKey || null, account.twoFactorUrl || null
      );
    } catch (err) { return { status: false, message: err.message }; }
  }

  // ==================== CANCEL ====================

  cancelTask(processorId) {
    const task = this.activeTasks.get(processorId) || this.queue.find(t => t.processorId === processorId);
    if (task) {
      task.canceled = true;
      if (!this.activeTasks.has(processorId)) {
        Process.updateOne({ processorId }, { status: 'canceled', endTime: new Date(), completedAt: new Date() })
          .catch(err => console.error('Cancel DB error:', err.message));
      }
    }

    // (Cancel tidak mengunci akun apa pun: ownership dijaga di titik
    //  assignment lewat processingAccounts, jadi tidak ada sisa kunci.)

    const at = this.activeTasks.get(processorId);
    if (at && at.isRemote && this.workerRegistry) this.workerRegistry.cancelJob(processorId);

    const processor = this.processors.get(processorId);
    if (processor) {
      processor.cancel('cancel_task_request');
      Process.updateOne({ processorId }, { status: 'canceling' }).catch(() => {});
      this.emitProcessorLog(processorId, '⚠️ CANCELING...', 'warning');
    }

    return !!(task || processor);
  }

  // ==========================================================================
  // KEMBALIKAN AKUN KE ANTREAN (perbaikan 2026-10-15, permintaan Arkan)
  //
  // Dipakai oleh 'worker-account-requeue': worker tidak bisa mengerjakan akun
  // (mis. thread dibatalkan) — BUKAN kegagalan akun. Akun dikembalikan ke
  // antrean proses supaya diulang nanti, bukan dibuang.
  //
  // Kejadian "akun diperebutkan dua node" dicegah di titik ASSIGNMENT
  // (processingAccounts), jadi jalur ini murni jalur pengaman.
  //
  // BUG yang pernah diperbaiki: sebelumnya akun semacam ini dihitung "skipped"
  // dan STRIP — tidak masuk Processed/Failed/Skipped (laporan f15cec).
  // ==========================================================================
  async kembalikanAkunKeAntrean(processorId, email, alasan = '') {
    if (!processorId || !email) return false;
    const kunci = String(email).trim().toLowerCase();

    // Lepas dari penjaga duplikat memori supaya bisa diproses ulang.
    if (this.processingAccounts.has(kunci)) {
      this.processingAccounts.delete(kunci);
    }
    const pe = this.processorEmails.get(processorId);
    if (pe) pe.delete(kunci);

    // KEMBALIKAN JUMLAH AKUN YANG MASIH HARUS DISELESAIKAN (perbaikan 2026-10-16).
    //
    // 🔴 BUG "stuck processing": dispatcher sudah MENGURANGI `accountRemaining`
    // saat chunk dikirim/dilepas. Ketika worker kemudian mengembalikan akun,
    // angka itu tidak pernah dikembalikan — jadi
    // `accountRemaining` mencapai 0 padahal ada akun yang tidak dikerjakan
    // siapa pun. Proses berhenti mencari kerja tapi statusnya masih 'running'
    // (laporan Arkan 1ba16d: "main dan worker gk ngerjain apa apa").
    //
    // Statistik (processed/failed/skipped) TIDAK diubah di sini: akun ini belum
    // pernah dikerjakan, jadi ia tidak layak muncul sebagai hasil apa pun.
    // Hanya sisa-beban yang dikembalikan supaya loop pembagian tetap hidup.
    let sisaSekarang = null;
    try {
      const updated = await Process.findOneAndUpdate(
        { processorId },
        { $inc: { accountRemaining: 1, 'stats.remaining': 1 } },
        { new: true }
      );
      sisaSekarang = updated ? (updated.accountRemaining || 0) : null;
      if (sisaSekarang !== null && sisaSekarang > 0) {
        this.emitProcessorLog(
          processorId,
          `↩️ ${email} dikembalikan ke antrean (${alasan || 'tidak bisa dikerjakan'}) — sisa ${sisaSekarang} akun, dicoba lagi`,
          'info'
        );
      }
    } catch (e) {
      console.warn(`[${processorId}] kembalikanAkunKeAntrean ${email}: ${e.message}`);
    }

    // Ajak loop pembagian bangun lagi: kalau tidak, akun ini menunggu sampai ada
    // peristiwa lain padahal semua pekerjaan lain sudah berhenti.
    this._antreanDisentuh = true;
    try {
      await this._beritahuObserverAntrean(processorId, email, alasan);
      if (typeof this._wakeSmart === 'function') this._wakeSmart();
      if (sisaSekarang !== null && sisaSekarang > 0) {
        const task = this.activeTasks.get(processorId);
        if (task && task.onRequeue) task.onRequeue();
      }
    } catch (_) {}

    return true;
  }

  /**
   * Daftarkan observer untuk setiap akun yang dikembalikan ke antrean.
   *
   * KENAPA ADA (2026-10-16): akun yang ditunda worker HARUS dijadwalkan ulang.
   * Sebelumnya `kembalikanAkunKeAntrean()` hanya mengembalikan angka sisa tanpa
   * memberi tahu siapa pun — jadi akun itu bisa menunggu selamanya tanpa jejak
   * di log main server (laporan Arkan 1ba16d: "main dan worker gk ngerjain apa
   * apa" padahal proses masih running). Dengan observer ini setiap akun yang
   * kembali ke antrean WAJIB muncul di log + dicatat di `requeuedEmails`.
   */
  daftarkanObserverAntrean(processorId, fn) {
    if (!processorId || typeof fn !== 'function') return false;
    if (!this.observerAntrean) this.observerAntrean = new Map();
    this.observerAntrean.set(String(processorId), fn);
    return true;
  }

  lepasObserverAntrean(processorId) {
    if (this.observerAntrean) this.observerAntrean.delete(String(processorId));
  }

  /** Panggil observer (kalau ada) — dipanggil dari `kembalikanAkunKeAntrean`. */
  async _beritahuObserverAntrean(processorId, email, alasan) {
    if (!this.observerAntrean) return;
    const fn = this.observerAntrean.get(String(processorId));
    if (!fn) return;
    try { await fn({ processorId, email, alasan }); } catch (_) {}
  }

  /**
   * Tandai satu email sebagai SUDAH DITANGANI TANPA menaikkan counter apa pun.
   * Dipakai jalur cadangan: cukup menambah processedEmails supaya
   * akun tidak dianggap 'belum ditangani' oleh Recovery nanti — TAPI masih
   * aman: kalau email sudah ada di processedEmails, $addToSet tidak dobel.
   */
  async tandaiProcessedEmail(processorId, email) {
    if (!processorId || !email) return false;
    try {
      await Process.updateOne(
        { processorId },
        { $addToSet: { processedEmails: String(email).trim().toLowerCase() } }
      );
      return true;
    } catch (e) {
      console.warn(`[${processorId}] tandaiProcessedEmail err:`, e.message);
      return false;
    }
  }

  // ==================== REMOTE WORKER ====================

  setSocketIO(io) { this.io = io; }
  setWorkerRegistry(r) { this.workerRegistry = r; console.log('[GQM] WorkerRegistry attached'); }

  // ── Smart dispatch lintas-RDP (2026-09-26) ───────────────────────────────

  /**
   * Daftarkan satu chunk yang dikirim ke RDP lain dan tunggu laporannya.
   * Mengembalikan { promise, resolve, isMine }: `resolve` hanya benar-benar
   * menyelesaikan kalau chunk ini memang milik pemanggil. Ini mencegah dua
   * processor (dua upload bersamaan) saling "mencuri" laporan chunk.
   */
  registerPendingChunk({ chunkId, processorId, nodeId, accounts = [], startGlobal = 0, timeoutMs = null }) {
    if (this.pendingChunks.has(chunkId)) {
      console.warn(`[GQM] chunkId ${chunkId} sudah terdaftar — menolak duplikat`);
      return { promise: Promise.resolve(null), resolve: () => false, isMine: false };
    }

    const limit = timeoutMs || (parseInt(process.env.REMOTE_CHUNK_TIMEOUT_MS, 10) || 45 * 60 * 1000);

    let settleFn = null;
    const promise = new Promise(resolve => {
      const timer = setTimeout(() => {
        const cur = this.pendingChunks.get(chunkId);
        if (cur && cur.resolve === settleFn) this.pendingChunks.delete(chunkId);
        console.warn(`[GQM] ⏱️ Chunk ${chunkId} (${nodeId}) timeout ${limit}ms tanpa laporan selesai`);
        resolve(null);
      }, limit);
      if (timer.unref) timer.unref();

      settleFn = (payload) => { clearTimeout(timer); resolve(payload); return true; };
      this.pendingChunks.set(chunkId, {
        resolve: settleFn,
        meta: { processorId, nodeId, count: accounts.length, startGlobal, startedAt: Date.now() }
      });
    });

    const isMine = () => {
      const entry = this.pendingChunks.get(chunkId);
      return !!entry && entry.resolve === settleFn;
    };

    return { promise, resolve: settleFn, isMine };
  }

  /** Lepaskan (paksa selesai) semua chunk yang masih ditunggu milik processor ini. */
  releasePendingChunksFor(processorId, reason = 'force-release') {
    let n = 0;
    for (const [chunkId, entry] of this.pendingChunks.entries()) {
      if (entry.meta && entry.meta.processorId === processorId) {
        try { entry.resolve(null); } catch (_) {}
        this.pendingChunks.delete(chunkId);
        n++;
      }
    }
    if (n > 0) console.log(`[GQM] ${processorId}: ${n} chunk dilepas paksa (${reason})`);
    return n;
  }

  /**
   * ==========================================================================
   * LEPASKAN CHUNK MILIK SEBUAH NODE YANG TERPUTUS (perbaikan 2026-10-15)
   *
   * BUG NYATA (Arkan): "putus putus ke main server dan tidak menjalankan tugas".
   * Log RDP: worker putus lalu tersambung lagi dalam 3 detik — tetapi tugas
   * TIDAK jalan lagi.
   *
   * SEBABNYA: saat worker terputus, `workerRegistry.unregister()` membuang
   * worker dari daftar. TETAPI chunk yang sedang dikerjakan worker itu tetap
   * tertahan di `pendingChunks` — dan baru dilepas setelah
   * `REMOTE_CHUNK_TIMEOUT_MS` (BAWAAN 45 MENIT). Selama itu:
   *   - akun di chunk tersebut tidak pernah dilaporkan tuntas;
   *   - pembagian berikutnya tidak bisa memakai slot itu;
   *   - proses tampak "jalan" padahal tidak ada yang dikerjakan.
   *
   * Worker yang tersambung ulang juga TIDAK bisa melanjutkan chunk lamanya —
   * laporannya tidak lagi dikenali karena chunk-nya sudah dianggap milik
   * sesi sebelumnya.
   *
   * Sekarang: begitu ada node yang terputus, chunk milik node itu DILEPAS
   * SEGERA supaya akunnya bisa dibagi ulang ke node yang masih hidup.
   *
   * Yang SENGAJA tidak dilakukan: membatalkan prosesnya. Akun hanya dilepas
   * dari penantian; hasil yang sudah dilaporkan tetap dihitung seperti biasa.
   * ==========================================================================
   *
   * @param {string} nodeId id node (worker) yang terputus
   * @returns {number} jumlah chunk yang dilepas
   */
  releasePendingChunksForNode(nodeId, reason = 'node-disconnected') {
    if (!nodeId) return 0;
    const id = String(nodeId);
    let n = 0;
    for (const [chunkId, entry] of this.pendingChunks.entries()) {
      if (entry && entry.meta && String(entry.meta.nodeId) === id) {
        // `resolve(null)` = laporan tidak diterima. Pemanggilnya sudah
        // menangani nilai null sebagai "chunk ini tidak menghasilkan apa-apa,
        // lanjutkan pembagian berikutnya".
        try { entry.resolve(null); } catch (_) {}
        this.pendingChunks.delete(chunkId);
        n++;
      }
    }
    if (n > 0) {
      console.log(`[GQM] node ${id} terputus: ${n} chunk dilepas (${reason}) — akunnya akan dibagi ulang`);
    }
    return n;
  }

  /** Apakah processor ini masih punya chunk yang ditunggu? */
  hasPendingChunksFor(processorId) {
    for (const [, entry] of this.pendingChunks.entries()) {
      if (entry.meta && entry.meta.processorId === processorId) return true;
    }
    return false;
  }

  /** Apakah chunk ini sedang ditunggu (dipakai app.js agar tidak dobel tulis hasil). */
  hasPendingChunk(chunkId) {
    return this.pendingChunks.has(chunkId);
  }

  /**
   * Ambil nomor urut akun global (monoton naik).
   * @returns {number}
   */
  nextAccountIndex() {
    return this.accountIndexCounter++;
  }

  /**
   * Bagi proxy untuk N akun milik SATU node, mulai dari offset tertentu.
   * Tujuannya: tiap akun memakai exit-IP berbeda (round-robin) dan node
   * berbeda tidak memakai exit-IP yang sama pada saat yang sama.
   *
   * @param {number} count  jumlah akun dalam kiriman
   * @param {number} offsetOffset posisi awal di daftar proxy
   * @returns {{text:string, proxyCount:number, offset:number}}
   */
  buildProxySlice(count, offsetOffset) {
    const total = this.proxyPool.size;
    if (total === 0) return { text: '', proxyCount: 0, offset: offsetOffset };

    const lines = [];
    for (let i = 0; i < count; i++) {
      const p = this.accountProxyRotation((offsetOffset + i) % total);
      if (p) lines.push(p);
    }
    return { text: lines.join('\n'), proxyCount: total, offset: (offsetOffset + count) % total };
  }

  /**
   * Pilih proxy ke-`i` dari pool untuk rotasi per akun.
   *
   * PENTING: proxy yang sedang cooldown (kena 403/407) DILEWATI. Tanpa ini,
   * porsi proxy yang dikirim ke RDP lain bisa berisi exit-IP yang sudah mati —
   * dan RDP itu tidak punya registry health sendiri, jadi dia akan memakainya
   * buta sampai gagal. Sebelumnya `buildProxySlice` mengambil apa saja dari pool.
   *
   * @param {number} i  nomor urut (biasanya index akun global)
   */
  accountProxyRotation(i) {
    const proxyHealth = require('../utils/proxyHealth');
    const preferHealth = process.env.PROXY_HEALTH_ENABLED !== 'false';

    const pool = Array.from(this.proxyPool.entries())
      .filter(([key, info]) => key !== 'local' && info.proxy)
      .map(([key, info]) => ({ key, proxy: info.proxy }));

    if (pool.length === 0) return null;

    // Urutkan stable supaya rotasi tetap deterministik antar pemanggilan.
    pool.sort((a, b) => a.key.localeCompare(b.key));

    if (!preferHealth) {
      const pick = pool[((i % pool.length) + pool.length) % pool.length];
      return this._proxyToLine(pick.proxy);
    }

    // Cari mulai dari posisi i, lompati yang cooldown; kalau semua cooldown,
    // pakai yang paling cepat sembuh (cooldownRemaining terkecil).
    let fallback = null;
    let fallbackRemaining = Infinity;
    for (let k = 0; k < pool.length; k++) {
      const pick = pool[((i + k) % pool.length + pool.length) % pool.length];
      if (!proxyHealth.isProxyCooling(pick.proxy)) {
        return this._proxyToLine(pick.proxy);
      }
      const remaining = proxyHealth.cooldownRemaining(pick.proxy);
      if (remaining < fallbackRemaining) {
        fallbackRemaining = remaining;
        fallback = pick;
      }
    }
    // Semua sedang cooldown: pakai yang paling cepat pulih (jangan kirim kosong).
    return fallback ? this._proxyToLine(fallback.proxy) : null;
  }

  _proxyToLine(p) {
    if (!p) return null;
    return `${p.ip}:${p.port}:${p.username || ''}:${p.password || ''}`;
  }

  /** Dipanggil saat worker melaporkan satu chunk selesai. Mengembalikan true kalau ketemu. */
  resolvePendingChunk(chunkId, payload = null) {
    const entry = this.pendingChunks.get(chunkId);
    if (!entry) return false;
    this.pendingChunks.delete(chunkId);
    try { entry.resolve(payload); } catch (_) {}
    return true;
  }

  /**
   * Daftarkan callback saat worker melaporkan perubahan jumlah thread.
   * @returns {function} fungsi untuk berhenti berlangganan
   */
  onThreadUpdate(fn) {
    if (typeof fn !== 'function') return () => {};
    this.threadUpdateListeners.add(fn);
    return () => this.threadUpdateListeners.delete(fn);
  }

  /** Dipanggil app.js setiap menerima `worker-thread-update`. */
  notifyThreadUpdate(workerId, activeThreads) {
    for (const fn of this.threadUpdateListeners) {
      try { fn(workerId, activeThreads); } catch (_) {}
    }
  }

  /** Ringkasan seluruh node (RDP ini + worker) untuk dashboard/log. */
  getClusterStatus() {
    const nodes = [{
      nodeId: this.nodeId,
      role: IS_WORKER ? 'worker' : 'main',
      maxThreads: this.workerSem.max,
      usedThreads: this.workerSem.count,
      freeSlots: Math.max(0, this.workerSem.max - this.workerSem.count)
    }];

    let workers = [];
    if (this.workerRegistry) {
      try {
        workers = this.workerRegistry.getStatus();
        for (const w of workers) {
          nodes.push({
            nodeId: w.workerId,
            role: 'worker',
            ip: w.ip,
            maxThreads: w.maxCapacity,
            usedThreads: w.activeThreads,
            freeSlots: w.freeSlots
          });
        }
      } catch (_) {}
    }

    const totalThreads = nodes.reduce((s, n) => s + (n.maxThreads || 0), 0);
    const usedThreads  = nodes.reduce((s, n) => s + (n.usedThreads || 0), 0);

    return {
      nodeId: this.nodeId,
      smartDispatch: process.env.SMART_DISPATCH !== 'false',
      nodeCount: nodes.length,
      totalThreads,
      usedThreads,
      freeThreads: Math.max(0, totalThreads - usedThreads),
      nodes,
      pendingChunks: this.pendingChunks.size,
      queueLength: this.queue.length
    };
  }


  async redistributeWorkerTasks(workerId, processorIds = []) {
    const uniqueProcessorIds = [...new Set((processorIds || []).filter(Boolean))];
    const moved = [];
    const skipped = [];

    for (const processorId of uniqueProcessorIds) {
      try {
        const activeTask = this.activeTasks.get(processorId);
        const processDoc = await Process.findOne({ processorId });

        if (!processDoc) {
          skipped.push({ processorId, reason: 'process_not_found' });
          continue;
        }

        if (['completed', 'failed', 'canceled'].includes(processDoc.status)) {
          this.activeTasks.delete(processorId);
          skipped.push({ processorId, reason: `status_${processDoc.status}` });
          continue;
        }

        const originalAccounts = (processDoc.originalAccounts && processDoc.originalAccounts.length > 0)
          ? processDoc.originalAccounts
          : (activeTask?.emailList || []);

        const processedEmails = new Set(
          (processDoc.processedEmails && processDoc.processedEmails.length > 0)
            ? processDoc.processedEmails
            : [
                ...(processDoc.successEmails || []),
                ...(processDoc.alreadyConnectedEmails || []),
                ...(processDoc.alreadyInDatabaseEmails || []),
                ...(processDoc.failedEmails || [])
              ]
        );

        const remainingAccounts = (originalAccounts || []).filter(acc => acc?.email && !processedEmails.has(acc.email));

        this.activeTasks.delete(processorId);

        if (remainingAccounts.length === 0) {
          await Process.updateOne(
            { processorId, status: { $nin: ['completed', 'failed', 'canceled'] } },
            { status: 'completed', endTime: new Date(), completedAt: new Date() }
          );
          moved.push({ processorId, movedAccounts: 0, completedImmediately: true });
          continue;
        }

        const options = activeTask?.options || processDoc.options || {};
        const userId = activeTask?.userId || processDoc.userId;
        const username = activeTask?.username || processDoc.username;
        const fileName = activeTask?.fileName || processDoc.fileName;

        await this.resumeProcess(processorId, remainingAccounts, options, userId, username, fileName);

        moved.push({ processorId, movedAccounts: remainingAccounts.length, completedImmediately: false });
      } catch (err) {
        skipped.push({ processorId, reason: err.message || 'redistribute_error' });
      }
    }

    if (moved.length > 0) {
      console.log(`[GQM] Redistributed ${moved.length} process(es) from worker ${workerId}`);
      setImmediate(() => this.processQueue());
    }

    return {
      workerId,
      requested: uniqueProcessorIds.length,
      moved,
      skipped
    };
  }

  async onRemoteJobComplete(processorId, successData = [], changePassword = false) {
    // Add worker's success accounts to batch
    if (successData && successData.length > 0) {
      try {
        await this.addToActiveBatch(processorId, successData, changePassword);
        console.log(`[GQM] Added ${successData.length} success accounts from worker to batch (passwordChanged: ${changePassword})`);
      } catch (err) {
        console.error(`[GQM] Error adding worker success to batch:`, err.message);
      }
    }
    
    this.activeTasks.delete(processorId);
    if (this.queue.length > 0) setImmediate(() => this.processQueue());
  }

  async queueExistingProcess(task) {
    const { processorId } = task;
    if (this.activeTasks.has(processorId)) {
      console.warn(`[${processorId}] queueExistingProcess: already active, ignored`);
      return;
    }
    this.processorEmails.set(processorId, new Set());
    this.processorStats.set(processorId, { processedCount: 0, successCount: 0, failedCount: 0, skippedCount: 0, status: 'queued', currentBatch: processorId });
    this.queue.push(task);
    console.log(`[${processorId}] ➕ Remote job queued. Queue: ${this.queue.length}`);
    setImmediate(() => this.processQueue());
  }

  // ==================== RECOVERY ====================

  async recoverIncompleteProcesses() {
    try {
      console.log(`[Recovery] Checking nodeId=${NODE_ID}...`);
      
      // Recovery window: 7 days (instead of just today)
      const recoveryWindowDays = parseInt(process.env.RECOVERY_WINDOW_DAYS) || 7;
      const recoveryStartDate = new Date();
      recoveryStartDate.setDate(recoveryStartDate.getDate() - recoveryWindowDays);
      
      const incomplete = await Process.find({
        status: { $in: ['running', 'queue'] },
        nodeId: NODE_ID,
        createdAt: { $gte: recoveryStartDate }
      }).sort({ createdAt: 1 });

      console.log(`[Recovery] ${incomplete.length} incomplete for ${NODE_ID} (last ${recoveryWindowDays} days)`);

      for (const proc of incomplete) {
        const { processorId, originalAccounts, processedEmails, successEmails, alreadyConnectedEmails, alreadyInDatabaseEmails, userId, username, fileName } = proc;
        
        // Use processedEmails as primary filter (most accurate)
        // Fallback to manual union if processedEmails doesn't exist (legacy processes)
        const alreadyProcessed = (processedEmails && processedEmails.length > 0) 
          ? new Set(processedEmails)
          : new Set([...(successEmails || []), ...(alreadyConnectedEmails || []), ...(alreadyInDatabaseEmails || [])]);
        
        const remaining = (originalAccounts || []).filter(a => !alreadyProcessed.has(a.email));

        if (remaining.length === 0) {
          await Process.updateOne({ processorId }, { status: 'completed', endTime: new Date(), completedAt: new Date() });
          console.log(`[Recovery] ${processorId} done → completed`);
          continue;
        }

        // Use options from database, or fallback to legacy passwordChanged field
        const options = proc.options || { 
          change_password: proc.passwordChanged || false, 
          new_password: proc.customPassword || process.env.NEW_PASSWORD,
          proxy: '' 
        };
        console.log(`[Recovery] Resuming ${processorId}: ${remaining.length}/${originalAccounts.length} remaining (change_password: ${options.change_password || false})`);
        await this.resumeProcess(processorId, remaining, options, userId, username, fileName);
      }

      // Clean up VERY old stuck processes (older than recovery window)
      const oldLimit = new Date();
      oldLimit.setDate(oldLimit.getDate() - recoveryWindowDays);
      
      const oldCount = await Process.countDocuments({ 
        status: { $in: ['running', 'queue'] }, 
        nodeId: NODE_ID, 
        createdAt: { $lt: oldLimit } 
      });
      
      if (oldCount > 0) {
        await Process.updateMany(
          { status: { $in: ['running', 'queue'] }, nodeId: NODE_ID, createdAt: { $lt: oldLimit } },
          { status: 'failed', endTime: new Date(), completedAt: new Date() }
        );
        console.log(`[Recovery] Marked ${oldCount} old processes as failed (older than ${recoveryWindowDays} days)`);
      }

      if (!IS_WORKER) {
        const legacyCount = await Process.countDocuments({ 
          status: { $in: ['running', 'queue'] }, 
          nodeId: { $exists: false }, 
          createdAt: { $lt: oldLimit } 
        });
        
        if (legacyCount > 0) {
          await Process.updateMany(
            { status: { $in: ['running', 'queue'] }, nodeId: { $exists: false }, createdAt: { $lt: oldLimit } },
            { status: 'failed', endTime: new Date(), completedAt: new Date() }
          );
          console.log(`[Recovery] Cleaned ${legacyCount} legacy processes`);
        }
      }
    } catch (err) { console.error('[Recovery] Error:', err); }
  }

  async resumeProcess(processorId, remainingAccounts, options, userId, username, fileName) {
    try {
      // Sumber TUNGGAL proxy (2026-10-09): auto-generate dari PROXY_TEMPLATE,
      // bukan lagi membaca proxy.txt. Sebelumnya resumeProcess membaca file
      // itu sendiri — proses resume jalan dengan daftar proxy BERBEDA dari
      // proses aslinya, padahal exit-IP sudah dikenal Google.
      try {
        const { loadProxyText } = require('../utils/proxy_source');
        options.proxy = await loadProxyText();
      } catch (_) { options.proxy = ''; }

      await Process.updateOne({ processorId }, { $set: { status: 'queue', accountRemaining: remainingAccounts.length, 'stats.remaining': remainingAccounts.length } });

      this.queue.push({ emailList: remainingAccounts, options, processorId, userId, username, fileName, canceled: false, isResume: true });
      setImmediate(() => this.processQueue());
      return processorId;
    } catch (err) { console.error(`[Recovery] resumeProcess ${processorId}:`, err); throw err; }
  }

  // ==================== STATUS / EMIT ====================

  getQueueStatus() {
    return {
      nodeId:             NODE_ID,
      queueLength:        this.queue.length,
      activeProcessors:   this.processorSem.count,
      maxProcessors:      this.processorSem.max,
      activeWorkers:      this.workerSem.count,
      maxWorkers:         this.workerSem.max,
      pendingWorkerSlots: this.workerSem.waiting,
      activeTasks:        Array.from(this.activeTasks.keys()),
      processingAccounts: this.processingAccounts.size,
      proxyWaitQueue:     this.proxyWaitQueue.length,
      isProcessing:       this.isProcessing,
      status: this.processorSem.count >= this.processorSem.max ? 'full' : this.queue.length > 0 ? 'queued' : 'idle'
    };
  }

  registerProcessor(processorId, processor) {
    this.processors.set(processorId, processor);
    this.processorStats.set(processorId, { processedCount: 0, successCount: 0, failedCount: 0, skippedCount: 0, currentBatch: null, status: 'idle', lastActivity: new Date() });
    this.emitProcessorUpdate(processorId, { status: 'registered', isActive: false });
  }

  emitProcessorUpdate(processorId, status, screenshot = null) {
    if (!this.io) return;
    const stats = this.processorStats.get(processorId) || {};
    this.io.emit('processor-update', { processorId, status, screenshot, isActive: this.processors.get(processorId)?.isActive || false, processedCount: stats.processedCount || 0, successCount: stats.successCount || 0, failedCount: stats.failedCount || 0, skippedCount: stats.skippedCount || 0, currentBatch: stats.currentBatch, timestamp: new Date() });
  }

  emitProcessorLog(processorId, message, type = 'info') {
    if (this.io) this.io.emit('processor-log', { processorId, message, type, timestamp: new Date() });
  }

  emitProcessorError(processorId, error, errorType) {
    if (!this.io) return;
    this.io.emit('processor-error', { processorId, error, errorType, timestamp: new Date() });
  }

  updateProcessorStats(processorId, updates) {
    const stats = this.processorStats.get(processorId) || {};
    Object.assign(stats, updates, { lastActivity: new Date() });
    this.processorStats.set(processorId, stats);
  }

  incrementSuccess(processorId) {
    const s = this.processorStats.get(processorId);
    if (s) { s.successCount++; s.processedCount++; this.processorStats.set(processorId, s); }
    this.updateProcessorHeartbeat(processorId);
  }

  incrementFailed(processorId) {
    const s = this.processorStats.get(processorId);
    if (s) { s.failedCount++; s.processedCount++; this.processorStats.set(processorId, s); }
    this.updateProcessorHeartbeat(processorId);
  }

  incrementSkipped(processorId) {
    const s = this.processorStats.get(processorId);
    // FIX (2026-09-26): `processedCount++` DIHAPUS. Akun yang di-skip bukan akun
    // yang diproses, jadi menaikkannya membuat Progress melebihi total
    // (kasus nyata: "392/331 accounts processed, 118.4%").
    if (s) { s.skippedCount = (s.skippedCount || 0) + 1; this.processorStats.set(processorId, s); }
  }

  getAllProcessorStatus() {
    return Array.from(this.processors.entries()).map(([processorId, processor]) => {
      const stats = this.processorStats.get(processorId) || {};
      return { processorId, isActive: processor.isActive || false, currentBatch: stats.currentBatch, processedCount: stats.processedCount || 0, successCount: stats.successCount || 0, failedCount: stats.failedCount || 0, skippedCount: stats.skippedCount || 0, status: stats.status || 'idle', lastActivity: stats.lastActivity || new Date() };
    });
  }

  async getProcessorScreenshot(processorId) {
    const processor = this.processors.get(processorId);
    if (!processor || !processor.page) throw new Error('Processor or page not found');
    return processor.page.screenshot({ encoding: 'base64', fullPage: false });
  }
}

module.exports = GlobalQueueManager;