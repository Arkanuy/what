const BrowserInit = require("../helpers/initBrowser");
const { insertOrUpdate, checkEmailExists } = require("./database");
const login = require("./loginGoogle");
const checkConnection = require("./check_connection");
require("dotenv").config();
const fs = require('fs').promises;
const path = require('path');
const { loginPacket, getLoginLink } = require('./getLoginUrl');
const sleep = require('../helpers/sleep');
const bypassAccount = require('./bypassAccount');
const clientLog = require("./clientLog");
const { execFile } = require('child_process');

const MAX_ACTIVE_BROWSERS = Math.max(1, parseInt(process.env.MAX_ACTIVE_BROWSERS || '12', 10));
const BROWSER_SLOT_QUEUE_TIMEOUT_MS = Math.max(30000, parseInt(process.env.BROWSER_SLOT_QUEUE_TIMEOUT_MS || '240000', 10));
let activeBrowserSlots = 0;
const browserSlotWaiters = [];

function releaseActiveBrowserSlot() {
  activeBrowserSlots = Math.max(0, activeBrowserSlots - 1);
  if (browserSlotWaiters.length > 0 && activeBrowserSlots < MAX_ACTIVE_BROWSERS) {
    const next = browserSlotWaiters.shift();
    activeBrowserSlots += 1;
    next();
  }
}

async function acquireActiveBrowserSlot(index, processorId, phaseLabel = 'browser') {
  if (activeBrowserSlots < MAX_ACTIVE_BROWSERS) {
    activeBrowserSlots += 1;
    clientLog(`[${processorId}] Browser slot acquired for ${phaseLabel} (${activeBrowserSlots}/${MAX_ACTIVE_BROWSERS})`, 'info', index);
    return;
  }

  clientLog(`[${processorId}] Browser slots full (${activeBrowserSlots}/${MAX_ACTIVE_BROWSERS}), waiting for ${phaseLabel}...`, 'warning', index);

  await new Promise((resolve, reject) => {
    let settled = false;
    let resolver;

    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      const queueIdx = browserSlotWaiters.indexOf(resolver);
      if (queueIdx >= 0) browserSlotWaiters.splice(queueIdx, 1);
      reject(new Error(`Browser slot wait timeout - exceeded ${BROWSER_SLOT_QUEUE_TIMEOUT_MS}ms`));
    }, BROWSER_SLOT_QUEUE_TIMEOUT_MS);

    resolver = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve();
    };

    browserSlotWaiters.push(resolver);
  });

  clientLog(`[${processorId}] Browser slot acquired for ${phaseLabel} (${activeBrowserSlots}/${MAX_ACTIVE_BROWSERS})`, 'info', index);
}

function releaseBrowserSlotIfHeld(browserInit, index, processorId) {
  if (!browserInit || !browserInit.__activeBrowserSlotHeld) return;
  browserInit.__activeBrowserSlotHeld = false;
  releaseActiveBrowserSlot();
  clientLog(`[${processorId}] Browser slot released (${activeBrowserSlots}/${MAX_ACTIVE_BROWSERS})`, 'info', index);
}

function forceKillProcessTree(pid) {
  return new Promise((resolve) => {
    if (!pid || Number.isNaN(Number(pid))) {
      resolve(false);
      return;
    }

    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], (err) => {
        resolve(!err);
      });
      return;
    }

    try {
      process.kill(pid, 'SIGKILL');
      resolve(true);
    } catch (_) {
      resolve(false);
    }
  });
}

async function closeBrowserSafely(browserInit, options, name = 'browser') {
  if (!browserInit) return;
  const processorId = options.processorId || 'unknown';
  const logIndex = options.threadIndex || 0;
  
  if (options.unregisterBrowser && browserInit.browser) {
    try {
      options.unregisterBrowser(browserInit.browser);
    } catch (e) {
    }
  }
  
  try {
    await browserInit.close();
  } finally {
    releaseBrowserSlotIfHeld(browserInit, logIndex, processorId);
  }
}

async function waitForPageStability(page, timeout = 10000, options) {
  if (options.isCanceled && options.isCanceled()) {
    throw new Error('Task canceled');
  }
  let lastUrl = page.url();
  let stableCount = 0;
  const requiredStableChecks = 3;
  const startTime = Date.now();
  
  while (Date.now() - startTime < timeout) {
    if (options.isCanceled && options.isCanceled()) {
      throw new Error('Task canceled');
    }
    await page.waitForTimeout(1000);
    
    if (page.isClosed()) {
      throw new Error("Page was closed during stability wait");
    }
    
    const currentUrl = page.url();
    
    if (currentUrl === lastUrl) {
      stableCount++;
      if (stableCount >= requiredStableChecks) {
        return currentUrl;
      }
    } else {
      stableCount = 0;
      lastUrl = currentUrl;
    }
  }
  
  return page.url();
}

async function clearAndType(page, selector, value, delay = 80) {
  await page.waitForSelector(selector, { timeout: 5000 });
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) el.value = '';
  }, selector);
  await page.type(selector, value, { delay });
}

async function fillEmailWithFallbackSelectors(page, value) {
  const selectors = [
    'input#identifierId',
    'input[name="identifier"]',
    'input[type="email"]',
    'input[autocomplete*="username"]'
  ];

  for (const selector of selectors) {
    try {
      await clearAndType(page, selector, value, 70);
      return true;
    } catch (_) {
    }
  }

  return false;
}

async function clickNextButton(page) {
  const selectors = [
    '#identifierNext button',
    '#passwordNext button',
    'button[type="submit"]',
    'button[jsname="LgbsSe"]'
  ];

  for (const selector of selectors) {
    const button = await page.$(selector);
    if (!button) continue;
    try {
      await button.click();
      return true;
    } catch (_) {}
  }

  return false;
}

function isRobotVerificationUrl(url) {
  const lower = String(url || '').toLowerCase();
  return lower.includes('/challenge/ipp/verify') ||
         lower.includes('/sorry/');
}

async function isGoogleSignInPrompt(page) {
  const currentUrl = page.url().toLowerCase();
  const reloginUrlPatterns = [
    'accounts.google.com/signin',
    'accounts.google.com/v3/signin',
    'signin/identifier',
    'signin/confirmidentifier',
    'signinchooser',
    'accountchooser'
  ];

  if (reloginUrlPatterns.some((pattern) => currentUrl.includes(pattern))) {
    return true;
  }

  const identifierCount = await page.locator('input#identifierId, input[name="identifier"], input[type="email"]').count();
  return identifierCount > 0;
}

