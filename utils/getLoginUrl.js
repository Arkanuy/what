const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');
const cheerio = require('cheerio');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getGrowtopiaConfig } = require('../config/growtopiaConfig');
const proxyHealth = require('./proxyHealth');

const countryCodes = [
    'ad', 'ae', 'af', 'ag', 'ai', 'al', 'am', 'an', 'ao', 'ar', 'as', 'at', 'au', 'aw', 'ax', 'az', 'ba', 'bb', 'bd', 'be', 'bf',
    'bg', 'bh', 'bi', 'bj', 'bm', 'bn', 'bo', 'br', 'bs', 'bt', 'bv', 'bw', 'by', 'bz', 'ca', 'cc', 'cd', 'cf', 'cg', 'ch', 'ci',
    'ck', 'cl', 'cm', 'cn', 'co', 'cr', 'cs', 'cu', 'cv', 'cx', 'cy', 'cz', 'de', 'dj', 'dk', 'dm', 'do', 'dz', 'ec', 'ee', 'eg',
    'eh', 'er', 'es', 'et', 'fi', 'fj', 'fk', 'fm', 'fo', 'fr', 'ga', 'gb', 'gd', 'ge', 'gf', 'gh', 'gi', 'gl', 'gm', 'gn', 'gp',
    'gq', 'gr', 'gs', 'gt', 'gu', 'gw', 'gy', 'ha', 'hk', 'hm', 'hn', 'hr', 'ht', 'hu', 'id', 'ie', 'il', 'in', 'io', 'iq', 'ir',
    'is', 'it', 'jm', 'jo', 'jp', 'ke', 'kg', 'kh', 'ki', 'km', 'kn', 'kp', 'kr', 'kw', 'ky', 'kz', 'la', 'lb', 'lc', 'lg', 'li',
    'lk', 'lr', 'ls', 'lt', 'lu', 'lv', 'ly', 'ma', 'mc', 'md', 'me', 'mg', 'mh', 'mk', 'ml', 'mm', 'mn', 'mo', 'mp', 'mq', 'mr',
    'ms', 'mt', 'mu', 'mv', 'mw', 'mx', 'my', 'mz', 'na', 'nc', 'ne', 'nf', 'ng', 'ni', 'nl', 'no', 'np', 'nr', 'nu', 'nz', 'om',
    'pa', 'pe', 'pf', 'pg', 'ph', 'pk', 'pl', 'pm', 'pn', 'pr', 'ps', 'pt', 'pw', 'py', 'qa', 're', 'ro', 'rs', 'rt', 'ru', 'rw',
    'sa', 'sb', 'sc', 'sd', 'se', 'sg', 'sh', 'si', 'sj', 'sk', 'sl', 'sm', 'sn', 'so', 'sr', 'st', 'sv', 'sy', 'sz', 'tc', 'td',
    'tf', 'tg', 'th', 'tj', 'tk', 'tl', 'tm', 'tn', 'to', 'tr', 'tt', 'tv', 'tw', 'tz', 'ua', 'ug', 'um', 'us', 'uy', 'uz', 'va',
    'vc', 've', 'vg', 'vi', 'vn', 'vu', 'wf', 'ws', 'ye', 'yt', 'za', 'zm', 'zw'
];

const specialCharacters = {
    " ": "", "!": "%21", "\"": "%22", "#": "%23", "$": "%24", "%": "%25",
    "&": "%26", "'": "%27", "(": "%28", ")": "%29", "*": "%2A", "+": "%2B",
    ",": "%2C", "-": "%2D", ".": "%2E", "/": "%2F", ":": "%3A", ";": "%3B",
    "<": "%3C", "=": "%3D", ">": "%3E", "?": "%3F", "@": "%40", "[": "%5B",
    "\\": "%5C", "]": "%5D", "^": "%5E", "_": "%5F", "`": "%60", "{": "%7B",
    "|": "%7C", "}": "%7D", "~": "%7E", "\n": "%0A"
};

class KLVGenerator {
    sha256(inputData) {
        return crypto.createHash('sha256').update(inputData).digest('hex');
    }

    md5(inputData) {
        return crypto.createHash('md5').update(inputData).digest('hex').toUpperCase();
    }

    generateKlv(protocol, version, rid) {
        const salts = [
            'e9fc40ec08f9ea6393f59c65e37f750aacddf68490c4f92d0d2523a5bc02ea63',
            'c85df9056ee603b849a93e1ebab5dd5f66e1fb8b2f4a8caef8d13b9f9e013fa4',
            '3ca373dffbf463bb337e0fd768a2f395b8e417475438916506c721551f32038d',
            '73eff5914c61a20a71ada81a6fc7780700fb1c0285659b4899bc172a24c14fc1'
        ];
        const constantValues = [
            this.sha256(this.md5(this.sha256(String(protocol)))),
            this.sha256(this.sha256(version)),
            this.sha256(this.sha256(String(protocol)) + salts[3])
        ];
        const finalString = constantValues[0] + salts[0] + constantValues[1] + salts[1] + this.sha256(this.md5(this.sha256(rid))) + salts[2] + constantValues[2];
        return this.sha256(finalString);
    }
}

function hexString(value) {
    return value.toString(16).toUpperCase().padStart(2, '0');
}

function generateHash() {
    return Math.floor(Math.random() * (2 ** 31)) - 2 ** 30;
}

function generateRandomNumber(length) {
    const min = Math.pow(10, length - 1);
    const max = Math.pow(10, length) - 1;
    return Math.floor(min + Math.random() * (max - min + 1)).toString();
}

function generateMac() {
    return Array.from({ length: 6 }, () => hexString(Math.floor(Math.random() * 256))).join(':');
}

function generateWk() {
    return Array.from({ length: 16 }, () => hexString(Math.floor(Math.random() * 256))).join('');
}

