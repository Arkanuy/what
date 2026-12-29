require("dotenv").config();
const clientLog = require("../utils/clientLog");

const CAPMONSTER_API = process.env.CAPMONSTER_API;
const POLL_INTERVAL_MS = parseInt(process.env.CAPMONSTER_POLL_INTERVAL_MS || "3000", 10);
const MAX_POLL_ATTEMPTS = parseInt(process.env.CAPMONSTER_MAX_POLL_ATTEMPTS || "80", 10);
const MAX_NO_SLOT_POLLS = parseInt(process.env.CAPMONSTER_MAX_NO_SLOT_POLLS || "15", 10);
const CAPMONSTER_BASE_URL = "https://api.capmonster.cloud";

async function getCapmonsterUserAgent() {
  try {
    const res = await fetch("https://capmonster.cloud/api/useragent/actual", {
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ua = (await res.text()).trim();
    if (!ua || ua.startsWith('<')) throw new Error('Invalid user-agent response');
    return ua;
  } catch (err) {
    clientLog(`Failed to fetch CapMonster user-agent: ${err.message}. Using fallback.`, "warning");
    return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";
  }
}

async function createTask(taskPayload, index = 0) {
  if (!CAPMONSTER_API) throw new Error("CAPMONSTER_API is not set in .env");

  const body = { clientKey: CAPMONSTER_API, task: taskPayload };
  const res = await fetch(`${CAPMONSTER_BASE_URL}/createTask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });

  if (!res.ok) throw new Error(`createTask HTTP ${res.status}`);
  const data = await res.json();
  if (data.errorId !== 0) throw new Error(`createTask error: ${data.errorCode}`);

  clientLog(`CapMonster task created. taskId: ${data.taskId}`, "info", index);
  return data.taskId;
}

async function pollTaskResult(taskId, index = 0, options = {}) {
  const maxNoSlotPolls = Math.max(1, parseInt(options.maxNoSlotPolls || MAX_NO_SLOT_POLLS, 10));
  let noSlotCount = 0;

  for (let attempt = 1; attempt <= MAX_POLL_ATTEMPTS; attempt++) {
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));

    let data;
    try {
      const res = await fetch(`${CAPMONSTER_BASE_URL}/getTaskResult`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientKey: CAPMONSTER_API, taskId }),
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) {
        clientLog(`CapMonster poll ${attempt}/${MAX_POLL_ATTEMPTS} - HTTP ${res.status}, retrying`, "warning", index);
        continue;
      }
      data = await res.json();
    } catch (pollErr) {
      clientLog(`CapMonster poll ${attempt}/${MAX_POLL_ATTEMPTS} - network/parse error (${pollErr.message}), retrying`, "warning", index);
      continue;
    }

    if (data.errorId !== 0) {
      if (data.errorCode === "ERROR_NO_SLOT_AVAILABLE") {
        noSlotCount++;
        clientLog(`CapMonster poll ${attempt}/${MAX_POLL_ATTEMPTS} - no slot (${noSlotCount}/${maxNoSlotPolls})`, "warning", index);
        if (noSlotCount >= maxNoSlotPolls) {
          throw new Error(`getTaskResult error: ERROR_NO_SLOT_AVAILABLE (exceeded ${maxNoSlotPolls} times)`);
        }
        continue;
      }
      const ec = String(data.errorCode || "");
      // Sitekey enterprise yang dikirim ke worker standar bisa langsung
      // UNSOLVABLE secara instan. Itu bukan salah konfigurasi kita, jadi
      // beri tahu pemanggil supaya bisa pindah ke task enterprise.
      if (ec.includes("CAPTCHA_UNSOLVABLE") && /_PROXYLESS$/.test(String(options.taskType || ""))) {
        clientLog(`CapMonster: task ${options.taskType} UNSOLVABLE — sitekey mungkin butuh enterprise`, "warning", index);
      }
      if (ec.includes("RECAPTCHA_UNSOLVABLE") || ec.includes("INVALID_SITEKEY") ||
          ec.includes("ERROR_TASK_NOT_SUPPORTED") || ec.includes("RECAPTCHA_INVALID_DOMAIN")) {
        throw new Error(`SOLVER_FATAL:${ec}`);
      }
      throw new Error(`getTaskResult error: ${data.errorCode}`);
    }

    noSlotCount = 0;
    clientLog(`CapMonster poll ${attempt}/${MAX_POLL_ATTEMPTS} - status: ${data.status}`, "info", index);
    if (data.status === "ready") {
      const sol = data.solution || {};
      if (sol.gRecaptchaResponse) return sol;
      // ready tapi tanpa token: perlakukan sebagai belum selesai, jangan sukses palsu
      clientLog(`CapMonster ready TANPA token (attempt ${attempt}) — lanjut polling`, "warning", index);
      continue;
    }
  }

  throw new Error("CapMonster task timed out after max polling attempts.");
}

async function waitForRecaptchaReady(page, index = 0) {
  clientLog("Waiting for reCAPTCHA to fully initialize...", "info", index);

  const maxWait = 20000;
  const interval = 1000;
  const startTime = Date.now();

  while (Date.now() - startTime < maxWait) {
    const frameCount = page.frames().length;
    const hasRecaptchaFrame = page.frames().some(f => f.url().includes("recaptcha"));

    const textareaExists = await page.evaluate(() => {
      return document.querySelectorAll('[name="g-recaptcha-response"]').length > 0;
    }).catch(() => false);

    clientLog(
      `reCAPTCHA ready check: frames=${frameCount}, recaptchaFrame=${hasRecaptchaFrame}, textarea=${textareaExists}`,
      "info", index
    );

    if (hasRecaptchaFrame && textareaExists) {
      await page.waitForTimeout(1500);
      clientLog("reCAPTCHA is ready.", "info", index);
      return true;
    }

    await page.waitForTimeout(interval);
  }

  clientLog("reCAPTCHA did not fully initialize within timeout, proceeding anyway.", "warning", index);
  return false;
}

async function extractDataS(page) {
  return await page.evaluate(() => {
    const el = document.querySelector("[data-s]");
    if (el) {
      const v = el.getAttribute("data-s");
      if (v && v.length > 10) return v;
    }
    for (const iframe of document.querySelectorAll("iframe[src]")) {
      const src = iframe.getAttribute("src") || "";
      if (!src.includes("recaptcha")) continue;
      try {
        const url = new URL(src, location.href);
        const s = url.searchParams.get("s");
        if (s && s.length > 10) return s;
      } catch (_) {
        const m = src.match(/[?&]s=([A-Za-z0-9_\-]{10,})/);
        if (m) return m[1];
      }
    }
    return null;
  }).catch(() => null);
}

async function injectRecaptchaToken(page, token, index = 0) {
  const result = await page.evaluate((tkn) => {
    const log = [];

    const textareas = document.querySelectorAll('[name="g-recaptcha-response"]');
    textareas.forEach((el, i) => {
      el.style.display = "block";
      el.value = tkn;
      log.push(`textarea[${i}] filled`);
    });

    let callbackCount = 0;
    const walk = (obj, depth = 0) => {
      if (depth > 5 || !obj || typeof obj !== "object") return;
      if (typeof obj.callback === "function") {
        try { obj.callback(tkn); callbackCount++; } catch (_) {}
      }
      for (const k of Object.keys(obj)) {
        if (obj[k] && typeof obj[k] === "object" && !Array.isArray(obj[k])) {
          walk(obj[k], depth + 1);
        }
      }
    };

    if (window.___grecaptcha_cfg && window.___grecaptcha_cfg.clients) {
      for (const key of Object.keys(window.___grecaptcha_cfg.clients)) {
        walk(window.___grecaptcha_cfg.clients[key]);
      }
    }

    log.push(`callbacks: ${callbackCount}`);
    return { textareasFound: textareas.length, callbackCount, log };
  }, token);

  clientLog(
    `Token inject: textareas=${result.textareasFound}, callbacks=${result.callbackCount}`,
    "info", index
  );

  return result;
}

async function submitGoogleRecaptchaChallenge(page, index = 0) {
  await page.waitForTimeout(1500);
  const beforeUrl = page.url();

  const submitSelectors = [
    "#submit", "#recaptchaNext",
    'button[jsname="LgbsSe"]',
    'button[type="submit"]',
    'input[type="submit"]',
    'button:has-text("Next")',
    'button:has-text("Berikutnya")',
    'div[role="button"][jsname="LgbsSe"]'
  ];

  for (const selector of submitSelectors) {
    try {
      const loc = page.locator(selector).first();
      if (await loc.count() === 0) continue;
      if (!await loc.isVisible().catch(() => false)) continue;
      const disabled = await loc.evaluate(el =>
        el.disabled || el.getAttribute("aria-disabled") === "true"
      ).catch(() => false);
      if (disabled) {
        clientLog(`Submit button disabled: ${selector}`, "warning", index);
        continue;
      }
      await loc.click({ timeout: 3000 });
      clientLog(`Clicked submit: ${selector}`, "info", index);
      await page.waitForTimeout(3000);
      if (page.url() !== beforeUrl) return true;
    } catch (_) { continue; }
  }

  clientLog("Trying JS form.submit()...", "info", index);
  await page.evaluate(() => {
    for (const form of document.querySelectorAll("form")) {
      try { form.submit(); } catch (_) {}
    }
  });
  await page.waitForTimeout(3000);
  if (page.url() !== beforeUrl) return true;

  await page.keyboard.press("Enter");
  clientLog("Fallback: Enter key", "info", index);
  await page.waitForTimeout(3000);
  return page.url() !== beforeUrl;
}

async function solveRecaptchaV2(page, websiteURL, websiteKey, index = 0, options = {}) {
  try {
    clientLog(`Solving reCAPTCHA v2 for ${websiteURL}`, "info", index);

    const userAgent = options.userAgent || await getCapmonsterUserAgent();
    clientLog(`Using user-agent: ${userAgent.substring(0, 60)}...`, "info", index);

    const resolvedTaskType = options.taskType || "RecaptchaV2TaskProxyless";

    const taskPayload = {
      type: resolvedTaskType,
      websiteURL,
      websiteKey,
      userAgent,
      ...(options.isInvisible && { isInvisible: true }),
      ...(options.isEnterprise && { isEnterprise: true }),
      ...(options.apiDomain && { apiDomain: options.apiDomain }),
      ...(options.cookies && { cookies: options.cookies }),
      ...(options.enterprisePayload && { enterprisePayload: options.enterprisePayload }),
      ...(options.proxyType && {
        proxyType: options.proxyType,
        proxyAddress: options.proxyAddress,
        proxyPort: options.proxyPort,
        proxyLogin: options.proxyLogin,
        proxyPassword: options.proxyPassword
      })
    };

    clientLog(`Task: type=${resolvedTaskType}, enterprise=${options.isEnterprise ? "yes" : "no"}`, "info", index);

    const taskId = await createTask(taskPayload, index);
    const solution = await pollTaskResult(taskId, index, options);
    const token = solution && solution.gRecaptchaResponse;
    if (!token) {
      return { status: false, token: null, message: "token_kosong_dari_solver" };
    }

    clientLog(`Solved. Token: ${token.substring(0, 60)}...`, "info", index);

    if (page) await injectRecaptchaToken(page, token, index);

    return { status: true, token, message: "recaptcha_v2_solved" };
  } catch (err) {
    clientLog(`solveRecaptchaV2 error: ${err.message}`, "err", index);
    return { status: false, token: null, message: err.message };
  }
}

async function solveRecaptchaV3(websiteURL, websiteKey, pageAction = "verify", index = 0, minScore = 0.3) {
  try {
    clientLog(`Solving reCAPTCHA v3 for ${websiteURL} (action: ${pageAction})`, "info", index);
    const userAgent = await getCapmonsterUserAgent();
    const taskPayload = {
      type: "RecaptchaV3TaskProxyless",
      websiteURL, websiteKey, minScore, pageAction, userAgent
    };
    const taskId = await createTask(taskPayload, index);
    const solution = await pollTaskResult(taskId, index);
    const token = solution.gRecaptchaResponse;
    clientLog(`v3 solved. Token: ${token.substring(0, 60)}...`, "info", index);
    return { status: true, token, message: "recaptcha_v3_solved" };
  } catch (err) {
    clientLog(`solveRecaptchaV3 error: ${err.message}`, "err", index);
    return { status: false, token: null, message: err.message };
  }
}

async function solveGoogleRecaptchaChallenge(page, index = 0, solverOptions = {}) {
  try {
    const currentUrl = page.url();
    clientLog(`Solving Google reCAPTCHA challenge at: ${currentUrl}`, "info", index);

    await waitForRecaptchaReady(page, index);

    const isKey = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{30,}$/.test(v.trim());

    let siteKey = null;
    let siteKeySource = "not-found";

    const fromPage = await page.evaluate(() => {
      const isKey = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{30,}$/.test(v.trim());

      const el = document.querySelector("[data-sitekey]");
      if (el) {
        const v = el.getAttribute("data-sitekey");
        if (isKey(v)) return { siteKey: v, source: "data-sitekey" };
      }

      for (const iframe of document.querySelectorAll("iframe[src]")) {
        const src = iframe.getAttribute("src") || "";
        if (!src.includes("recaptcha")) continue;
        try {
          const url = new URL(src, location.href);
          const k = url.searchParams.get("k") || url.searchParams.get("sitekey") || url.searchParams.get("render");
          if (isKey(k)) return { siteKey: k, source: "iframe-src" };
        } catch (_) {
          const m = src.match(/[?&](?:k|sitekey|render)=([A-Za-z0-9_-]{30,})/);
          if (m) return { siteKey: m[1], source: "iframe-src-regex" };
        }
      }
      return null;
    });

    if (fromPage) {
      siteKey = fromPage.siteKey;
      siteKeySource = fromPage.source;
    }

    if (!siteKey) {
      for (const frame of page.frames()) {
        const frameUrl = frame.url();
        if (!frameUrl || !frameUrl.includes("recaptcha")) continue;
        try {
          const url = new URL(frameUrl);
          const k = url.searchParams.get("k") || url.searchParams.get("sitekey") || url.searchParams.get("render");
          if (isKey(k)) { siteKey = k; siteKeySource = "playwright-frame"; break; }
        } catch (_) {
          const m = frameUrl.match(/[?&](?:k|sitekey|render)=([A-Za-z0-9_-]{30,})/);
          if (m) { siteKey = m[1]; siteKeySource = "playwright-frame-regex"; break; }
        }
      }
    }

    if (!siteKey) {
      clientLog(`Sitekey not found. Frames: ${page.frames().length}`, "warning", index);
      return { status: false, message: "recaptcha_sitekey_not_found" };
    }

    clientLog(`Sitekey (${siteKeySource}): ${siteKey}`, "info", index);

    const dataS = await extractDataS(page);
    clientLog(`data-s: ${dataS ? dataS.substring(0, 40) + "..." : "not found"}`, "info", index);

    const enterprisePayload = dataS ? { s: dataS } : undefined;

    const taskAttempts = [
      {
        label: "v2_enterprise_proxyless",
        options: {
          taskType: "RecaptchaV2EnterpriseTaskProxyless",
          isEnterprise: true,
          apiDomain: "google.com",
          maxNoSlotPolls: 15,
          ...(enterprisePayload && { enterprisePayload }),
          ...solverOptions
        }
      },
      {
        label: "v2_proxyless_standard",
        options: {
          taskType: "RecaptchaV2TaskProxyless",
          isEnterprise: false,
          apiDomain: "google.com",
          maxNoSlotPolls: 15,
          ...(enterprisePayload && { enterprisePayload }),
          ...solverOptions
        }
      }
    ];

    clientLog(`Strategy: ${taskAttempts.map(a => a.label).join(" -> ")}`, "info", index);

    let result = null;
    for (const attempt of taskAttempts) {
      clientLog(`Trying: ${attempt.label}`, "info", index);
      result = await solveRecaptchaV2(page, currentUrl, siteKey, index, attempt.options);
      if (result.status) { clientLog(`Succeeded: ${attempt.label}`, "info", index); break; }
      clientLog(`Failed: ${attempt.label} (${result.message})`, "warning", index);
    }

    if (!result?.status) {
      return { status: false, message: `recaptcha_solve_failed: ${result?.message || "unknown"}` };
    }

    const submitted = await submitGoogleRecaptchaChallenge(page, index);
    clientLog(
      submitted ? "Challenge submitted, URL changed." : "Submit attempted, URL unchanged (non-fatal).",
      submitted ? "info" : "warning", index
    );

    return { status: true, token: result.token, message: "google_recaptcha_challenge_solved" };
  } catch (err) {
    clientLog(`solveGoogleRecaptchaChallenge error: ${err.message}`, "err", index);
    return { status: false, message: err.message };
  }
}

/**
 * Apakah auto-solve captcha diizinkan? Default: ya, selama CAPMONSTER_API ada.
 * Bisa dipaksa mati lewat CAPTCHA_AUTOSOLVE=false atau setelan per proses di
 * utils/captchaPref.js.
 */
function autoSolveDiizinkan() {
  if (!CAPMONSTER_API) return false;
  if (String(process.env.CAPTCHA_AUTOSOLVE || 'true').toLowerCase() === 'false') return false;
  try {
    const { isAutoSolveCaptchaEnabled } = require('../utils/captchaPref');
    const v = isAutoSolveCaptchaEnabled();
    return typeof v === 'boolean' ? v : true;
  } catch (_) {
    return true;
  }
}

module.exports = {
  getCapmonsterUserAgent,
  solveRecaptchaV2,
  solveRecaptchaV3,
  solveGoogleRecaptchaChallenge,
  injectRecaptchaToken,
  extractDataS,
  createTask,
  autoSolveDiizinkan,
  pollTaskResult
};