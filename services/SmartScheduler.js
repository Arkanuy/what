/**
 * SmartScheduler — pembagian task lintas RDP (multi-node) berbasis SLOT THREAD.
 *
 * Perbedaan dengan model lama (job-level):
 *   LAMA : 1 file upload = 1 node. RDP 2 hanya kebagian kalau RDP 1 penuh.
 *   BARU : 1 file upload = N bagian; tiap node mengerjakan sebanyak slot
 *          worker yang menganggur SAAT ITU, sisa antre lintas node.
 *
 * Contoh yang diminta:
 *   RDP1 MAX_THREAD=8, RDP2 MAX_THREAD=10, 1 process berisi 100 akun:
 *     ~18 akun langsung jalan (8 di RDP1 + 10 di RDP2), sisanya mengalir
 *     otomatis begitu ada slot yang bebas.
 *
 *   RDP1 sibuk 10/18 -> sisa 8 slot; RDP2 idle 10 slot; process baru 20 akun:
 *     8 akun masuk RDP1, 10 masuk RDP2, 2 menunggu slot berikutnya.
 *
 * Modul ini SENGAJA murni (tanpa I/O, tanpa state global) supaya bisa diuji
 * tanpa MongoDB/socket. `plan()` menerima snapshot cluster, mengembalikan
 * rencana alokasi. `SchedulerState` menyimpan posisi kursor per-process.
 *
 * Definisi "slot":
 *   - maxThreads      : batas worker paralel di node itu (MAX_THREAD / WORKER_MAX_THREADS)
 *   - reservedSlots   : slot yang tidak boleh dipakai process ini (mis. process lain
 *                       yang di-pin ke node tsb). Ini yang membuat RDP1 dengan
 *                       MAX_THREAD=8 hanya menyumbang 8 slot walau MAX_THREAD-nya 8
 *                       dan dipakai bersama process lain.
 *   - usedSlots       : slot yang sedang dipakai (termasuk oleh process ini).
 *   - standbySlots    : slot "cadangan" per node — selalu disisakan agar task baru
 *                       yang datang belakangan masih punya tempat. 0 = pakai semua.
 *
 * free = max(0, maxThreads - reservedSlots - usedSlots - standbySlots)
 */

'use strict';

const DEFAULT_MAX_THREADS = 8;

function toInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function positiveOrZero(n) {
  const v = toInt(n, 0);
  return v > 0 ? v : 0;
}

/**
 * Hitung slot bebas sebuah node.
 * @param {object} node
 * @returns {number}
 */
function freeSlotsOf(node) {
  if (!node) return 0;
  const maxThreads = Math.max(0, toInt(node.maxThreads, DEFAULT_MAX_THREADS));
  const reserved = positiveOrZero(node.reservedSlots);
  const used = positiveOrZero(node.usedSlots) + positiveOrZero(node.inFlightLocally);
  const standby = positiveOrZero(node.standbySlots);
  return Math.max(0, maxThreads - reserved - used - standby);
}

/**
 * Bagi `total` akun ke node-node yang punya slot bebas.
 *
 * Aturan pembagian:
 *   1. Node dengan slot bebas terbanyak dulu (paling lega).
 *   2. Rasio maksimum 1 process terhadap 1 node dibatasi `maxSharePerNode`
 *      supaya RDP2 tetap menerima kiriman walau RDP1 lebih lega.
 *   3. Kalau total slot bebas < total akun, sisanya TIDAK dibuang — dikembalikan
 *      di `remaining` supaya bisa dimasukkan lagi saat ada slot bebas
 *      (inilah "langsung otomatis isi jika sedang kosong").
 *
 * @param {object} params
 * @param {number} params.total             jumlah akun yang perlu dibagi
 * @param {string} params.primaryNodeId     node utama (dipakai untuk urutan tie-break)
 * @param {Array<object>} params.nodes      snapshot node: {nodeId, maxThreads, usedSlots, reservedSlots, standbySlots, online}
 * @param {number} [params.maxSharePerNode] fraksi maksimum slot bebas node yang boleh dipakai satu process (default 1 = semua)
 * @returns {{assignments: Array<{nodeId:string, count:number}>, assigned:number, remaining:number, freeByNode:object}}
 */
