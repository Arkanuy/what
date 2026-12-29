// Satu-kali: rapikan angka proses lama yang terlanjur dobel-hitung.
// Pakai: node fix_counts.js [processorId]
// Tanpa argumen = semua proses yang stats.processed > stats.total atau punya duplikat.
require('dotenv').config();
const { MongoClient } = require('mongodb');

const target = process.argv[2] || null;

// PENTING: dokumen proses TIDAK ada di DB dari env `DB`.
// config/database.js memakai MONGO_DB_URI.replace('/bypass_db','/website_db'),
// jadi proses tersimpan di website_db.processes (dibuktikan find_process.js).
function processDbName(uri) {
  const m = String(uri).match(/\/([^/?]+)(\?|$)/);
  const fromUri = m ? m[1] : process.env.DB || 'bypass_db';
  return fromUri.replace('bypass_db', 'website_db');
}

(async () => {
  const uri = process.env.MONGO_DB_URI;
  if (!uri || uri.includes('...')) {
    console.error('MONGO_DB_URI tidak valid di .env:', uri);
    process.exit(1);
  }
  const dbName = processDbName(uri);
  console.log(`DB proses: ${dbName} (bukan ${process.env.DB || '-'})`);

  const c = new MongoClient(uri);
  await c.connect();
  const col = c.db(dbName).collection('processes');

  const filter = target ? { processorId: target } : {};
  const list = await col.find(filter, {
    projection: {
      processorId: 1,
      stats: 1,
      processedEmails: 1,
      successEmails: 1,
      failedData: 1
    }
  }).toArray();

  if (list.length === 0) {
    console.log('tidak ada proses yang cocok');
    await c.close();
    return;
  }

  for (const p of list) {
    const stats = p.stats || {};
    const uniqProc = new Set((p.processedEmails || []).map(String)).size;
    const uniqSucc = new Set((p.successEmails || []).map(String)).size;
    const uniqFail = new Set((p.failedData || []).map(f => String(f.email))).size;

    const rawProc = stats.processed || 0;
    const rawSucc = stats.success || 0;
    const rawFail = stats.failed || 0;

    const perlu =
      rawProc !== uniqProc ||
      rawSucc !== uniqSucc ||
      (uniqFail > 0 && rawFail !== uniqFail) ||
      rawProc > (stats.total || 0);

    if (!perlu) {
      console.log(`${p.processorId}: bersih (processed=${rawProc}, success=${rawSucc}, failed=${rawFail})`);
      continue;
    }

    // Kalau daftar email kosong (data lama tidak menyimpan processedEmails),
    // jangan set 0 — itu akan menghapus riwayat. Cukup potong ke total.
    const total = stats.total || 0;
    const set = {};
    if (uniqProc > 0) set['stats.processed'] = Math.min(uniqProc, total || uniqProc);
    else if (rawProc > total) set['stats.processed'] = total;

    if (uniqSucc > 0) set['stats.success'] = Math.min(uniqSucc, total || uniqSucc);
    if (uniqFail > 0) set['stats.failed'] = uniqFail;

    if (Object.keys(set).length === 0) {
      console.log(`${p.processorId}: tidak ada data pembanding, dilewati`);
      continue;
    }

    // remaining ikut diselaraskan agar progress tidak janggal
    const finalProc = set['stats.processed'] ?? rawProc;
    set['stats.remaining'] = Math.max(0, (stats.total || 0) - finalProc);

    await col.updateOne({ processorId: p.processorId }, { $set: set });
    console.log(
      `${p.processorId}: sebelum(processed=${rawProc}, success=${rawSucc}, failed=${rawFail}) ` +
      `sesudah(${JSON.stringify(set)})`
    );
  }

  await c.close();
})().catch(e => {
  console.error('ERR', e.message);
  process.exit(1);
});
