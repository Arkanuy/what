const mongoose = require('mongoose');

const processSchema = new mongoose.Schema({
  processorId: { type: String, required: true, unique: true },
  userId: { type: String, required: true },
  username: { type: String, required: true },
  fileName: String,
  
  // Unified stats structure
  accountTotal: { type: Number, default: 0 },
  accountSuccess: { type: Number, default: 0 },
  accountFailed: { type: Number, default: 0 },
  accountRemaining: { type: Number, default: 0 },
  
  // Rincian kegagalan per akun (email + alasan asli) & alasan yang belum
  // masuk kategori. Ditulis GlobalQueueManager saat menaikkan stats.failed.
  failedData: [{ email: String, errorType: String }],
  otherFailureReasons: [String],

  // Legacy support (backward compatibility)
  stats: {
    total: { type: Number, default: 0 },
    processed: { type: Number, default: 0 },
    success: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    remaining: { type: Number, default: 0 },
    notFound: { type: Number, default: 0 },
    wrongPassword: { type: Number, default: 0 },
    alreadyConnected: { type: Number, default: 0 },
    alreadyInDatabase: { type: Number, default: 0 },
    captcha: { type: Number, default: 0 },
    twoFA: { type: Number, default: 0 },
    challengeLogin: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    // HANYA akun yang emailnya SUDAH ADA di database DAN punya token (definisi
    // Arkan 2026-10-16): "already in db = akun ADA + ADA TOKEN, bukan sekadar
    // pernah diproses". Dipisah dari `skipped` supaya label dashboard tidak
    // berbohong — dulu label "Skipped (In DB)" menampilkan `stats.skipped` yang
    // isinya campuran 7 penyebab berbeda.
    skippedInDb: { type: Number, default: 0 },
    fakeFailures: { type: Number, default: 0 }, // Track fake failures for risk management
    // ============================================================================
    // FIX (Arkan 2026-10-05): "failed banyak banget gimana???
    //                          failed banyak tapi gk tau failed apa aja"
    //
    // BUKTI (scripts/../_test/bukti_strict_schema.js): mongoose strict mode
    // MEMBUANG $inc untuk path yang tidak ada di schema.
    //     stats.notFound      = 3     (ada di schema)
    //     stats.otherFailures = undef (TIDAK ada -> hilang)
    // Jadi 7 kategori ini selalu tampil 0 di dashboard walau sudah dihitung.
    // Sekarang ditambahkan supaya angkanya benar-benar tersimpan.
    // ============================================================================
    rejectedGoogle: { type: Number, default: 0 },
    emailAlreadyInUse: { type: Number, default: 0 },
    registrasiGagal: { type: Number, default: 0 },
    timeoutGagal: { type: Number, default: 0 },
    proxyGagal: { type: Number, default: 0 },
    browserGagal: { type: Number, default: 0 },
    otherFailures: { type: Number, default: 0 },
    tokenNotPersisted: { type: Number, default: 0 }
  },
  
  // Email arrays
  successEmails: { type: [String], default: [] },
  alreadyConnectedEmails: { type: [String], default: [] },
  alreadyInDatabaseEmails: { type: [String], default: [] },
  failedEmails: { type: [String], default: [] }, // Track all failed attempts
  // Alasan gagal PER AKUN (FIX Arkan 2026-10-05: "failed banyak tapi gk tau
  // failed apa aja"). Sebelumnya hanya email tersimpan — alasannya hilang.
  // CATATAN: key 'type' DILARANG di subschema ini — 'type' adalah keyword
  // mongoose sehingga skemanya terbaca salah ("Cast to [string] at
  // failedReasons.0") dan seluruh update statistik ikut gagal. Pakai 'reason'.
  failedReasons: { type: [{ email: String, reason: String, message: String }], default: [] },
  // Akun yang bypass-nya sukses TAPI tokennya tidak terbukti tersimpan di
  // database (audit 2026-09-27). Dipakai untuk memantau celah ini di dashboard.
  tokenNotPersistedEmails: { type: [String], default: [] },
  processedEmails: { type: [String], default: [] }, // Track ALL processed (success + failed)
  // Akun yang dikembalikan ke antrean karena gembok dipegang node lain
  // (2026-10-16). Dipakai untuk menelusuri akun yang TIDAK dikerjakan siapa pun
  // — sebelum field ini, kasus seperti itu tidak meninggalkan jejak di DB.
  requeuedEmails: { type: [String], default: [] },
  
  // Original account data (for Excel export)
  originalAccounts: { type: Array, default: [] },
  successAccounts: { type: Array, default: [] },
  
  // Account data with backup codes
  accountsWithBackupCodes: { type: Array, default: [] },
  
  // Processing options (change_password, new_password, proxy, etc.)
  options: { type: Object, default: {} },
  
  // Logs
  logs: { type: [String], default: [] },
  
  status: { 
    type: String, 
    enum: ['queue', 'pending', 'running', 'completed', 'failed', 'canceled'],
    default: 'pending'
  },
  
  // Node identification for distributed processing
  nodeId: { type: String, default: null },
  
  // Distributed chunk tracking (1 = single node, >1 = split across workers)
  chunkCount:      { type: Number, default: 1 },
  chunksCompleted: { type: Number, default: 0 },

  startTime: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now },
  endTime: Date,
  completedAt: Date,
  
  canceled: { type: Boolean, default: false },
  checked: { type: Boolean, default: false }
});

// Virtual untuk backward compatibility
processSchema.virtual('totalAccounts').get(function() {
  return this.accountTotal || this.stats?.total || 0;
});

processSchema.virtual('processedAccounts').get(function() {
  return (this.accountSuccess || 0) + (this.accountFailed || 0);
});

processSchema.set('toJSON', { virtuals: true });
processSchema.set('toObject', { virtuals: true });

module.exports = mongoose.model('Process', processSchema);