function plan({ total, primaryNodeId, nodes = [], maxSharePerNode = 1, adilAntarNode = true }) {
  const want = Math.max(0, toInt(total, 0));
  const share = Math.min(1, Math.max(0.01, Number(maxSharePerNode) || 1));
  const freeByNode = {};

  const usable = [];
  for (const node of nodes) {
    if (!node || node.online === false) continue;
    const free = freeSlotsOf(node);
    freeByNode[node.nodeId] = free;
    if (free > 0) {
      usable.push({
        nodeId: node.nodeId,
        free,
        // Kapasitas yang boleh dipakai satu process ini
        capacity: Math.max(1, Math.floor(free * share)),
        isPrimary: node.nodeId === primaryNodeId
      });
    }
  }

  // ==========================================================================
  // MODE ADIL: JATAH RATA ANTAR NODE (permintaan Arkan 2026-10-16)
  //
  // KELUHAN: "ini main server emang gk ngerjain task apa gmna? perasaan cuma
  // worker doang dh yg ngerjain task" — dan setelah dicek, BENAR.
  //
  // SEBABNYA: `capacity` dihitung dari JUMLAH SLOT node. Main punya
  // `MAX_THREAD=5`, sedangkan 4 worker × 15 = 60 slot. Round-robin memang jalan,
  // tapi ia berhenti untuk main setelah 5 akun — sementara worker terus sampai
  // 15. Porsi main 5/65 = 7,7%, sehingga di log terlihat "cuma worker".
  //
  // CARA ADIL yang dipakai: PUTARAN DASAR diambil dari kapasitas TERKECIL,
  // lalu SISA kapasitas tiap node tetap boleh terpakai di putaran lanjutan.
  // Jadi:
  //   - semua node kebagian minimal sebanyak node ber-slot terkecil (main tidak
  //     ditinggal), DAN
  //   - worker ber-slot besar TETAP bisa penuh untuk file besar (tidak dipotong).
  //
  // Contoh (main 5 slot, 4 worker × 15 slot, total 65 slot):
  //   5 akun   -> tiap node 1 (putaran 1..5)         -> main 5, worker 5 masing-masing
  //   25 akun  -> tiap node 5 (main penuh) lalu 20 sisanya ke worker yg masih lega
  //   65 akun  -> main 5, worker [15,15,15,15] (semua penuh) — SAMA seperti benar
  //   100 akun -> semua penuh 65, sisa 35 mengalir saat slot bebas
  //
  // Kunci: `putaranDasar` menentukan berapa yang dijamin rata. Sisanya
  // (`capacityPenuh - putaranDasar`) dipakai di putaran lanjutan.
  //
  // Kalau ingin kembali ke perilaku lama (murni berdasarkan jumlah slot),
  // set `SMART_FAIR_SHARE=false` di .env node main.
  // ==========================================================================
  const adil = adilAntarNode && process.env.SMART_FAIR_SHARE !== 'false';
  let dasarRata = 0;
  if (adil && usable.length > 1) {
    dasarRata = Math.min(...usable.map(u => u.capacity));
    for (const u of usable) {
      u.capacityPenuh = u.capacity;                  // kapasitas asli (utk putaran lanjut)
      u.capacity = Math.min(u.capacity, dasarRata);  // jatah yang DIJAMIN rata
    }
  }

  // ==========================================================================
  // URUTAN PEMBAGIAN (diperbaiki 2026-09-26)
  //
  // BUG NYATA: sebelumnya diurutkan "kapasitas terbesar dulu" memakai
  // `share=1` (semua slot bebas boleh dipakai satu process). Kalau RDP2 punya
  // kapasitas lebih besar dari RDP utama (20 vs 10), maka:
  //     5 akun  -> SEMUA 5 ke RDP2, RDP utama diam (0 akun)
  //    10 akun  -> SEMUA 10 ke RDP2, RDP utama diam
  //    25 akun  -> 20 ke RDP2 dulu, baru 5 ke RDP utama
  // Keluhan Arkan: "rdp 1 idle kenapa dia langsung lempar ke rdp 2".
  // Akibatnya RDP utama menganggur padahal dia yang menjalankan website.
  //
  // SEKARANG: RDP UTAMA diisi LEBIH DULU sampai kapasitasnya penuh (atau akun
  // habis), baru sisanya dibagi ke node lain berdasarkan kapasitas terbesar.
  // Dengan begitu RDP utama tidak pernah idle selama masih ada akun.
  //
  // Contoh (RDP1 10 slot, RDP2 20 slot):
  //     5 akun  -> RDP1 5
  //    10 akun  -> RDP1 10
  //    25 akun  -> RDP1 10, RDP2 15
  //    60 akun  -> RDP1 10, RDP2 20, sisa 30 mengalir saat slot bebas
  // ==========================================================================
  // ==========================================================================
  // PEMBAGIAN RATA SATU-SATU / ROUND-ROBIN (permintaan Arkan 2026-10-09)
  //
  // Keluhan: "aku generate 95 akun, main-nya kerja sendiri" dan "misal ada 5
  // worker kapasitas 10, pastikan semua worker dapet dulu, masing-masing ambil
  // 1 1, sampai max thread masing-masing penuh".
  //
  // CARA LAMA: RDP utama diisi LEBIH DULU sampai penuh, baru sisanya dibagi ke
  // node lain berdasarkan kapasitas terbesar. Akibatnya worker hanya kebagian
  // kalau sisa akun melebihi kapasitas utama — dan urutan kedatangan node
  // membuat beban tidak rata. Kode lama hanya menyogok SATU node sebesar
  // kapasitasnya sekaligus (`take = min(capacity, left)`), bukan bertahap.
  //
  // CARA SEKARANG: giliran berputar. Setiap putaran, tiap node mengambil SATU
  // slot sampai kapasitasnya habis atau akun habis. Node utama tetap dianggap
  // sederajat — dia TIDAK didahulukan, supaya tidak ada node yang menganggur.
  //
  // Contoh (5 node x 10 slot, 95 akun):
  //   putaran 1..10  -> tiap node kebagian 1 tiap putaran -> masing-masing 10
  //   sisa 45        -> putaran lanjut, tiap node ambil 1 lagi sampai habis
  //   hasil          -> kelima node penuh (10/10), tanpa ada yang idle
  //
  // Contoh task tambahan (Arkan): sisa 45 lalu masuk file baru 100 akun
  //   -> total 145; selama masih ada slot bebas, akun baru ikut terbagi rata
  //      pada putaran berikutnya. Tidak perlu restart.
  // ==========================================================================
  const giliran = usable
    .slice()
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId));

  let left = want;
  const assignments = [];
  const sisaKapasitas = new Map(giliran.map(s => [s.nodeId, s.capacity]));

  // ── PUTARAN 1: JATAH DASAR RATA ─────────────────────────────────────────
  // Setiap node mengambil SATU per putaran sampai jatah dasarnya habis
  // (jatah dasar = kapasitas node ber-slot terkecil). Ini yang menjamin node
  // ber-thread kecil — terutama MAIN SERVER — tidak ditinggal.
  while (left > 0) {
    let adaYangAmbil = false;
    for (const slot of giliran) {
      if (left <= 0) break;
      const sisa = sisaKapasitas.get(slot.nodeId) || 0;
      if (sisa <= 0) continue;

      const sudahAda = assignments.find(a => a.nodeId === slot.nodeId);
      if (sudahAda) sudahAda.count += 1;
      else assignments.push({ nodeId: slot.nodeId, count: 1 });

      sisaKapasitas.set(slot.nodeId, sisa - 1);
      left -= 1;
      adaYangAmbil = true;
    }
    // Tidak ada node yang bisa mengambil lagi (semua kapasitas habis).
    if (!adaYangAmbil) break;
  }

  // ── PUTARAN 2: SISA KAPASITAS NODE BESAR ────────────────────────────────
  // Setelah jatah dasar rata terbagi, node yang masih punya slot lebih banyak
  // (worker 15 vs main 5) melanjutkan mengambil SISA-nya. Ini menjaga perilaku
  // lama untuk file besar: worker tetap bisa penuh, bukan dipotong ke 5.
  //
  // Tanpa putaran ini, `capacity` yang sudah dikurangi akan membuat worker
  // 15-slot hanya menerima 5 akun — regresi untuk file besar.
  if (adil && dasarRata > 0 && left > 0) {
    const sisaPenuh = giliran
      .map(s => ({ nodeId: s.nodeId, sisa: Math.max(0, (s.capacityPenuh || s.capacity) - s.capacity) }))
      .filter(s => s.sisa > 0)
      .sort((a, b) => b.sisa - a.sisa || a.nodeId.localeCompare(b.nodeId));

    for (const s of sisaPenuh) {
      if (left <= 0) break;
      const ambil = Math.min(s.sisa, left);
      const sudahAda = assignments.find(a => a.nodeId === s.nodeId);
      if (sudahAda) sudahAda.count += ambil;
      else assignments.push({ nodeId: s.nodeId, count: ambil });
      left -= ambil;
    }
  }

  // ==========================================================================
  // URUTAN HASIL: tetap urut nodeId, TANPA mengistimewakan node utama.
  //
  // BUG yang baru saja dibuat lalu diperbaiki (2026-10-09): sempat di-sort agar
  // node utama SELALU di depan. Pemanggil (SmartDispatcher.pump) memakai hasil
  // ini BERURUTAN dengan `cursor` yang bergeser — jadi "utama di depan" berarti
  // node utama mengambil `dispatchList[0..n]` lebih dulu, lalu cursor bergeser,
  // dan node berikutnya hanya menerima SISA.
  //
  // Akibatnya pada kasus nyata (RDP utama 8 slot, worker 10 slot, 8 akun):
  //   order [main, rdp2] -> main ambil 4 (cursor 0..4), rdp2 ambil 4 (cursor 4..8)
  //   -> itu benar. TAPI kalau kuota lokal berbeda dari rencana, sisa bisa habis
  //      di tangan main dan worker menerima 0 — persis yang muncul di uji
  //      test_smart_pembagi: "rdp2 menerima 0 akun".
  //
  // Aturan yang benar: TIDAK ADA node yang diistimewakan. Urutan stabil
  // (nodeId) supaya pembagian tetap deterministik dan mudah diuji.
  // ==========================================================================
  assignments.sort((a, b) => a.nodeId.localeCompare(b.nodeId));

  return {
    assignments,
    assigned: want - left,
    remaining: left,
    freeByNode
  };
}

