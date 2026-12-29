// Audit token di koleksi accounts: berapa yang punya token, berapa cacat.
require('dotenv').config();
const { MongoClient } = require('mongodb');

(async () => {
  const c = new MongoClient(process.env.MONGO_DB_URI);
  await c.connect();
  const dbName = process.env.DB || 'bypass_db';
  const colName = process.env.COLLECTION || 'accounts';
  const col = c.db(dbName).collection(colName);

  const total = await col.countDocuments({});
  const withToken = await col.countDocuments({ token: { $exists: true, $ne: '' } });
  const docs = await col
    .find({ token: { $exists: true, $ne: '' } }, { projection: { token: 1, mac: 1, rid: 1, wk: 1 } })
    .toArray();

  let short = 0;
  let len472 = 0;
  let noDevice = 0;
  for (const d of docs) {
    const len = String(d.token || '').length;
    if (len < 100) short++;
    if (len === 472) len472++;
    if (!d.mac || !d.rid || !d.wk) noDevice++;
  }

  console.log(`db=${dbName}.${colName}`);
  console.log(`total_accounts=${total}`);
  console.log(`with_token=${withToken}`);
  console.log(`token_short_lt100=${short}`);
  console.log(`token_len_472=${len472}`);
  console.log(`no_mac_rid_wk=${noDevice}`);

  await c.close();
})().catch(e => {
  console.error('ERR', e.message);
  process.exit(1);
});
