const clientLog = require('./clientLog');
const sleep = require('../helpers/sleep');
const { TOTP } = require('otpauth');
const { getTokenFromLoginLink, isIpAccountCreationLimit, parseTokenResponse } = require('./getLoginUrl');

const BYPASS_GOTO_TIMEOUT_MS = Math.max(30000, parseInt(process.env.BYPASS_GOTO_TIMEOUT_MS || '60000', 10));
const BYPASS_NAVIGATION_WAIT_MS = Math.max(5000, parseInt(process.env.BYPASS_NAVIGATION_WAIT_MS || '15000', 10));

function isGrowtopiaHost(rawUrl) {
  try {
    return new URL(rawUrl).hostname === 'login.growtopiagame.com';
  } catch (_) {
    return false;
  }
}

function isGoogleAccountsHost(rawUrl) {
  try {
    return new URL(rawUrl).hostname === 'accounts.google.com';
  } catch (_) {
    return false;
  }
}

function normalizeGrowLink(rawUrl) {
  if (!rawUrl || !rawUrl.includes('grow://')) {
    return null;
  }
  return rawUrl.startsWith('grow://{url}/')
    ? rawUrl.replace('grow://{url}/', 'https://login.growtopiagame.com/')
    : rawUrl.replace(/^grow:\/\//, 'https://login.growtopiagame.com/');
}

function convertMobileCallbackToGrowLink(rawUrl) {
  if (!rawUrl) return null;
  const text = String(rawUrl);
  if (text.includes('/google/mobile/callback') && text.includes('info=') && text.includes('token=')) {
    try {
      return `grow://{url}/google/mobile/callback${new URL(text, 'https://login.growtopiagame.com').search}`;
    } catch (_) {
      return null;
    }
  }
  return null;
}

function extractTokenFromJsonText(text) {
  if (!text) return null;
  const trimmed = String(text).trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && parsed.token && parsed.status === 'success') {
      return parsed.token;
    }
  } catch (_) {}
  const match = trimmed.match(/"token"\s*:\s*"([^"]+)"/);
  if (match && match[1] && match[1].length > 20) {
    return match[1].replace(/\\\//g, '/');
  }
  return null;
}

async function saveTokenToDatabase(email, token, deviceInfo, index, options = {}) {
  const record = {
    email,
    token,
    accountType: 'google',
    device: {
      mac: deviceInfo.mac || null,
      rid: deviceInfo.rid || null,
      wk: deviceInfo.wk || null
    },
    tokenUpdatedAt: new Date().toISOString()
  };

  if (typeof options.saveToken === 'function') {
    try {
      await options.saveToken(record);
      clientLog(`Token saved to database (saveToken callback): ${email}`, 'success', index);
      return true;
    } catch (e) {
      clientLog(`saveToken callback failed: ${e.message}`, 'warning', index);
    }
  }

  try {
    const db = require('./database');

    // Jalur utama: insertOrUpdate (signature sama dengan account_processor_bot)
    if (typeof db.insertOrUpdate === 'function') {
      try {
        await db.insertOrUpdate(record.email, record.refreshLink || null, record.token, {
          mac: record.device?.mac || null,
          rid: record.device?.rid || null,
          wk: record.device?.wk || null,
          platformId: record.platformId || null
        });
        clientLog(`Token saved to database via db.insertOrUpdate: ${email}`, 'success', index);
        return true;
      } catch (e) {
        clientLog(`db.insertOrUpdate failed: ${e.message}`, 'warning', index);
      }
    }

    const methodNames = ['saveToken', 'updateToken', 'saveAccountToken', 'upsertAccount', 'saveAccount'];

    for (const name of methodNames) {
      if (typeof db[name] === 'function') {
        try {
          await db[name](record.email, record.token, record);
        } catch (_) {
          await db[name](record);
        }
        clientLog(`Token saved to database via db.${name}: ${email}`, 'success', index);
        return true;
      }
    }

    if (typeof db === 'function') {
      await db(record);
      clientLog(`Token saved to database via default export: ${email}`, 'success', index);
      return true;
    }

    clientLog('No known save method found in ../database module', 'warning', index);
  } catch (e) {
    clientLog(`Database module unavailable, token not persisted: ${e.message}`, 'warning', index);
  }

  return false;
}

async function attachGrowLinkCapture(page, index, debugLog) {
  const state = { growLink: null, directToken: null, validateError: null, resolve: null, cleanups: [] };
  const captured = new Promise((resolve) => { state.resolve = resolve; });

  const captureUrl = (rawUrl, source) => {
    if (state.growLink || !rawUrl) return false;
    let normalized = normalizeGrowLink(rawUrl);
    if (!normalized) normalized = convertMobileCallbackToGrowLink(rawUrl);
    if (!normalized) return false;
    state.growLink = normalized;
    if (debugLog) debugLog(`captured grow link from ${source}`);
    clientLog(`Grow link captured (${source})`, 'success', index);
    state.resolve(normalized);
    return true;
  };

  const context = page.context();

  const onValidateResponse = (res) => {
    try {
      const resUrl = res.url();
      if (!resUrl.includes('/player/growid/logon-name/validate')) return;
      res.text().then((body) => {
        // Status failed (IP limit, nama ditolak, dll): catat pesannya, JANGAN ambil token-nya
        if (body.includes('"status":"failed"') || body.includes('"status": "failed"')) {
          let msg = body;
          try { msg = JSON.parse(body).message || body; } catch (_) {}
          if (!state.validateError) {
            state.validateError = msg;
            clientLog(`Validate response failed: ${String(msg).slice(0, 160)}`, 'warning', index);
          }
          return;
        }
        const token = extractTokenFromJsonText(body);
        if (token && !state.directToken) {
          state.directToken = token;
          clientLog('Direct token captured from registration validate response', 'success', index);
        }
      }).catch(() => {});
    } catch (e) {}
  };

  try {
    context.on('response', onValidateResponse);
    state.cleanups.push(() => {
      try { context.off('response', onValidateResponse); } catch (e) {}
    });
  } catch (e) {}

  let cdp = null;
  let cdpHandler = null;
  try {
    cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    cdpHandler = (params) => {
      try {
        captureUrl(params.request && params.request.url, 'cdp');
      } catch (e) {}
    };
    cdp.on('Network.requestWillBeSent', cdpHandler);
    if (debugLog) debugLog('capture attached via CDP session');
  } catch (e) {
    cdp = null;
  }

  try {
    const callbackHandler = async (route) => {
      try {
        const response = await route.fetch();
        try {
          const headers = response.headers();
          if (headers && headers.location) {
            captureUrl(headers.location, 'location-header');
          }
        } catch (e) {}
        await route.fulfill({ response });
      } catch (e) {
        try { await route.continue(); } catch (e2) {}
      }
    };
    await context.route('**/google/callback*', callbackHandler);
    state.cleanups.push(() => {
      try { context.unroute('**/google/callback*', callbackHandler); } catch (e) {}
    });
    if (debugLog) debugLog('capture attached via context.route + route.fulfill');
  } catch (e) {}

  const onContextResponse = (res) => {
    try {
      const headers = res.headers();
      if (headers && headers.location) {
        captureUrl(headers.location, 'context-response');
      }
    } catch (e) {}
  };
  try {
    context.on('response', onContextResponse);
    state.cleanups.push(() => {
      try { context.off('response', onContextResponse); } catch (e) {}
    });
  } catch (e) {}

  const onPageRequest = (req) => captureUrl(req.url(), 'request');
  const onPageRequestFailed = (req) => captureUrl(req.url(), 'requestfailed');
  const onPageResponse = (res) => {
    try {
      const headers = res.headers();
      if (headers && headers.location) {
        captureUrl(headers.location, 'page-response');
      }
    } catch (e) {}
  };
  const onFrameNavigated = (frame) => {
    try {
      if (frame && frame.url) captureUrl(frame.url(), 'frame');
    } catch (e) {}
  };
  const onDialog = (d) => { try { d.dismiss(); } catch (e) {} };

  try { page.on('request', onPageRequest); } catch (e) {}
  try { page.on('requestfailed', onPageRequestFailed); } catch (e) {}
  try { page.on('response', onPageResponse); } catch (e) {}
  try { page.on('framenavigated', onFrameNavigated); } catch (e) {}
  try { page.on('dialog', onDialog); } catch (e) {}

  state.cleanups.push(() => {
    try { page.off('request', onPageRequest); } catch (e) {}
    try { page.off('requestfailed', onPageRequestFailed); } catch (e) {}
    try { page.off('response', onPageResponse); } catch (e) {}
    try { page.off('framenavigated', onFrameNavigated); } catch (e) {}
    try { page.off('dialog', onDialog); } catch (e) {}
  });

  return {
    captured,
    captureUrl,
    getUrl: () => state.growLink,
    getToken: () => state.directToken,
    getValidateError: () => state.validateError,
    cleanup: async () => {
      if (cdp && cdpHandler) {
        try { cdp.off('Network.requestWillBeSent', cdpHandler); } catch (e) {}
        try { await cdp.detach(); } catch (e) {}
      }
      for (const fn of state.cleanups) {
        try { await fn(); } catch (e) {}
      }
      state.cleanups = [];
    },
  };
}

