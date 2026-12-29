/**
 * SmartDispatcher — orkestrator pembagian task lintas RDP.
 *
 * Alur satu file upload:
 *   1. Hitung slot bebas tiap node (RDP utama + semua RDP worker yang online).
 *   2. Ambil sebanyak slot bebas itu dari antrian akun, kirim:
 *        - porsi untuk RDP utama  -> dijalankan lokal lewat workerSem
 *        - porsi untuk RDP lain   -> dikirim sebagai CHUNK via Socket.IO
 *   3. Begitu ada akun selesai (lokal maupun remote), kirim lagi porsi
 *      berikutnya ke slot yang baru bebas — sampai antrian akun habis dan
 *      tidak ada lagi yang in-flight.
 *
 * Hasil dari RDP lain TIDAK membawa token (token sudah ditulis worker
 * langsung ke MongoDB bersama). Yang dikirim kembali hanya status per akun,
 * dipakai untuk statistik Process/User + batch admin.
 */

'use strict';

const Process = require('../models/Process');
const User = require('../models/User');
const SmartScheduler = require('./SmartScheduler');

const SMART_ENABLED = process.env.SMART_DISPATCH !== 'false';

/**
 * Jalankan pembagian cerdas untuk satu processor.
 * @param {object} gqm  instance GlobalQueueManager
 * @param {object} ctx  konteks dari processUserRequest
 */
