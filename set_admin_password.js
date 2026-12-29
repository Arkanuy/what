// Ganti password admin: tulis hash baru ke website_db.users DAN
// samakan ADMIN_PASSWORD di .env (kalau tidak disamakan, seed admin akan
// memakai password lama ketika user dibuat ulang / DB direset).
//
// Pakai: node set_admin_password.js <password-baru> [username]
require('dotenv').config();
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

const newPassword = process.argv[2];
const username = process.argv[3] || process.env.ADMIN_USERNAME || 'harbet';

if (!newPassword || newPassword.length < 6) {
  console.error('Usage: node set_admin_password.js <password-baru> [username]');
  console.error('Password minimal 6 karakter.');
  process.exit(1);
}

(async () => {
  const uri = process.env.MONGO_DB_URI;
  if (!uri || uri.includes('...')) {
    console.error('MONGO_DB_URI tidak valid di .env');
    process.exit(1);
  }
  // Model User memakai koneksi mongoose ke website_db
  const dbName = (uri.match(/\/([^/?]+)(\?|$)/)?.[1] || 'bypass_db').replace('bypass_db', 'website_db');
  console.log(`DB user : ${dbName}`);

  const c = new MongoClient(uri);
  await c.connect();
  const users = c.db(dbName).collection('users');

  const hash = await bcrypt.hash(newPassword, 10);
  const res = await users.updateOne(
    { username },
    { $set: { password: hash, passwordUpdatedAt: new Date() } }
  );

  if (res.matchedCount === 0) {
    console.log(`User "${username}" belum ada — dibuat baru.`);
    await users.insertOne({
      username,
      password: hash,
      role: 'admin',
      createdAt: new Date()
    });
  } else {
    console.log(`User "${username}" ditemukan, hash diperbarui.`);
  }

  // verifikasi baca ulang: pastikan hash benar-benar bisa memvalidasi password baru
  const cek = await users.findOne({ username });
  const cocok = cek && (await bcrypt.compare(newPassword, cek.password));
  console.log(`Verifikasi bcrypt.compare : ${cocok ? 'OK' : 'GAGAL'}`);

  // samakan .env supaya seed admin memakai password yang sama
  const envPath = path.join(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    let env = fs.readFileSync(envPath, 'utf8');
    const baris = `ADMIN_PASSWORD=${newPassword}`;
    if (/^ADMIN_PASSWORD=.*$/m.test(env)) {
      env = env.replace(/^ADMIN_PASSWORD=.*$/m, baris);
    } else {
      env = env.replace(/^ADMIN_USERNAME=.*$/m, m => `${m}\n${baris}`);
      if (!/^ADMIN_PASSWORD=/m.test(env)) env += `\n${baris}\n`;
    }
    if (/^ADMIN_USERNAME=.*$/m.test(env)) {
      env = env.replace(/^ADMIN_USERNAME=.*$/m, `ADMIN_USERNAME=${username}`);
    }
    fs.writeFileSync(envPath, env, 'utf8');
    console.log(`.env diperbarui: ADMIN_USERNAME=${username}, ADMIN_PASSWORD=<baru>`);
  }

  await c.close();
  console.log('\nSelesai. Restart app.js, lalu login dengan password baru.');
})().catch(e => {
  console.error('ERR', e.message);
  process.exit(1);
});