function generateGrowtopiaName() {
  // Pakai generator suku kata (utils/growidName): nama jadi mudah diucapkan
  // seperti "Kaloravi". Generator lama menggabungkan konsonan+vokal bebas dan
  // menghasilkan bentuk yang ditolak server: "What kind of name is that?".
  try {
    const g = require('./growidName');
    for (let i = 0; i < 8; i++) {
      const nama = g.generateGrowtopiaName();
      // tolak bentuk yang biasanya difilter server:
      //  - 3+ huruf sama berurutan (mis. "aaa")
      //  - 4+ konsonan/vokal berurutan
      if (/(.)\1\1/i.test(nama)) continue;
      if (/[bcdfghjklmnpqrstvwxyz]{4,}/i.test(nama)) continue;
      if (/[aeiou]{4,}/i.test(nama)) continue;
      return nama;
    }
    return g.generateGrowtopiaName();
  } catch (_) {
    const vowels = 'aeiou';
    const consonants = 'bcdfghjklmnpqrstvwxyz';
    let name = String.fromCharCode(65 + Math.floor(Math.random() * 26));
    for (let i = 1; i < 10; i++) {
      name += (i % 2 === 1)
        ? consonants[Math.floor(Math.random() * consonants.length)]
        : vowels[Math.floor(Math.random() * vowels.length)];
    }
    return name;
  }
}