async function runSmartDistributed(gqm, ctx) {
  const {
    processorId, emailList, options, userId, username, fileName,
    thread, processOneAccount, updateStats, activeWorkers, allWorkers
  } = ctx;

  const state = new SmartScheduler.SchedulerState();

  // ── Pengaman duplikat ───────────────────────────────────────────────────
  // Kalau file upload memuat email yang sama dua kali, pembagian per-slot bisa
  // mengirim salinan pertama ke RDP1 dan salinan kedua ke RDP2 → dua mesin
  // memproses email yang sama bersamaan (token/IP-limit bentrok).
  // Hanya kemunculan PERTAMA yang dikirim; sisanya ditandai selesai dan
  // TIDAK ikut dibagikan ke node mana pun.
  const seenEmails = new Set();
  const duplicates = [];
  const uniqueList = [];
  // `let` (bukan const) karena akun yang dikembalikan ke antrean DITAMBAHKAN ke
  // daftar jadwal supaya benar-benar dikerjakan ulang (perbaikan 2026-10-16).
  let dispatchList;
  let total;
  for (const acc of emailList) {
    const key = (acc && acc.email ? String(acc.email) : '').trim().toLowerCase();
    if (key && seenEmails.has(key)) { duplicates.push(acc.email); continue; }
    if (key) seenEmails.add(key);
    uniqueList.push(acc);
  }

  // Daftar yang benar-benar dibagikan (tanpa duplikat).
  dispatchList = uniqueList;
  total = dispatchList.length;
  if (duplicates.length > 0) {
    gqm.emitProcessorLog(processorId, `🔁 ${duplicates.length} email duplikat dilewati (dipakai sekali saja)`, 'warning');
    try {
      await Process.updateOne({ processorId }, {
        $inc: { accountRemaining: -duplicates.length, 'stats.processed': duplicates.length, 'stats.skipped': duplicates.length, 'stats.remaining': -duplicates.length },
        $addToSet: { processedEmails: { $each: duplicates } }
      });
    } catch (err) {
      console.error(`[SmartDispatcher] tandai duplikat gagal: ${err.message}`);
    }
  }

  let cursor = 0;          // posisi akun yang belum dijadwalkan
  let remoteInflight = 0;  // akun yang sudah dikirim ke RDP lain, belum selesai
  let localActive = 0;     // akun yang sedang jalan di RDP ini
  let chunkSeq = 0;
  const skippedByLock = [];    // email yang dilewati karena dipakai process lain
  const skippedReleased = [];  // email yang chunk-nya dilepas (batal) — dicap skipped
  const requeueKeAntrean = []; // email yang DIKEMBALIKAN ke antrean (belum dikerjakan siapa pun)

  let successCount = 0;
  let failedCount = 0;

  // ── Mekanisme bangun-tidur: loop tidak polling, hanya bangun saat ada
  //    progres (akun selesai) atau saat timeout pengaman.
  const waiters = [];
  const wake = () => { while (waiters.length) { const r = waiters.shift(); r(); } };
  const waitProgress = (ms) => new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve('timeout'); } }, ms);
    waiters.push(() => { if (!settled) { settled = true; clearTimeout(timer); resolve('progress'); } });
  });

  // RDP lain melaporkan jumlah thread-nya setiap kali satu akun selesai.
  // Tanpa langganan ini, slot yang baru kosong menunggu sampai chunk penuh
  // selesai dulu — boros. Dengan ini, slot langsung diisi.
  const unsubscribe = gqm.onThreadUpdate ? gqm.onThreadUpdate(() => wake()) : (() => {});

  // ==========================================================================
  // BANGUNKAN LOOP SAAT ADA AKUN KEMBALI KE ANTREAN (perbaikan 2026-10-16)
  //
  // Akun yang ditunda worker dikembalikan ke sisa-beban proses lewat
  // `kembalikanAkunKeAntrean()`. Sebelum ini, tidak ada yang membangunkan loop
  // pembagian: kalau saat itu tidak ada pekerjaan lain yang selesai, akun
  // tersebut menunggu di luar jadwal — persis gejala "main dan worker gk
  // ngerjain apa apa" sementara progress mandek 7/13 (laporan 1ba16d).
  //
  // `_wakeSmart` dipanggil GlobalQueueManager; kita lepas lagi saat selesai
  // supaya tidak ada rujukan ke closure loop yang sudah berakhir.
  // ==========================================================================
  gqm._wakeSmart = () => { try { wake(); } catch (_) {} };

  // ==========================================================================
  // OCR GLOBAL: setiap email yang gagal DITUGASKAN lewat jalur mana pun harus
  // terlihat di log (perbaikan 2026-10-16).
  //
  // 🔴 BUG NYATA (laporan Arkan 1ba16d): log worker berbunyi
  // "dhfsuc805@gmail.com sedang diproses node lain (gembok aktif) — counted
  // skipped + requeue", tetapi di main server TIDAK ada satu pun baris log
  // tentang akun itu, dan tidak ada yang mengerjakannya. Akun menguap: tidak
  // sukses, tidak gagal, dan proses mandek 7/13 selamanya.
  //
  // Akar masalahnya: pemanggil `kembalikanAkunKeAntrean()` dari jalur MANA PUN
  // (socket worker, dispatcher, watchdog) tidak menjamin akun itu dijadwalkan
  // ulang. Daripada menebak satu per satu jalur, semua email yang lewat fungsi
  // itu dicatat di sini — jadi kalau akun tidak dikerjakan ulang, sebabnya
  // terlihat di log, bukan hilang tanpa jejak.
  // ==========================================================================
  if (typeof gqm.daftarkanObserverAntrean === 'function') {
    gqm.daftarkanObserverAntrean(processorId, async ({ email, alasan }) => {
      try {
        const emails = Array.isArray(email) ? email : [email];
        const list = emails.map(e => String(e).trim().toLowerCase()).filter(Boolean);
        if (!list.length) return;
        gqm.emitProcessorLog(
          processorId,
          `↩️ ${list.length} akun dikembalikan ke antrean (${alasan || 'tidak diketahui'}): ${list.slice(0, 5).join(', ')}${list.length > 5 ? ` (+${list.length - 5} lagi)` : ''}`,
          'warning'
        );
        await Process.updateOne(
          { processorId },
          { $addToSet: { requeuedEmails: { $each: list } } }
        );
      } catch (err) {
        console.warn(`[SmartDispatcher] observer antrean ${processorId}: ${err.message}`);
      }
    });
  }

  // ── Snapshot node: RDP ini + semua worker yang tersambung ──────────────
  const snapshotNodes = () => {
    const nodes = [{
      nodeId: gqm.nodeId,
      online: true,
      maxThreads: gqm.workerSem.max,
      usedSlots: gqm.workerSem.count,
      reservedSlots: 0,
      standbySlots: 0
    }];
    if (gqm.workerRegistry) {
      try {
        for (const w of gqm.workerRegistry.snapshot()) {
          // Use max of worker-reported activeThreads and our inflight tracker to avoid double-counting
          w.usedSlots = Math.max(w.usedSlots || 0, inflightByNode.get(w.nodeId) || 0);
          nodes.push(w);
        }
      } catch (_) {}
    }
    return nodes;
  };

  // ── Kirim akun ke RDP lain sebagai chunk ───────────────────────────────
  const remoteChunks = [];
  const inflightByNode = new Map();
  let proxyOffset = gqm.nextAccountIndex();

  const dispatchRemoteChunk = (nodeId, batch, startGlobal) => {
    const chunkId = `${processorId}-${++chunkSeq}`;

    // ========================================================================
    // DEDUP DI TITIK ASSIGNMENT — INI PENGGANTI GEMBOK (2026-10-16)
    //
    // Permintaan Arkan: "gausah pake gembok klo masih cacad gini, pastiin aja gk
    // duplicate tiap akun yg di assign ke worker".
    //
    // Penjaga yang BENAR: satu email hanya boleh berada di SATU chunk pada satu
    // waktu. Diperiksa SAAT MEMBAGI (di sini), bukan saat mengerjakan — sehingga
    // tidak ada pekerjaan yang ditahan setelah keputusan dibuat.
    //
    // `processingAccounts` adalah penjaga lintas-process di memori main server
    // (dipakai juga oleh jalur lokal di processUserRequest). Pemeriksaan dan
    // reservasi dilakukan dalam SATU langkah di bawah supaya dua putaran pump()
    // yang berdekatan tidak bisa lolos bersamaan.
    // ========================================================================
    const usable = [];
    const busy = [];
    const sudahDireservasi = new Set();
    for (const acc of batch) {
      const key = (acc && acc.email ? String(acc.email) : '').trim().toLowerCase();
      if (!key) continue;
      // Sudah dipegang (oleh process lain ATAU oleh pengiriman sebelumnya di
      // putaran ini) → jangan dikirim dua kali.
      if (gqm.processingAccounts.has(key) || sudahDireservasi.has(key)) {
        busy.push(acc);
        continue;
      }
      sudahDireservasi.add(key);
      usable.push(acc);
    }
    if (busy.length > 0) {
      gqm.emitProcessorLog(
        processorId,
        `⏭️ ${busy.length} akun dilewati (sedang dikerjakan process lain)`,
        'warning'
      );
    }
    for (const acc of busy) cursorSkip(acc);
    if (usable.length === 0) return null;

    // Proxy untuk node ini: porsi round-robin sendiri supaya tiap akun dapat
    // exit-IP berbeda dan tidak bertabrakan dengan node lain.
    const slice = gqm.buildProxySlice(usable.length, proxyOffset);
    proxyOffset = slice.offset;

    // Reservasi: tandai email sebagai "sedang dipakai" selama di RDP lain.
    for (const acc of usable) gqm.processingAccounts.add(String(acc.email).trim().toLowerCase());

    const ok = gqm.workerRegistry.assignChunk({
      workerId: nodeId,
      processorId,
      chunkId,
      emailList: usable,
      options: slice.text
        ? { ...options, proxy: slice.text, proxyBaseIndex: 0 }
        : { ...options, proxy: '', proxyBaseIndex: 0 },
      userId,
      username,
      fileName,
      startIndex: startGlobal,
      totalAccounts: total
    });
    if (!ok) {
      // gagal kirim → lepas reservasi
      for (const acc of usable) gqm.processingAccounts.delete(String(acc.email).trim().toLowerCase());
      return null;
    }

    remoteInflight += usable.length;
    inflightByNode.set(nodeId, (inflightByNode.get(nodeId) || 0) + usable.length);
    state.recordDispatch(processorId, nodeId, usable.length);
    gqm.emitProcessorLog(
      processorId,
      `↗️ Kirim ${usable.length} akun ke ${nodeId} (slot bebas node itu, ${slice.proxyCount} proxy diputar)`,
      'info'
    );

    // Promise ini selesai saat RDP tersebut melaporkan chunk selesai.
    const pending = gqm.registerPendingChunk({
      chunkId, processorId, nodeId, accounts: usable, startGlobal
    });
    if (!pending.isMine) {
      for (const acc of usable) gqm.processingAccounts.delete(String(acc.email).trim().toLowerCase());
      remoteInflight = Math.max(0, remoteInflight - usable.length);
      inflightByNode.set(nodeId, Math.max(0, (inflightByNode.get(nodeId) || 0) - usable.length));
      return null;
    }

    const promise = pending.promise.then(async payload => {
      remoteInflight = Math.max(0, remoteInflight - usable.length);
      inflightByNode.set(nodeId, Math.max(0, (inflightByNode.get(nodeId) || 0) - usable.length));
      state.releaseDispatch(processorId, nodeId, usable.length);
      if (payload) {
        successCount += payload.counts?.success || 0;
        failedCount += payload.counts?.failed || 0;
        // Hanya pemilik chunk yang menulis hasil ke DB → tidak dobel hitung.
        await applyRemoteChunkResult(gqm, payload);
      } else {
        // ================================================================
        // CHUNK DILEPAS (batal / timeout / worker hilang) — 2026-10-16
        //
        // DULU: langsung dicap `skipped` + masuk Processed. Itu SALAH untuk
        // kasus yang sama seperti 1ba16d: akun ini tidak dikerjakan siapa pun
        // (worker putus, chunk dilepas), bukan "sudah ditangani".
        //
        // Kalau akun belum pernah dikerjakan: KEMBALIKAN ke sisa-beban proses
        // supaya dijadwalkan ulang (dan tidak menahan status 'running' karena
        // accountRemaining sudah dipotong — lihat kembalikanAkunKeAntrean).
        // Kalau prosesnya memang DIBATALKAN, akun tidak perlu dikembalikan —
        // akun hanya dicatat sebagai skipped (bukan hilang dari statistik).
        // ================================================================
        const daftarEmail = usable.map(a => String(a.email));
        if (!thread.isCanceled && gqm.kembalikanAkunKeAntrean) {
          gqm.emitProcessorLog(
            processorId,
            `↩️ ${daftarEmail.length} akun chunk ${chunkId} dilepas (${nodeId} tidak melapor) — dikembalikan ke antrean untuk dijadwalkan ulang`,
            'warning'
          );
          for (const email of daftarEmail) {
            await gqm.kembalikanAkunKeAntrean(processorId, email, 'chunk dilepas (worker tidak melapor)');
          }
          // Jangan tambahkan ke skippedReleased: angka sudah dikelola requeue.
        } else {
          for (const email of daftarEmail) skippedReleased.push(email);
        }
      }
      try { gqm.workerRegistry?.jobComplete(nodeId, processorId); } catch (_) {}
      wake();
      return payload;
    }).catch(async err => {
      remoteInflight = Math.max(0, remoteInflight - usable.length);
      inflightByNode.set(nodeId, Math.max(0, (inflightByNode.get(nodeId) || 0) - usable.length));
      state.releaseDispatch(processorId, nodeId, usable.length);
      gqm.emitProcessorLog(processorId, `⚠️ Chunk ${chunkId} gagal: ${err.message}`, 'warning');
      // Chunk yang ERROR juga akun yang belum dikerjakan — perlakuan sama seperti
      // chunk yang dilepas (2026-10-16): kembalikan ke antrean, jangan dicap skipped.
      // Dibungkus try/catch karena jalur ini sendiri sedang menangani error.
      try {
        const daftarEmail = usable.map(a => String(a.email));
        if (!thread.isCanceled && gqm.kembalikanAkunKeAntrean) {
          for (const email of daftarEmail) {
            await gqm.kembalikanAkunKeAntrean(processorId, email, `chunk gagal (${err.message})`);
          }
        } else {
          for (const email of daftarEmail) skippedReleased.push(email);
        }
      } catch (e2) {
        for (const acc of usable) skippedReleased.push(String(acc.email));
      }
      try { gqm.workerRegistry?.jobComplete(nodeId, processorId); } catch (_) {}
      wake();
      return null;
    }).finally(() => {
      // Lepas reservasi setelah hasil masuk (atau gagal/timeout).
      for (const acc of usable) gqm.processingAccounts.delete(String(acc.email).trim().toLowerCase());
      // Kalau semua chunk ke node ini sudah selesai, job-nya ikut selesai
      // (kalau tidak, job id tertahan di activeJobs → worker capai kapasitas).
      try {
        const masihAda = Array.from(gqm.pendingChunks.values())
          .some(e => e.meta && e.meta.processorId === processorId && e.meta.nodeId === nodeId);
        if (!masihAda) gqm.workerRegistry?.jobComplete(nodeId, processorId);
      } catch (_) {}
    });

    return promise;
  };

  /**
   * Akun yang TIDAK BISA dikirim node ini karena `processingAccounts` sudah
   * memuat emailnya (reservasi memori main = akun sedang di RDP lain).
   *
   * REVISI 2026-10-16 (pelajaran 1ba16d): dulu akun ini langsung dicap
   * `skipped` + masuk Processed dengan asumsi "dikerjakan process lain". Kalau
   * asumsi itu BENAR, statistiknya toh akan naik dari chunk RDP yang asli —
   * jadi menaikkannya di sini = dobel. Kalau asumsinya SALAH (reservasi yatim
   * dari worker yang putus, seperti 1ba16d), akun itu tidak dikerjakan siapa
   * pun dan menguap dari antrean.
   *
   * Karena itu sekarang: cukup DIKEMBALIKAN ke antrean supaya dicoba lagi di
   * putaran berikutnya (atau dikerjakan node ini sendiri begitu reservasinya
   * dilepas). Statistik hanya naik dari hasil kerja yang nyata.
   */
  const cursorSkip = (acc) => {
    if (!thread.isCanceled && gqm.kembalikanAkunKeAntrean) {
      requeueKeAntrean.push(String(acc.email));
      return;
    }
    skippedByLock.push(String(acc.email));
    gqm.emitProcessorLog(processorId, `⏭️ ${acc.email} dikerjakan process lain — dilewati`, 'warning');
  };


  // ── Satu putaran pengisian slot ────────────────────────────────────────
  const pump = () => {
    if (thread.isCanceled) { cursor = total; return 0; }

    const remaining = total - cursor;
    if (remaining <= 0) return 0;

    const plan = SmartScheduler.plan({
      total: remaining,
      primaryNodeId: gqm.nodeId,
      nodes: snapshotNodes()
    });

    if (plan.assignments.length === 0) return 0;

    let started = 0;
    for (const assignment of plan.assignments) {
      if (thread.isCanceled) break;
      if (assignment.count <= 0) continue;

      const startGlobal = cursor;
      const batch = dispatchList.slice(startGlobal, startGlobal + assignment.count);
      if (batch.length === 0) break;

      if (assignment.nodeId === gqm.nodeId) {
        // Porsi RDP utama: jalan lokal, tetap dibatasi workerSem.
        let spawned = 0;
        let k = 0;
        for (; k < batch.length; k++) {
          const account = batch[k];
          const actualIndex = startGlobal + k;
          const promise = spawnLocal(account, actualIndex);
          if (!promise) break;   // slot lokal habis (dipakai process lain)
          spawned++;
          localActive++;
          promise.then(() => { localActive = Math.max(0, localActive - 1); wake(); });
        }
        if (spawned === 0) {
          // ==============================================================
          // SELURUH BATCH LOKAL GAGAL DAPAT SLOT (revisi 2026-10-16)
          //
          // 🔴 LUBANG NYATA: di 1ba16d SEMUA pekerjaan dijadwalkan lokal, dan
          // jalur ini hanya `continue` — akunnya tetap dihitung oleh `cursor`
          // seolah sudah dijadwalkan, padahal tidak ada yang mengerjakannya.
          // Inilah wujud konkret "main dan worker gk ngerjain apa apa".
          //
          // Sekarang: akun yang tidak dapat slot DIKEMBALIKAN ke daftar jadwal
          // (requeueKeAntrean -> diproses di akhir) dan cursor dilewati supaya
          // loop tidak menganggapnya selesai. Statistik TIDAK disentuh.
          // ==============================================================
          for (const acc of batch) cursorSkip(acc);
          cursor += batch.length;
          continue;   // coba node lain di assignment berikutnya
        }
        cursor += spawned;
        started += spawned;
        if (spawned < batch.length) {
          // Sisa batch tidak dapat slot lokal → jangan dianggap terjadwal.
          const sisaBatch = batch.slice(spawned);
          for (const acc of sisaBatch) cursorSkip(acc);
          cursor += sisaBatch.length;
          continue;
        }
      } else {
        // Kirim ke RDP lain, sebanyak slot bebas node itu.
        // SMART_STANDBY_SLOTS=0 (default) -> seluruh slot kosong diisi, sesuai
        // permintaan: RDP2 dengan MAX_THREAD=10 menerima 10 akun sekaligus.
        // Naikkan nilainya kalau ingin selalu menyisakan slot untuk task lain.
        const standby = Math.max(0, parseInt(process.env.SMART_STANDBY_SLOTS, 10) || 0);
        const nodeSnap = snapshotNodes().find(n => n.nodeId === assignment.nodeId);
        if (!nodeSnap) continue;
        const free = SmartScheduler.freeSlotsOf(nodeSnap);
        if (free <= 0) continue;
        const share = Math.max(1, free - standby);
        const takeCount = Math.min(batch.length, share);
        if (takeCount <= 0) continue;

        const sub = batch.slice(0, takeCount);
        const promise = dispatchRemoteChunk(assignment.nodeId, sub, startGlobal);
        if (!promise) {
          // Tidak ada akun yang bisa dikirim (semua dipakai process lain /
          // worker hilang). Majukan cursor supaya loop tidak berputar selamanya.
          cursor += sub.length;
          continue;
        }
        remoteChunks.push(promise);
        cursor += sub.length;
        started += sub.length;
      }
    }

    if (started > 0) {
      gqm.updateProcessorHeartbeat(processorId);
      gqm.emitProcessorLog(
        processorId,
        `📊 Alokasi: ${started} akun (sisa antre ${Math.max(0, total - cursor)}) — lokal ${localActive}, remote ${remoteInflight}`,
        'info'
      );
    }
    return started;
  };

  /** Spawn satu akun di RDP ini. Mengembalikan promise, atau null kalau slot habis. */
  const spawnLocal = (account, actualIndex) => {
    // ==========================================================================
    // RESERVASI DI TITIK ASSIGNMENT — JUGA UNTUK JALUR LOKAL (2026-10-16)
    //
    // Jalur remote sudah mereservasi di `dispatchRemoteChunk`. Jalur lokal HARUS
    // sama, kalau tidak: akun yang sedang dikerjakan RDP utama tetap "bebas"
    // menurut `processingAccounts`, sehingga pengiriman ke RDP lain di putaran
    // berikutnya bisa mengirim akun yang SAMA → dua mesin mengerjakan satu akun.
    //
    // Reservasi dilepas di `finally` (setelah akun tuntas), jadi akun yang gagal
    // atau sukses tetap bebas untuk proses berikutnya.
    // ==========================================================================
    if (!gqm.workerSem.tryAcquire()) return null;
    const kunciEmail = String(account.email || '').trim().toLowerCase();
    // ==========================================================================
    // 🔴 JANGAN RESERVASI DI SINI (bug nyata 2026-10-16, proses 776ddc)
    //
    // Sebelumnya baris ini menambahkan email ke `processingAccounts` SEBELUM
    // `processOneAccount()` dipanggil. Akibatnya penjaga duplikat DI DALAM
    // processOneAccount (GlobalQueueManager baris ~1450) menemukan email itu
    // sudah terdaftar → akun langsung di-`return { skipped: true, duplicate }`
    // dan TIDAK PERNAH DIKERJAKAN.
    //
    // Bukti dari log Arkan: 478 akun, 419 processed tetapi hanya 1 yang benar
    // dikerjakan; 363 masuk "Skipped (sebab lain)" dan log dipenuhi
    // `[776ddc] Duplicate: <email>` untuk akun yang sama sekali belum disentuh.
    //
    // PILIHAN YANG BENAR: jalur LOKAL tidak perlu reservasi di sini, karena
    // `processOneAccount` sendiri sudah:
    //   1. memeriksa `processingAccounts` (mencegah dobel), lalu
    //   2. menambahkannya sendiri (baris ~1460), dan
    //   3. melepasnya di `finally` (baris ~1667).
    // Reservasi ekstra di sini justru dideteksi sebagai "duplikat" oleh (1).
    //
    // Dedup lintas-NODE tetap terjaga di `dispatchRemoteChunk` — di sana
    // reservasi memang diperlukan karena pengiriman keluar tidak melewati
    // processOneAccount sebelum dikirim.
    // ==========================================================================
    const wp = (async () => {
      try {
        const result = await processOneAccount(account, actualIndex);
        await updateStats(result);
        if (result && !result.skipped) {
          if (result.success) successCount++; else failedCount++;
        }
        return result;
      } catch (err) {
        const fr = { success: false, message: err.message, account, actualIndex };
        try { await updateStats(fr); } catch (_) {}
        failedCount++;
        return fr;
      } finally {
        gqm.workerSem.release();
        activeWorkers.delete(wp);
      }
    })();
    activeWorkers.add(wp);
    allWorkers.push(wp);
    return wp;
  };

  gqm.emitProcessorLog(
    processorId,
    `🧠 Smart dispatch aktif: ${total} akun, ${snapshotNodes().length} node`,
    'info'
  );

  // ── Loop utama ─────────────────────────────────────────────────────────
  const MAX_IDLE_ROUNDS = 3;
  let idleRounds = 0;

  // ── Batas waktu pembatalan (2026-09-26) ────────────────────────────────
  // Bug lama: saat canceled, `cancelJob` dikirim ke worker SETIAP putaran (5 detik)
  // tanpa batas. Kalau worker sudah tidak punya chunk itu (sudah selesai), dia
  // menjawab "0 chunk ditandai berhenti" — tapi main terus mengirim, dan loop
  // tidak pernah keluar karena remoteInflight tidak turun. Log jadi banjir
  // "Cancel sent to worker" tiap 5 detik selamanya.
  // Sekarang: kirim cancel SEKALI + beri tenggang; kalau worker tidak
  // mengonfirmasi, chunk dilepas paksa supaya process bisa ditutup.
  const CANCEL_GRACE_MS = Math.max(5000, parseInt(process.env.CANCEL_GRACE_MS, 10) || 60000);
  let cancelSignaled = false;
  let cancelSignaledAt = 0;

  while (true) {
    if (thread.isCanceled) {
      cursor = total;

      if (!cancelSignaled) {
        // Kirim sekali saja.
        cancelSignaled = true;
        cancelSignaledAt = Date.now();
        if (gqm.workerRegistry) gqm.workerRegistry.cancelJob(processorId);
        gqm.emitProcessorLog(processorId, '🚫 Sinyal batal dikirim ke node yang masih bekerja (sekali)', 'warning');
      } else if (remoteInflight > 0 && Date.now() - cancelSignaledAt > CANCEL_GRACE_MS) {
        // Worker tidak mengonfirmasi dalam tenggang → lepas chunk-nya.
        const freed = gqm.releasePendingChunksFor(processorId, 'cancel-timeout');
        if (freed === 0) {
          // Tidak ada chunk yang bisa dilepas tapi remoteInflight masih > 0:
          // paksa nol supaya loop tidak menggantung.
          gqm.emitProcessorLog(processorId, `⚠️ ${remoteInflight} akun remote tidak dikonfirmasi — dianggap dilepas`, 'warning');
          remoteInflight = 0;
          inflightByNode.clear();
        }
        cancelSignaledAt = Date.now();
      }

      if (remoteInflight === 0 && localActive === 0) break;
    }

    const started = pump();

    // ==========================================================================
    // AKUN YANG TIDAK DAPAT SLOT DIKEMBALIKAN KE JADWAL — DI DALAM LOOP
    // (perbaikan 2026-10-16)
    //
    // `cursorSkip` mengumpulkan email ke `requeueKeAntrean` dan memajukan
    // `cursor`. Dulu daftar itu baru diproses SETELAH loop berakhir — padahal
    // loop bisa keluar lebih dulu (cursor sudah >= panjang jadwal), sehingga
    // akunnya tidak pernah dikerjakan ulang (gejala 1ba16d).
    //
    // Sekarang dipindah ke sini: akun dimasukkan kembali ke `dispatchList`
    // (daftar jadwal bisa tumbuh) dan cursor dikembalikan supaya pump()
    // berikutnya benar-benar mengambilnya.
    // ==========================================================================
    if (requeueKeAntrean.length > 0) {
      const unik = Array.from(new Set(requeueKeAntrean.map(e => String(e).trim().toLowerCase()))).filter(Boolean);
      requeueKeAntrean.length = 0;
      if (unik.length) {
        if (thread.isCanceled) {
          // Dibatalkan: tidak dijadwalkan ulang, tapi jangan hilang dari statistik.
          for (const email of unik) skippedReleased.push(email);
        } else {
          const petaAkun = new Map();
          for (const acc of uniqueList) petaAkun.set(String(acc.email || '').trim().toLowerCase(), acc);
          let ditambah = 0;
          for (const email of unik) {
            const acc = petaAkun.get(email);
            if (!acc) continue;
            dispatchList.push(acc);
            ditambah++;
          }
          if (ditambah > 0) {
            total = dispatchList.length;
            gqm.emitProcessorLog(
              processorId,
              `🔁 ${ditambah} akun dikembalikan ke antrean jadwal — dikerjakan ulang (bukan skipped)`,
              'info'
            );
            // Mundurkan cursor supaya akun yang baru masuk benar-benar diambil.
            cursor = Math.max(0, Math.min(cursor, dispatchList.length - ditambah));
          }
        }
      }
    }

    const jadwalHabis = cursor >= dispatchList.length;
    if (jadwalHabis && remoteInflight === 0 && localActive === 0) break;

    if (started === 0) {
      idleRounds++;
      const anySlot = snapshotNodes().some(n => SmartScheduler.freeSlotsOf(n) > 0);
      if (anySlot) {
        // Ada slot bebas tapi belum terpakai — jangan diamkan. Bisa terjadi
        // tepat setelah worker tersambung: snapshot node sudah ada, tetapi
        // reservasi/inflight belum terbentuk. Loop akan mengambilnya di
        // putaran berikutnya yang sudah dipercepat.
        idleRounds = 0;
      } else if (idleRounds > MAX_IDLE_ROUNDS && !anySlot) {
        // Tidak ada slot di mana pun: tunggu lebih lama tapi tetap watchdog-able.
        gqm.emitProcessorLog(processorId, '⏳ Semua node penuh, menunggu slot bebas…', 'warning');
        idleRounds = 0;
      }
    } else {
      idleRounds = 0;
    }

    // ==================================================================
    // BANGUN LEBIH CEPAT SAAT MASIH ADA SISA (permintaan Arkan 2026-10-09).
    //
    // Dulu selalu menunggu 5000 ms — jadi saat worker baru tersambung atau baru
    // punya slot bebas, dia harus menunggu sampai putaran berikutnya walau
    // kapasitasnya menganggur. Terasa seperti "worker baru respon setelah lama".
    //
    // Sekarang: kalau masih ada sisa akun DAN ada node dengan slot bebas,
    // polling dipercepat (250 ms). `waitProgress` sudah event-driven — ia
    // langsung bangun begitu ada akun selesai (wake()), jadi angka ini hanya
    // batas atas, bukan waktu tunggu yang selalu terpakai.
    // ==================================================================
    const masihAdaSisa = cursor < total;
    const adaSlotBebas = snapshotNodes().some(n => SmartScheduler.freeSlotsOf(n) > 0);
    await waitProgress(masihAdaSisa && adaSlotBebas ? 250 : 5000);
  }

  // Pastikan semua chunk remote benar-benar selesai dilaporkan
  if (remoteChunks.length > 0) {
    try {
      await Promise.race([
        Promise.allSettled(remoteChunks),
        new Promise(r => setTimeout(r, 60000))
      ]);
    } catch (_) {}
  }

  gqm.emitProcessorLog(
    processorId,
    `🧠 Smart dispatch selesai — sukses ${successCount}, gagal ${failedCount}`,
    'info'
  );

  // ==========================================================================
  // SISA AKUN YANG DIKEMBALIKAN (revisi 2026-10-16)
  //
  // Pemrosesan utama sudah dilakukan DI DALAM loop (lihat blok di atas) supaya
  // akun benar-benar dijadwalkan ulang sebelum loop berakhir. Yang tersisa di
  // sini hanya: akun yang masih mengantre saat proses dihentikan/dibatalkan —
  // supaya tidak hilang dari statistik (dicap skipped).
  // ==========================================================================
  if (requeueKeAntrean.length > 0) {
    const unik = Array.from(new Set(requeueKeAntrean.map(e => String(e).trim().toLowerCase()))).filter(Boolean);
    requeueKeAntrean.length = 0;
    for (const email of unik) skippedReleased.push(email);
    if (unik.length) {
      gqm.emitProcessorLog(
        processorId,
        `⏭️ ${unik.length} akun dikembalikan saat proses berhenti — dicatat skipped (${thread.isCanceled ? 'dibatalkan' : 'loop selesai'})`,
        'warning'
      );
    }
  }

  try { unsubscribe(); } catch (_) {}
  try { if (typeof gqm.lepasObserverAntrean === 'function') gqm.lepasObserverAntrean(processorId); } catch (_) {}
  try { if (gqm._wakeSmart) gqm._wakeSmart = null; } catch (_) {}

  // ==========================================================================
  // (GEMBOK DB SUDAH DIBUANG — 2026-10-16, keputusan Arkan)
  //
  // Sebelumnya di sini ada `lepasGembokProses(processorId)`. Gembok menahan
  // pekerjaan SETELAH pembagian dibuat, jadi begitu tebakannya salah ia
  // menghambat: chunk dilepas / worker putus → gembok tertinggal → semua node
  // ditolak sampai TTL 30 menit → proses "stay processing".
  //
  // Dedup sekarang di TITIK ASSIGNMENT: `gqm.processingAccounts` +
  // `SmartScheduler.plan()` memastikan satu email hanya berada di SATU chunk.
  // ==========================================================================

  state.clearProcess(processorId);

  // Akun yang dilewati karena sedang dikerjakan process lain / chunk-nya dilepas
  // (batal/timeout): dihitung skipped supaya `processed` + `skipped` == jumlah
  // akun di file dan tidak dianggap "belum diproses" oleh recovery.
  // Gembok milik proses sudah dilepas di atas, jadi ini murni akuntansi.
  const skippedSet = new Set([...skippedByLock, ...skippedReleased].filter(Boolean));
  if (skippedSet.size > 0) {
    const list = Array.from(skippedSet);
    gqm.emitProcessorLog(processorId, `⏭️ ${list.length} akun dilewati (dipakai process lain)`, 'warning');
    try {
      await Process.updateOne({ processorId }, {
        $inc: {
          accountRemaining: -list.length,
          'stats.processed': list.length,
          'stats.skipped': list.length,
          'stats.remaining': -list.length
        },
        $addToSet: { processedEmails: { $each: list } }
      });
    } catch (err) {
      console.error(`[SmartDispatcher] catat skipped gagal: ${err.message}`);
    }
  }

  return { successCount, failedCount };
}