async function ensurePasswordChangeForm(page, email, currentPassword, recoveryEmail, index, processorId, options) {
  const timeoutMs = 35000;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (options.isCanceled && options.isCanceled()) {
      throw new Error('Task canceled');
    }

    if (page.isClosed()) {
      return { ok: false, message: 'Password change page closed unexpectedly' };
    }

    const url = page.url();
    const lowerUrl = url.toLowerCase();

    if (lowerUrl.includes('challenge/recaptcha')) {
      clientLog(`[${processorId}] reCAPTCHA detected before password form`, 'failed', index);
      return { ok: false, message: 'recaptcha_challenge_during_password_change' };
    }

    if (isRobotVerificationUrl(lowerUrl)) {
      return { ok: false, message: `robot_verification_required (${url})` };
    }

    const hasNewPasswordInput = await page.$('input[name="password"]');
    const hasConfirmationInput = await page.$('input[name="confirmation_password"]');
    if (hasNewPasswordInput && hasConfirmationInput) {
      return { ok: true };
    }

    if (lowerUrl.includes('myaccount.google.com/intro/security')) {
      clientLog(`[${processorId}] Password flow on intro/security, triggering sign-in`, 'info', index);

      let clickedSignIn = false;
      const signInSelectors = [
        'a[jsname="hSRGPd"]',
        'a[href*="ServiceLogin"]',
        'a[href*="continue=https://myaccount.google.com/intro/security"]'
      ];

      for (const selector of signInSelectors) {
        try {
          const node = await page.$(selector);
          if (!node) continue;
          await node.click();
          clickedSignIn = true;
          break;
        } catch (_) {}
      }

      if (!clickedSignIn) {
        await page.goto('https://accounts.google.com/signin?hl=id', {
          waitUntil: 'domcontentloaded',
          timeout: 20000
        }).catch(() => {});
      }

      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1200);
      continue;
    }

    if (lowerUrl.includes('confirmidentifier') || lowerUrl.includes('/signin/identifier')) {
      clientLog(`[${processorId}] Password flow on confirmidentifier, re-entering email`, 'info', index);
      const filled = await fillEmailWithFallbackSelectors(page, email);
      if (!filled) {
        return { ok: false, message: 'confirmidentifier_email_input_not_found' };
      }
      const clicked = await clickNextButton(page);
      if (!clicked) return { ok: false, message: 'confirmidentifier_next_button_not_found' };
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1200);
      continue;
    }

    if (lowerUrl.includes('recoveryidentifier')) {
      if (!recoveryEmail) {
        return { ok: false, message: 'recovery_identifier_required_no_recovery_email' };
      }

      clientLog(`[${processorId}] Password flow on recoveryidentifier, submitting recovery email`, 'info', index);
      const filled = await fillEmailWithFallbackSelectors(page, recoveryEmail);
      if (!filled) {
        return { ok: false, message: 'recoveryidentifier_email_input_not_found' };
      }
      const clicked = await clickNextButton(page);
      if (!clicked) return { ok: false, message: 'recoveryidentifier_next_button_not_found' };
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1200);
      continue;
    }

    if (hasNewPasswordInput && !hasConfirmationInput) {
      clientLog(`[${processorId}] Password flow asks current password, submitting current password`, 'info', index);
      await clearAndType(page, 'input[name="password"]', currentPassword, 70);
      const clicked = await clickNextButton(page);
      if (!clicked) {
        return { ok: false, message: 'current_password_submit_button_not_found' };
      }
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1500);
      continue;
    }

    await page.waitForTimeout(800);
  }

  return { ok: false, message: 'timeout_waiting_password_change_form' };
}