async function scanPageHtmlForGrowLink(page) {
  try {
    const html = await page.content();
    const match = html.match(/grow:\/\/[^'"\s<>]+/i);
    if (match) return normalizeGrowLink(match[0]);
    const tokenMatch = html.match(/https:\/\/login\.growtopiagame\.com\/google\/mobile\/callback\?[^'"\s<>]+/i);
    if (tokenMatch) return convertMobileCallbackToGrowLink(tokenMatch[0]);
  } catch (e) {}
  return null;
}

// Register GrowID via HTTP pake proxy (browser cuma sumber form HTML-nya).
// Return: {done:true, token} sukses | {done:false, message} | null (form tidak ditemukan / fallback ke browser)
async function registerViaProxy(page, deviceInfo, index, debugLog, captureHelper, proxy) {
  try {
    const { registerViaForm } = require('./getLoginUrl');
    const axios = require('axios');
    const { HttpsProxyAgent } = require('https-proxy-agent');
    const { SocksProxyAgent } = require('socks-proxy-agent');

    const html = await page.content();

    // Ambil form action + hidden inputs dari halaman yang dibuka browser
    const actionMatch = html.match(/<form[^>]*id="loginForm"[^>]*action="([^"]+)"/i) ||
                        html.match(/<form[^>]*action="([^"]+)"[^>]*id="loginForm"/i);
    if (!actionMatch) {
      clientLog('registerViaProxy: form#loginForm not found in page HTML, falling back to browser submit', 'warning', index);
      return null;
    }
    const action = actionMatch[1].replace(/&amp;/g, '&');
    const actionUrl = new URL(action, 'https://login.growtopiagame.com/').toString();

    // Build agent sesuai tipe proxy (socks5 default, sama seperti buildAgentConfig)
    const proxyType = (proxy.type || 'socks5').toLowerCase();
    let agent;
    if (proxyType === 'socks5' || proxyType === 'socks4') {
      const auth = (proxy.username && proxy.password) ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password)}@` : '';
      agent = new SocksProxyAgent(`${proxyType}://${auth}${proxy.ip}:${proxy.port}`);
    } else {
      const auth = (proxy.username && proxy.password) ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password)}@` : '';
      agent = new HttpsProxyAgent(`http://${auth}${proxy.ip}:${proxy.port}`, { rejectUnauthorized: false, keepAlive: true, timeout: 30000 });
    }
    const client = axios.create({
      timeout: 60000,
      maxRedirects: 5,
      validateStatus: () => true,
      responseType: 'text',
      httpsAgent: agent,
      httpAgent: agent
    });

    // Token reCAPTCHA untuk form registrasi (server mewajibkan isinya).
    const { autoSolveDiizinkan } = require('../helpers/solveCaptcha');
    let tokenCaptchaForm = await selesaikanRecaptchaFormRegistrasi(page, html, index, autoSolveDiizinkan());

    // Hidden inputs dari HTML
    const formData = new URLSearchParams();
    const inputRe = /<input[^>]*>/gi;
    let m;
    while ((m = inputRe.exec(html)) !== null) {
      const tag = m[0];
      const name = (tag.match(/name="([^"]*)"/i) || tag.match(/name='([^']*)'/i) || [])[1];
      const value = (tag.match(/value="([^"]*)"/i) || tag.match(/value='([^']*)'/i) || [])[1] || '';
      if (name) formData.set(name, value);
    }

    const ua = await page.evaluate(() => navigator.userAgent).catch(() => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36');

    // BAWA COOKIE SESSION DARI BROWSER - CSRF token di form itu bound ke session cookie,
    // tanpa cookie server balas 419 "Token is invalid."
    let cookieHeader = '';
    try {
      const contextCookies = await page.context().cookies('https://login.growtopiagame.com');
      cookieHeader = contextCookies.map(c => `${c.name}=${c.value}`).join('; ');
      if (debugLog) debugLog(`registerViaProxy: ${contextCookies.length} cookies from browser session`);
    } catch (e) {
      clientLog(`registerViaProxy: failed to read browser cookies: ${e.message}`, 'warning', index);
    }

    const headers = {
      'Accept': 'application/json, text/html, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent': ua,
      'Connection': 'keep-alive',
      'Referer': 'https://login.growtopiagame.com/',
      'X-Requested-With': 'XMLHttpRequest'
    };
    if (cookieHeader) headers['Cookie'] = cookieHeader;

    const maxNameAttempts = 6;
    for (let attempt = 1; attempt <= maxNameAttempts; attempt++) {
      const growName = generateGrowtopiaName();
      formData.set('logonName', growName);
      if (tokenCaptchaForm) {
        formData.set('g-recaptcha-response', tokenCaptchaForm);
        clientLog(`[captcha-proof] g-recaptcha-response terpasang (${String(tokenCaptchaForm).length} huruf) untuk ${growName}`, 'success', index);
      } else {
        clientLog(`[captcha-proof] TIDAK ada token captcha untuk ${growName}`, 'warning', index);
      }
      clientLog(`registerViaProxy: submitting GrowID name=${growName} via proxy ${proxy.ip}:${proxy.port} (attempt ${attempt}/${maxNameAttempts})`, 'info', index);

      const response = await client.post(actionUrl, formData.toString(), {
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        validateStatus: () => true
      });

      const body = typeof response.data === 'string' ? response.data : String(response.data || '');
      // Bukti mentah: tanpa ini kita cuma menebak kenapa submit gagal.
      clientLog(
        `[regis-raw] status=${response.status} captcha=${tokenCaptchaForm ? 'ada' : 'tidak'} body=${String(body).replace(/\s+/g, ' ').slice(0, 220)}`,
        'warning',
        index
      );
      if (response.status === 419 || /token is invalid/i.test(body || '')) {
        clientLog('registerViaProxy: CSRF basi — baca ulang _token dari halaman yang sama', 'warning', index);
        // Captcha tidak selalu ada di halaman ini, jadi yang wajib diperbarui
        // adalah _token CSRF-nya. Captcha hanya diambil ulang kalau memang ada.
        try {
          const htmlBaru = await page.content();
          const tokenBaru = (htmlBaru.match(/name="_token"[^>]*value="([^"]+)"/i) || [])[1];
          if (tokenBaru) formData.set('_token', tokenBaru);
          if (!tokenCaptchaForm && /data-sitekey=["']/i.test(htmlBaru)) {
            tokenCaptchaForm = await selesaikanRecaptchaFormRegistrasi(page, htmlBaru, index, autoSolveDiizinkan());
          }
          if (tokenBaru || tokenCaptchaForm) continue;
        } catch (e) {
          clientLog(`registerViaProxy: refresh CSRF/captcha gagal: ${e.message.slice(0, 60)}`, 'warning', index);
        }
      }
      if (response.status === 419) {
        clientLog('registerViaProxy: CSRF token mismatch (419), falling back to browser submit', 'warning', index);
        return null; // null = caller fallback ke completeGrowtopiaRegistration (browser)
      }
      if (body.includes('Too Many Requests')) {
        return { done: false, message: 'error: rate limited by server' };
      }

      const parsed = parseTokenResponse(body);
      if (parsed.token) {
        clientLog(`registerViaProxy: token captured via proxy registration`, 'success', index);
        return { done: true, token: parsed.token };
      }

      const message = parsed.message || '';
      if (isIpAccountCreationLimit(message) || isIpAccountCreationLimit(body)) {
        clientLog('registerViaProxy: IP account-creation limit hit, requesting new proxy + link', 'warning', index);
        return { done: false, message: 'ip_limit_need_new_proxy' };
      }
      // WAJIB DI ATAS blok "session/CSRF invalid": pesan ini memuat kata
      // "captcha" dan dulu tertangkap sebagai CSRF invalid -> fallback ke submit
      // browser tanpa token -> "Please complete the captcha" lalu akun gagal.
      if (/complete the captcha|please solve the captcha/i.test(body || '')) {
        clientLog('registerViaProxy: server minta captcha (422) — solve ULANG lalu submit lagi', 'warning', index);
        const htmlBaru2 = await page.content().catch(() => html);
        const tokenBaru2 = await selesaikanRecaptchaFormRegistrasi(page, htmlBaru2, index, autoSolveDiizinkan());
        if (tokenBaru2) {
          tokenCaptchaForm = tokenBaru2;
          formData.set('g-recaptcha-response', tokenBaru2);
          const tokenCsrf2 = (htmlBaru2.match(/name="_token"[^>]*value="([^"]+)"/i) || [])[1];
          if (tokenCsrf2) formData.set('_token', tokenCsrf2);
          continue;
        }
        return { done: false, message: 'captcha_register' };
      }

      // NAMA DITOLAK (422 "What kind of name is that") harus ditangani SEBELUM
      // blok generik di bawah. Dulu jatuh ke submit browser -> captcha ->
      // solve -> 403, padahal cukup ganti nama lewat proxy.
      if (/what kind of name|kids play this too|mismatched/i.test(body || '')) {
        clientLog('registerViaProxy: nama ditolak (422) — ganti nama, tetap lewat proxy', 'warning', index);
        if (attempt < maxNameAttempts) continue;
        return { done: false, message: 'nama_growid_ditolak' };
      }

      // 403/407 dari proxy = IP proxy diblokir Growtopia. Bukan masalah sesi:
      // minta proxy baru, jangan jatuh ke submit browser (yang pasti ditolak).
      if (response.status === 403 || response.status === 407) {
        clientLog(`registerViaProxy: proxy diblokir (${response.status}) — minta proxy baru`, 'warning', index);
        try {
          const { markProxyDead } = require('./proxyHealth');
          if (proxy) markProxyDead(proxy, `registrasi HTTP ${response.status}`);
        } catch (_) {}
        return { done: false, message: 'proxy_403_need_new_proxy' };
      }

      if ((response.status !== 200 && !/captcha/i.test(body || '')) ||
          /token is invalid|csrf/i.test(message) || /token is invalid|csrf/i.test(body)) {
        clientLog(`registerViaProxy: session/CSRF invalid (${response.status}), falling back to browser submit`, 'warning', index);
        return null;
      }
      // 422 = nama GrowID ditolak ("What kind of name is that?"). Ini BUKAN
      // masalah sesi: coba nama lain lewat proxy, jangan jatuh ke submit browser.
      // 422 bisa berarti DUA hal berbeda:
      //   (a) nama GrowID ditolak  -> ganti nama, submit ulang
      //   (b) captcha wajib        -> harus di-solve, bukan ganti nama

      if (response.status === 422 || /what kind of name|mismatched/i.test(body || '')) {
        clientLog(`registerViaProxy: nama ditolak server (422) — ganti nama, submit ulang`, 'warning', index);
        if (attempt < maxNameAttempts) continue;
        return { done: false, message: 'nama_growid_ditolak' };
      }

      // Email sudah punya GrowID: ini PERMANEN. Mengulang dengan nama acak cuma
      // membakar kuota captcha + waktu, dan bikin dashboard bohong.
      const pesanPendek = String(message || body).toLowerCase();
      if (pesanPendek.includes('email address is already in use') ||
          pesanPendek.includes('email is already in use') ||
          pesanPendek.includes('email already in use') ||
          pesanPendek.includes('email sudah digunakan')) {
        clientLog('registerViaProxy: email SUDAH punya GrowID — berhenti, tidak diulang', 'failed', index);
        return { done: false, message: 'email_already_in_use' };
      }
      clientLog(`registerViaProxy: attempt ${attempt} rejected: ${String(message || body).slice(0, 120)}`, 'warning', index);
    }

    return { done: false, message: 'growtopia_name_registration_failed' };
  } catch (e) {
    clientLog(`registerViaProxy: error (${e.message}), falling back to browser submit`, 'warning', index);
    return null;
  }
}

async function scanPageForDirectToken(page) {
  try {
    const html = await page.content();

    // WAJIB REGIST: kalau form#loginForm masih ada di halaman, token apapun
    // di HTML adalah stale/untuk form itu sendiri - jangan dipercaya.
    if (html.includes('id="loginForm"') || html.includes("id='loginForm'")) {
      return null;
    }

    return extractTokenFromJsonText(html);
  } catch (e) {}
  return null;
}