function generateRid() {
    return Array.from({ length: 16 }, () => hexString(Math.floor(Math.random() * 256))).join('');
}

function buildAgentConfig(proxy) {
    if (!proxy) return {};

    const encodedUser = encodeURIComponent(proxy.username || '');
    const encodedPass = encodeURIComponent(proxy.password || '');
    const proxyType = (proxy.type || 'socks5').toLowerCase();

    let agent;
    if (proxyType === 'socks5' || proxyType === 'socks4') {
        const auth = (proxy.username && proxy.password) ? `${encodedUser}:${encodedPass}@` : '';
        const proxyUrl = `${proxyType}://${auth}${proxy.ip}:${proxy.port}`;
        agent = new SocksProxyAgent(proxyUrl);
    } else {
        const auth = (proxy.username && proxy.password) ? `${encodedUser}:${encodedPass}@` : '';
        const proxyUrl = `http://${auth}${proxy.ip}:${proxy.port}`;
        agent = new HttpsProxyAgent(proxyUrl, {
            rejectUnauthorized: false,
            keepAlive: true,
            keepAliveMsecs: 30000,
            timeout: 30000
        });
    }

    return { httpsAgent: agent, httpAgent: agent };
}

// Auto-detect proxy type: HTTP atau SOCKS5
// Mencoba HTTP proxy dulu (lebih umum), kemudian fallback ke SOCKS5
async function detectProxyType(proxyObj) {
    if (!proxyObj || proxyObj.type) return proxyObj;

    const testUrl = 'https://www.google.com';
    const timeout = 5000;

    // 1. Coba HTTP proxy dulu
    try {
        const auth = proxyObj.username && proxyObj.password
            ? `${encodeURIComponent(proxyObj.username)}:${encodeURIComponent(proxyObj.password)}@`
            : '';
        const agent = new HttpsProxyAgent(`http://${auth}${proxyObj.ip}:${proxyObj.port}`, { timeout, rejectUnauthorized: false });
        await axios.get(testUrl, { httpsAgent: agent, timeout });
        console.log(`  [Auto-detect] HTTP proxy: ${proxyObj.ip}:${proxyObj.port}`);
        return { ...proxyObj, type: 'http' };
    } catch (e) { /* lanjut ke SOCKS5 */ }

    // 2. Coba SOCKS5
    try {
        const auth = proxyObj.username && proxyObj.password
            ? `${encodeURIComponent(proxyObj.username)}:${encodeURIComponent(proxyObj.password)}@`
            : '';
        const agent = new SocksProxyAgent(`socks5://${auth}${proxyObj.ip}:${proxyObj.port}`);
        await axios.get(testUrl, { httpsAgent: agent, timeout });
        console.log(`  [Auto-detect] SOCKS5 proxy: ${proxyObj.ip}:${proxyObj.port}`);
        return { ...proxyObj, type: 'socks5' };
    } catch (e) { /* gagal semua */ }

    console.log(`  [Auto-detect] Could not detect, defaulting to SOCKS5: ${proxyObj.ip}:${proxyObj.port}`);
    return { ...proxyObj, type: 'socks5' };
}

// Parse proxy string "ip:port:user:pass" -> objek proxy
function parseProxyString(proxyStr, defaultType = 'socks5') {
    if (!proxyStr || typeof proxyStr !== 'string') return null;
    const parts = proxyStr.trim().split(':');
    if (parts.length < 2) return null;
    return {
        ip: parts[0].trim(),
        port: parts[1].trim(),
        username: parts[2]?.trim() || null,
        password: parts[3]?.trim() || null,
        type: defaultType
    };
}

function socialHeaders(ua, xrw = '', referer = 'https://login.growtopiagame.com/') {
    const headers = {
        'Accept': 'application/json, text/html, */*',
        'Accept-Encoding': 'gzip, deflate',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': ua,
        'Connection': 'keep-alive',
        'Referer': referer
    };
    if (xrw) headers['X-Requested-With'] = xrw;
    return headers;
}

function buildSocialURL(requestLink, deviceInfo, withDevice = true) {
    if (!withDevice) return requestLink;
    const u = new URL(requestLink);
    u.searchParams.set('mac', deviceInfo.mac);
    u.searchParams.set('rid', deviceInfo.rid);
    u.searchParams.set('wk', deviceInfo.wk);
    u.searchParams.set('email', deviceInfo.email);
    return u.toString();
}

/**
 * Apakah balasan token sebenarnya halaman login Google?
 *
 * Terjadi kalau akun ditautkan ke Google: request HTTP tanpa cookie sesi Google
 * selalu dialihkan ke accounts.google.com. Dulu 5 strategi tetap dicoba semua
 * (15-30s terbuang) padahal mustahil berhasil.
 */
function looksLikeGoogleSignin(bodyText) {
    const t = String(bodyText || '');
    if (!t) return false;
    return t.includes('accounts.google.com/v3/signin') ||
           t.includes('accounts.google.com/signin') ||
           t.includes('<base href="https://accounts.google.com"') ||
           t.includes("'https://accounts.google.com'") ||
           (t.includes('accounts.google.com') && t.includes('identifierNext'));
}

function isIpAccountCreationLimit(message) {
    const text = String(message || '').toLowerCase();
    return text.includes('limit of accounts that can be created from this ip address') ||
        text.includes('accounts that can be created from this ip') ||
        text.includes('created from this ip address') ||
        text.includes('please try again later');
}


/**
 * Bentuk token Growtopia yang SAH + deteksi halaman HTML error.
 *
 * BUKTI (2026-09-28): token riil dari checktoken = 472 huruf base64
 * ("U/WxB0wnuwzirMBkuLOA...=="). Halaman error proxy berbentuk HTML.
 *
 * Tujuan: mencegah halaman HTML (mis. 403 Forbidden) "dibaca" sebagai token
 * sehingga akun dilaporkan sukses dengan token palsu.
 */