async function changePassword(page, email, currentPassword, recoveryEmail, newPassword, index, processorId, options, backupCode1 = null, backupCode2 = null, secretKey = null, twoFactorUrl = null) {
  if (options.isCanceled && options.isCanceled()) {
    throw new Error('Task canceled');
  }
  let retryCount = 0;
  const maxRetries = 3;
  let modifiedPassword = newPassword;
  const startTime = Date.now();
  const maxPasswordChangeTime = 120000;

  while (retryCount < maxRetries) {
    if (Date.now() - startTime > maxPasswordChangeTime) {
      clientLog(`[${processorId}] Password change timed out after ${maxPasswordChangeTime/1000} seconds`, 'err', index);
      return { success: false, message: 'Password change timed out' };
    }
    
    if (options.isCanceled && options.isCanceled()) {
      throw new Error('Task canceled');
    }
    try {
      clientLog(`[${processorId}] Attempting to change password (attempt ${retryCount + 1}/${maxRetries})`, 'info', index);
      
      await page.goto('https://myaccount.google.com/signinoptions/password?hl=id', { 
        waitUntil: 'domcontentloaded', 
        timeout: 30000 
      });

      let currentUrlBeforeForm = page.url().toLowerCase();
      if (currentUrlBeforeForm.includes('confirmidentifier') || currentUrlBeforeForm.includes('recoveryidentifier')) {
        clientLog(`[${processorId}] Redirected to identifier verification during password change, attempting re-login`, 'warning', index);

        const reloginResult = await login(
          page,
          email,
          currentPassword,
          recoveryEmail || '',
          index,
          backupCode1,
          backupCode2,
          secretKey,
          options.isCanceled || null,
          twoFactorUrl
        );

        if (!reloginResult.status) {
          clientLog(`[${processorId}] Re-login failed in password flow: ${reloginResult.message}`, 'err', index);
          if (reloginResult.message.includes('challenge') || reloginResult.message.includes('backup_code') || reloginResult.message.includes('otp_required')) {
            return { success: false, message: `password_change_relogin_failed:${reloginResult.message}` };
          }
          if (retryCount < maxRetries - 1) {
            retryCount++;
            await page.waitForTimeout(3500);
            continue;
          }
          return { success: false, message: `password_change_relogin_failed:${reloginResult.message}` };
        }

        await page.goto('https://myaccount.google.com/signinoptions/password?hl=id', {
          waitUntil: 'domcontentloaded',
          timeout: 30000
        });
      }

      const flowReady = await ensurePasswordChangeForm(page, email, currentPassword, recoveryEmail, index, processorId, options);
      if (!flowReady.ok) {
        clientLog(`[${processorId}] Password flow precheck failed: ${flowReady.message}`, 'warning', index);

        if (flowReady.message.includes('robot_verification_required')) {
          return { success: false, message: flowReady.message };
        }
        if (retryCount < maxRetries - 1) {
          retryCount++;
          await page.waitForTimeout(3500);
          continue;
        }
        return { success: false, message: flowReady.message };
      }
      
      if (options.isCanceled && options.isCanceled()) {
        throw new Error('Task canceled');
      }
      await clearAndType(page, 'input[name="password"]', modifiedPassword, 100);
      
      if (options.isCanceled && options.isCanceled()) {
        throw new Error('Task canceled');
      }
      await clearAndType(page, 'input[name="confirmation_password"]', modifiedPassword, 100);
      
      if (options.isCanceled && options.isCanceled()) {
        throw new Error('Task canceled');
      }
      await page.waitForSelector('button[type="submit"]', { timeout: 5000 });
      await page.click('button[type="submit"]');
      
      try {
        await page.waitForSelector('div[role="dialog"] button[data-mdc-dialog-action="ok"]', { timeout: 5000 });
        await page.evaluate(() => {
          const button = document.querySelector('div[role="dialog"] button[data-mdc-dialog-action="ok"]');
          if (button) button.click();
        });
        await page.waitForNavigation({ waitUntil: 'networkidle', timeout: 10000 });
      } catch (e) {
      }
      
      const startTime = Date.now();
      let successFound = false;
      const checkTimeout = 8000;
      
      while (Date.now() - startTime < checkTimeout && !successFound) {
        if (options.isCanceled && options.isCanceled()) {
          throw new Error('Task canceled');
        }
        if (page.isClosed()) {
          throw new Error("Page was closed during password change verification");
        }
        
        const currentUrl = page.url();
        
        if (currentUrl.includes('security-checkup-welcome') || 
            currentUrl.includes('signinoptions/password/done')) {
          successFound = true;
          break;
        }
        
        const hasSuccessMessage = await page.evaluate(() => {
          const xpath = '//div[contains(text(), "Password changed successfully")] | //div[contains(text(), "Sandi berhasil diubah")]';
          return document.evaluate(xpath, document, null, XPathResult.ANY_TYPE, null).iterateNext() !== null;
        });
        if (hasSuccessMessage) {
          successFound = true;
          break;
        }
        
        await page.waitForTimeout(300);
      }
      
      if (successFound) {
        clientLog(`[${processorId}] Password successfully changed`, 'success', index);
        return { success: true, message: 'Password successfully changed' };
      }
      
      const currentUrl = page.url();

      if (isRobotVerificationUrl(currentUrl)) {
        return { success: false, message: `robot_verification_required (${currentUrl})` };
      }
      
      if (currentUrl.includes('signinoptions/password') && !currentUrl.includes('done')) {
        const errorText = await page.evaluate(() => {
          const errorElements = document.querySelectorAll('p[role="alert"]');
          if (errorElements.length > 0) {
            return errorElements[0].textContent.trim();
          }
          return null;
        });
        if (errorText) {
          clientLog(`[${processorId}] Password change failed: ${errorText}`, 'err', index);
          if (errorText.includes('Anda sudah menggunakan sandi ini baru-baru ini') && retryCount < maxRetries - 1) {
            modifiedPassword = `${newPassword}_${retryCount + 1}`;
            retryCount++;
            await page.waitForTimeout(3000);
            continue;
          }
          return { success: false, message: `Password change failed: ${errorText}` };
        }
        
        clientLog(`[${processorId}] Password change failed - no specific error detected`, 'err', index);
        if (retryCount < maxRetries - 1) {
          retryCount++;
          await page.waitForTimeout(3000);
          continue;
        }
        
        return { success: false, message: 'Password change failed - still on password page' };
      }
      
      clientLog(`[${processorId}] Password successfully changed`, 'success', index);
      return { success: true, message: 'Password successfully changed' };
      
    } catch (e) {
      if (e.message === 'Task canceled') {
        throw e;
      }
      clientLog(`[${processorId}] Password change error (attempt ${retryCount + 1}): ${e.message}`, 'err', index);
      
      if (retryCount < maxRetries - 1) {
        retryCount++;
        await page.waitForTimeout(5000);
        continue;
      }
      
      return { success: false, message: `Password change error: ${e.message}` };
    }
  }
}