async function completeGrowtopiaRegistration(page, deviceInfo, index, debugLog, captureHelper, maxAttempts = 4) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const currentUrl = page.url();

    const preToken = (captureHelper && captureHelper.getToken()) || (await scanPageForDirectToken(page));
    if (preToken) {
      return { done: true, url: currentUrl, token: preToken };
    }

    if (!currentUrl.includes('/player/growid/logon-name/') || currentUrl.includes('/validate/')) {
      return { done: true, url: currentUrl };
    }

    const nameInput = page.locator('input[name="logonName"]').first();
    try {
      await nameInput.waitFor({ state: 'visible', timeout: 15000 });
    } catch (e) {
      const htmlLink = await scanPageHtmlForGrowLink(page);
      if (htmlLink) return { done: true, url: htmlLink, growLink: htmlLink };
      return { done: false, message: 'logon_name_input_not_found' };
    }

    const growName = generateGrowtopiaName();
    await nameInput.fill('');
    await nameInput.fill(growName);
    clientLog(`Submitting Growtopia name: ${growName} (attempt ${attempt + 1}/${maxAttempts})`, 'info', index);
    if (debugLog) debugLog(`registering growid name=${growName}`);

    const submitBtn = page.locator('#loginForm input[type="submit"]').first();
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}),
      submitBtn.click({ timeout: 5000 }).catch(async () => {
        await nameInput.press('Enter').catch(() => {});
      }),
    ]);

    await sleep(3000);

    // ======================================================================
    // CAPTCHA SERING BARU MUNCUL SETELAH "Get Grow Name" DIKLIK.
    // Tanpa ini: submit ditolak "Please complete the captcha", nama diganti,
    // submit lagi, ditolak lagi -> akun dianggap gagal.
    // ======================================================================
    // Pantau sampai 15 detik: captcha GrowID sering muncul TELAT setelah submit.
    let bodySetelahSubmit = '';
    let captchaTelat = false;
    const batasPantau = Date.now() + 15000;
    while (Date.now() < batasPantau) {
      bodySetelahSubmit = await page
        .evaluate(() => (document.body && document.body.innerText) || '')
        .catch(() => '');
      const pesanCaptcha = /please complete the captcha|complete the captcha|solve the captcha/i.test(
        bodySetelahSubmit
      );
      // widget bisa muncul tanpa pesan teks
      const widgetBaru = await page
        .evaluate(() => {
          const ta = document.querySelector('textarea[name="g-recaptcha-response"]');
          const ifr = Array.from(document.querySelectorAll('iframe')).some(f =>
            (f.src || '').includes('/recaptcha/')
          );
          return Boolean(ta || ifr);
        })
        .catch(() => false);
      // sudah tidak di halaman registrasi = submit berhasil, keluar dari loop
      const masihDiForm = page.url().includes('/player/growid/logon-name/');
      if (!masihDiForm) break;
      if (pesanCaptcha || widgetBaru) {
        captchaTelat = true;
        clientLog(
          `Captcha terdeteksi setelah submit (${pesanCaptcha ? 'pesan server' : 'widget muncul telat'})`,
          'info',
          index
        );
        break;
      }
      await sleep(1500);
    }

    if (/please complete the captcha|complete the captcha|solve the captcha/i.test(bodySetelahSubmit) || captchaTelat) {
      clientLog('Captcha muncul SETELAH submit nama — solve lalu submit ulang', 'warning', index);
      const htmlCaptcha = await page.content().catch(() => '');
      const { autoSolveDiizinkan: izinSolve } = require('../helpers/solveCaptcha');
      const tokenCaptcha = await selesaikanRecaptchaFormRegistrasi(
        page,
        htmlCaptcha,
        index,
        izinSolve()
      );
      if (tokenCaptcha) {
        // token harus masuk ke textarea reCAPTCHA di halaman ini
        await page
          .evaluate(t => {
            const ta = document.querySelector('textarea[name="g-recaptcha-response"]');
            if (ta) {
              ta.value = t;
              ta.dispatchEvent(new Event('input', { bubbles: true }));
            }
            const taId = document.querySelector('#g-recaptcha-response');
            if (taId && taId !== ta) taId.value = t;
          }, tokenCaptcha)
          .catch(() => {});
        clientLog(`Captcha disuntikkan ke halaman (${String(tokenCaptcha).length} huruf) — submit ulang`, 'info', index);
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}),
          submitBtn.click({ timeout: 5000 }).catch(async () => {
            await nameInput.press('Enter').catch(() => {});
          })
        ]);
        await sleep(3000);
        bodySetelahSubmit = await page
          .evaluate(() => (document.body && document.body.innerText) || '')
          .catch(() => '');
      }
      if (/please complete the captcha|please try login again/i.test(bodySetelahSubmit)) {
        clientLog('Captcha tetap ditolak setelah solve — akun dilepas', 'failed', index);
        return { done: false, message: 'captcha_register' };
      }
    }

    // IP limit dari validate response: stop total, minta proxy baru (retry nama percuma)
    const validateErr = (captureHelper && captureHelper.getValidateError && captureHelper.getValidateError()) || null;
    if (validateErr) {
      const { isIpAccountCreationLimit } = require('./getLoginUrl');
      if (isIpAccountCreationLimit(validateErr)) {
        clientLog('IP account-creation limit hit during browser registration, requesting new proxy + link', 'warning', index);
        return { done: false, message: 'ip_limit_need_new_proxy' };
      }
      // nama ditolak lain (bukan IP limit): lanjut attempt berikutnya dengan nama baru
      clientLog(`Validate rejected: ${String(validateErr).slice(0, 120)}, trying another name...`, 'warning', index);
      continue;
    }

    const directToken = (captureHelper && captureHelper.getToken()) || (await scanPageForDirectToken(page));
    if (directToken) {
      clientLog('Registration complete, token captured from validate response', 'success', index);
      return { done: true, url: page.url(), token: directToken };
    }

    const capturedLink = (captureHelper && captureHelper.getUrl()) || (await scanPageHtmlForGrowLink(page));
    if (capturedLink) {
      return { done: true, url: capturedLink, growLink: capturedLink };
    }

    const afterUrl = page.url();
    if (afterUrl.includes('grow://')) {
      const normalized = normalizeGrowLink(afterUrl);
      return { done: true, url: afterUrl, growLink: normalized || afterUrl };
    }

    if (!afterUrl.includes('/player/growid/logon-name/') || afterUrl.includes('/validate/')) {
      const finalToken = await scanPageForDirectToken(page);
      return { done: true, url: afterUrl, token: finalToken || null };
    }

    const bodyText = await page.evaluate(() => (document.body && document.body.innerText) || '').catch(() => '');
    const lowered = (bodyText || '').toLowerCase();
    const nameRejected = ['taken', 'unavailable', 'not available', 'invalid', 'already in use', 'sudah digunakan', 'tidak tersedia', 'what kind of name', 'what kind name']
      .some(kw => lowered.includes(kw));

    if (nameRejected) {
      if (lowered.includes('email') && lowered.includes('already in use')) {
        clientLog('Halaman registrasi: email SUDAH punya GrowID — berhenti', 'failed', index);
        return { done: false, message: 'email_already_in_use' };
      }
      clientLog(`Name "${growName}" rejected, trying another name...`, 'warning', index);
      continue;
    }

    const retryToken = await scanPageForDirectToken(page);
    return { done: true, url: afterUrl, token: retryToken || null };
  }

  return { done: false, message: 'growtopia_name_registration_failed' };
}

async function clickAccountChooser(page, email, index, debugLog) {
  const chooserSelectors = [
    `div[data-email="${email.toLowerCase()}"]`,
    `[data-email="${email.toLowerCase()}"]`,
    `div[role="link"][data-identifier="${email.toLowerCase()}"]`,
    `[data-identifier="${email.toLowerCase()}"]`,
    `text=${email}`,
    'div[role="link"][data-identifier]',
    'div[role="link"]',
    'div[role="button"]',
    '[data-identifier]'
  ];

  for (const selector of chooserSelectors) {
    try {
      const target = page.locator(selector).first();
      await target.waitFor({ state: 'visible', timeout: 4000 });
      await target.click({ timeout: 4000 });
      if (debugLog) debugLog(`account chooser clicked with selector: ${selector}`);
      clientLog(`✅ Account selected from chooser: ${email}`, 'success', index);
      return true;
    } catch (err) {}
  }

  try {
    const clicked = await page.evaluate((targetEmail) => {
      const lowerTarget = targetEmail.toLowerCase();
      const candidates = Array.from(document.querySelectorAll('div, li, a, button, [role="link"], [role="button"]'));
      const emailNode = candidates.find(el => (el.innerText || el.textContent || '').toLowerCase().includes(lowerTarget));
      if (!emailNode) return false;

      let clickable = emailNode;
      for (let i = 0; i < 8 && clickable; i++) {
        const role = clickable.getAttribute && clickable.getAttribute('role');
        const tabIndex = clickable.getAttribute && clickable.getAttribute('tabindex');
        if (clickable.tagName === 'A' || clickable.tagName === 'BUTTON' || role === 'link' || role === 'button' || tabIndex === '0') {
          clickable.click();
          return true;
        }
        clickable = clickable.parentElement;
      }

      emailNode.click();
      return true;
    }, email.toLowerCase());

    if (clicked) {
      if (debugLog) debugLog('account chooser clicked with evaluate fallback');
      clientLog(`✅ Account selected from chooser (evaluate fallback): ${email}`, 'success', index);
    }
    return clicked;
  } catch (err) {
    return false;
  }
}

