// services/tokenRefresher.js
// Refresh token Growtopia yang tersimpan (refreshToken + mac/rid/wk di DB)
// lewat endpoint checktoken. Dipakai dua jalur:
//   1. penjadwal otomatis tiap 5 jam (dinyalakan app.js),
//   2. halaman admin /admin/token-lookup (refresh satu email saat dibuka).

const axios = require("axios");
const crypto = require("crypto");
const { getCollection } = require("../utils/database");
const { getGrowtopiaConfig } = require("../config/growtopiaConfig");

const CHECKTOKEN =
  "https://login.growtopiagame.com/player/growid/checktoken?valKey=40db4045f2d8c572efe8c4a060605726";
const UA = "UbiServices_SDK_2022.Release.9_PC64_ansi_static";
const KLV_KEYS = [
  "832aac071ffbcfc15bfe1d0a7ad15221",
  "709296ddd04fc4074a7b443ecc0799aa",
  "623de1e8fff22a2b3e0d7e01593e7c22",
  "bb835e5a57e6c88e2449499ca487ced2",
  "ea76e4d6009282186063fe9465f2d9ab"
];

const md5u = s => crypto.createHash("md5").update(s).digest("hex").toUpperCase();
const rotl = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;

function hashString(s) {
  let h = 0x55555555;
  for (let i = 0; i < s.length; i++) h = (rotl(h, 5) + s.charCodeAt(i)) >>> 0;
  return (rotl(h, 5) | 0);
}

const randomHex = n =>
  Array.from({ length: n }, () => "0123456789ABCDEF"[Math.floor(Math.random() * 16)]).join("");

function computeKLV(version, protocol, rid, hashVal) {
  const combined =
    md5u(md5u(version)) + KLV_KEYS[0] + md5u(md5u(md5u(String(protocol)))) + KLV_KEYS[1] +
    KLV_KEYS[2] + md5u(md5u(rid)) + KLV_KEYS[3] + md5u(md5u(String(hashVal))) + KLV_KEYS[4];
  return md5u(combined);
}

function deviceOf(rec) {
  const d = rec.device_information || {};
  const cfg = d.growtopiaConfig || {};
  return {
    rid: rec.rid || d.rid || "",
    mac: rec.mac || d.mac || "",
    wk: rec.wk || d.wk || "",
    platformId: cfg.platformId || d.platformId || "0,1,1"
  };
}

/** clientData wajib sama bentuknya dengan yang dipakai client asli. */
function buildClientData(rec, cfg) {
  const dev = deviceOf(rec);
  if (!dev.rid || !dev.mac || !dev.wk) {
    throw new Error("mac/rid/wk tidak lengkap di record");
  }
  const hash = hashString(randomHex(16));
  const hash2 = hashString(randomHex(16));
  const fhash = cfg.fhash || -716928004;
  const klv = computeKLV(cfg.version, cfg.protocol, dev.rid, hash);
  return [
    "tankIDName|", "tankIDPass|", "requestedName|", "f|1", `protocol|${cfg.protocol}`,
    `game_version|${cfg.version}`, `fz|${cfg.fz}`, "cbits|1024", "player_age|20", "GDPR|2",
    "FCMToken|", "category|_-5100", "totalPlaytime|0", `klv|${klv}`, `hash2|${hash2}`,
    "meta|", `fhash|${fhash}`, `rid|${dev.rid}`, `platformID|${dev.platformId}`,
    "deviceVersion|0", "country|jp", `hash|${hash}`, `mac|${dev.mac}`, `wk|${dev.wk}`,
    `zf|${cfg.zf}`, "lmode|1"
  ].join("\n");
}

/** true kalau balasan menandakan token mati (bukan masalah jaringan/proxy). */
function isDeadReply(status, body) {
  const text = String(body || "");
  if (/select an account to continue/i.test(text)) return true;
  if (/token is invalid/i.test(text)) return true;
  return status === "failed" || status === "redirect";
}

async function configNow() {
  const c = await getGrowtopiaConfig();
  return {
    protocol: c.protocol || 217,
    version: c.version || "9.99",
    fz: c.fz || 23282696,
    zf: c.zf || -716928004,
    platformId: c.platformId || "0,1,1",
    fhash: -716928004
  };
}

/**
 * Refresh satu record. Return { ok, token?, dead?, message }.
 * `ok` = token baru diterima; `dead` = token tidak bisa dipulihkan.
 */
