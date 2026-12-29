// Jalankan refresh token sekali, tulis ringkasan ke refresh_out.txt.
require('dotenv').config();
const fs = require('fs');
const { refreshAll } = require('./services/tokenRefresher');

refreshAll({ concurrency: 5 })
  .then(s => {
    const line = 'HASIL ' + JSON.stringify(s);
    console.log(line);
    fs.writeFileSync('refresh_out.txt', line + '\n');
  })
  .catch(e => {
    const line = 'ERR ' + e.message;
    console.log(line);
    fs.writeFileSync('refresh_out.txt', line + '\n');
  })
  // koneksi Mongo tetap terbuka, jadi proses tidak keluar sendiri
  .finally(() => setTimeout(() => process.exit(0), 300));