async function clickContinueAllowButton(page, index, debugLog) {
  let clicked = false;

  const xpaths = [
    '//*[@id="yDmH0d"]/c-wiz/main/div[3]/div/div/div[2]/div/div/button',
    '//*[@id="yDmH0d"]/c-wiz/div/div[3]/div/div/div[2]/div/div/button',
    '//button[contains(text(), "Continue")]',
    '//button[contains(text(), "Allow")]',
    '//button[contains(text(), "Lanjutkan")]',
    '//button[contains(text(), "Izinkan")]',
    '//button[@type="submit"]',
    '//main//button[last()]'
  ];

  for (const xpath of xpaths) {
    try {
      await page.waitForSelector(`xpath=${xpath}`, { timeout: 3000 });
      await page.click(`xpath=${xpath}`, { timeout: 2000 });
      clicked = true;
      clientLog(`✅ Button clicked using XPath: ${xpath}`, 'success', index);
      break;
    } catch (error) {}
  }

  if (!clicked) {
    const cssSelectors = [
      'button[type="submit"]',
      'button[jsname]',
      'main button:last-of-type',
      'div[role="button"]',
      '[role="button"]'
    ];

    for (const selector of cssSelectors) {
      try {
        await page.waitForSelector(selector, { timeout: 3000 });
        await page.click(selector, { timeout: 2000 });
        clicked = true;
        clientLog(`✅ Button clicked using CSS: ${selector}`, 'success', index);
        break;
      } catch (error) {}
    }
  }

  if (!clicked) {
    try {
      const buttonClicked = await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const targetButton = buttons.find(btn => {
          const text = btn.textContent.trim().toLowerCase();
          return text.includes('continue') ||
                 text.includes('lanjutkan') ||
                 text.includes('allow') ||
                 text.includes('izinkan') ||
                 text.includes('next') ||
                 text.includes('berikutnya');
        });

        if (targetButton && !targetButton.disabled) {
          targetButton.click();
          return true;
        }
        return false;
      });

      if (buttonClicked) {
        clicked = true;
        clientLog('✅ Button clicked using page.evaluate (text search)', 'success', index);
      }
    } catch (evalError) {}
  }

  return clicked;
}

async function handleTotpChallenge(page, secretKey, index, debugLog) {
  const totpInputSelectors = ['#totpPin', 'input[name="totpPin"]', 'input[type="tel"][jsname="YPqjbf"]'];
  let inputFound = false;

  for (const selector of totpInputSelectors) {
    try {
      await page.waitForSelector(selector, { timeout: 5000 });

      const totp = new TOTP({
        secret: secretKey,
        algorithm: 'SHA1',
        digits: 6,
        period: 30
      });

      const totpCode = totp.generate();
      clientLog(`Generated TOTP code for bypass: ${totpCode}`, 'info', index);

      await page.fill(selector, totpCode);
      inputFound = true;
      clientLog(`Filled TOTP code in bypass using selector: ${selector}`, 'info', index);
      break;
    } catch (e) {
      continue;
    }
  }

  if (!inputFound) {
    clientLog('Could not find TOTP input field in bypass', 'warning', index);
    return { ok: false, message: 'totp_input_not_found' };
  }

  const nextSelectors = ['button[jsname="LgbsSe"]', 'button:has-text("Next")', 'button:has-text("Berikutnya")'];
  let nextClicked = false;

  for (const selector of nextSelectors) {
    try {
      await page.waitForSelector(selector, { timeout: 5000 });
      await page.click(selector);
      nextClicked = true;
      clientLog('Clicked next button in TOTP bypass', 'info', index);
      break;
    } catch (e) {
      continue;
    }
  }

  if (!nextClicked) {
    await page.keyboard.press('Enter');
    if (debugLog) debugLog('TOTP next button not found, pressed Enter');
  }

  await sleep(3000);

  try {
    const errorElement = await page.$('div[jsname="NuIDSd"]');
    if (errorElement) {
      const errorText = await errorElement.evaluate(el => el.textContent.trim());
      if (errorText.includes('Wrong code') || errorText.includes('Kode salah')) {
        clientLog('Wrong TOTP code in bypass - marking as 2FA required', 'failed', index);
        return { ok: false, message: '2fa_required' };
      }
    }
  } catch (e) {}

  const currentUrl = page.url();
  if (currentUrl.includes('challenge/totp')) {
    clientLog('Still on TOTP page after code submission in bypass', 'failed', index);
    return { ok: false, message: '2fa_required' };
  }

  return { ok: true };
}

async function resolveGoogleAuthorization(page, email, secretKey, index, debugLog, captureHelper, maxSteps = 10) {
  const isBlank = u => !u || u === 'about:blank' || u.startsWith('about:');
  // Google sering membuka consent di page BARU; page lama tertinggal about:blank.
  const activePage = async () => {
    const pages = page.context().pages().filter(p => !p.isClosed());
    const fresh = pages[pages.length - 1];
    if (isBlank(page.url()) && fresh && fresh !== page && !isBlank(fresh.url())) {
      clientLog(`[bypass] pindah ke page aktif: ${fresh.url().slice(0, 80)}`, 'info', index);
      page = fresh;
    }
    return page;
  };

  for (let step = 0; step < maxSteps; step++) {
    await activePage();
    if (captureHelper && captureHelper.getUrl()) {
      return { reached: true, url: page.url() };
    }

    const currentUrl = page.url();
    let currentHost = '';
    try { currentHost = new URL(currentUrl).hostname; } catch (_) {}
    if (debugLog) debugLog(`resolve step=${step + 1}/${maxSteps} host=${currentHost}`);

    if (currentUrl.includes('grow://')) {
      return { reached: true, url: currentUrl };
    }

    if (isGrowtopiaHost(currentUrl)) {
      return { reached: true, url: currentUrl };
    }

    if (currentUrl.includes('challenge/recaptcha')) {
      // Di sini kita masih di accounts.google.com (alur Google/OAuth), jadi ini
      // captcha LOGIN, bukan captcha registrasi GrowID. Dulu dilabeli
      // 'captcha_register' dan akun langsung berhenti dengan label yang salah.
      const host = (() => { try { return new URL(currentUrl).hostname; } catch (_) { return ''; } })();
      const label = host.includes('google.com') ? 'captcha_login' : 'captcha_register';
      clientLog(`reCAPTCHA detected during bypass flow (${host || 'unknown'}) — ${label}`, 'failed', index);
      return { reached: false, message: label };
    }

    if (currentUrl.includes('challenge/totp')) {
      if (!secretKey) {
        clientLog('TOTP challenge detected but no secret key provided', 'failed', index);
        return { reached: false, message: '2fa_required' };
      }
      clientLog('TOTP challenge detected, handling with secret key', 'info', index);
      const totpResult = await handleTotpChallenge(page, secretKey, index, debugLog);
      if (!totpResult.ok) {
        return { reached: false, message: totpResult.message };
      }
      clientLog('TOTP challenge passed in bypass, continuing...', 'success', index);
      await sleep(2000);
      continue;
    }

    if (
      currentUrl.includes('auth/oauthchooseaccount') ||
      currentUrl.includes('v3/signin/accountchooser') ||
      currentUrl.includes('accountchooser') ||
      currentUrl.includes('signinchooser')
    ) {
      clientLog('Account chooser detected, selecting account', 'info', index);
      const chooserClicked = await clickAccountChooser(page, email, index, debugLog);
      if (!chooserClicked) {
        clientLog('❌ Could not click account in chooser', 'error', index);
        return { reached: false, message: 'account_chooser_click_failed' };
      }
      try {
        await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 });
      } catch (err) {}
      await sleep(2000);
      await activePage();
      clientLog(
        `[bypass] page setelah pilih akun: ${page.context().pages().filter(p => !p.isClosed()).map(p => p.url().slice(0, 70)).join(' | ')}`,
        'info',
        index
      );
      continue;
    }

    if (currentUrl.includes('signin/oauth/id') || currentUrl.includes('signin/oauth/consent')) {
      clientLog('Linking account - Looking for Continue/Allow button', 'info', index);
      const consentClicked = await clickContinueAllowButton(page, index, debugLog);
      if (!consentClicked) {
        clientLog('❌ Could not find or click Continue/Allow button', 'error', index);
        return { reached: false, message: 'oauth_button_not_found' };
      }
      await sleep(3000);
      continue;
    }

    if (
      currentUrl.includes('signin/identifier') ||
      currentUrl.includes('signin/confirmidentifier') ||
      currentUrl.includes('challenge/pwd') ||
      currentUrl.includes('signin/v2/')
    ) {
      clientLog('Google relogin required during bypass flow', 'warning', index);
      return { reached: false, message: 'google_relogin_required' };
    }

    try {
      await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 });
    } catch (err) {}
    await sleep(2000);
  }

  const finalUrl = page.url();
  if (finalUrl.includes('grow://') || isGrowtopiaHost(finalUrl)) {
    return { reached: true, url: finalUrl };
  }
  return { reached: false, message: `google_flow_incomplete: ${finalUrl}` };
}