async function generateGrowtopiaLink(proxyList, currentProxyIndex, index, processorId, options, fixedProxy = null) {
  if (options.isCanceled && options.isCanceled()) {
    throw new Error('Task canceled');
  }
  const maxLinkAttempts = parseInt(process.env.LINK_MAX_ATTEMPTS || '20', 10);
  let linkAttempts = 0;
  let growtopia_link = null;
  let deviceInfo = null;
  const startTime = Date.now();
  // Naikkan seiring jumlah percobaan: 20 x 30s tidak muat di 120s.
  const overallTimeout = Math.max(120000, maxLinkAttempts * 30000);
  
  const useProxyForLoginLink = process.env.USE_PROXY_FOR_LOGIN_LINK === 'true';
  const usingFixedProxy = !!fixedProxy;
  
  while (growtopia_link == null && linkAttempts < maxLinkAttempts) {
    if (options.isCanceled && options.isCanceled()) {
      throw new Error('Task canceled');
    }
    
    if (Date.now() - startTime > overallTimeout) {
      throw new Error(`Link generation timed out after ${overallTimeout/1000} seconds`);
    }
    
    // Proxy ROTASI untuk link generation. Dulu `fixedProxy` dipakai terus,
    // sehingga proxy yang kena 403 dipakai 8 kali -> "Failed to generate
    // growtopia link after 8 attempts". Sekarang selalu ambil dari pool.
    const currentProxy = useProxyForLoginLink && proxyList.length > 0
      ? proxyList[currentProxyIndex % proxyList.length]
      : (usingFixedProxy ? fixedProxy : null);
    
    try {
      const proxyInfo = currentProxy ? `${currentProxy.ip}:${currentProxy.port}` : 'local network';
      clientLog(`[${processorId}] Generating growtopia link attempt ${linkAttempts + 1}/${maxLinkAttempts} with ${proxyInfo} (USE_PROXY_FOR_LOGIN_LINK: ${useProxyForLoginLink})`, 'info', index);
      
      const linkTimeout = new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Single link generation timeout')), 30000)
      );
      
      const linkGenResult = await Promise.race([
        (async () => {
          const [body, mac, rid, wk] = await loginPacket(currentProxy);
          const link = await getLoginLink(body, currentProxy);
          // mac/rid/wk dipakai saat menyimpan token; nilai ini juga yang
          // menentukan clientData saat refresh nanti.
          return { link, mac, rid, wk };
        })(),
        linkTimeout
      ]);
      
      growtopia_link = linkGenResult.link;
      deviceInfo = { mac: linkGenResult.mac, rid: linkGenResult.rid, wk: linkGenResult.wk };
      
      if (!growtopia_link) {
        linkAttempts++;
        if (proxyList.length > 0) {
          currentProxyIndex++;
          clientLog(`[${processorId}] No growtopia link generated, switching to next proxy (${currentProxyIndex % proxyList.length})`, 'warning', index);
        } else {
          clientLog(`[${processorId}] No growtopia link generated, retrying with the same proxy`, 'warning', index);
        }
        await sleep(linkAttempts >= 3 ? 5000 : 3000);
        continue;
      }
      
      clientLog(`[${processorId}] Growtopia link generated successfully!`, 'success', index);
      break;
    } catch (linkError) {
      if (linkError.message === 'Task canceled') {
        throw linkError;
      }
      linkAttempts++;
      clientLog(`[${processorId}] Link generation attempt ${linkAttempts} failed: ${linkError.message}`, 'warning', index);
      if (proxyList.length > 0) {
        currentProxyIndex++;
        clientLog(`[${processorId}] Proxy error (${linkError.message.slice(0, 40)}), switching to next proxy (new index: ${currentProxyIndex})`, 'info', index);
      } else {
        clientLog(`[${processorId}] Retrying link generation with the same proxy due to fixed proxy mode`, 'info', index);
      }
      await sleep(linkAttempts >= 3 ? 5000 : 3000);
      
      if (linkAttempts >= maxLinkAttempts) {
        throw new Error(`Failed to generate growtopia link after ${maxLinkAttempts} attempts`);
      }
    }
  }
  
  if (!growtopia_link) {
    throw new Error(`Could not generate growtopia link after ${maxLinkAttempts} attempts`);
  }
  
  return { growtopia_link, currentProxyIndex, deviceInfo };
}

async function process_account_with_timeout(email, password, proxyList, index = 0, maxRetries = 5, options = {}, backupCode1 = null, backupCode2 = null, recoveryEmail = null, secretKey = null, twoFactorUrl = null) {
  const processorId = options.processorId || 'unknown';
  const overallTimeout = options.overallTimeout || 600000;
  
  const heartbeatInterval = setInterval(() => {
    clientLog(`[${processorId}] Heartbeat: Still processing ${email}...`, 'info', index);
  }, 30000);
  
  try {
    const timeoutPromise = new Promise((_, reject) => 
      setTimeout(() => reject(new Error('Overall process timeout - exceeded maximum processing time')), overallTimeout)
    );
    
    const result = await Promise.race([
      process_account_internal(email, password, proxyList, index, maxRetries, options, backupCode1, backupCode2, recoveryEmail, secretKey, twoFactorUrl),
      timeoutPromise
    ]);
    
    return result;
  } catch (error) {
    if (error.message.includes('Overall process timeout')) {
      clientLog(`[${processorId}] ⏱️ Process timed out after ${overallTimeout/1000} seconds for ${email}`, 'err', index);
    }
    throw error;
  } finally {
    clearInterval(heartbeatInterval);
  }
}