async function refreshRecord(rec, cfg = null) {
  const conf = cfg || (await configNow());
  let clientData;
  try {
    clientData = buildClientData(rec, conf);
  } catch (e) {
    return { ok: false, dead: false, message: e.message };
  }

  const form = new URLSearchParams({ refreshToken: rec.token, clientData }).toString();
  const timeout = parseInt(process.env.TOKEN_REFRESH_TIMEOUT_MS || "20000", 10);

  try {
    const r = await axios.post(CHECKTOKEN, form, {
      headers: {
        "User-Agent": UA,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "*/*",
        "Accept-Language": "en-US,en;q=0.9"
      },
      timeout,
      validateStatus: () => true
    });

    if (r.status === 403 || r.status === 407) {
      // proxy/IP diblokir: bukan token mati, coba lagi nanti.
      return { ok: false, dead: false, message: `http ${r.status}` };
    }

    const raw = typeof r.data === "string" ? r.data : JSON.stringify(r.data);
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch (_) {}

    if (!parsed) {
      return { ok: false, dead: isDeadReply(null, raw), message: raw.slice(0, 80) };
    }
    if (parsed.status === "success" && parsed.token) {
      return { ok: true, token: String(parsed.token), message: parsed.message || "ok" };
    }
    return {
      ok: false,
      dead: isDeadReply(parsed.status, raw),
      message: parsed.message || parsed.status || "gagal"
    };
  } catch (e) {
    return { ok: false, dead: false, message: e.message };
  }
}

/**
 * Refresh semua akun yang punya token. `limit` untuk uji cepat.
 * Ringkasan: { checked, refreshed, dead, failed }
 */
async function refreshAll({ concurrency = 3, limit = 0 } = {}) {
  const col = await getCollection();
  const cursor = col
    .find({ token: { $exists: true, $ne: "" } }, { projection: { email: 1, token: 1, mac: 1, rid: 1, wk: 1, device_information: 1 } })
    .batchSize(100);
  if (limit > 0) cursor.limit(limit);

  const cfg = await configNow();
  const summary = { checked: 0, refreshed: 0, dead: 0, failed: 0, kandidat: 0, dilewati: 0 };
  const queue = [];
  // Diagnosa: jumlah dokumen ber-token vs yang lolos filter panjang.
  try {
    summary.kandidat = await col.countDocuments({ token: { $exists: true, $ne: "" } });
  } catch (_) {}

  const worker = async () => {
    while (queue.length) {
      const rec = queue.shift();
      const res = await refreshRecord(rec, cfg);
      summary.checked++;
      if (res.ok && res.token !== rec.token) {
        await col.updateOne(
          { email: rec.email },
          { $set: { token: res.token, token_refreshed_at: new Date() } }
        );
        summary.refreshed++;
      } else if (res.ok) {
        await col.updateOne({ email: rec.email }, { $set: { token_refreshed_at: new Date() } });
      } else if (res.dead) {
        summary.dead++;
        console.log(`[token-refresh] ${rec.email}: token mati (${res.message})`);
      } else {
        summary.failed++;
      }
    }
  };

  for await (const rec of cursor) {
    if (!rec.token || String(rec.token).length < 100) { summary.dilewati++; continue; }
    queue.push(rec);
    if (queue.length >= concurrency * 4) {
      await Promise.all(Array.from({ length: concurrency }, worker));
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));

  console.log(
    `[token-refresh] selesai: ${summary.checked} diperiksa, ${summary.refreshed} token diperbarui, ` +
      `${summary.dead} mati, ${summary.failed} error sementara ` +
      `(kandidat di DB: ${summary.kandidat}, dilewati token cacat: ${summary.dilewati})`
  );
  return summary;
}

/**
 * Nyalakan penjadwal. Default tiap 5 jam, jalan pertama 2 menit setelah boot.
 * Matikan dengan TOKEN_REFRESH_ENABLED=false.
 */
function scheduleTokenRefresher() {
  if ((process.env.TOKEN_REFRESH_ENABLED || "true") !== "true") {
    console.log("[token-refresh] dimatikan lewat TOKEN_REFRESH_ENABLED");
    return null;
  }
  const hours = parseFloat(process.env.TOKEN_REFRESH_HOURS || "5");
  const intervalMs = Math.max(60 * 1000, Math.round(hours * 3600 * 1000));
  const firstDelay = parseInt(process.env.TOKEN_REFRESH_FIRST_DELAY_MS || "120000", 10);

  const run = () => {
    refreshAll({ concurrency: parseInt(process.env.TOKEN_REFRESH_CONCURRENCY || "3", 10) }).catch(e =>
      console.log(`[token-refresh] gagal: ${e.message}`)
    );
  };

  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  setTimeout(run, firstDelay).unref?.();
  console.log(`[token-refresh] aktif: tiap ${hours} jam (mulai pertama ${Math.round(firstDelay / 1000)}s)`);
  return timer;
}

module.exports = { buildClientData, refreshRecord, refreshAll, scheduleTokenRefresher };