/**
 * Selesaikan reCAPTCHA di form registrasi GrowID lewat CapMonster.
 * Server MEWAJIBKAN `g-recaptcha-response`; tanpa itu ditolak "Token is invalid."
 * walau CSRF benar. Return token captcha atau null.
 */
async function selesaikanRecaptchaFormRegistrasi(page, html, index, autoSolveAktif) {
  try {
    if (!autoSolveAktif) {
      clientLog('registerViaProxy: auto solve captcha DIMATIKAN — form dikirim TANPA token reCAPTCHA', 'warning', index);
      return null;
    }

    // Sitekey: cari di HTML dulu, lalu di DOM (HTML dari page.content() bisa
    // belum memuat widget yang disuntik reCAPTCHA enterprise).
    let sitekey = null;
    const patterns = [
      /data-sitekey="([^"]+)"/i,
      /data-sitekey='([^']+)'/i,
      /"sitekey"\s*:\s*"([^"]+)"/i
    ];
    for (const re of patterns) {
      const m = html.match(re);
      if (m) { sitekey = m[1]; break; }
    }
    if (!sitekey) {
      sitekey = await page.evaluate(() => {
        const el = document.querySelector('.g-recaptcha, [data-sitekey]');
        if (el && el.getAttribute('data-sitekey')) return el.getAttribute('data-sitekey');
        const ifr = Array.from(document.querySelectorAll('iframe'))
          .map(f => f.src || '')
          .find(s => s.includes('/recaptcha/'));
        if (ifr) {
          const m = ifr.match(/[?&]k=([^&]+)/);
          if (m) return decodeURIComponent(m[1]);
        }
        return null;
      }).catch(() => null);
    }

    if (!sitekey) {
      clientLog('registerViaProxy: reCAPTCHA tidak ditemukan (HTML & DOM) di form registrasi', 'warning', index);
      return null;
    }

    const halaman = page.url();
    clientLog(`registerViaProxy: form punya reCAPTCHA (sitekey ${sitekey.slice(0, 20)}...) — menyelesaikan lewat CapMonster`, 'info', index);
    clientLog(`[captcha-proof] sitekey ${sitekey} di ${halaman.slice(0, 70)}`, 'success', index);

    const { solveRecaptchaV2 } = require('../helpers/solveCaptcha');

    // Form ini memakai reCAPTCHA ENTERPRISE (enterprise.js + /recaptcha/enterprise/anchor),
    // jadi task enterprise DULU. Proxyless karena IP solver beda dari IP proxy kita.
    // URUTAN DARI DATA NYATA (dashboard CapMonster 2026-12-28):
    //   recaptcha (standar)  -> sukses ~22s
    //   recaptcha2e (enterprise) -> sukses ~150s, atau UNSOLVABLE ~180s
    // Standar jauh lebih murah dan cepat, jadi dicoba DULU. Enterprise hanya
    // cadangan kalau standar ditolak.
    const percobaan = [
      { label: 'standar', opts: { taskType: 'RecaptchaV2TaskProxyless' } },
      { label: 'enterprise', opts: { taskType: 'RecaptchaV2EnterpriseTaskProxyless', isEnterprise: true, apiDomain: 'google.com' } }
    ];

    // Captcha yang gagal di-solve JANGAN langsung dianggap akun gagal: ulangi
    // beberapa kali (kuota CapMonster lebih murah daripada akun hangus).
    const maxPercobaan = parseInt(process.env.CAPTCHA_SOLVE_ATTEMPTS || '3', 10);
    for (let putaran = 1; putaran <= maxPercobaan; putaran++) {
      for (const c of percobaan) {
        const hasil = await solveRecaptchaV2(null, halaman, sitekey, index, c.opts);
        if (hasil && hasil.token) {
          clientLog(`registerViaProxy: reCAPTCHA terpecahkan (${c.label}, putaran ${putaran}, token ${String(hasil.token).length} huruf)`, 'success', index);
          return hasil.token;
        }
        const m = String((hasil && hasil.message) || '');
        clientLog(`registerViaProxy: solver ${c.label} putaran ${putaran} gagal (${m || '-'})`, 'warning', index);
        // Sitekey invalid/unsolvable: percuma diulang dengan task yang sama.
        if (m.includes('INVALID_SITEKEY') || m.includes('RECAPTCHA_INVALID_DOMAIN') ||
            m.includes('ERROR_TASK_NOT_SUPPORTED')) {
          clientLog('registerViaProxy: sitekey ditolak solver — berhenti mencoba', 'failed', index);
          return null;
        }
      }
      await sleep(3000 * putaran);
    }

    clientLog(`registerViaProxy: reCAPTCHA gagal setelah ${maxPercobaan} putaran`, 'failed', index);
    return null;
  } catch (e) {
    clientLog(`registerViaProxy: gagal menyelesaikan reCAPTCHA (${e.message.slice(0, 70)})`, 'warning', index);
    return null;
  }
}

async function solveLinkingRecaptcha(page, index, contextLabel = '') {
  const contextText = contextLabel ? ` ${contextLabel}` : '';
  clientLog(`reCAPTCHA detected${contextText}, attempting solve for linking flow...`, 'info', index);

  clientLog('reCAPTCHA detected during linking flow', 'info', index);
  return { status: false, url: page.url() };
}

async function isGoogleReloginRequired(page) {
  const currentUrl = page.url();

  const reloginUrlPatterns = [
    'accounts.google.com/signin',
    'accounts.google.com/v3/signin',
    'signin/identifier',
    'signin/confirmidentifier',
    'signin/challenge/pwd',
    'signinchooser',
    'accountchooser'
  ];

  const hasReloginUrl = reloginUrlPatterns.some((pattern) => currentUrl.includes(pattern));
  if (hasReloginUrl) {
    return true;
  }

  const identifierCount = await page.locator('input#identifierId, input[name="identifier"], input[type="email"]').count();
  const passwordCount = await page.locator('input[type="password"]').count();
  return identifierCount > 0 || passwordCount > 0;
}