/**
 * Catat hasil satu chunk dari RDP lain ke database (batched, 1× per chunk).
 * Dipisah supaya handler socket di app.js tetap tipis.
 */
async function applyRemoteChunkResult(gqm, payload) {
  const {
    workerId, processorId, chunkId, successData = [], failedEmails = [],
    failedData = [], processedEmails = [], counts = {}, canceled = false
  } = payload || {};

  if (!processorId) return;

  const successEmails = successData.map(s => s.email).filter(Boolean);
  // successAccounts = riwayat lengkap akun sukses (email, password, backup code,
  // dst). Sebelumnya TIDAK pernah dicatat dari jalur worker.
  let successAccounts = successData.filter(s => s && s.email);

  // ==========================================================================
  // VERIFIKASI DI SISI RDP UTAMA (2026-09-27) — penutup celah terakhir.
  //
  // Worker sudah memverifikasi tokennya sendiri (WorkerRuntime), TAPI verifikasi
  // itu memakai database YANG DILIHAT WORKER. Kalau MONGO_DB_URI worker menunjuk
  // database berbeda (mis. localhost di RDP2, bukan DB bersama), worker lolos
  // verifikasi sementara RDP utama TIDAK PERNAH bisa melihat tokennya — dan
  // inilah "sukses tapi tidak masuk database" yang dilaporkan Arkan.
  //
  // Jadi RDP utama memeriksa sendiri: token harus benar-benar ada di DB YANG
  // DIPAKAI RDP UTAMA. Yang gagal dipindah ke daftar gagal + ditandai.
  // ==========================================================================
  let verifiedSuccessEmails = successEmails;
  let notPersisted = [];
  try {
    const { verifyTokenStored } = require('../utils/database');
    // TEGAS: `.catch(() => true)` = fail-open — kalau verifikasi error, akun
    // dianggap punya token. Itu membuat RDP utama mempercayai klaim worker tanpa
    // bukti. Sekarang error = TIDAK terbukti = tidak dicap sukses.
    const checks = await Promise.all(
      successEmails.map(async (e) => ({ email: e, ok: await verifyTokenStored(e).catch(() => false) }))
    );
    notPersisted = checks.filter(c => !c.ok).map(c => c.email);
    if (notPersisted.length) {
      const bad = new Set(notPersisted.map(e => String(e).toLowerCase()));
      verifiedSuccessEmails = successEmails.filter(e => !bad.has(String(e).toLowerCase()));
      successAccounts = successAccounts.filter(a => !bad.has(String(a.email).toLowerCase()));
      for (const e of notPersisted) {
        failedEmails.push(e);
        failedData.push({ email: e, message: 'token_not_persisted', errorType: 'tokenNotPersisted' });
      }
      if (gqm && typeof gqm.emitProcessorLog === 'function') {
        gqm.emitProcessorLog(
          processorId,
          `⚠️ ${notPersisted.length} akun dari ${workerId} sukses tapi tokennya TIDAK ada di database RDP utama — dihitung GAGAL`,
          'warning'
        );
      }
      try {
        await Process.updateOne({ processorId }, { $addToSet: { tokenNotPersistedEmails: { $each: notPersisted } } });
      } catch (_) {}
    }
  } catch (vErr) {
    // Verifikasi tidak bisa dijalankan (driver error) => jangan ubah apa pun.
    console.warn(`[SmartDispatcher] verifikasi token dari ${workerId} gagal dijalankan: ${vErr.message}`);
    verifiedSuccessEmails = successEmails;
  }

  const processed = processedEmails.length > 0
    ? processedEmails
    : [...successEmails, ...failedEmails];

  // ==========================================================================
  // ALUR BARU (permintaan Arkan, 2026-09-29): akun SUDAH CONNECTED dipisah.
  //
  // Akun ini tokennya sudah tersimpan, tapi TIDAK dicap sukses. Sebelumnya ia
  // jatuh ke keranjang "gagal" — sehingga daftar gagal bercampur dengan akun
  // yang sebenarnya sehat. Sekarang dikeluarkan dari failedEmails, dihitung di
  // kategori sendiri, dan dicatat ke koleksi `already_connected`.
  // ==========================================================================
  const alreadyConnected = failedData
    .filter(f => f && f.errorType === 'alreadyConnected' && f.email)
    .map(f => f.email);
  const alreadyConnectedSet = new Set(alreadyConnected.map(e => String(e).toLowerCase()));
  const failedOnly = failedEmails.filter(e => !alreadyConnectedSet.has(String(e).toLowerCase()));

  if (alreadyConnected.length) {
    try {
      const { recordAlreadyConnected } = require('../utils/database');
      for (const e of alreadyConnected) {
        await recordAlreadyConnected(e, { processId: processorId, workerId, source: 'worker' });
      }
    } catch (_) {}
  }

  // ==========================================================================
  // JANGAN MENAIKKAN PENGHITUNG PER-AKUN DARI SINI (perbaikan 2026-10-15).
  //
  // BUG FATAL (Arkan): "success count terdata 6 padahal cuma ada 3 email".
  // Laporan 72d02b: Total 28 tetapi Processed 24.
  //
  // Fungsi ini berjalan SEKALI PER CHUNK (dipanggil dari event
  // `worker-chunk-complete`). Sementara `app.js` sudah menaikkan penghitung
  // PER AKUN lewat `catatSukses()` / `klasifikasiGagal()` begitu laporan tiap
  // akun diterima. Kalau di sini ditambahkan lagi secara BORONGAN per chunk,
  // satu akun dihitung DUA KALI:
  //     app.js           : +1 akun1, +1 akun2, +1 akun3   -> success = 3
  //     SmartDispatcher  : +3 (verifiedSuccessEmails)     -> success = 6   << BUG
  //
  // Inilah sebabnya angkanya bisa MELEBIHI jumlah email di daftar, dan makin
  // parah kalau akun dipecah ke banyak chunk (banyak worker = banyak chunk).
  //
  // YANG TETAP DI SINI adalah penghitung yang TIDAK punya padanan per-akun:
  //   - accountSuccess / accountFailed  : dipakai layar monitoring progres
  //     (processor-update) dan TIDAK ditulis oleh catatSukses.
  //   - accountRemaining / stats.remaining : sisa akun, memang per chunk.
  //
  // CATATAN: ini kesalahan yang SAMA dengan `perCategory` yang dihapus
  // 2026-10-09 (penyebab "captcha 109 dari 95 akun") — waktu itu kategori yang
  // tertinggal; sekarang penghitung sukses/gagal.
  // ==========================================================================
  // Note: accountSuccess, accountFailed, accountRemaining, and stats.remaining
  // are already updated per-account by catatSukses()/catatGagal() on worker-account-result.
  // Avoid double-incrementing here.
  const inc = {};

  // ==========================================================================
  // KATEGORI KETERANGAN GAGAL (2026-09-26)
  // Sebelumnya hasil dari RDP worker hanya berisi daftar email gagal, sehingga
  // UI menampilkan "Failed: 5" TANPA keterangan (captcha / 2FA / challenge /
  // wrong password). Sekarang alasan per akun ikut dikirim dan diklasifikasikan
  // ke field stats yang sama dengan jalur lokal.
  // ==========================================================================
  // CATATAN: `perCategory` DIHAPUS (2026-10-09). Ia dulu dinaikkan dari
  // failedData[].errorType dan langsung ditulis ke stats — DUPLIKAT dengan yang
  // sudah dinaikkan app.js per akun (penyebab "captcha 109 dari 95 akun").
  // Yang masih perlu dari blok itu hanya daftar email; itu di `emailBuckets`.
  const emailBuckets = { alreadyConnectedEmails: [], alreadyInDatabaseEmails: [] };

  // ============================================================================
  // FIX (Arkan 2026-10-05): "failed banyak tapi gk tau failed apa aja"
  //
  // Sebelumnya: `if (!type || type === 'failed') continue;` — semua akun
  // gagal tanpa kategori dikenal DILEWATI, tidak masuk hitungan kategori
  // mana pun. Hasilnya: Failed=282 tapi semua baris kategori = 0, dan
  // alasan aslinya TIDAK disimpan ke database (hilang setelah run).
  //
  // Sekarang:
  //   - masuk kategori otherFailures ("Kegagalan Lain") — penampung wajib,
  //     sama seperti jalur lokal di GlobalQueueManager;
  //   - alasan per akun disimpan ke field failedReasons[] supaya bisa
  //     diperiksa setelah proses selesai.
  // ============================================================================
  const failedReasons = [];
  for (const item of failedData) {
    const type = item && item.errorType ? item.errorType : null;
    const email = item && item.email ? item.email : null;
    const pesan = item && item.message ? String(item.message).slice(0, 200) : '';

    // Simpan alasan SEMUA akun gagal (bukan cuma yang tak terkategori)
    if (email) failedReasons.push({ email, reason: type || 'failed', message: pesan });

    // ======================================================================
    // JANGAN MENAIKKAN KATEGORI DARI SINI (perbaikan 2026-10-09).
    //
    // BUG NYATA (keluhan Arkan): "total akun cuma 95 tapi jumlah captcha 109".
    // Angka kategori LEBIH BESAR dari jumlah akun itu mustahil untuk satu akun
    // satu kegagalan.
    //
    // SEBABNYA DUA JALUR MENAIKKAN KATEGORI YANG SAMA:
    //   1. app.js handler 'worker-account-result'
    //        -> GlobalQueueManager.klasifikasiGagal(payload.message)
    //        -> $inc stats.<kategori>          [sudah diperbaiki + dedup per akun]
    //   2. blok ini, dari failedData[].errorType
    //        -> perCategory[...]++ -> $inc stats.<kategori>      [DUPLIKAT]
    //
    // Satu akun yang gagal karena captcha naik DUA KALI di dua jalur itu.
    // Karena jumlah percobaan ulang tiap akun berbeda, hasilnya bukan kelipatan
    // bulat -> 109 dari 95 akun.
    //
    // Sekarang HANYA jalur 1 yang menaikkan kategori. Blok ini tetap menyimpan
    // failedReasons[] (untuk audit) dan tetap mengisi emailBuckets untuk
    // alreadyConnected / alreadyInDatabase, karena field itu milik jalur ini.
    //
    // ATURAN: satu kategori = satu jalur. Menambah kategori baru cukup di
    // GlobalQueueManager.klasifikasiGagal().
    // ======================================================================
    if (type === 'alreadyConnected') { if (email) emailBuckets.alreadyConnectedEmails.push(email); continue; }
    if (type === 'alreadyInDatabase') { if (email) emailBuckets.alreadyInDatabaseEmails.push(email); continue; }
    // sisanya: sudah dinaikkan app.js saat hasil per akun diterima.
  }

  // ==========================================================================
  // successAccounts IKUT DIPUSH (2026-09-27)
  //
  // BUG NYATA: jalur ini dulu HANYA push `successEmails`, tidak
  // `successAccounts`. Akibatnya muncul ketidakcocokan yang jadi bukti audit:
  //     process 77b45d: successEmails=159, successAccounts=49  -> selisih 110
  // Selisih itu PERSIS sama dengan jumlah akun sukses dari worker yang tokennya
  // tidak ada di database (audit_worker_success.js: 110 dari 522).
  // Sekarang keduanya dicatat, sama seperti jalur lokal.
  // ==========================================================================
  // ==========================================================================
  // DAFTAR PAKAI $addToSet, BUKAN $push (perbaikan 2026-10-15)
  //
  // BUG NYATA (Arkan, laporan 5722a7): "Success Results (69)" padahal
  // Success counter 41 — daftar berisi EMAIL DOBEL (achilleskontas,
  // korpasbonaa, anniakontas dll muncul dua kali).
  //
  // Sebabnya: daftar dikirim worker per chunk sebagai ARRAY lalu ditulis
  // `$push { $each }`. `$push` MENAMBAH tanpa cek — kalau email yang sama
  // masuk dua kali (retry chunk, akun muncul di dua laporan, atau akun sukses
  // dua tahap), daftar bertambah dobel. Counter tidak dobel karena lewat
  // catatSukses() yang dedup per email.
  //
  // `$addToSet` meniadakan dobel TANPA mengubah urutan makna daftar tersebut.
  // Untuk successAccounts (objek), $addToSet membandingkan dokumen persis;
  // email yang sama dengan metadata berbeda tetap bisa masuk dua kali — maka
  // didedup dulu di memori berdasarkan email sebelum ditulis.
  // ==========================================================================
  const unik = (arr) => {
    const seen = new Set();
    const out = [];
    for (const item of arr || []) {
      const kunci = (item && typeof item === 'object') ? String(item.email || '') : String(item || '');
      const k = kunci.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(item);
    }
    return out;
  };
  const verifiedUnik = unik(verifiedSuccessEmails);
  const successAccountsUnik = unik(successAccounts);
  const failedOnlyUnik = unik(failedOnly);
  const processedUnik = unik(processed);

  const update = {};
  if (Object.keys(inc).length) update.$inc = inc;
  const addToSet = {};
  if (processedUnik.length) addToSet.processedEmails = { $each: processedUnik };
  if (verifiedUnik.length) addToSet.successEmails = { $each: verifiedUnik };
  if (successAccountsUnik.length) addToSet.successAccounts = { $each: successAccountsUnik };
  if (failedOnlyUnik.length) addToSet.failedEmails = { $each: failedOnlyUnik };
  for (const [field, list] of Object.entries(emailBuckets)) {
    const deduped = unik(list);
    if (deduped.length) addToSet[field] = { $each: deduped };
  }
  if (Object.keys(addToSet).length) update.$addToSet = addToSet;
  if (failedReasons.length) update.$push = { failedReasons: { $each: failedReasons } };

  if (Object.keys(update).length) {
    try {
      await Process.updateOne({ processorId }, update);
    } catch (err) {
      console.error(`[SmartDispatcher] update Process ${processorId} gagal: ${err.message}`);
    }
  }

  // Batch admin: supaya akun sukses dari RDP lain tetap masuk daftar sukses global
  if (successAccounts.length > 0) {
    try {
      await gqm.addToActiveBatch(processorId, successAccounts, !!successAccounts[0]?.passwordChanged);
    } catch (err) {
      console.error(`[SmartDispatcher] addToActiveBatch gagal: ${err.message}`);
    }
  }

  // Counter per user (pakai daftar TERVERIFIKASI supaya angka tidak berbohong)
  if (verifiedSuccessEmails.length > 0) {
    try {
      const doc = await Process.findOne({ processorId }).select('userId').lean();
      const uid = doc && doc.userId;
      // userId bisa berupa id Discord/string non-ObjectId (mis. saat impor) —
      // jangan sampai melempar CastError dan mengotori log.
      const mongoose = require('mongoose');
      if (uid && mongoose.Types.ObjectId.isValid(String(uid))) {
        const changed = successAccounts.filter(s => s.passwordChanged).length;
        await User.updateOne({ _id: uid }, {
          $inc: {
            successMailCount: verifiedSuccessEmails.length,
            changedPassCount: changed,
            unchangedPassCount: Math.max(0, verifiedSuccessEmails.length - changed)
          }
        });
      }
    } catch (err) {
      console.error(`[SmartDispatcher] update User gagal: ${err.message}`);
    }
  }

  gqm.emitProcessorLog(
    processorId,
    `${canceled ? '⏹️' : '✅'} ${workerId} selesai chunk ${chunkId}: ok ${counts.success || 0}, gagal ${counts.failed || 0}, skip ${counts.skipped || 0}`,
    canceled ? 'warning' : 'info'
  );
}

module.exports = { runSmartDistributed, applyRemoteChunkResult, SMART_ENABLED };
