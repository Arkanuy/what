// Cari di MANA dokumen proses disimpan: semua database x semua koleksi.
// Pakai: node find_process.js [processorId]
require('dotenv').config();
const { MongoClient } = require('mongodb');

const target = process.argv[2] || '7f6fdd';

(async () => {
  const uri = process.env.MONGO_DB_URI;
  console.log('URI db name dari env DB   :', process.env.DB || '(kosong)');
  console.log('COLLECTION dari env       :', process.env.COLLECTION || '(kosong)');

  const c = new MongoClient(uri);
  await c.connect();

  // DB default menurut URI (kalau URI memuat /namaDb)
  const defaultDb = c.db().databaseName;
  console.log('DB default dari URI       :', defaultDb || '(tidak ada di URI)');

  const admin = c.db().admin();
  const { databases } = await admin.listDatabases();
  const names = databases.map(d => d.name).filter(n => !['admin', 'local', 'config'].includes(n));
  console.log('database terlihat         :', names.join(', '));

  let found = 0;
  for (const dbName of names) {
    const db = c.db(dbName);
    const cols = await db.listCollections().toArray();
    for (const { name } of cols) {
      const col = db.collection(name);
      // cocokkan berdasarkan processorId ATAU _id string
      const q = { $or: [{ processorId: target }, { processorId: new RegExp(`^${target}$`, 'i') }] };
      const hit = await col.findOne(q, { projection: { processorId: 1, stats: 1 } }).catch(() => null);
      if (hit) {
        found++;
        console.log(`\n✅ DITEMUKAN di ${dbName}.${name}`);
        console.log('   processorId :', hit.processorId);
        console.log('   stats       :', JSON.stringify(hit.stats || {}));
      } else {
        // tampilkan juga jumlah dokumen supaya kelihatan koleksi mana yang berisi
        const n = await col.estimatedDocumentCount().catch(() => -1);
        if (n > 0) console.log(`   ${dbName}.${name}: ${n} dokumen (tidak ada ${target})`);
      }
    }
  }

  if (!found) console.log(`\n❌ ${target} tidak ditemukan di database mana pun`);

  await c.close();
})().catch(e => {
  console.error('ERR', e.message);
  process.exit(1);
});