async function bypassAccount(page, growtopia_url, email, index, options = {}, secretKey = null) {
  let growLink = null;
  const debugEnabled = process.env.BYPASS_DEBUG === 'true';

  const debugLog = (message) => {
    if (debugEnabled) {
      clientLog(`[bypass-debug] ${message}`, 'info', index);
    }
  };

  const persistToken = async (token) => {
    const saved = await saveTokenToDatabase(email, token, deviceInfo, index, options);
    if (!saved) {
      clientLog('Token captured but database save skipped/failed; returning token to caller anyway', 'warning', index);
    }
    return { status: true, message: 'Token fetched', token };
  };

  const deviceInfo = { ...(options.deviceInfo || {}), email };

  if (deviceInfo.mac && deviceInfo.rid && deviceInfo.wk) {
    const targetUrl = new URL(growtopia_url);
    targetUrl.searchParams.set('mac', deviceInfo.mac);
    targetUrl.searchParams.set('rid', deviceInfo.rid);
    targetUrl.searchParams.set('wk', deviceInfo.wk);
    targetUrl.searchParams.set('email', email);

    clientLog('bypassAccount: visiting generated Google link in authenticated browser', 'info', index);

    const captureHelper = await attachGrowLinkCapture(page, index, debugLog);

    try {
      await page.goto(targetUrl.toString(), {
        waitUntil: 'domcontentloaded',
        timeout: BYPASS_GOTO_TIMEOUT_MS
      });
      await page.waitForLoadState('domcontentloaded', { timeout: BYPASS_NAVIGATION_WAIT_MS }).catch(() => {});
      await sleep(3000);
    } catch (visitError) {
      await captureHelper.cleanup().catch(() => {});
      clientLog(`bypassAccount: generated link visit failed: ${visitError.message}`, 'failed', index);
      return { status: false, message: `generated_link_visit_failed: ${visitError.message}` };
    }

    const callbackUrl = page.url();
    let callbackHost = 'custom-scheme';
    try { callbackHost = new URL(callbackUrl).hostname || callbackHost; } catch (_) {}
    clientLog(`bypassAccount: generated link visited, current host=${callbackHost}`, 'info', index);

    if (callbackUrl.includes('grow://')) {
      growLink = normalizeGrowLink(callbackUrl);
    }

    if (!growLink) {
      const flowResult = await resolveGoogleAuthorization(page, email, secretKey, index, debugLog, captureHelper);

      growLink = captureHelper.getUrl();

      if (!growLink && flowResult.url && flowResult.url.includes('grow://')) {
        growLink = normalizeGrowLink(flowResult.url);
      }

      if (!growLink && !flowResult.reached) {
        await captureHelper.cleanup().catch(() => {});
        return { status: false, message: flowResult.message };
      }
    }

    let directToken = captureHelper.getToken() || null;

    if (!directToken && isGrowtopiaHost(page.url())) {
      const landedUrl = page.url();

      if (landedUrl.includes('/player/growid/logon-name/')) {
        clientLog('bypassAccount: GrowID name registration page detected, completing registration', 'info', index);
        // PENTING: browser di-init LOCAL (USE_PROXY_FOR_GOOGLE_LOGIN=false), jadi submit form
        // via browser = kena limit IP RDP. Submit via HTTP pake bypassProxy (jalur registerViaForm),
        // browser path cuma fallback kalau HTTP gagal.
        let regResult = null;
        if (options.bypassProxy) {
          const httpRegResult = await registerViaProxy(page, deviceInfo, index, debugLog, captureHelper, options.bypassProxy);
          if (httpRegResult) {
            regResult = httpRegResult;
          }
        }
        if (!regResult) {
          regResult = await completeGrowtopiaRegistration(page, deviceInfo, index, debugLog, captureHelper);
        }

        if (!regResult.done) {
          await captureHelper.cleanup().catch(() => {});
          // IP limit -> minta processor ganti proxy + regenerate link (JANGAN dianggap gagal final)
          if (regResult.message === 'ip_limit_need_new_proxy') {
            return { status: false, message: 'ip_limit_need_new_proxy' };
          }
          if (regResult.message === 'proxy_403_need_new_proxy') {
            clientLog('bypassAccount: proxy submit diblokir — akun perlu dicoba dengan proxy lain', 'warning', index);
            return { status: false, message: 'proxy_403_need_new_proxy' };
          }
          if (regResult.message === 'email_already_in_use') {
            clientLog('bypassAccount: email sudah punya GrowID — akun ini tidak perlu registrasi', 'failed', index);
            return { status: false, message: 'email_already_in_use' };
          }
          return { status: false, message: regResult.message };
        }

        directToken = regResult.token || captureHelper.getToken() || null;
        growLink = growLink || regResult.growLink || null;
      } else {
        const htmlLink = await scanPageHtmlForGrowLink(page);
        if (htmlLink) growLink = htmlLink;
        directToken = directToken || (await scanPageForDirectToken(page));
      }
    }

    await captureHelper.cleanup().catch(() => {});

    if (directToken) {
      clientLog('bypassAccount: using direct token from registration validate response', 'success', index);
      return await persistToken(directToken);
    }

    if (growLink) {
      clientLog('bypassAccount: direct token/register flow started after browser visit', 'info', index);
      const ua = await page.evaluate(() => navigator.userAgent).catch(() => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36');
      const result = await getTokenFromLoginLink(growLink, deviceInfo, options.bypassProxy || null, ua, true);
      if (result.token) {
        clientLog('bypassAccount: token fetched/registered successfully', 'success', index);
        return await persistToken(result.token);
      }
      if (result.ipLimit) {
        clientLog('bypassAccount: IP account-creation limit hit, requesting new proxy + link', 'warning', index);
        return { status: false, message: 'ip_limit_need_new_proxy' };
      }
      clientLog(`bypassAccount: direct token/register flow failed: ${result.error}`, 'failed', index);
      return { status: false, message: result.error || 'token_fetch_failed' };
    }

    const growtopiaPageUrl = page.url();
    const finalLooksLikeCallback = growtopiaPageUrl.includes('/google/') || growtopiaPageUrl.includes('token=') || growtopiaPageUrl.includes('info=');

    if (!isGrowtopiaHost(growtopiaPageUrl) || !finalLooksLikeCallback) {
      // Cek dulu: gagal karena IP limit dari validate response? -> minta proxy baru, bukan gagal final
      const validateErr = (captureHelper && typeof captureHelper.getValidateError === 'function' && captureHelper.getValidateError()) || null;
      if (validateErr) {
        const { isIpAccountCreationLimit } = require('./getLoginUrl');
        if (isIpAccountCreationLimit(validateErr)) {
          clientLog('bypassAccount: no token because IP account-creation limit, requesting new proxy + link', 'warning', index);
          return { status: false, message: 'ip_limit_need_new_proxy' };
        }
      }
      // Halaman validate Growtopia yang sudah kedaluwarsa menjawab
      // {"status":"failed","message":"Please try login again."}. Itu bukan
      // kegagalan akun: link-nya basi, cukup minta link baru.
      const bodySementara = await page
        .evaluate(() => (document.body && document.body.innerText) || '')
        .catch(() => '');
      if (/please try login again|try log ?in again/i.test(bodySementara)) {
        clientLog('bypassAccount: halaman validate kedaluwarsa (Please try login again) — minta link baru', 'warning', index);
        return { status: false, message: 'link_expired_need_new_link' };
      }
      return { status: false, message: `registration_completed_but_no_token: ${growtopiaPageUrl}` };
    }

    const growtopiaPageHtml = await page.content().catch(() => '');
    const htmlToken = extractTokenFromJsonText(growtopiaPageHtml);
    if (htmlToken) {
      clientLog('bypassAccount: token extracted from final callback page', 'success', index);
      return await persistToken(htmlToken);
    }

    const ua = await page.evaluate(() => navigator.userAgent).catch(() => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36');
    clientLog('bypassAccount: Growtopia callback page reached; registering/getting token directly', 'info', index);
    const result = await getTokenFromLoginLink(growtopiaPageUrl, deviceInfo, options.bypassProxy || null, ua, true, growtopiaPageHtml);
    if (result.token) {
      clientLog('bypassAccount: token fetched/registered successfully', 'success', index);
      return await persistToken(result.token);
    }
    clientLog(`bypassAccount: token fetch/register failed: ${result.error}`, 'failed', index);
    return { status: false, message: result.error || 'token_fetch_failed' };
  }

  const maxBrowserRetries = 5;
  const maxLinkRetries = 3;
  let browserRetryCount = 0;
  let linkRetryCount = 0;

  while (linkRetryCount < maxLinkRetries) {
    if (options.isCanceled && options.isCanceled()) {
      clientLog("Bypass process canceled by user", "warning", index);
      return { status: false, message: "process_canceled" };
    }

    browserRetryCount = 0;

    while (browserRetryCount < maxBrowserRetries) {
      if (options.isCanceled && options.isCanceled()) {
        clientLog("Bypass process canceled by user", "warning", index);
        return { status: false, message: "process_canceled" };
      }

      const captureHelper = await attachGrowLinkCapture(page, index, debugLog);

      try {
        clientLog(`Navigating to growtopia bypass URL (attempt ${browserRetryCount + 1}/${maxBrowserRetries})...`, 'info', index);
        debugLog(`about to goto: ${growtopia_url}`);

        try {
          await page.goto(growtopia_url, {
            waitUntil: 'domcontentloaded',
            timeout: BYPASS_GOTO_TIMEOUT_MS
          });
        } catch (gotoError) {
          if (gotoError.message && (
            gotoError.message.includes('ERR_SOCKS_CONNECTION_FAILED') ||
            gotoError.message.includes('ERR_PROXY_CONNECTION_FAILED') ||
            gotoError.message.includes('ERR_CONNECTION_REFUSED') ||
            gotoError.message.includes('ERR_CONNECTION_TIMED_OUT')
          )) {
            clientLog(`🔴 Connection failed immediately: ${gotoError.message.slice(0, 100)}`, 'error', index);
            return { status: false, message: "tunnel_connection_failed" };
          }
          throw gotoError;
        }

        await page.waitForLoadState('domcontentloaded', { timeout: BYPASS_NAVIGATION_WAIT_MS }).catch(() => {});

        const pageContent = await page.content();
        debugLog(`after goto url=${page.url()} contentLength=${pageContent.length}`);
        if (pageContent.includes('403 Forbidden')) {
          clientLog(`403 Forbidden detected, retrying browser (attempt ${browserRetryCount + 1}/${maxBrowserRetries})`, 'warning', index);
          browserRetryCount++;
          await sleep(3000);
          continue;
        }

        const flowResult = await resolveGoogleAuthorization(page, email, secretKey, index, debugLog, captureHelper);

        if (!flowResult.reached) {
          if (flowResult.message === 'recaptcha_challenge' ||
              flowResult.message === '2fa_required' ||
              flowResult.message === 'totp_input_not_found' ||
              flowResult.message === 'google_relogin_required' ||
              flowResult.message === 'account_chooser_click_failed' ||
              flowResult.message === 'oauth_button_not_found') {
            return { status: false, message: flowResult.message };
          }
          clientLog(`Google flow incomplete: ${flowResult.message}`, 'warning', index);
        }

        let directToken = captureHelper.getToken();

        if (!directToken && isGrowtopiaHost(page.url()) && page.url().includes('/player/growid/logon-name/')) {
          const regResult = await completeGrowtopiaRegistration(page, deviceInfo, index, debugLog, captureHelper);
          if (regResult.done) {
            directToken = regResult.token || captureHelper.getToken() || null;
            growLink = growLink || regResult.growLink || null;
          }
        }

        await sleep(5000);

        const timeout = 30000;
        const startTime = Date.now();

        while (!growLink && !directToken && Date.now() - startTime < timeout) {
          debugLog(`waiting for growLink elapsed=${Date.now() - startTime}ms page.url()=${page.url()}`);
          captureHelper.captureUrl(page.url(), 'page-url-poll');

          directToken = captureHelper.getToken();
          if (directToken) break;

          if (captureHelper.getUrl()) {
            growLink = captureHelper.getUrl();
            break;
          }

          if (options.isCanceled && options.isCanceled()) {
            clientLog("Bypass process canceled by user", "warning", index);
            return { status: false, message: "process_canceled" };
          }

          const result = await Promise.race([
            captureHelper.captured,
            sleep(1000).then(() => null),
          ]);

          if (result) {
            growLink = result;
          }
        }

        if (directToken) {
          clientLog("Direct token captured; saving to database", "success", index);
          return await persistToken(directToken);
        }

        if (growLink) {
          clientLog("Grow link captured; fetching/registering token", "success", index);
          debugLog(`final growLink=${growLink}`);
          const ua = await page.evaluate(() => navigator.userAgent).catch(() => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36');
          const result = await getTokenFromLoginLink(growLink, deviceInfo, options.bypassProxy || null, ua, true);
          if (result.token) {
            clientLog('bypassAccount: token fetched/registered successfully', 'success', index);
            return await persistToken(result.token);
          }
          clientLog(`bypassAccount: token fetch/register failed: ${result.error}`, 'failed', index);
          return { status: false, message: result.error || 'token_fetch_failed' };
        } else {
          clientLog("Grow link not captured within timeout", "error", index);
          debugLog(`capture timeout reached, last page.url()=${page.url()}`);
          browserRetryCount++;
          if (browserRetryCount < maxBrowserRetries) {
            clientLog(`Retrying browser (attempt ${browserRetryCount + 1}/${maxBrowserRetries})`, 'info', index);
            await sleep(3000);
            continue;
          }
          break;
        }
      } catch (err) {
        if (err.message === 'Task canceled') {
          throw err;
        }

        const isSocksError = err.message && (
          err.message.includes('ERR_SOCKS_CONNECTION_FAILED') ||
          err.message.includes('SOCKS') ||
          err.message.includes('ERR_PROXY_CONNECTION_FAILED') ||
          err.message.includes('ERR_TUNNEL_CONNECTION_FAILED') ||
          err.message.includes('net::ERR_CONNECTION_REFUSED') ||
          err.message.includes('net::ERR_CONNECTION_TIMED_OUT') ||
          err.message.includes('ERR_CONNECTION_RESET')
        );

        if (isSocksError) {
          clientLog(`🔴 Tunnel/Proxy connection failed (attempt ${browserRetryCount + 1}/${maxBrowserRetries})`, 'error', index);
          clientLog(`Error details: ${err.message.slice(0, 150)}`, 'error', index);

          if (browserRetryCount === 0) {
            clientLog('⚠️  This usually means:', 'warning', index);
            clientLog('   1. tunnel.exe crashed or failed to start', 'warning', index);
            clientLog('   2. Proxy server is down or unreachable', 'warning', index);
            clientLog('   3. Proxy credentials are invalid', 'warning', index);
            clientLog('   4. Firewall is blocking SOCKS connection', 'warning', index);
          }

          return { status: false, message: "tunnel_connection_failed" };
        }

        clientLog(`Error in bypassAccount (browser attempt ${browserRetryCount + 1}): ${err.message}`, 'error', index);
        browserRetryCount++;
        if (browserRetryCount < maxBrowserRetries) {
          await sleep(3000);
          continue;
        }
        break;
      } finally {
        if (captureHelper) {
          try {
            const url = captureHelper.getUrl();
            await captureHelper.cleanup();
            if (url && !growLink) {
              growLink = url;
            }
          } catch (e) {}
        }
      }
    }

    if (growLink) {
      const ua = await page.evaluate(() => navigator.userAgent).catch(() => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36');
      const result = await getTokenFromLoginLink(growLink, deviceInfo, options.bypassProxy || null, ua, true);
      if (result.token) {
        return await persistToken(result.token);
      }
      if (result.ipLimit) {
        clientLog('bypassAccount: IP account-creation limit hit (late path), requesting new proxy + link', 'warning', index);
        return { status: false, message: 'ip_limit_need_new_proxy' };
      }
      return { status: false, message: result.error || 'token_fetch_failed' };
    }

    linkRetryCount++;
    if (linkRetryCount < maxLinkRetries) {
      clientLog(`Browser retries exhausted, generating new growtopia link (attempt ${linkRetryCount + 1}/${maxLinkRetries})`, 'warning', index);
      return { status: false, message: "retry_needed_new_link" };
    }
  }

  clientLog("All retries exhausted, bypass failed", "error", index);
  debugLog(`exhausted all retries, final page.url()=${page.url()}`);
  return { status: false, message: "Bypass failed after all retries" };
}

module.exports = bypassAccount;