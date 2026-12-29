const { MongoClient } = require('mongodb');
require('dotenv').config();

// ============================================================================
// PERF (2026-09-26): koneksi Mongo dipakai bersama (pool).
//
// SEBELUMNYA setiap panggilan (checkEmailExists / insertOrUpdate / dll) membuat
// `new MongoClient()` → connect → query → close. Terukur di localhost:
//     MongoClient baru + connect + close : 6.62 ms/op
//     findOne lewat shared client        : 0.50 ms/op   → 13.2× lebih mahal
// Jadi mayoritas waktu per akun habis hanya untuk bikin koneksi, bukan query.
// Sekarang: satu client dengan pool, dipakai ulang. Koneksi tetap "lazy" supaya
// config yang dikirim main server (mode worker) tetap terbaca.
// ============================================================================

let _client = null;
let _clientUri = null;
let _connectPromise = null;

/** Ambil client bersama. Dibuat sekali, dipakai ulang (pool). */
function getClient() {
  const uri = process.env.MONGO_DB_URI;
  if (!uri) throw new Error('MONGO_DB_URI is not set');

  // Kalau URI berubah (config dari main server), buat client baru.
  if (_client && _clientUri !== uri) {
    const old = _client;
    _client = null;
    _connectPromise = null;
    old.close().catch(() => {});
  }

  if (!_client) {
    // Opsi penting untuk Mongo JARAK JAUH (terukur: operasi 190 ms ke remote vs
    // 0,5 ms lokal). Kalau bufferCommands dibiarkan default, Mongoose menumpuk
    // operasi di buffer dan melempar "buffering timed out after 10000ms" saat
    // koneksi/pool sedang lambat.
    _client = new MongoClient(uri, {
      maxPoolSize: Math.max(10, parseInt(process.env.MONGO_POOL_SIZE, 10) || 20),
      minPoolSize: 0,
      serverSelectionTimeoutMS: parseInt(process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS, 10) || 10000,
      connectTimeoutMS: parseInt(process.env.MONGO_CONNECT_TIMEOUT_MS, 10) || 30000,
      socketTimeoutMS: parseInt(process.env.MONGO_SOCKET_TIMEOUT_MS, 10) || 120000,
      maxIdleTimeMS: 60000,
      retryWrites: true
    });
    _clientUri = uri;
  }
  return _client;
}

/** Pastikan koneksi terbuka (sekali saja, aman kalau dipanggil bersamaan). */
async function ensureConnected() {
  const client = getClient();
  if (_connectPromise) { await _connectPromise; return client; }
  _connectPromise = client.connect().catch(err => {
    _connectPromise = null;   // biar bisa dicoba lagi
    throw err;
  });
  await _connectPromise;
  return client;
}

function getDbMeta() {
  const dbName = process.env.DB;
  const collectionName = process.env.COLLECTION;
  if (!dbName || !collectionName) throw new Error(`DB or COLLECTION env var not set (DB=${dbName}, COLLECTION=${collectionName})`);
  return { dbName, collectionName };
}

/** Collection siap pakai dari client bersama. */
async function getCollection() {
  const client = await ensureConnected();
  const { dbName, collectionName } = getDbMeta();
  return client.db(dbName).collection(collectionName);
}

/**
 * Collection lain di DATABASE YANG SAMA (client bersama).
 * Dipakai untuk koleksi pendamping seperti `already_connected` — tanpa membuat
 * koneksi baru dan tanpa mengubah DB/COLLECTION utama.
 * @param {string} name
 */
async function getNamedCollection(name) {
  const client = await ensureConnected();
  const { dbName } = getDbMeta();
  return client.db(dbName).collection(String(name));
}

async function createTable() {
  try {
    const collection = await getCollection();
    await collection.createIndex({ email: 1 }, { unique: true });
    return true;
  } catch (e) {
    console.log(`Database connection or index creation failed: ${e}`);
    return false;
  }
}

/**
 * Retry ringan tanpa membuang koneksi.
 * Sebelumnya: setiap retry membuat client baru + close. Sekarang cukup ulangi
 * operasinya — pool yang mengurus koneksi.
 */
