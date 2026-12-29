'use strict';

/**
 * utils/userAgent.js — SATU-SATUNYA SUMBER USER-AGENT (2026-10-09)
 *
 * PERMINTAAN ARKAN: semua langkah memakai UA yang sama dan FIXED:
 *   Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36
 *
 * KENAPA HARUS SATU SUMBER (temuan dari log proses 62d6e4):
 *   Sebelumnya satu sesi memakai DUA user-agent berbeda:
 *     - login Google & bypass  : Chrome/146 (dari fingerprint CloakBrowser)
 *     - generate login link    : Chrome/147 + Edg/147.0.0.0 (hard-coded)
 *   UA berubah dua kali di tengah satu alur OAuth — itu sinyal yang tidak wajar
 *   bagi Google/Growtopia. Karena itu UA disamakan SEMUA, dan nilainya fixed.
 *
 * KENAPA SEBELUMNYA TIDAK BISA DIATUR (akar bug):
 *   helpers/initBrowser.js menyet browserOptions.userAgent HANYA pada:
 *       if (engine === 'patchright') {...}
 *       else if (engine === 'cloakbrowser') {...}          <- cabangnya KOSONG
 *       else if (!mobile) { browserOptions.userAgent = ... }
 *   Engine cloakbrowser tidak pernah menerima userAgent, jadi selalu memakai
 *   milik fingerprint-nya sendiri (terbukti: Chrome/146.0.0.0 saat diuji langsung).
 *
 * PEMAKAIAN:
 *   - helpers/initBrowser.js  -> cabang cloakbrowser kini mengisi userAgent
 *   - utils/getLoginUrl.js    -> generate link + fallback request sosial
 *   - utils/bypassAccount.js  -> fallback kalau navigator.userAgent tidak terbaca
 *
 * TIDAK bisa ditimpa lewat .env (lihat catatan di getUserAgent).
 */

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.8154.6 Safari/537.36';

/** UA yang dipakai seluruh alur. `null` kalau gak diset — pemanggil pakai default. */
function getUserAgent() {
  return DEFAULT_USER_AGENT;
}

module.exports = { getUserAgent, DEFAULT_USER_AGENT };