function looksLikeRealToken(value) {
    const t = String(value || '').trim();
    if (t.length < 100) return false;
    if (/[<>]/.test(t)) return false;
    if (/^\s*<(!doctype|html)/i.test(t)) return false;
    if (/forbidden|cloudflare|proxy authentication/i.test(t)) return false;
    return /^[A-Za-z0-9+/_=-]+$/.test(t);
}


/** Penanda tegas halaman error proxy (bukan token, apa pun isinya). */
function hasErrorPageMarkers(text) {
    const s = String(text || '');
    return /403\s*Forbidden/i.test(s)
        || /407\s*Proxy\s*Authentication/i.test(s)
        || /<h1>\s*40[37]\s*<\/h1>/i.test(s)
        || /cloudflare/i.test(s);
}

function isHtmlPage(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    // Penanda error yang tegas → pasti halaman error
    if (hasErrorPageMarkers(s)) return true;
    // Judul halaman berstatus HTTP (mis. <title>403</title>)
    if (/<title>\s*\d{3}\s/i.test(s)) return true;
    // Halaman Growtopia/registrasi (bukan token) — tapi JSON token sah dibungkus
    // <html><body> juga diawali tag, jadi JANGAN pakai "diawali tag" saja.
    if (/Growtopia Player Support/i.test(s)) return true;
    if (/id=["']loginForm["']/i.test(s)) return true;
    // HTML generik yang TIDAK memuat JSON token sah
    if (/^\s*<(!doctype|html|head|body)/i.test(s)) {
        const hasRealTokenJson = /\{\s*"(status|token|message)"[\s\S]*?\}/i.test(s);
        return !hasRealTokenJson;
    }
    return false;
}

function parseTokenResponse(bodyText) {
    try {
        const json = JSON.parse(bodyText);
        // Status failed: token kosong itu PASTI bukan token valid, jangan dipercaya walau field ada
        if (json.status === 'failed') {
            return { token: '', message: json.message || 'registration failed' };
        }
        if (json.token) {
            return looksLikeRealToken(json.token)
                ? { token: json.token, message: '' }
                : { token: '', message: 'token tidak berbentuk token Growtopia yang sah' };
        }
        if (json.data && json.data.token) {
            return looksLikeRealToken(json.data.token)
                ? { token: json.data.token, message: '' }
                : { token: '', message: 'token tidak berbentuk token Growtopia yang sah' };
        }
        return { token: '', message: json.message || '' };
    } catch (_) {
        let text = String(bodyText || '');

        // ====================================================================
        // BALASAN SAH GROWTOPIA BERBENTUK HTML PEMBUNGKUS (penting!)
        //
        // BUKTI dari Arkan — balasan token yang SAH:
        //   <html><head></head><body>{"status":"success","message":
        //   "Account Validated.","token":"U/WxB0wnu...==",...}</body></html>
        //
        // Jadi JSON-nya dibungkus tag <html>/<body>. Jangan menganggapnya
        // "halaman HTML error" hanya karena ada tag — coba parse JSON di dalamnya
        // DULU. Sebelumnya urutan ini salah sehingga token ASLI ikut ditolak.
        // ====================================================================
        // PENANDA HALAMAN ERROR DIPERIKSA LEBIH DULU.
        // Halaman proxy 403/407 TIDAK PERNAH berisi token sah — kalau di dalamnya
        // kebetulan ada teks berbetuk token, itu jangan dipercaya.
        if (hasErrorPageMarkers(text)) {
            return { token: '', message: 'halaman error proxy (403/407) — bukan token', htmlError: true };
        }

        const inner = extractEmbeddedJson(text);
        if (inner) {
            if (inner.token && looksLikeRealToken(inner.token)) {
                return { token: inner.token, message: '' };
            }
            if (inner.status === 'failed') {
                return { token: '', message: inner.message || 'registration failed' };
            }
            if (inner.message) return { token: '', message: inner.message };
        }

        // Baru setelah itu: halaman HTML lain (tanpa JSON token yang sah)
        if (isHtmlPage(text)) {
            return { token: '', message: 'halaman HTML error (bukan token)', htmlError: true };
        }

        // Halaman registrasi (form#loginForm): token apapun di HTML itu stale, bukan jawaban
        if (text.includes('id="loginForm"') || text.includes("id='loginForm'") ||
            text.includes('<form') && text.includes('logonName')) {
            return { token: '', message: '', needsRegistration: true };
        }
        const match = text.match(/"token"\s*:\s*"([^"]+)"/);
        if (match && looksLikeRealToken(match[1])) {
            return { token: match[1].replace(/\\\//g, '/'), message: '' };
        }
        return { token: '', message: isIpAccountCreationLimit(text) ? text.slice(0, 300) : '' };
    }
}

/**
 * Ambil objek JSON yang tertanam di dalam teks (termasuk yang dibungkus tag HTML).
 *
 * Kenapa perlu: balasan sah Growtopia berbentuk
 *   <html><head></head><body>{"status":"success","token":"..."}</body></html>
 * Kalau JSON-nya tidak diambil, balasan SAH bisa ditolak sebagai "HTML".
 *
 * @param {string} text
 * @returns {object|null}
 */
function extractEmbeddedJson(text) {
    const s = String(text || '');
    // cari objek JSON pertama yang memuat "token" atau "status"
    const start = s.search(/\{\s*"(token|status|message)"/);
    if (start === -1) return null;
    // cari penutup berimbang dari posisi start
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            if (esc) { esc = false; continue; }
            if (c === '\\') { esc = true; continue; }
            if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') { inStr = true; continue; }
        if (c === '{') depth++;
        else if (c === '}') {
            depth--;
            if (depth === 0) {
                try { return JSON.parse(s.slice(start, i + 1)); } catch (_) { return null; }
            }
        }
    }
    return null;
}

// =============================================================================
// CATATAN PENTING (2026-09-24, hasil verifikasi):
// Meta dari server_data.php BUKAN nilai statis — sudah dibuktikan berubah tiap
// request (nonce):
//   #1 f66HdQ+zEQ278HpS/KEpMANeNav83tKUyZHac0r6QLI=
//   #2 2O9q+wWFIVPym9E0TfXt0weLyRzllNX5MwiDsIX92Uc=
//   #3 kvbi+8UGw+KUY/G7BsnH0THL1v4LDPdboWwm5cstc8A=
// Meng-cache meta -> packet jadi stale -> dashboard balas halaman TANPA
// google/redirect ("No google link found"). Jadi meta WAJIB di-fetch fresh
// setiap paket. Yang boleh di-cache hanya config Growtopia (protocol/version/
// fz/zf) — itu memang statis.
// Yang TETAP dipertahankan dari perubahan ini: penandaan proxy mati (403/407)
// ke proxyHealth supaya proxy rusak tidak dipakai ulang.
// =============================================================================
async function getMeta(proxy, config = null) {
    const gtConfig = config || await getGrowtopiaConfig();
    const url = 'https://www.growtopia2.com/growtopia/server_data.php';
    // server_data SELALU minta version 5.45 (versi SDK), bukan versi klien.
    // Dengan versi klien (mis. 9.99) server balas 403 -> meta kosong -> paket
    // login ditolak dan dashboard tidak memberi link google.
    const sdkVersion = process.env.GROWTOPIA_SERVER_DATA_VERSION || '5.45';
    const payload = `version=${sdkVersion}&platform=0&protocol=${gtConfig.protocol}`;
    try {
        const response = await axios.post(url, payload, {
            headers: {
                'Host': 'www.growtopia2.com',
                'User-Agent': 'UbiServices_SDK_2022.Release.9_PC64_ansi_static',
                'Accept': '*/*',
                'Content-Type': 'application/x-www-form-urlencoded',
                'Cache-Control': 'no-cache',
                'Content-Length': Buffer.byteLength(payload, 'utf8').toString()
            },
            timeout: 30000,
            ...buildAgentConfig(proxy)
        });
        if (response.status === 200) {
            const match = String(response.data).match(/meta\|([^ \n\r]+)/);
            const meta = match ? match[1] : 'Meta value not found';
            if (meta !== 'Meta value not found' && proxy) proxyHealth.markProxyAlive(proxy);
            return meta;
        }
        return 'Failed to retrieve data';
    } catch (e) {
        const status = e && e.response ? e.response.status : null;
        if ((status === 403 || status === 407) && proxy) {
            proxyHealth.markProxyDead(proxy, `getMeta HTTP ${status}`);
        }
        return 'error_meta';
    }
}

async function loginPacket(proxy) {
    const gtConfig = await getGrowtopiaConfig();
    const meta = await getMeta(proxy, gtConfig);
    const rid = generateRid();
    const wk = generateWk();
    const mac = generateMac();
    const generator = new KLVGenerator();
    const klv = generator.generateKlv(gtConfig.protocol, gtConfig.version, rid);
    const logonData = `
tankIDName|
tankIDPass|
requestedName|
f|1
protocol|${gtConfig.protocol}
game_version|${gtConfig.version}
fz|${gtConfig.fz}
cbits|0
player_age|25
GDPR|1
category|_16
totalPlaytime|0
klv|${klv}
hash2|${generateHash()}
meta|${meta}
fhash|-716928004
rid|${rid}
platformID|${gtConfig.platformId}
deviceVersion|0
country|${countryCodes[Math.floor(Math.random() * countryCodes.length)]}
hash|${generateHash()}
mac|${mac}
wk|${wk}
zf|${gtConfig.zf}
`.trim();

    let encodedString = '';
    for (const char of logonData) {
        encodedString += specialCharacters[char] || char;
    }
    return [encodedString, mac, rid, wk, gtConfig.platformId, gtConfig];
}

async function getLoginLink(postBody, proxy) {
    const agentConfig = buildAgentConfig(proxy);

    const proxyType = proxy ? (proxy.type || 'socks5').toLowerCase() : 'none';
    if (proxy) console.log(`  → Using ${proxyType} proxy: ${proxy.ip}:${proxy.port}`);
    else console.log(`  → Using local network (no proxy)`);

    const baseHeaders = {
        'Host': 'login.growtopiagame.com',
        'Connection': 'keep-alive',
        'Cache-Control': 'max-age=0',
        'sec-ch-ua': '"Chromium";v="147", "Not;A=Brand";v="24", "Microsoft Edge";v="147", "Microsoft Edge WebView2";v="147"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"',
        'Upgrade-Insecure-Requests': '1',
        // UA FIXED (permintaan Arkan 2026-10-09) — sumbernya utils/userAgent.js,
        // SAMA dengan yang dipakai browser bypass. Sebelumnya di sini tertulis
        // Chrome/147 + Edg/147.0.0.0 sementara browser memakai Chrome/146 dari
        // fingerprint CloakBrowser — satu sesi dua UA berbeda.
        'User-Agent': require('./userAgent').getUserAgent(),
        'Origin': 'null',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
        'Sec-Fetch-Site': 'none',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-User': '?1',
        'Sec-Fetch-Dest': 'document',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'gzip, deflate'
    };

    try {
        const step1Url = 'https://login.growtopiagame.com/player/login/dashboard?valKey=40db4045f2d8c572efe8c4a060605726';
        const response = await axios.post(step1Url, postBody, {
            headers: {
                ...baseHeaders,
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(postBody, 'utf8').toString()
            },
            maxRedirects: 0,
            validateStatus: (s) => s >= 200 && s < 400,
            responseType: 'arraybuffer',
            timeout: 30000,
            ...agentConfig
        });

        const bodyText = Buffer.from(response.data).toString('utf-8');
        const $ = cheerio.load(bodyText);
        const googleLink = $('a[href*="google/redirect"], a[href*="google"]').attr('href');
        if (googleLink) {
            console.log(`  ✓ Found google link`);
            if (proxy) proxyHealth.markProxyAlive(proxy);
            return googleLink;
        }

        try {
            const json = JSON.parse(bodyText);
            if (json.token && json.token !== '') {
                if (proxy) proxyHealth.markProxyAlive(proxy);
                return `https://login.growtopiagame.com/google/redirect?token=${json.token}`;
            }
        } catch (_) {}

        console.log(`  ✗ No google link found`);
        return null;
    } catch (e) {
        console.error(`  ❌ getLoginLink error: ${e.message}`);
        if (e.code) console.error(`  ❌ Error code: ${e.code}`);
        const err = new Error(`getLoginLink failed: ${e.message}`);
        // 403/407 = proxy diblokir Cloudflare/Growtopia, BUKAN masalah packet.
        // Deteksi dari message juga, karena e.response kadang nggak ke-bawa.
        //
        // EPROTO (perbaikan 2026-09-28): log produksi menunjukkan
        //   write EPROTO ... ASN1_get_object:header too long (openssl\crypto\asn1\asn1_lib.c:105)
        // Itu kerusakan TLS saat menembus proxy — proxy/exit-IP bermasalah, BUKAN
        // masalah packet login. Tanpa dimasukkan ke sini, thread akan retry di
        // proxy rusak yang sama berulang kali (log: "attempt 1/8 ... EPROTO").
        const isTlsBroken = /EPROTO|ERR_SSL|ERR_TLS|SSL routines|asn1 encoding|wrong version number|socket hang up|ECONNRESET|ETIMEDOUT/i.test(String(e.message || ''));
        err.isProxyBlock = (e.response && (e.response.status === 403 || e.response.status === 407)) ||
                           /status code 40[37]/.test(String(e.message)) ||
                           isTlsBroken;
        // FIX 2026-09-24: catat ke proxyHealth supaya proxy ini di-skip (cooldown)
        // di thread lain — akar masalah "kadang masih stuck 403 forbidden" adalah
        // thread lain terus memilih exit-IP yang sama.
        if (err.isProxyBlock && proxy) {
            const why = isTlsBroken
                ? `getLoginLink TLS/network (${String(e.message).slice(0, 60)})`
                : `getLoginLink HTTP ${(e.response && e.response.status) || '40x'}`;
            proxyHealth.markProxyDead(proxy, why);
        }
        throw err;
    }
}

// Generate nama GrowID dari suku kata (bisa diucapkan).
// KENAPA BUKAN pola konsonan-vokal per posisi (2026-09-29): pola lama bisa
// menghasilkan nama seperti "Jvokumupib" yang DITOLAK Growtopia dengan
//   "What kind of name is that? Kids play this too, ya know."
// Nama gibberish = alur mengulang minta nama baru tanpa kemajuan.
// Satu sumber kebenaran: utils/growidName.js (dipakai jalur HTTP dan browser).
function generateUsername() {
    return require('./growidName').generateGrowtopiaName();
}

// Nama yang menandakan username ditolak/diambil, berdasar pesan server/body
function isNameTakenMessage(text) {
    const lowered = String(text || '').toLowerCase();
    return ['taken', 'unavailable', 'not available', 'invalid', 'already in use',
        'sudah digunakan', 'tidak tersedia', 'name is in use', 'name is taken',
        'what kind of name', 'what kind name']
        .some(kw => lowered.includes(kw));
}

// Register via form#loginForm dengan retry: kalau gagal karena nama, generate nama baru.
// Konversi 1:1 dari versi Go (ctx.Done ~ canceled check, 419 CSRF, non-200, JSON status success/failed)
async function registerViaForm(client, bodyText, headers, email, maxNameAttempts = 6) {
    const $ = cheerio.load(bodyText);
    const form = $('form#loginForm');
    if (!form.length) return { token: '', error: 'error: unregistered account' };

    const action = form.attr('action');
    if (!action) return { token: '', error: 'error: form action URL not found' };
    const actionUrl = new URL(action, 'https://login.growtopiagame.com/').toString();

    // hidden inputs tetap sama tiap attempt; hanya logonName yang di-generate ulang
    const baseFormData = new URLSearchParams();
    form.find('input').each((_, el) => {
        const name = $(el).attr('name');
        if (name) baseFormData.set(name, $(el).attr('value') || '');
    });

    let last = { token: '', error: 'error: unexpected response after form submission' };

    for (let attempt = 1; attempt <= maxNameAttempts; attempt++) {
        const formData = new URLSearchParams(baseFormData);
        const logonName = generateUsername();
        formData.set('logonName', logonName);

        console.log(`  → Attempt ${attempt}/${maxNameAttempts} submitting logonName=${logonName}`);

        let response;
        try {
            response = await client.post(actionUrl, formData.toString(), {
                headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
                responseType: 'text',
                validateStatus: () => true,
                maxRedirects: 0
            });
        } catch (e) {
            last = { token: '', error: `error: failed to execute POST request: ${e.message}` };
            continue; // retry dengan nama baru
        }

        if (response.status === 419) {
            return { token: '', error: 'error: CSRF token mismatch for actionURL' };
        }
        if (response.status !== 200) {
            last = { token: '', error: `error: non-200 status code for actionURL: ${response.status}` };
            continue; // bisa jadi transient, coba lagi dengan nama baru
        }

        const postBody = typeof response.data === 'string' ? response.data : String(response.data || '');
        if (postBody.includes('Too Many Requests')) {
            return { token: '', error: 'error: rate limited by server' };
        }

        const parsed = parseTokenResponse(postBody);
        if (parsed.token) return { token: parsed.token, error: '' };
        if (parsed.message) {
            console.log(`  ✗ Name "${logonName}" rejected: ${parsed.message}`);
            // IP limit: retry dengan nama lain percuma (IP-nya sama), stop langsung
            if (isIpAccountCreationLimit(parsed.message) || isIpAccountCreationLimit(postBody)) {
                return { token: '', error: `error: server returned failed status: ${parsed.message}`, ipLimit: true };
            }
            last = { token: '', error: `error: server returned failed status: ${parsed.message}` };
            if (isNameTakenMessage(parsed.message) || isNameTakenMessage(postBody)) continue;
            return last; // bukan masalah nama -> jangan buang attempt
        }
        // body tak terparse: kalau mengandung penanda nama diambil, retry dengan nama lain
        if (isNameTakenMessage(postBody)) {
            console.log(`  ✗ Name "${logonName}" rejected (parsed from body text)`);
            last = { token: '', error: 'error: name rejected, retrying with new name' };
            continue;
        }
        return { token: '', error: 'error: unexpected response after form submission' };
    }

    return last.error
        ? last
        : { token: '', error: `error: name registration failed after ${maxNameAttempts} attempts` };
}

module.exports = { loginPacket, getLoginLink, getTokenFromLoginLink, fetchTokenViaBrowser, fetchTokenViaProxy, isPostOnlyEndpoint, buildSocialURL, parseTokenResponse, isIpAccountCreationLimit, looksLikeGoogleSignin, looksLikeRealToken, isHtmlPage, hasErrorPageMarkers, extractEmbeddedJson, buildAgentConfig, detectProxyType, parseProxyString, generateUsername, registerViaForm, isNameTakenMessage, getMeta, proxyHealth };

/**
 * Ambil token dari SESI BROWSER (bukan request HTTP bersih).
 *
 * KENAPA INI PERLU (2026-09-26): kalau akun ditautkan ke Google, request HTTP
 * tanpa cookie sesi Google SELALU dialihkan ke halaman signin Google sehingga
 * tidak akan pernah menghasilkan token. Browser di sini SUDAH login Google
 * (cookie ada), jadi token harus diambil lewat konteks browser:
 *
 *   - fetch() DARI DALAM halaman  -> otomatis membawa cookie + ikut kredensial
 *   - proxy TIDAK dipakai lagi (browser sudah punya sesi; pakai proxy justru
 *     membuat IP berubah dan memicu verifikasi berulang)
 *
 * Mengembalikan { token, error, body } — body dipakai pemanggil untuk fallback
 * ke jalur registrasi (form#loginForm).
 */
/**
 * Apakah URL ini endpoint yang HANYA menerima POST?
 *
 * BUKTI DARI LOG PRODUKSI (2026-09-27):
 *   The GET method is not supported for route
 *   player/growid/logon-name/validate/<encrypted>. Supported methods: POST.
 *
 * Artinya request HTTP ke endpoint validate HARUS POST. Pendekatan lama
 * (mencoba GET) pasti gagal dan membuang akun.
 */
function isPostOnlyEndpoint(rawUrl) {
  const s = String(rawUrl || '');
  return s.includes('/player/growid/logon-name/validate')
      || s.includes('/player/growid/logon-name/')
      || /\/player\/validate(\/|$|\?)/.test(s);
}

async function fetchTokenViaBrowser(page, requestLink, deviceInfo, withDevice = true) {
  if (!page || page.isClosed()) return { token: '', error: 'browser_not_available' };

  // Endpoint validate = POST-only. Jangan pernah menembaknya dengan GET.
  if (isPostOnlyEndpoint(requestLink)) {
    return { token: '', error: 'post_only_endpoint_needs_registration', needsRegistration: true };
  }

  let target = requestLink;
  if (withDevice) {
    try {
      const u = new URL(requestLink);
      u.searchParams.set('mac', deviceInfo.mac);
      u.searchParams.set('rid', deviceInfo.rid);
      u.searchParams.set('wk', deviceInfo.wk);
      u.searchParams.set('email', deviceInfo.email);
      target = u.toString();
    } catch (_) {}
  }

  try {
    const res = await page.evaluate(async (url) => {
      try {
        const r = await fetch(url, {
          method: 'GET',
          credentials: 'include',                       // bawa cookie Google
          headers: { 'Accept': 'application/json, text/html, */*' },
          redirect: 'follow'
        });
        const text = await r.text();
        return { status: r.status, text: text.slice(0, 2000000), url: r.url };
      } catch (e) {
        return { status: 0, text: '', url: '', error: e.message };
      }
    }, target);

    if (!res || res.error) return { token: '', error: `browser_fetch_error: ${res && res.error}` };

    const body = String(res.text || '');

    // 403/407 dari proxy: JANGAN dipercaya, jangan ambil token dari halaman error.
    if (res.status === 403 || res.status === 407) {
      return { token: '', error: `proxy_blocked_http_${res.status}`, proxyBlocked: true, body, httpStatus: res.status };
    }
    // Halaman HTML error (mis. 403 Forbidden) → bukan token.
    if (/^\s*<(!doctype|html)/i.test(body.trim()) || /403\s*Forbidden|407\s*Proxy/i.test(body)) {
      if (looksLikeGoogleSignin(body)) {
        return { token: '', error: 'google_auth_required_browser', body, googleAuthRequired: true };
      }
      return { token: '', error: 'html_error_page_not_token', body, proxyBlocked: true };
    }

    const parsed = parseTokenResponse(body);
    if (parsed.token && looksLikeRealToken(parsed.token)) return { token: parsed.token, error: '', body };

    if (looksLikeGoogleSignin(body)) {
      // Sesi browser juga tidak punya akses token (login Google belum lengkap).
      return { token: '', error: 'google_auth_required_browser', body, googleAuthRequired: true };
    }
    return { token: '', error: parsed.message || `HTTP ${res.status}`, body };
  } catch (e) {
    return { token: '', error: `browser_fetch_exception: ${e.message}` };
  }
}

/**
 * Ambil token dari URL callback LEWAT PROXY (bukan dari dalam browser).
 *
 * KENAPA ADA (2026-09-29): `fetchTokenViaBrowser()` mengambil token dari DALAM
 * halaman; kalau browser dijalankan LOKAL, request itu keluar dari IP MESIN NODE
 * dan di RDP worker IP itu diblokir Growtopia -> 403, sementara halaman callback
 * sendiri berhasil dibuka. Fungsi ini mengulang request yang sama (GET +
 * cookie browser) tetapi keluar dari exit-IP proxy.
 *
 * Cookie browser WAJIB dibawa: sesi Growtopia/Google terikat padanya.
 *
 * @returns {{token:string, error:string, body?:string, proxyBlocked?:boolean, httpStatus?:number}}
 */
async function fetchTokenViaProxy(proxy, requestLink, deviceInfo, cookieHeader, userAgent) {
  if (!proxy) return { token: '', error: 'no_proxy' };
  if (isPostOnlyEndpoint(requestLink)) {
    return { token: '', error: 'post_only_endpoint_needs_registration', needsRegistration: true };
  }

  let target = requestLink;
  if (deviceInfo) {
    try {
      const u = new URL(requestLink);
      if (deviceInfo.mac) u.searchParams.set('mac', deviceInfo.mac);
      if (deviceInfo.rid) u.searchParams.set('rid', deviceInfo.rid);
      if (deviceInfo.wk) u.searchParams.set('wk', deviceInfo.wk);
      if (deviceInfo.email) u.searchParams.set('email', deviceInfo.email);
      target = u.toString();
    } catch (_) {}
  }

  const headers = {
    'Accept': 'application/json, text/html, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': userAgent || require('./userAgent').getUserAgent(),
    'Referer': 'https://login.growtopiagame.com/'
  };
  if (cookieHeader) headers['Cookie'] = cookieHeader;

  try {
    const axios = require('axios');
    const client = axios.create({
      timeout: 60000,
      maxRedirects: 5,
      validateStatus: () => true,
      responseType: 'text',
      ...buildAgentConfig(proxy)
    });
    const res = await client.get(target, { headers });
    const status = res && res.status;
    const body = String((res && res.data) || '');

    // 403/407 LEWAT PROXY = exit-IP proxy ini diblokir. Jangan dipercaya (bukan token).
    if (status === 403 || status === 407) {
      return { token: '', error: `proxy_blocked_http_${status}`, proxyBlocked: true, body, httpStatus: status };
    }
    if (/403\s*Forbidden|407\s*Proxy/i.test(body)) {
      return { token: '', error: 'html_error_page_not_token', proxyBlocked: true, body };
    }
    if (looksLikeGoogleSignin(body)) {
      return { token: '', error: 'google_auth_required_browser', body, googleAuthRequired: true };
    }

    const parsed = parseTokenResponse(body);
    if (parsed.token && looksLikeRealToken(parsed.token)) {
      return { token: parsed.token, error: '', body };
    }
    // Halaman registrasi: belum punya GrowID
    if (body.includes('id="loginForm"') || body.includes("id='loginForm'") || body.includes('logonName')) {
      return { token: '', error: 'needs_registration', body, needsRegistration: true };
    }
    return { token: '', error: parsed.message || `HTTP ${status}`, body };
  } catch (e) {
    return { token: '', error: `proxy_fetch_exception: ${e.message}` };
  }
}

async function getTokenFromLoginLink(requestLink, deviceInfo, proxy, uaBrowser, registerGrowtopia = true, initialBody = '', page = null) {
    // ========================================================================
    // TIDAK DIPAKAI LAGI oleh alur bypass (2026-09-26).
    //
    // Alur Growtopia sekarang: browser membuka link Google -> diarahkan ke
    // login.growtopiagame.com -> halaman REGISTRASI -> setelah registrasi
    // berhasil, HALAMAN ITU SENDIRI menampilkan token.
    //
    // Jadi fungsi ini (5 strategi request HTTP) tidak diperlukan dan justru
    // merugikan: tanpa cookie sesi Google, tiap request selalu dialihkan ke
    // halaman signin Google sehingga 5 strategi × ~3-6s = 15-30 detik terbuang
    // per akun, tanpa mungkin berhasil.
    //
    // Penggantinya: `obtainTokenFromPage()` di bypassAccount.js (token diambil
    // dari halaman yang sudah terbuka / lewat sesi browser).
    //
    // Fungsi ini dipertahankan sebagai jalur cadangan & alat diagnosa
    // (mis. dipanggil langsung oleh skrip uji), bukan bagian alur produksi.
    // ========================================================================
    const agentConfig = buildAgentConfig(proxy);
    const client = axios.create({
        timeout: 60000,
        maxRedirects: 5,
        validateStatus: () => true,
        responseType: 'text',
        ...agentConfig
    });

    const strategies = [
        { name: 'webview-device', ua: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/128.0.0.0 Mobile Safari/537.36', xrw: 'com.growtopia.UbiGrowtopia', device: true },
        { name: 'gameUA-device', ua: 'UbiServices_SDK_2022.Release.9_PC64_ansi_static', xrw: '', device: true },
        { name: 'gameUA-device-xhr', ua: 'UbiServices_SDK_2022.Release.9_PC64_ansi_static', xrw: 'XMLHttpRequest', device: true },
        { name: 'browser-device-xhr', ua: uaBrowser, xrw: 'XMLHttpRequest', device: true },
        { name: 'gameUA-plain', ua: 'UbiServices_SDK_2022.Release.9_PC64_ansi_static', xrw: '', device: false }
    ];

    let last = '';

    if (initialBody) {
        const parsedInitial = parseTokenResponse(initialBody);
        if (parsedInitial.token) {
            if (proxy) proxyHealth.markProxyAlive(proxy);
            return { token: parsedInitial.token, error: '' };
        }
        if (registerGrowtopia && initialBody.includes('loginForm')) {
            const headers = socialHeaders(uaBrowser, 'XMLHttpRequest');
            const registered = await registerViaForm(client, initialBody, headers, deviceInfo.email);
            if (registered.token) {
                console.log('  ✓ Registered and token fetched from browser registration page');
                return registered;
            }
            last = registered.error;
        }
    }

    for (const st of strategies) {
        const headers = socialHeaders(st.ua, st.xrw);
        const targetURL = buildSocialURL(requestLink, deviceInfo, st.device);
        try {
            const response = await client.get(targetURL, { headers });
            const bodyText = typeof response.data === 'string' ? response.data : String(response.data || '');
            if (bodyText.includes('Too Many Requests')) return { token: '', error: 'error: rate limited by server' };

            // ================================================================
            // GOOGLE AUTH REQUIRED (2026-09-26) — jangan buang sisa strategi.
            //
            // Kalau akun ditautkan ke Google, request HTTP BERSIH (tanpa cookie
            // sesi Google) akan selalu dialihkan ke halaman signin Google.
            // Isi balasan yang khas: "<base href=\"https://accounts.google.com\""
            // atau ".../v3/signin/".
            //
            // Bug lama: 5 strategi dicoba semuanya (5 × ~3-6s = 15-30s) padahal
            // mustahil berhasil — inilah "stuck lama" di log produksi. Yang benar:
            // berhenti di sini dan beri tahu pemanggil supaya mengambil token
            // lewat SESI BROWSER (cookie Google sudah ada di sana).
            // ================================================================
            if (looksLikeGoogleSignin(bodyText)) {
                console.log('  ⛔ Token request dialihkan ke Google signin — mengambil token dari SESI BROWSER (cookie Google sudah ada di sana).');

                // Coba lewat sesi browser dulu (cookie Google ada di sana).
                if (page) {
                    const viaBrowser = await fetchTokenViaBrowser(page, requestLink, deviceInfo, st.device);
                    if (viaBrowser.token) {
                        console.log(`  ✓ Token didapat via sesi browser (${st.name} URL)`);
                        if (proxy) proxyHealth.markProxyAlive(proxy);
                        return { token: viaBrowser.token, error: '' };
                    }
                    // Halaman registrasi (belum punya GrowID) -> serahkan body ke pemanggil
                    if (registerGrowtopia && viaBrowser.body && viaBrowser.body.includes('loginForm')) {
                        const headers = socialHeaders(st.ua, st.xrw);
                        const registered = await registerViaForm(client, viaBrowser.body, headers, deviceInfo.email);
                        if (registered.token) {
                            console.log('  ✓ Registrasi GrowID via sesi browser berhasil');
                            return registered;
                        }
                    }
                    console.log(`  ✗ Sesi browser juga belum bisa memberi token: ${viaBrowser.error}`);
                    return {
                        token: '',
                        error: `error: google_auth_required (browser: ${viaBrowser.error})`,
                        googleAuthRequired: true
                    };
                }

                // Tanpa page: berhenti di sini, jangan buang sisa strategi.
                return {
                    token: '',
                    error: 'error: google_auth_required (token request diarahkan ke Google signin)',
                    googleAuthRequired: true
                };
            }

            const parsed = parseTokenResponse(bodyText);
            if (parsed.token) {
                console.log(`  ✓ Token fetched via ${st.name}`);
                if (proxy) proxyHealth.markProxyAlive(proxy);
                return { token: parsed.token, error: '' };
            }

            // IP limit: berhenti total, jangan buang sisa strategi di proxy yang sama
            if (isIpAccountCreationLimit(parsed.message) || isIpAccountCreationLimit(bodyText)) {
                console.log(`  ⛔ IP account-creation limit hit via ${st.name}, aborting token strategies`);
                return { token: '', error: `error: server returned failed status: ${parsed.message}`, ipLimit: true };
            }

            last = parsed.message || `HTTP ${response.status}: ${bodyText.slice(0, 200)}`;
            console.log(`  ✗ Token strategy ${st.name} failed: ${last}`);

            // PERF FIX 2026-09-24: 403 dari proxy berlaku untuk SEMUA strategi
            // (UA beda tidak mengubah exit-IP). Tandai mati + jangan buang 4 request lagi.
            if (response.status === 403 || response.status === 407) {
                if (proxy) proxyHealth.markProxyDead(proxy, `token strategy ${st.name} HTTP ${response.status}`);
                console.log(`  ⛔ Proxy blocked (HTTP ${response.status}), aborting remaining token strategies`);
                return { token: '', error: `error: proxy blocked HTTP ${response.status}`, proxyBlocked: true };
            }

            if (registerGrowtopia && response.status === 200 && bodyText.includes('loginForm')) {
                const registered = await registerViaForm(client, bodyText, headers, deviceInfo.email);
                if (registered.token) {
                    console.log(`  ✓ Registered and token fetched via ${st.name}`);
                    return registered;
                }
                return registered;
            }
        } catch (error) {
            last = error.message;
            console.log(`  ✗ Token strategy ${st.name} error: ${error.message}`);
            const httpStatus = error.response ? error.response.status : null;
            const isNetFail = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket hang up|SOCKS|EPROTO|ERR_BAD_REQUEST/i.test(error.message) || httpStatus === 403 || httpStatus === 407;
            if (isNetFail && proxy) {
                proxyHealth.markProxyDead(proxy, `token strategy ${st.name}: ${error.message.slice(0, 80)}`);
                // semua strategi lewat proxy yang sama -> tidak ada gunanya lanjut
                console.log(`  ⛔ Proxy unreachable/blocked, aborting remaining token strategies`);
                return { token: '', error: `error: proxy blocked (${error.message.slice(0, 80)})`, proxyBlocked: true };
            }
        }
    }

    return { token: '', error: `error: token fetch failed (all strategies), last: ${last}` };
}


