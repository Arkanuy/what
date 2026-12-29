require('dotenv').config();
const { MongoClient } = require('mongodb');

(async () => {
  const uri = process.env.MONGO_DB_URI;
  const uris = [['MONGO_DB_URI', uri]];
  if (process.env.BALANCE_MONGO_URI) uris.push(['BALANCE_MONGO_URI', process.env.BALANCE_MONGO_URI]);

  for (const [label, u] of uris) {
    const t0 = Date.now();
    let c;
    try {
      c = new MongoClient(u, { serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 });
      await c.connect();
      const ping = await c.db(process.env.DB || 'admin').command({ ping: 1 });
      const ms = Date.now() - t0;
      const db = c.db(process.env.DB);
      const cols = await db.listCollections().toArray();
      const out = [];
      for (const col of cols) {
        const n = await db.collection(col.name).countDocuments();
        out.push(`${col.name}=${n}`);
      }
      console.log(`[OK] ${label} ping=${ping.ok} ${ms}ms db=${process.env.DB}`);
      console.log(`     collections: ${out.join(' ')}`);
      const target = process.env.COLLECTION;
      if (target && cols.some(c2 => c2.name === target)) {
        const doc = await db.collection(target).findOne({ token: { $exists: true, $ne: '' } });
        const tot = await db.collection(target).countDocuments({ token: { $exists: true, $ne: '' } });
        console.log(`     ${target}: ${tot} dokumen punya token, sample=${doc ? doc.email : '-'}`);
      }
    } catch (e) {
      console.log(`[FAIL] ${label} ${Date.now() - t0}ms -> ${e.name}: ${e.message}`);
    } finally { if (c) await c.close().catch(()=>{}); }
  }
})();