/**
 * SchedulerState — buku besar lintas-process.
 *
 * Menyimpan:
 *   - inflight : berapa akun yang SUDAH dikirim ke tiap node tapi belum selesai,
 *                dipisah per processorId. Dipakai supaya pengiriman kedua untuk
 *                process yang sama tidak menabrak limit.
 *   - lastNodeByProcess : untuk rotasi (process baru tidak selalu jatuh ke node yang sama).
 */
class SchedulerState {
  constructor() {
    /** @type {Map<string, Map<string, number>>} processorId -> (nodeId -> count) */
    this.inflight = new Map();
    /** @type {Map<string, {nodeId:string, count:number, at:number}>} processorId -> last dispatch */
    this.history = new Map();
  }

  /** Catat bahwa `count` akun dari `processorId` dikirim ke `nodeId`. */
  recordDispatch(processorId, nodeId, count) {
    const n = positiveOrZero(count);
    if (!processorId || !nodeId || n <= 0) return;
    if (!this.inflight.has(processorId)) this.inflight.set(processorId, new Map());
    const perNode = this.inflight.get(processorId);
    perNode.set(nodeId, (perNode.get(nodeId) || 0) + n);
    this.history.set(processorId, { nodeId, count: n, at: Date.now() });
  }

  /** Berapa akun dari `processorId` yang masih jalan di `nodeId`. */
  inflightFor(processorId, nodeId) {
    const perNode = this.inflight.get(processorId);
    if (!perNode) return 0;
    return perNode.get(nodeId) || 0;
  }