async function withRetry(label, fn, maxRetries = 3, delayMs = 2000) {
  let attempt = 0;
  let lastErr = null;
  while (attempt < maxRetries) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      attempt++;
      if (attempt >= maxRetries) break;
      console.log(`Failed to ${label} (attempt ${attempt}/${maxRetries}): ${e.message}`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  console.log(`Failed to ${label} after ${maxRetries} attempts: ${lastErr && lastErr.message}`);
  throw lastErr;
}

const QUIET_DB_LOG = process.env.DB_VERBOSE !== 'true';

async function checkEmailExists(email) {
  try {
    const collection = await getCollection();
    const kunci = String(email || '').trim().toLowerCase();
    if (!kunci) return false;
    // Case-insensitive (perbaikan 2026-10-16) — disamakan dengan
    // `checkEmailsExistBatch`, supaya kedua jalur mengambil keputusan yang SAMA.
    // Gmail menganggap "Budi@Gmail.com" == "budi@gmail.com"; MongoDB tidak,
    // jadi pencarian apa-adanya membuat hasil kedua fungsi bisa berbeda.
    const document = await collection.findOne(
      { $expr: { $eq: [{ $toLower: { $trim: { input: '$email' } } }, kunci] } },
      { projection: { token: 1 } }
    );
    if (!document) return false;
    // Ada record tapi token kosong/missing -> dianggap BELUM terdaftar, biar diproses ulang.
    // Ini definisi Arkan: "already in db = akun ADA + ADA TOKEN", bukan sekadar
    // pernah masuk database.
    if (!document.token || !String(document.token).trim()) {
      if (!QUIET_DB_LOG) console.log(`Email ${email} ada di database tapi token missing, akan diproses ulang`);
      return false;
    }
    return true;
  } catch (e) {
    console.log(`Failed to check email existence: ${e.message}`);
    return false;
  }
}

/**
 * Cek banyak email sekaligus dengan SATU query ($in).
 * Dipakai untuk menyaring file upload besar di awal: 1 query untuk N email,
 * bukan N query. Mengembalikan Set email yang SUDAH punya token.
 *
 * @param {string[]} emails
 * @returns {Promise<Set<string>>}
 */
async function checkEmailsExistBatch(emails) {
  const list = Array.from(new Set((emails || []).map(e => String(e || '').trim()).filter(Boolean)));
  if (list.length === 0) return new Set();
  try {
    const collection = await getCollection();
    const CHUNK = 2000;
    const found = new Set();
    // ========================================================================
    // PENCARIAN TIDAK LAGI CASE-SENSITIVE (perbaikan 2026-10-16)
    //
    // 🔴 MASALAH ARKAN: "already in db tuh maksudnya yang emang akun nya tuh ada
    // di database + ada token, bukan sekedar pernah di process" — dan hasilnya
    // 963/1008 (95,5%) terlalu banyak untuk dipercaya.
    //
    // Definisi di kode SUDAH benar (email ADA **dan** token ada & tidak kosong).
    // Yang salah: `{ email: { $in: slice } }` membandingkan APA ADANYA, sedangkan
    // `insertOrUpdate()` menyimpan email APA ADANYA dari file. Gmail menganggap
    // "Budi@Gmail.com" dan "budi@gmail.com" akun yang SAMA, tapi MongoDB tidak.
    //
    // Akibatnya: kalau file memakai huruf besar/kecil yang berbeda dari yang
    // tersimpan, hasilnya TIDAK KONSISTEN — bisa menganggap "belum ada" padahal
    // ada (akun dikerjakan ulang, token dobel), atau sebaliknya.
    //
    // Sekarang: kandidat dicari case-insensitive, LALU token-nya diverifikasi
    // satu per satu lewat pencocokan normalize. Hanya akun dengan token valid
    // yang masuk hasil — sesuai definisi Arkan.
    // ========================================================================
    for (let i = 0; i < list.length; i += CHUNK) {
      const slice = list.slice(i, i + CHUNK);
      const sliceLower = slice.map(e => e.toLowerCase());

      // Kandidat: bandingkan huruf kecil DUA SISI memakai $expr + $toLower.
      const docs = await collection
        .find(
          {
            $expr: {
              $and: [
                { $in: [{ $toLower: { $trim: { input: '$email' } } }, sliceLower] },
                { $ne: [{ $ifNull: ['$token', ''] }, ''] }
              ]
            }
          },
          { projection: { email: 1, token: 1 } }
        )
        .toArray();

      for (const d of docs) {
        const email = String(d.email || '').trim();
        const token = d.token === null || d.token === undefined ? '' : String(d.token).trim();
        // WAJIB ada token non-kosong — kalau tidak, akun ini BUKAN "already in DB"
        // (pernah diproses tapi gagal) dan harus dikerjakan lagi.
        if (!email || !token) continue;
        found.add(email.toLowerCase());
      }
    }
    return found;
  } catch (e) {
    console.log(`Failed to batch-check emails: ${e.message}`);
    return new Set();
  }
}

/**
 * Verifikasi token benar-benar tersimpan (dibaca ulang dari database).
 *
 * KENAPA PERLU (audit 2026-09-27): `updateOne` bisa "selesai" tanpa error tapi
 * tidak menulis apa pun (koneksi terputus setelah request terkirim, write
 * concern, dsb). Tanpa verifikasi, akun dilaporkan SUKSES padahal token tidak ada
 * di database.
 *
 * TAHAN KAPITALISASI EMAIL (perbaikan 2026-09-28): pencarian exact `{email}`
 * membuat record dengan huruf besar (mis. `Cordobasteven350@gmail.com`) TIDAK
 * ditemukan saat diverifikasi dengan email huruf kecil — akun yang tokennya
 * benar tersimpan jadi salah ditandai gagal. Terbukti ada 3 email seperti itu di
 * database produksi. Sekarang pencarian memakai regex case-insensitive.
 *
 * @param {string} email
 * @param {string} [expectToken] kalau diisi, token harus SAMA persis
 * @returns {Promise<boolean>}
 */
async function verifyTokenStored(email, expectToken = null) {
  try {
    const collection = await getCollection();
    const target = String(email || '').trim();
    if (!target) return false;

    // 1) coba exact dulu (paling cepat, pakai index)
    let doc = await collection.findOne({ email: target }, { projection: { token: 1 } });

    // 2) fallback case-insensitive (email di DB bisa berhuruf besar)
    if (!doc) {
      const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      doc = await collection.findOne(
        { email: { $regex: `^${escaped}$`, $options: 'i' } },
        { projection: { token: 1 } }
      );
    }

    if (!doc || !doc.token) return false;
    if (expectToken && doc.token !== expectToken) return false;
    return true;
  } catch (e) {
    console.log(`verifyTokenStored gagal untuk ${email}: ${e.message}`);
    return false;
  }
}

async function insertOrUpdate(email, refreshLink, token, deviceInfo = null) {
  try {
    const updateData = { token };
    if (refreshLink) updateData.refresh_link = refreshLink;
    if (deviceInfo !== null) {
      updateData.device_information = deviceInfo;
      if (deviceInfo.mac) updateData.mac = deviceInfo.mac;
      if (deviceInfo.rid) updateData.rid = deviceInfo.rid;
      if (deviceInfo.wk) updateData.wk = deviceInfo.wk;
      if (deviceInfo.platformId) updateData.platform_id = deviceInfo.platformId;
    }

    const cleanEmail = String(email || '').trim().toLowerCase();
    const collection = await getCollection();
    const res = await collection.updateOne({ email: cleanEmail }, { $set: updateData }, { upsert: true });

    // Periksa hasil tulis. updateOne bisa selesai tanpa error tapi tidak menulis
    // apa pun — dulu langsung `return true` sehingga kegagalan tak terdeteksi.
    const acknowledged = res && res.acknowledged !== false;
    const touched = res && ((res.matchedCount || 0) > 0 || (res.modifiedCount || 0) > 0 || (res.upsertedCount || 0) > 0);

    if (!acknowledged || !touched) {
      console.log(`Insert/Update TIDAK menulis untuk ${email} (ack=${acknowledged}, matched=${res && res.matchedCount}, modified=${res && res.modifiedCount}, upserted=${res && res.upsertedCount})`);
      // Bisa terjadi kalau token identik (modifiedCount=0 tapi matchedCount=1).
      // Cek: kalau dokumen sudah punya token yang sama, itu tetap "tersimpan".
      if (await verifyTokenStored(email, token)) return true;
      return false;
    }

    // Verifikasi baca-ulang: pastikan token benar-benar ada.
    if (!(await verifyTokenStored(email, token))) {
      console.log(`Token TIDAK terverifikasi tersimpan untuk ${email} (walau updateOne melaporkan sukses)`);
      return false;
    }

    if (!QUIET_DB_LOG) console.log(`Insert/Update sukses untuk email: ${email}`);
    return true;
  } catch (e) {
    console.log(`Failed to insert or update: ${e.message}`);
    return false;
  }
}

/**
 * Catat email yang SUDAH CONNECTED + token yang benar.
 *
 * Dua hal yang ditangani di sini:
 *   1. Daftar email sudah-connected (koleksi terpisah `already_connected`).
 *   2. Token yang BENAR. Akun yang sudah tertaut MENOLAK alur refresh token:
 *      permintaannya dibalas halaman "Select an account to continue" /
 *      "Token is invalid", bukan token baru. Kalau kondisi itu terdeteksi,
 *      token LAMA di database DIPERTAHANKAN (tidak ditimpa) dan ditandai
 *      `refreshRejected` supaya bisa diaudit.
 *
 * KENAPA "UPSERT HANYA SAAT PERTAMA": `$setOnInsert` dipakai supaya pencatatan
 * pertama tidak tertimpa oleh temuan berikutnya — jejak "kapan pertama kali
 * terdeteksi" tetap utuh, dan biaya tulis tetap satu operasi.
 *
 * PENTING: label kategori GLOBAL `alreadyConnectedEmails` DIHAPUS di sini.
 * Label itu dulu diisi di `updateStats` tiap akun sudah-connected, sehingga
 * daftar "already connected" bercampur dengan akun GAGAL — padahal permintaan
 * Arkan: akun sudah-connected punya daftarnya SENDIRI, terpisah dari kegagalan.
 *
 * @param {string} email
 * @param {{processId?:string, workerId?:string, source?:string, refreshRejected?:boolean}} meta
 * @returns {Promise<boolean>}
 */
const ALREADY_CONNECTED_COLLECTION = process.env.ALREADY_CONNECTED_COLLECTION || 'already_connected';

async function recordAlreadyConnected(email, meta = {}) {
  const key = String(email || '').trim().toLowerCase();
  if (!key) return false;
  try {
    const collection = await getNamedCollection(ALREADY_CONNECTED_COLLECTION);
    const res = await collection.updateOne(
      { email: key },
      {
        $setOnInsert: {
          email: key,
          firstSeenAt: new Date(),
          processId: meta.processId || null,
          workerId: meta.workerId || null,
          source: meta.source || null
        },
        $set: {
          lastSeenAt: new Date(),
          refreshRejected: !!meta.refreshRejected
        }
      },
      { upsert: true }
    );
    return !!(res && res.acknowledged !== false);
  } catch (e) {
    console.log(`recordAlreadyConnected gagal untuk ${key}: ${e.message}`);
    return false;
  }
}

async function _findOneField(email, field) {
  try {
    const collection = await getCollection();
    const document = await collection.findOne({ email }, { projection: { [field]: 1 } });
    return document ? document[field] : null;
  } catch (e) {
    console.log(`Failed to get ${field}: ${e.message}`);
    return null;
  }
}

// ==========================================================================
// TOKEN AKUN SUDAH-TERTAUT ("re") — permintaan Arkan 2026-10-09.
//
// Akun yang token-nya muncul TANPA lewat form registrasi = sudah tertaut
// sebelumnya (`already_connected`). Sejak 2026-10-05 token itu sengaja TIDAK
// disimpan sama sekali. Sekarang diminta disimpan LAGI, tapi:
//
//   1. ke koleksi TERPISAH `re` — BUKAN `accounts`, supaya token akun lama
//      tidak tercampur dengan akun hasil registrasi;
//   2. SENYAP: tanpa console.log, tanpa baris di log worker, dan tanpa
//      kemunculan di halaman web (tidak ada endpoint yang membacanya).
//
// Koleksi `re` sengaja TIDAK dibuat index-unique di sini dan TIDAK punya
// endpoint baca apa pun — isinya murni penampung token.
// ==========================================================================
const CONNECTED_TOKEN_COLLECTION = process.env.CONNECTED_TOKEN_COLLECTION || 're';

/**
 * Simpan token akun sudah-tertaut ke koleksi `re`.
 *
 * SENYAP by design: fungsi ini TIDAK mencetak apa pun, termasuk saat gagal.
 * Kegagalan menulis token akun sudah-connected bukan masalah yang menghentikan
 * alur — akunnya tetap dicap already_connected oleh pemanggil.
 *
 * @param {string} email
 * @param {string} token
 * @param {{processId?:string, workerId?:string, deviceInfo?:object}} meta
 * @returns {Promise<boolean>} true hanya kalau tulisan benar-benar diakui DB
 */
async function saveConnectedToken(email, token, meta = {}) {
  const key = String(email || '').trim().toLowerCase();
  const nilaiToken = String(token || '').trim();
  if (!key || !nilaiToken) return false;
  try {
    const collection = await getNamedCollection(CONNECTED_TOKEN_COLLECTION);
    const res = await collection.updateOne(
      { email: key },
      {
        $set: {
          token: nilaiToken,
          deviceInfo: meta.deviceInfo || null,
          processId: meta.processId || null,
          workerId: meta.workerId || null,
          lastSeenAt: new Date()
        },
        $setOnInsert: { email: key, firstSeenAt: new Date() }
      },
      { upsert: true }
    );
    return !!(res && res.acknowledged !== false);
  } catch (_) {
    // SENYAP: jangan console.log — lihat catatan di atas.
    return false;
  }
}

const getTokenByEmail      = (email) => _findOneField(email, 'token');
const getLoginLinkByEmail  = (email) => _findOneField(email, 'refresh_link');
const getDeviceInfoByEmail = (email) => _findOneField(email, 'device_information');

async function closeClient() {
  if (!_client) return;
  try { await _client.close(); } catch (_) {}
  _client = null;
  _clientUri = null;
  _connectPromise = null;
  if (!QUIET_DB_LOG) console.log('MongoDB client closed');
}

// ============================================================================
// GEMBOK AKUN LINTAS-RDP (perbaikan 2026-10-15, permintaan Arkan:
// "maksudnya double berarti antar worker ngerjain akun yang sama dong?? kacau")
//
// MASALAH: penjaga "akun sedang diproses" dulu CUMA ada di memori server utama
// (GlobalQueueManager.processingAccounts). Worker (RDP lain) tidak bisa mengecek
// apa pun — ia mengerjakan apa pun yang dikirim. Kasus nyata yang menembus
// penjaga itu:
//   1. Worker putus dari socket (jaringan) tapi PROSESNYA MASIH JALAN di RDP.
//      Server utama melepas chunk-nya (releasePendingChunksForNode) supaya
//      akun dibagi ulang -> akun yang sama dikirim ke RDP lain -> DUA PROSES
//      untuk satu akun, sementara lama belum tentu selesai.
//   2. Server utama restart di tengah proses -> memori kosong -> akun dipakai
//      lagi padahal worker masih memegangnya.
//
// SOLUSI: gembok disimpan DI DATABASE (koleksi `processing_locks`) yang
// diakses SEMUA node lewat koneksi Mongo yang sama. Kuncinya:
//   - `findOneAndUpdate` dengan kondisi "belum ada ATAU sudah kedaluwarsa"
//     bersifat ATOMIK di MongoDB — dua node yang berebut satu akun, tepat
//     satu yang menang, tanpa bisa race.
//   - Gembok PUNYA MASA BERLAKU (default 30 menit): kalau node pemegang mati,
//     gembok lepas sendiri — tidak ada kebuntuan permanen.
//   - `lepasGembokAkun` menghapus milik node tertentu saja, jadi node lain
//     yang memegang akun sama tidak ikut terlepas.
//
// CATATAN: penjaga di MEMORI (processingAccounts) tetap ada — ia lebih cepat
// untuk jalur utama. Gembok DB ini lapisan KEDUA yang dibaca juga oleh worker.
// ============================================================================

/** Nama koleksi gembok (satu DB dengan akun). */
const GEMBOK_COLLECTION = 'processing_locks';

/** Masa berlaku gembok (ms). Default 30 menit — di atas timeout per akun. */
function masaBerlakuGembokMs() {
  const v = parseInt(process.env.PROCESSING_LOCK_TTL_MS, 10);
  return Number.isFinite(v) && v > 0 ? v : 30 * 60 * 1000;
}

/**
 * Coba kunci satu akun untuk satu node. Atomik: kalau gembok sudah dipegang
 * node lain DAN belum kedaluwarsa, return false.
 * @param {string} email
 * @param {string} pemilik id node/proses (mis. 'rdp2' atau '<processorId>')
 * @returns {Promise<boolean>} true kalau gembok berhasil didapat
 */
async function kunciAkun(email, pemilik, processorId = null) {
  if (!email) return false;
  try {
    const col = await getNamedCollection(GEMBOK_COLLECTION);
    const kunci = String(email).trim().toLowerCase();
    const sekarang = new Date();
    // `processorId` ikut disimpan supaya SEMUA gembok milik satu proses bisa
    // dilepas SEKALIGUS saat proses dibatalkan/selesai — tanpa ini, proses yang
    // di-cancel meninggalkan gembok yatim selama sisa TTL (bug nyata 2026-10-15:
    // user cancel proses 5722a7, upload ulang, 7 akun ditolak gembok selama
    // sisa 30 menit dengan pesan double_lock_node_lain).
    const res = await col.findOneAndUpdate(
      {
        kunci,
        $or: [
          { pegang: pemilik },                       // perpanjangan milik sendiri
          { kedaluwarsa: { $lte: sekarang } },       // gembok lama sudah basi
          { pegang: { $exists: false } }             // belum ada
        ]
      },
      {
        $set: {
          pegang: pemilik,
          processorId: processorId || null,
          kedaluwarsa: new Date(sekarang.getTime() + masaBerlakuGembokMs())
        },
        $setOnInsert: { kunci, dibuat: sekarang }
      },
      { upsert: true, returnDocument: 'after' }
    );
    const doc = res && res.value !== undefined ? res.value : res;
    return Boolean(doc && doc.pegang === pemilik);
  } catch (e) {
    if (e && e.code === 11000) {
      return false;
    }
    // Kalau gembok tidak bisa diakses (DB down), JANGAN blokir pemrosesan —
    // kembali ke perilaku tanpa gembok supaya pekerjaan tetap jalan.
    console.warn(`[gembok] gagal kunci ${email}: ${e.message}`);
    return true;
  }
}

/**
 * Lepas gembok satu akun — HANYA kalau pemegangnya adalah `pemilik`.
 * @returns {Promise<boolean>} true kalau gembok benar-benar dilepas
 */
async function lepasGembokAkun(email, pemilik) {
  if (!email) return false;
  try {
    const col = await getNamedCollection(GEMBOK_COLLECTION);
    const kunci = String(email).trim().toLowerCase();
    const res = await col.deleteOne({ kunci, pegang: pemilik });
    return res.deletedCount > 0;
  } catch (e) {
    console.warn(`[gembok] gagal lepas ${email}: ${e.message}`);
    return false;
  }
}

/**
 * Lepas SEMUA gembok milik satu PROSES (dipakai saat proses di-cancel /
 * selesai / gagal total). Tanpa ini, proses yang dibatalkan meninggalkan
 * gembok yatim selama sisa TTL dan upload ulang untuk akun yang sama
 * ditolak dengan double_lock_node_lain (bug nyata 2026-10-15, proses 5722a7).
 * @returns {Promise<number>} jumlah gembok yang dilepas
 */
async function lepasGembokProses(processorId) {
  if (!processorId) return 0;
  try {
    const col = await getNamedCollection(GEMBOK_COLLECTION);
    const res = await col.deleteMany({ processorId: String(processorId) });
    if (res.deletedCount > 0) {
      console.log(`[gembok] proses ${processorId}: ${res.deletedCount} gembok dilepas (proses selesai/dibatalkan)`);
    }
    return res.deletedCount;
  } catch (e) {
    console.warn(`[gembok] gagal lepas semua gembok proses ${processorId}: ${e.message}`);
    return 0;
  }
}

/**
 * Lepas SEMUA gembok yang dipegang satu PEMILIK (mis. `<workerId>|<chunkId>`).
 *
 * Dipakai `WorkerRuntime` saat satu chunk selesai: akun yang belum sempat
 * dikerjakan (cancel/timeout/chunk kosong) harus dilepas SEKETIKA, bukan
 * menunggu TTL 30 menit — kalau tidak, akun itu ditolak semua node dan muncul
 * sebagai "Skipped (In DB)" palsu di dashboard (bug 2026-10-16).
 *
 * @returns {Promise<number>} jumlah gembok yang dilepas
 */
async function lepasGembokPemilik(pemilik) {
  if (!pemilik) return 0;
  try {
    const col = await getNamedCollection(GEMBOK_COLLECTION);
    const res = await col.deleteMany({ pegang: String(pemilik) });
    if (res.deletedCount > 0) {
      console.log(`[gembok] pemilik ${pemilik}: ${res.deletedCount} gembok sisa dilepas`);
    }
    return res.deletedCount;
  } catch (e) {
    console.warn(`[gembok] gagal lepas gembok pemilik ${pemilik}: ${e.message}`);
    return 0;
  }
}

/**
 * Lepas SEMUA gembok yang dipegang satu WORKER (semua chunk-nya).
 *
 * Dipakai saat main server tahu worker TERPUTUS (socket `disconnect`).
 *
 * KENAPA WAJIB ADA (bug nyata 2026-10-16, laporan Arkan: "di main udh kelar tpi
 * di worker blm pada kelar karena gembok jadinya"):
 *   - Worker terputus → main melepas chunk-nya supaya akun dibagi ulang.
 *   - TETAPI gembok `processing_locks` yang dia pegang TIDAK dilepas, karena
 *     `lepasGembokPemilik()` hanya jalan saat chunk selesai normal. Worker yang
 *     jaringannya mati tidak pernah mengeksekusi `finally` itu.
 *   - Hasilnya akun "bebas menurut antrean" tapi "terkunci menurut gembok":
 *     SEMUA node ditolak sampai TTL 30 menit habis → proses mandek.
 *
 * Bentuk `pegang` yang dipakai WorkerRuntime adalah `<workerId>|<chunkId>`,
 * jadi dicocokkan dengan awalan `<workerId>|`. Presisi ini penting: gembok
 * milik jalur lokal main memakai `pegang = processorId` (tanpa '|') dan TIDAK
 * boleh ikut terlepas — kalau ikut lepas, akun yang sedang dikerjakan main
 * bisa dikerjakan node lain (dobel).
 *
 * @param {string} workerId contoh 'rdp3'
 * @returns {Promise<number>} jumlah gembok yang dilepas
 */
async function lepasGembokWorkerTercepat(workerId) {
  if (!workerId) return 0;
  try {
    const col = await getNamedCollection(GEMBOK_COLLECTION);
    const res = await col.deleteMany({ pegang: new RegExp('^' + String(workerId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\|') });
    if (res.deletedCount > 0) {
      console.log(`[gembok] worker ${workerId} terputus: ${res.deletedCount} gembok dilepas (tidak menunggu TTL)`);
    }
    return res.deletedCount;
  } catch (e) {
    console.warn(`[gembok] gagal lepas gembok worker ${workerId}: ${e.message}`);
    return 0;
  }
}

/**
 * Lepas SEMUA gembok yang kedaluwarsa (perawatan berkala).
 * @returns {Promise<number>} jumlah gembok basi yang dihapus
 */
async function bersihkanGembokBasi() {
  try {
    const col = await getNamedCollection(GEMBOK_COLLECTION);
    const res = await col.deleteMany({ kedaluwarsa: { $lte: new Date() } });
    return res.deletedCount;
  } catch (e) {
    return 0;
  }
}

module.exports = {
  createTable,
  checkEmailExists,
  checkEmailsExistBatch,
  insertOrUpdate,
  verifyTokenStored,
  getTokenByEmail,
  getLoginLinkByEmail,
  getDeviceInfoByEmail,
  getCollection,
  getNamedCollection,
  recordAlreadyConnected,
  saveConnectedToken,
  kunciAkun,
  lepasGembokAkun,
  lepasGembokProses,
  lepasGembokPemilik,
  lepasGembokWorkerTercepat,
  bersihkanGembokBasi,
  closeClient,
  // untuk diagnosa/bench
  _getClient: getClient
};