async function process_account_internal(email, password, proxyList, index = 0, maxRetries = 5, options = {}, backupCode1 = null, backupCode2 = null, recoveryEmail = null, secretKey = null, twoFactorUrl = null) {
  if (options.isCanceled && options.isCanceled()) {
    throw new Error('Task canceled');
  }
  
  const processorId = options.processorId || 'unknown';
  
  const emailExists = await checkEmailExists(email);
  if (emailExists) {
    clientLog(`[${processorId}] ⏭️ Account ${email} already exists in database, skipping...`, 'warning', index);
    return { status: false, message: "already_in_database" };
  }
  
  if (recoveryEmail) {
    clientLog(`[${processorId}] 📧 Recovery email available: ${recoveryEmail}`, 'info', index);
  }
  
  const profileDir = path.join(__dirname, '..', 'profiles', email.replace(/[^a-z0-9]/gi, '_'));
  let browserInitLocal = null;
  let browserInitProxy = null;
  let browserInitLocalPassword = null;
  
  const allTrackedBrowsers = [];
  const trackBrowser = (browser) => {
    if (browser && !allTrackedBrowsers.includes(browser)) {
      allTrackedBrowsers.push(browser);
      clientLog(`[${processorId}] 🔍 Browser tracked (total: ${allTrackedBrowsers.length})`, 'info', index);
    }
  };

  const browserInitTimeoutMs = Math.max(
    90000,
    parseInt(process.env.BROWSER_INIT_TIMEOUT_MS || '180000', 10)
  );
  const untrackBrowser = (browser) => {
    const idx = allTrackedBrowsers.indexOf(browser);
    if (idx >= 0) {
      allTrackedBrowsers.splice(idx, 1);
      clientLog(`[${processorId}] 🔍 Browser untracked (remaining: ${allTrackedBrowsers.length})`, 'info', index);
    }
  };
  
  try {
    let retryCount = 0;
    const shouldCheckConnection = process.env.CHECK_CONNECTION === 'true';
    let skipConnectionCheck = !shouldCheckConnection || options.force_bypass;
    
    clientLog(`[${processorId}] Connection check: ${skipConnectionCheck ? 'DISABLED' : 'ENABLED'} (CHECK_CONNECTION=${process.env.CHECK_CONNECTION})`, 'info', index);
    
    let currentProxyIndex = index;
    
    const useProxyForGoogleLogin = process.env.USE_PROXY_FOR_GOOGLE_LOGIN === 'true';
    const useProxyForBrowser = process.env.USE_PROXY_FOR_BROWSER === 'true';
    const useProxyForLoginLink = process.env.USE_PROXY_FOR_LOGIN_LINK === 'true';
    const useSameProxyForFullFlow = process.env.USE_SAME_PROXY_FOR_FULL_FLOW !== 'false';
    // Unified mode = proxy YANG SAMA dipakai di tahap yang memang mengaktifkan
    // proxy; bukan berarti semua tahap ikut memakai proxy. Dulu satu flag true
    // membuat login Google + bypass ikut lewat proxy walau flag-nya false.
    // Sekarang: unified hanya soal "pakai proxy yang sama", pilihan tahap tetap
    // mengikuti flag masing-masing.
    const adaTahapBerproxy = useProxyForGoogleLogin || useProxyForLoginLink || useProxyForBrowser;
    const shouldUseUnifiedProxy = useSameProxyForFullFlow && adaTahapBerproxy;
    
    if (useProxyForGoogleLogin !== useProxyForBrowser) {
      clientLog(`[${processorId}] ⚠️  WARNING: Using different networks (Google: ${useProxyForGoogleLogin ? 'proxy' : 'local'}, Bypass: ${useProxyForBrowser ? 'proxy' : 'local'}) may trigger Google security challenge!`, 'warning', index);
      clientLog(`[${processorId}] ⚠️  RECOMMENDED: Use SAME network for both (all true or all false)`, 'warning', index);
    }

    while (retryCount < maxRetries) {
      if (options.isCanceled && options.isCanceled()) {
        throw new Error('Task canceled');
      }
      const proxy = proxyList.length > 0 ? proxyList[currentProxyIndex % proxyList.length] : null;
      // Tiap tahap hanya memakai proxy kalau flag-nya sendiri true.
      // `flowProxy` tetap dipakai untuk menjaga proxy yang SAMA antar tahap.
      const flowProxy = adaTahapBerproxy ? proxy : null;
      const googleLoginProxy = useProxyForGoogleLogin ? flowProxy : null;
      const loginLinkProxy = useProxyForLoginLink ? flowProxy : null;
      const bypassFlowProxy = useProxyForBrowser ? flowProxy : null;
      
      try {
        const googleLoginProxyInfo = googleLoginProxy ? `with proxy ${googleLoginProxy.ip}:${googleLoginProxy.port}` : 'with local network';
        const bypassProxyInfo = bypassFlowProxy ? `with proxy ${bypassFlowProxy.ip}:${bypassFlowProxy.port}` : 'with local network';
        const loginLinkProxyInfo = loginLinkProxy ? `with proxy ${loginLinkProxy.ip}:${loginLinkProxy.port}` : 'with local network';
        clientLog(`[${processorId}] Processing account attempt ${retryCount + 1}/${maxRetries} | Google Login: ${googleLoginProxyInfo} | Growtopia Bypass: ${bypassProxyInfo}`, 'info', index);
        clientLog(`[${processorId}] Link Generation: ${loginLinkProxyInfo} | Unified Proxy Mode: ${shouldUseUnifiedProxy ? 'ENABLED' : 'DISABLED'}`, 'info', index);
        
        if (options.isCanceled && options.isCanceled()) {
          throw new Error('Task canceled');
        }
        
        clientLog(`[${processorId}] Initializing browser for Google login ${googleLoginProxyInfo}...`, 'info', index);
        await acquireActiveBrowserSlot(index, processorId, 'google login');
        browserInitLocal = new BrowserInit(googleLoginProxy, index, email, googleLoginProxy !== null, false);
        browserInitLocal.__activeBrowserSlotHeld = true;
        
        const initTimeout = new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Browser init timeout - exceeded ${browserInitTimeoutMs}ms`)), browserInitTimeoutMs)
        );
        
        clientLog(`[${processorId}] Initializing browser...`, 'info', index);
        const successLocal = await Promise.race([
          browserInitLocal.initBrowser(),
          initTimeout
        ]);
        clientLog(`[${processorId}] Browser initialized successfully`, 'info', index);
        
        if (!successLocal || !browserInitLocal.page) {
          throw new Error("Browser initialization failed or page not available");
        }

        if (options.registerBrowser && browserInitLocal.browser) {
          options.registerBrowser(browserInitLocal.browser);
        }
        trackBrowser(browserInitLocal.browser);

        const pageLocal = browserInitLocal.page;
        
        if (options.isCanceled && options.isCanceled()) {
          throw new Error('Task canceled');
        }
        
        clientLog(`[${processorId}] Starting login process...`, 'info', index);
        let loginTimer = null;
        let loginResult;
        try {
          const loginTimeout = new Promise((_, reject) => {
            loginTimer = setTimeout(() => reject(new Error('Login timeout after 2 minutes')), 120000);
          });
          loginResult = await Promise.race([
            login(pageLocal, email, password, recoveryEmail || "", index, backupCode1, backupCode2, secretKey, options.isCanceled || null, twoFactorUrl),
            loginTimeout
          ]);
        } finally {
          if (loginTimer) clearTimeout(loginTimer);
        }
        clientLog(`[${processorId}] Login completed with status: ${loginResult.status}, message: ${loginResult.message}`, 'info', index);
        
        if (loginResult.message === "process_canceled") {
          clientLog(`[${processorId}] Login canceled by user`, 'warning', index);
          untrackBrowser(browserInitLocal?.browser);
          if (options.unregisterBrowser && browserInitLocal?.browser) {
            try {
              options.unregisterBrowser(browserInitLocal.browser);
            } catch (e) {
            }
          }
          await closeBrowserSafely(browserInitLocal, options, 'local browser');
          browserInitLocal = null;
          return { status: false, message: "process_canceled", category: 'canceled' };
        }
        
        if (!loginResult.status) {
          clientLog(`[${processorId}] DEBUG: Login failed, checking if it's a non-retriable challenge...`, 'info', index);
          
          if (loginResult.message.includes("otp_required") || 
              loginResult.message.includes("2fa_required") ||
              loginResult.message.includes("authenticator_option_not_found") ||
              loginResult.message.includes("challenge_login") ||
              loginResult.message.includes("backup_code_challenge_failed") ||
              loginResult.message.includes("recovery_email_required") ||
              loginResult.message.includes("try_another_way") ||
              loginResult.message.includes("challenge")) {
            if (loginResult.message.includes("2fa_required")) {
              clientLog(`[${processorId}] ❌ 2FA/TOTP required or code incorrect - NOT RETRYING`, 'failed', index);
            } else if (loginResult.message.includes("backup_code")) {
              clientLog(`[${processorId}] ❌ Backup code challenge failed: ${loginResult.message}`, 'failed', index);
            } else if (loginResult.message.includes("recovery_email")) {
              if (recoveryEmail) {
                clientLog(`[${processorId}] Recovery email challenge failed even with recovery email provided`, 'failed', index);
              } else {
                clientLog(`[${processorId}] Recovery email required but not provided`, 'failed', index);
              }
            }
            clientLog(`[${processorId}] Challenge/2FA detected: ${loginResult.message} - RETURNING NOW`, 'failed', index);
            if (options.unregisterBrowser && browserInitLocal?.browser) {
              options.unregisterBrowser(browserInitLocal.browser);
            }
            untrackBrowser(browserInitLocal?.browser);
            await closeBrowserSafely(browserInitLocal, options, 'local browser');
            browserInitLocal = null;
            return { status: false, message: loginResult.message, category: 'challenge' };
          }
          
          clientLog(`[${processorId}] DEBUG: Not a challenge error, will check for other non-retriable errors`, 'info', index);
        }
        
        if (loginResult.status) {
          clientLog(`[${processorId}] ✅ Login successful (${loginResult.message}), checking connection status`, 'success', index);
          
          if (options.isCanceled && options.isCanceled()) {
            throw new Error('Task canceled');
          }
          await pageLocal.waitForTimeout(3000);
          const stableUrl = await waitForPageStability(pageLocal, 10000, options);
          
          if (!stableUrl.includes("myaccount.google.com")) {
            clientLog(`[${processorId}] Not properly logged in, URL unstable`, 'warning', index);
            throw new Error("Login verification failed - URL not stable");
          }
          
          let connected = false;
          
          if (!skipConnectionCheck) {
            if (options.isCanceled && options.isCanceled()) {
              throw new Error('Task canceled');
            }
            clientLog(`[${processorId}] Checking connection status...`, 'info', index);
            const connectionTimeout = new Promise((_, reject) => 
              setTimeout(() => reject(new Error('Connection check timeout')), 30000)
            );
            connected = await Promise.race([
              checkConnection(pageLocal, index),
              connectionTimeout
            ]);
            clientLog(`[${processorId}] Connection check completed: ${connected ? 'connected' : 'not connected'}`, 'info', index);
          } else {
            clientLog(`[${processorId}] Connection check skipped`, 'info', index);
          }
          
          if (connected) {
            clientLog(`[${processorId}] Account already connected`, 'info', index);
            await closeBrowserSafely(browserInitLocal, options, 'local browser');
            browserInitLocal = null;
            return { status: false, message: "already_connected" };
          } else {
            clientLog(`[${processorId}] Account not connected, proceeding with bypass`, 'info', index);
            
            if (options.isCanceled && options.isCanceled()) {
              throw new Error('Task canceled');
            }
            const linkTimeout = new Promise((_, reject) => 
              setTimeout(() => reject(new Error('Link generation timeout')), 90000)
            );
            const linkResult = await Promise.race([
              generateGrowtopiaLink(proxyList, currentProxyIndex, index, processorId, options, loginLinkProxy),
              linkTimeout
            ]);
            let growtopia_link = linkResult.growtopia_link;
            currentProxyIndex = linkResult.currentProxyIndex;
            const deviceInfo = linkResult.deviceInfo || null;
            
            if (!growtopia_link) {
              if (retryCount < maxRetries - 1) {
                retryCount++;
                currentProxyIndex++;
                clientLog(`[${processorId}] No growtopia link after multiple attempts, retrying with new proxy`, 'info', index);
                untrackBrowser(browserInitLocal?.browser);
                await closeBrowserSafely(browserInitLocal, options, 'local browser');
                browserInitLocal = null;
                browserInitProxy = null;
                continue;
              } else {
                throw new Error("Could not generate growtopia link after all retries");
              }
            }
            
            clientLog(`[${processorId}] Growtopia link generated, proceeding with bypass`, 'info', index);

            browserInitProxy = browserInitLocal;
            const pageProxy = pageLocal;

            const bypassProxy = bypassFlowProxy;
            const proxyInfo = bypassProxy ? `with proxy ${bypassProxy.ip}:${bypassProxy.port}` : 'with local network';
            clientLog(`[${processorId}] Using browser session for Growtopia bypass ${proxyInfo}...`, 'info', index);

            clientLog(`[${processorId}] Starting bypass process...`, 'info', index);
            let bypassTimer = null;
            let statusBypassing;
            let finalStatusBypassing = null;
            try {
              // Timeout harus MENGHITUNG budget solver captcha. Dengan
              // CAPTCHA_SOLVE_ATTEMPTS=3 x (enterprise+standar) x ~60s, 3 menit
              // habis sebelum captcha selesai -> akun dianggap gagal padahal
              // captcha masih diproses ("Bypass timeout after 3 minutes").
              const solveAttempts = parseInt(process.env.CAPTCHA_SOLVE_ATTEMPTS || '3', 10);
              // Worst case nyata per task = 180s (CapMonster menggantung segitu
              // sebelum menjawab UNSOLVABLE), bukan 90s.
              const perTaskMs = parseInt(process.env.CAPTCHA_TASK_TIMEOUT_MS || '180000', 10);
              const bypassTimeoutMs = Math.max(
                180000,
                60000 + solveAttempts * 2 * perTaskMs
              );
              const bypassTimeout = new Promise((_, reject) => {
                bypassTimer = setTimeout(
                  () => reject(new Error(`Bypass timeout after ${Math.round(bypassTimeoutMs / 1000)}s`)),
                  bypassTimeoutMs
                );
              });
              statusBypassing = await Promise.race([
                bypassAccount(
                  pageProxy,
                  growtopia_link,
                  email,
                  index,
                  { ...options, deviceInfo, bypassProxy: bypassFlowProxy },
                  secretKey
                ),
                bypassTimeout
              ]);
            } finally {
              if (bypassTimer) clearTimeout(bypassTimer);
            }
            clientLog(`[${processorId}] Bypass completed with status: ${statusBypassing.status ? 'success' : 'failed'}`, 'info', index);

            if (statusBypassing.message === "tunnel_connection_failed") {
              clientLog(`[${processorId}] Tunnel connection failed on existing browser session`, 'warning', index);
              finalStatusBypassing = { status: false, message: "Bypass failed: tunnel connection failed" };
            } else if (statusBypassing.message === "proxy_403_need_new_proxy" ||
                       statusBypassing.message === "ip_limit_need_new_proxy") {
              clientLog(`[${processorId}] Proxy diblokir — ulangi akun ini dengan proxy berikutnya`, 'warning', index);
              finalStatusBypassing = statusBypassing;
            } else if (statusBypassing.message === "retry_needed_new_link" ||
                       statusBypassing.message === "link_expired_need_new_link") {
              clientLog(`[${processorId}] Bypass requested new link generation`, 'info', index);
              finalStatusBypassing = statusBypassing;
            } else if (statusBypassing.status) {
              clientLog(`[${processorId}] Bypass successful: ${statusBypassing.message}`, 'success', index);

              if (options.isCanceled && options.isCanceled()) {
                throw new Error('Task canceled');
              }
              let dbSuccess = false;
              let dbRetries = 0;
              const maxDbRetries = 3;
              while (dbRetries < maxDbRetries && !dbSuccess) {
                try {
                  // bypassAccount versi token sudah menyimpan refresh token +
                  // mac/rid/wk; jangan ditimpa lagi dengan "unregistered".
                  if (statusBypassing.token) {
                    clientLog(`[${processorId}] Token tersimpan bersama mac/rid/wk`, 'success', index);
                    dbSuccess = true;
                  } else {
                    dbSuccess = await insertOrUpdate(email, statusBypassing.loginUrl, "unregistered");
                  }
                  if (!dbSuccess) {
                    clientLog(`[${processorId}] Database insertion failed, retrying (${dbRetries + 1}/${maxDbRetries})`, 'err', index);
                    dbRetries++;
                    await sleep(2000);
                  }
                } catch (dbError) {
                  clientLog(`[${processorId}] Database insertion error: ${dbError.message}`, 'err', index);
                  dbRetries++;
                  await sleep(2000);
                }
              }

              if (dbSuccess) {
                clientLog(`[${processorId}] Database update successful`, 'success', index);
                let passwordChanged = false;

                if (options.change_password && options.new_password) {
                  clientLog(`[${processorId}] Attempting to change password using current browser session`, 'info', index);

                  let changePassResult = { success: false, message: 'Password change not attempted' };

                  try {
                    if (pageProxy && !pageProxy.isClosed()) {
                      changePassResult = await changePassword(
                        pageProxy,
                        email,
                        password,
                        recoveryEmail,
                        options.new_password,
                        index,
                        processorId,
                        options,
                        backupCode1,
                        backupCode2,
                        secretKey,
                        twoFactorUrl
                      );
                    }
                  } catch (sameBrowserErr) {
                    changePassResult = { success: false, message: `same_browser_error: ${sameBrowserErr.message}` };
                  }

                  if (!changePassResult.success) {
                    clientLog(`[${processorId}] Same-session password change failed (${changePassResult.message})`, 'warning', index);
                  } else {
                    passwordChanged = true;
                    clientLog(`[${processorId}] Password changed successfully`, 'success', index);
                  }
                }

                return {
                  status: true,
                  message: "Login successful",
                  saveToSuccess: true,
                  passwordChanged
                };
              }

              clientLog(`[${processorId}] Database insertion failed after retries`, 'err', index);
              return { status: false, message: "Database insertion failed after retries" };
            } else {
              clientLog(`[${processorId}] Bypass failed: ${statusBypassing.message}`, 'failed', index);
              finalStatusBypassing = statusBypassing;
            }
            
            if (finalStatusBypassing && finalStatusBypassing.message && finalStatusBypassing.message.includes("Grow link not captured") && retryCount < maxRetries - 1) {
              clientLog(`[${processorId}] Grow link not captured, retrying with skipped connection check and new proxy`, 'info', index);
              skipConnectionCheck = true;
              retryCount++;
              currentProxyIndex++;
              untrackBrowser(browserInitLocal?.browser);
              await closeBrowserSafely(browserInitLocal, options, 'local browser');
              browserInitLocal = null;
              browserInitProxy = null;
              await sleep(5000);
              continue;
            }
            
            // Status ini PERMANEN: mengulang cuma membakar waktu + kuota captcha.
            const msgBypass = String((finalStatusBypassing && finalStatusBypassing.message) || "");
            const bypassFinal =
              msgBypass.includes('email_already_in_use') ||
              msgBypass.includes('captcha_login') ||
              msgBypass.includes('captcha_register') ||
              msgBypass.includes('wrong_password');
            if (bypassFinal) {
              clientLog(`[${processorId}] Bypass berhenti: ${msgBypass} (tidak diulang)`, 'info', index);
              return { status: false, message: msgBypass };
            }

            if (retryCount < maxRetries - 1) {
              retryCount++;
              currentProxyIndex++;
              clientLog(`[${processorId}] Bypass failed, retrying with a fresh account flow and new proxy`, 'warning', index);
              untrackBrowser(browserInitLocal?.browser);
              await closeBrowserSafely(browserInitLocal, options, 'local browser');
              browserInitLocal = null;
              browserInitProxy = null;
              await sleep(5000);
              continue;
            }
            
            return { status: false, message: "Bypass failed after retries" };
          }
        } else {
          clientLog(`[${processorId}] Login failed: ${loginResult.message}`, 'failed', index);
          untrackBrowser(browserInitLocal?.browser);
          await closeBrowserSafely(browserInitLocal, options, 'local browser');
          browserInitLocal = null;
          
          if (loginResult.message.includes("email_not_found") || 
              loginResult.message.includes("wrong_password") ||
              loginResult.message.includes("email_rejected") ||
              loginResult.message.includes("2fa_required") ||
              loginResult.message.includes("authenticator_option_not_found") ||
              loginResult.message.includes("challenge_login") ||
              loginResult.message.includes("captcha_login") ||
              loginResult.message.includes("recaptcha_challenge")) {
            return loginResult;
          }
          
          if (retryCount < maxRetries - 1) {
            retryCount++;
            await sleep(5000);
            continue;
          }
          
          return loginResult;
        }
      } catch (error) {
        if (error.message === 'Task canceled') {
          const cancelReason = options.getCancelReason ? options.getCancelReason() : null;
          clientLog(`[${processorId}] Processing canceled: ${error.message}${cancelReason ? ` | reason=${cancelReason}` : ''}`, 'info', index);
          throw error;
        }
        retryCount++;
        clientLog(`[${processorId}] Processing attempt ${retryCount}/${maxRetries} failed: ${error.message}`, 'err', index);
        
        if (browserInitLocal) {
          try {
            const closeTimeout = new Promise((_, reject) => 
              setTimeout(() => reject(new Error('Close timeout')), 10000)
            );
            await Promise.race([browserInitLocal.close(), closeTimeout]);
            releaseBrowserSlotIfHeld(browserInitLocal, index, processorId);
            browserInitLocal = null;
          } catch (closeError) {
            clientLog(`[${processorId}] Error closing local browser: ${closeError.message}`, 'warning', index);
            try {
              if (browserInitLocal.tunnel && browserInitLocal.tunnel.tunnelProcess) {
                await forceKillProcessTree(browserInitLocal.tunnel.tunnelProcess.pid);
              }
              if (browserInitLocal.browser) {
                await browserInitLocal.browser.close().catch(() => {});
              }
            } catch (forceError) {
              clientLog(`[${processorId}] Force kill error: ${forceError.message}`, 'warning', index);
            }
            releaseBrowserSlotIfHeld(browserInitLocal, index, processorId);
            browserInitLocal = null;
          }
        }

        if (retryCount < maxRetries) {
          const backoffDelay = Math.min(2000 * Math.pow(2, retryCount - 1), 30000);
          clientLog(`[${processorId}] Waiting ${backoffDelay}ms before retry`, 'info', index);
          await new Promise(resolve => setTimeout(resolve, backoffDelay));
          continue;
        } else {
          throw new Error(`Error after ${maxRetries} attempts: ${error.message}`);
        }
      }
    }
  } finally {
    clientLog(`[${processorId}] Cleanup phase: ${allTrackedBrowsers.length} browsers still tracked`, 'info', index);
    for (const browser of allTrackedBrowsers) {
      if (options.unregisterBrowser && browser) {
        try {
          options.unregisterBrowser(browser);
        } catch (unregErr) {
        }
      }
      try {
        await browser.close().catch(() => {});
      } catch (e) {
        clientLog(`[${processorId}] Error closing tracked browser: ${e.message}`, 'warning', index);
      }
    }
    allTrackedBrowsers.length = 0;
    
    const cleanupTimeout = 15000;
    const cleanupPromises = [];
    
    const forceKillBrowser = async (browserInit, name) => {
      if (options.unregisterBrowser && browserInit?.browser) {
        try {
          options.unregisterBrowser(browserInit.browser);
        } catch (unregErr) {
        }
      }
      
      try {
        await Promise.race([
          browserInit.close(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Graceful close timeout')), 5000))
        ]);
      } catch (e) {
        clientLog(`[${processorId}] Graceful close failed for ${name}, forcing kill: ${e.message}`, 'warning', index);
        try {
          if (browserInit.tunnel?.tunnelProcess) {
            await forceKillProcessTree(browserInit.tunnel.tunnelProcess.pid);
          }
          if (browserInit.browser) {
            try {
              const browserObj = typeof browserInit.browser.browser === 'function' ? browserInit.browser.browser() : null;
              const browserProcess =
                (browserObj && typeof browserObj.process === 'function' ? browserObj.process() : null) ||
                (typeof browserInit.browser.process === 'function' ? browserInit.browser.process() : null);
              if (browserProcess && browserProcess.pid) {
                await forceKillProcessTree(browserProcess.pid);
              }
            } catch (_) {}
            await browserInit.browser.close().catch(() => {});
          }
        } catch (forceErr) {
          clientLog(`[${processorId}] Force kill error for ${name}: ${forceErr.message}`, 'warning', index);
        }
      } finally {
        releaseBrowserSlotIfHeld(browserInit, index, processorId);
      }
    };
    
    const cleanupTargets = [];
    if (browserInitLocal && (browserInitLocal.browser || browserInitLocal.tunnel)) {
      cleanupTargets.push([browserInitLocal, 'local browser']);
    }
    if (browserInitProxy && browserInitProxy !== browserInitLocal && (browserInitProxy.browser || browserInitProxy.tunnel)) {
      cleanupTargets.push([browserInitProxy, 'proxy browser']);
    }
    if (browserInitLocalPassword && browserInitLocalPassword !== browserInitLocal && browserInitLocalPassword !== browserInitProxy && (browserInitLocalPassword.browser || browserInitLocalPassword.tunnel)) {
      cleanupTargets.push([browserInitLocalPassword, 'password browser']);
    }

    for (const [browserInit, name] of cleanupTargets) {
      cleanupPromises.push(forceKillBrowser(browserInit, name));
    }

    if (browserInitLocal && !browserInitLocal.browser && !browserInitLocal.tunnel) {
      releaseBrowserSlotIfHeld(browserInitLocal, index, processorId);
    }
    if (browserInitProxy && browserInitProxy !== browserInitLocal && !browserInitProxy.browser && !browserInitProxy.tunnel) {
      releaseBrowserSlotIfHeld(browserInitProxy, index, processorId);
    }
    if (browserInitLocalPassword && browserInitLocalPassword !== browserInitLocal && browserInitLocalPassword !== browserInitProxy && !browserInitLocalPassword.browser && !browserInitLocalPassword.tunnel) {
      releaseBrowserSlotIfHeld(browserInitLocalPassword, index, processorId);
    }
    
    try {
      await Promise.race([
        Promise.all(cleanupPromises),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Overall cleanup timeout')), cleanupTimeout))
      ]);
      clientLog(`[${processorId}] All browsers cleaned up successfully`, 'info', index);
    } catch (cleanupError) {
      clientLog(`[${processorId}] Cleanup timeout, forcing continue`, 'warning', index);
    }

    fs.rm(profileDir, { recursive: true, force: true })
      .then(() => clientLog(`[${processorId}] Profile deleted`, 'info', index))
      .catch((err) => clientLog(`[${processorId}] Error deleting profile: ${err.message}`, 'err', index));
  }
}

module.exports = process_account_with_timeout;