  /** Total inflight satu process di semua node. */
  totalInflight(processorId) {
    const perNode = this.inflight.get(processorId);
    if (!perNode) return 0;
    let sum = 0;
    for (const v of perNode.values()) sum += v;
    return sum;
  }

  /**
   * Kurangi inflight saat akun selesai.
   * @returns {number} sisa inflight di node tsb (0 kalau habis)
   */
  releaseDispatch(processorId, nodeId, count = 1) {
    const perNode = this.inflight.get(processorId);
    if (!perNode) return 0;
    const n = positiveOrZero(count);
    const left = Math.max(0, (perNode.get(nodeId) || 0) - n);
    if (left === 0) perNode.delete(nodeId);
    else perNode.set(nodeId, left);
    if (perNode.size === 0) this.inflight.delete(processorId);
    return left;
  }

  /** Buang seluruh catatan satu process (dipanggil saat process selesai/dibatalkan). */
  clearProcess(processorId) {
    this.inflight.delete(processorId);
    this.history.delete(processorId);
  }

  /** Node terakhir yang menerima tugas dari process ini (untuk rotasi). */
  lastNode(processorId) {
    const h = this.history.get(processorId);
    return h ? h.nodeId : null;
  }

  /** Snapshot untuk dashboard/debug. */
  snapshot() {
    const out = {};
    for (const [processorId, perNode] of this.inflight.entries()) {
      out[processorId] = Object.fromEntries(perNode);
    }
    return out;
  }
}

module.exports = {
  freeSlotsOf,
  plan,
  SchedulerState,
  DEFAULT_MAX_THREADS
};
