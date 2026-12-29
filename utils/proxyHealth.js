/**
 * proxyHealth.js — shared proxy health / cooldown registry.
 *
 * MASALAH yang diselesaikan:
 *   Struktur proxy growtechcentral (proxy.growtechcentral.com:10000..10099) itu
 *   ROTATING GATEWAY. Sebagian exit-IP kena 403/407 dari Cloudflare/Growtopia.
 *   Tanpa health tracking, thread akan terus-terusan "muter" ke proxy yang sama
 *   dan buang waktu.
 *
 * Sifat:
 *   - Key berdasarkan host:port (bukan cuma IP) karena tiap port = exit-IP beda.
 *   - Cooldown (default 120s) saat proxy balas 403/407/407 -> langsung di-skip.
 *   - Statistik sukses/gagal per proxy untuk laporan performa.
 *   - TIDAK mengenal "not found" sebagai sukses; hanya memisahkan proxy mati
 *     (isProxyDead: true) dari proxy yang hidup tapi datanya beda (200 OK).
 *
 * Dipakai oleh:
 *   utils/getLoginUrl.js          -> markProxyDead() saat 403/407
 *   utils/account_processor_bot.js-> pickProxy() + markProxyDead()
 */

const DEFAULT_COOLDOWN_MS = Math.max(
  5000,
  parseInt(process.env.PROXY_COOLDOWN_MS || '120000', 10)
);

/** key = "host:port" */
const registry = new Map();

function toKey(proxy) {
  if (!proxy) return null;
  const host = proxy.ip || proxy.host;
  const port = proxy.port;
  if (!host || !port) return null;
  return `${host}:${String(port)}`;
}

function entryFor(key) {
  let e = registry.get(key);
  if (!e) {
    e = {
      key,
      deadUntil: 0,
      deadHits: 0,
      okHits: 0,
      failHits: 0,
      lastStatus: null,
      lastError: null,
      lastUsedAt: 0,
      consecutiveFail: 0
    };
    registry.set(key, e);
  }
  return e;
}

/**
 * Proxy sudah masuk masa cooldown?
 */
function isProxyCooling(proxy, now = Date.now()) {
  const key = toKey(proxy);
  if (!key) return false;
  const e = registry.get(key);
  if (!e) return false;
  return e.deadUntil > now;
}

/**
 * Sisa waktu cooldown dalam ms (0 kalau siap dipakai).
 */
function cooldownRemaining(proxy, now = Date.now()) {
  const key = toKey(proxy);
  if (!key) return 0;
  const e = registry.get(key);
  if (!e) return 0;
  return Math.max(0, e.deadUntil - now);
}

/**
 * Tandai proxy mati (403/407/ERR_BAD_REQUEST/tunnel gagal) -> masuk cooldown.
 * @param {object} proxy
 * @param {string} reason
 * @param {number} [cooldownMs]
 */
function markProxyDead(proxy, reason = 'unknown', cooldownMs = DEFAULT_COOLDOWN_MS) {
  const key = toKey(proxy);
  if (!key) return null;
  const e = entryFor(key);
  const now = Date.now();
  e.consecutiveFail += 1;
  e.failHits += 1;
  e.lastError = String(reason || '').slice(0, 200);
  // Makin sering gagal, cooldown makin lama (maks 10 menit)
  const factor = Math.min(e.consecutiveFail, 5);
  const total = Math.min(cooldownMs * factor, 600000);
  e.deadUntil = Math.max(e.deadUntil, now + total);
  return e;
}

/**
 * Tandai proxy sukses (200 OK / link berhasil di-generate).
 */
function markProxyAlive(proxy) {
  const key = toKey(proxy);
  if (!key) return null;
  const e = entryFor(key);
  e.okHits += 1;
  e.consecutiveFail = 0;
  e.deadUntil = 0;
  e.lastStatus = 'ok';
  return e;
}

/**
 * Ambil proxy berikutnya yang sehat dari list, mulai dari startIndex.
 * Mengembalikan { proxy, index } atau null kalau semua sedang cooldown.
 */
function pickHealthyProxy(proxyList, startIndex = 0, now = Date.now()) {
  if (!Array.isArray(proxyList) || proxyList.length === 0) return null;
  const n = proxyList.length;
  for (let i = 0; i < n; i++) {
    const idx = ((startIndex + i) % n + n) % n;
    const p = proxyList[idx];
    if (!isProxyCooling(p, now)) return { proxy: p, index: idx };
  }
  return null;
}

/**
 * Proxy sehat paling lama menganggur (least recently used) — dipakai untuk
 * pipeline 8 thread supaya tiap thread dapat exit-IP berbeda.
 */
function pickLeastRecentlyUsed(proxyList, now = Date.now()) {
  if (!Array.isArray(proxyList) || proxyList.length === 0) return null;
  let best = null;
  for (let i = 0; i < proxyList.length; i++) {
    const p = proxyList[i];
    if (isProxyCooling(p, now)) continue;
    const key = toKey(p);
    const e = registry.get(key);
    const lastUsedAt = e ? e.lastUsedAt : 0;
    if (!best || lastUsedAt < best.lastUsedAt) {
      best = { proxy: p, index: i, lastUsedAt };
    }
  }
  return best ? { proxy: best.proxy, index: best.index } : null;
}

function touchProxy(proxy) {
  const key = toKey(proxy);
  if (!key) return;
  entryFor(key).lastUsedAt = Date.now();
}

function stats() {
  const out = {
    total: registry.size,
    cooling: 0,
    healthy: 0,
    totalOk: 0,
    totalFail: 0,
    worst: []
  };
  const now = Date.now();
  for (const e of registry.values()) {
    if (e.deadUntil > now) out.cooling += 1; else out.healthy += 1;
    out.totalOk += e.okHits;
    out.totalFail += e.failHits;
  }
  out.worst = Array.from(registry.values())
    .filter(e => e.failHits > 0)
    .sort((a, b) => b.failHits - a.failHits)
    .slice(0, 10)
    .map(e => ({ key: e.key, fail: e.failHits, ok: e.okHits, lastError: e.lastError }));
  return out;
}

function reset() {
  registry.clear();
}

module.exports = {
  DEFAULT_COOLDOWN_MS,
  toKey,
  isProxyCooling,
  cooldownRemaining,
  markProxyDead,
  markProxyAlive,
  pickHealthyProxy,
  pickLeastRecentlyUsed,
  touchProxy,
  stats,
  reset
};
