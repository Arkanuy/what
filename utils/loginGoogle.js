const clientLog = require("./clientLog");
const { TOTP } = require("otpauth");
const { solveGoogleRecaptchaChallenge } = require("../helpers/solveCaptcha");
const https = require('https');
const http = require('http');
const urlModule = require('url');

const loginUrl = "https://accounts.google.com/signin?hl=id";

async function fetchTwoFactorCode(twoFactorUrl) {
  return new Promise((resolve, reject) => {
    const parsedUrl = urlModule.parse(twoFactorUrl);
    const protocol = parsedUrl.protocol === 'https:' ? https : http;
    const options = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port,
      path: parsedUrl.path,
      method: 'GET',
      timeout: 10000
    };
    const req = protocol.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        const match = data.match(/\b\d{6}\b/);
        if (match) {
          resolve(match[0]);
        } else {
          reject(new Error('No 6-digit code found in response'));
        }
      });
    });
    req.on('error', (err) => reject(err));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
    req.end();
  });
}

async function waitForUrlChange(page, initialUrl, timeout = 60000, checkInterval = 500) {
  const startTime = Date.now();
  while (Date.now() - startTime < timeout) {
    await page.waitForTimeout(checkInterval);
    const currentUrl = page.url();
    if (currentUrl !== initialUrl) {
      return { changed: true, url: currentUrl };
    }
    if (page.isClosed()) {
      throw new Error("Page was closed during URL change wait");
    }
  }
  return { changed: false, url: page.url() };
}

async function waitForStableUrl(page, timeout = 10000) {
  let lastUrl = page.url();
  let stableCount = 0;
  const requiredStableChecks = 3;
  const startTime = Date.now();
  while (Date.now() - startTime < timeout) {
    await page.waitForTimeout(1000);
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
    if (page.isClosed()) {
      throw new Error("Page was closed during URL stability wait");
    }
  }
  return page.url();
}

async function checkForErrors(page) {
  try {
    const errorSelectors = ['div[jsname="B34EJ"]', '[role="alert"]', ".LXRPh", '[data-error="true"]', ".dEOOab"];
    for (const selector of errorSelectors) {
      const errorElements = await page.$$(selector);
      for (const element of errorElements) {
        const textContent = await element.evaluate(el => el.textContent.trim().toLowerCase());
        if (textContent.includes("tidak dapat menemukan") || textContent.includes("couldn't find") || textContent.includes("email not found") || textContent.includes("masukkan email atau nomor telepon yang valid")) {
          return { hasError: true, type: "email_not_found", message: textContent };
        }
        if (textContent.includes("sandi salah") || textContent.includes("wrong password") || textContent.includes("password incorrect") || textContent.includes("sandi anda")) {
          return { hasError: true, type: "wrong_password", message: textContent };
        }
        if (textContent.includes("too many") || textContent.includes("terlalu banyak")) {
          return { hasError: true, type: "rate_limit", message: textContent };
        }
      }
    }
    return { hasError: false };
  } catch (e) {
    return { hasError: false };
  }
}

async function checkForTextCaptcha(page) {
  try {
    const captchaSelectors = ["#captchaimg", 'img[id="captchaimg"]', 'img[alt*="captcha"]', 'img[src*="captcha"]'];
    for (const selector of captchaSelectors) {
      const captchaElement = await page.$(selector);
      if (captchaElement) {
        const src = await captchaElement.evaluate(el => el.src);
        if (src) {
          return true;
        }
      }
    }
    return false;
  } catch (e) {
    return false;
  }
}

async function inputEmail(page, email, index) {
  try {
    const emailInputSelectors = [
      "input#identifierId",
      'input[type="email"]',
      'input[name="identifier"]',
      'input[autocomplete*="username"]'
    ];
    
    let inputFound = false;
    let usedSelector = null;
    
    for (const selector of emailInputSelectors) {
      try {
        await page.waitForSelector(selector, { timeout: 5000, state: 'visible' });
        await page.fill(selector, email);
        inputFound = true;
        usedSelector = selector;
        clientLog(`Email input using selector: ${selector}`, "info", index);
        break;
      } catch (e) {
        continue;
      }
    }
    
    if (!inputFound) {
      clientLog("Email input field not found with any selector", "failed", index);
      return { status: false, message: "email_field_not_found" };
    }
    
    const initialUrl = page.url();

    // Cek captcha SEBELUM mengisi/mengklik apa pun. Kalau sudah captcha di
    // halaman pertama, klik Next hanya memuat ulang halaman dan captcha
    // muncul kembali -> itulah penyebab "retry captcha" yang tak berhenti.
    if (initialUrl.includes("challenge/recaptcha")) {
      clientLog("reCAPTCHA sudah tampil sebelum email diisi — akun dilepas", "failed", index);
      return { status: false, message: "captcha_login" };
    }
    {
      const captchaNow = await checkForTextCaptcha(page);
      if (captchaNow) {
        clientLog("Captcha (teks/gambar) tampil sebelum email diisi — akun dilepas", "failed", index);
        return { status: false, message: "captcha_login" };
      }
    }

    clientLog(`Clicking next button for email input`, "info", index);
    
    const nextButtonSelectors = [
      "#identifierNext",
      'button:has-text("Next")',
      'button:has-text("Berikutnya")',
      '[id*="next" i]',
      'button[type="button"]'
    ];
    
    let buttonClicked = false;
    for (const btnSelector of nextButtonSelectors) {
      try {
        await page.click(btnSelector, { timeout: 3000 });
        buttonClicked = true;
        clientLog(`Next button clicked using: ${btnSelector}`, "info", index);
        break;
      } catch (e) {
        continue;
      }
    }
    
    if (!buttonClicked) {
      clientLog("Next button not found, trying Enter key", "warning", index);
      await page.keyboard.press('Enter');
    }
    
    await page.waitForTimeout(3000);
    const hasCaptcha = await checkForTextCaptcha(page);
    if (hasCaptcha) {
      clientLog("Text Captcha Detected", "failed", index);
      return { status: false, message: "text_captcha" };
    }
    const errorCheck = await checkForErrors(page);
    if (errorCheck.hasError) {
      clientLog(`Email error detected: ${errorCheck.message}`, "failed", index);
      return { status: false, message: errorCheck.type };
    }
    const urlChangeResult = await waitForUrlChange(page, initialUrl, 45000);
    if (!urlChangeResult.changed) {
      const errorCheckAfterWait = await checkForErrors(page);
      if (errorCheckAfterWait.hasError) {
        clientLog(`Email error detected: ${errorCheckAfterWait.message}`, "failed", index);
        return { status: false, message: errorCheckAfterWait.type };
      }
      clientLog(`URL did not change after email input`, "failed", index);
      return { status: false, message: "email_input_timeout" };
    }
    const finalUrl = await waitForStableUrl(page, 15000);
    const errorCheckFinal = await checkForErrors(page);
    if (errorCheckFinal.hasError) {
      clientLog(`Email error detected: ${errorCheckFinal.message}`, "failed", index);
      return { status: false, message: errorCheckFinal.type };
    }
    if (finalUrl.includes("challenge/recaptcha")) {
      // Permintaan Arkan: captcha di login Google TIDAK diselesaikan (bukan
      // dibakar kuota CapMonster). Langsung kembalikan status apa adanya.
      clientLog("reCAPTCHA Challenge Detected (login Google) — tidak disolve, akun dilepas", "failed", index);
      return { status: false, message: "captcha_login" };
    }
    if (finalUrl.includes("myaccount.google.com")) {
      clientLog("Already logged in after email", "success", index);
      return { status: true, message: "already_logged_in" };
    }
    const visiblePasswordField = await page.locator('input[type="password"]:visible').count();
    if (visiblePasswordField === 0) {
      await page.waitForTimeout(3000);
      const passwordFieldRetry = await page.locator('input[type="password"]:visible').count();
      if (passwordFieldRetry === 0) {
        clientLog("Password field not available after email input", "failed", index);
        return { status: false, message: "password_field_unavailable" };
      }
    }
    clientLog(`Email input completed for ${email}`, "info", index);
    return { status: true, message: "email_input_completed" };
  } catch (error) {
    clientLog(`Email input error: ${error.message}`, "failed", index);
    return { status: false, message: `email_input_error: ${error.message}` };
  }
}

async function handleAccountChooser(page, index) {
  try {
    const targetTexts = [
      'use another account',
      'gunakan akun lain',
      'add another account',
      'tambahkan akun lain'
    ];

    const selectors = ['a', 'button', '[role="link"]', '[role="button"]'];

    for (const selector of selectors) {
      const elements = await page.$$(selector);
      for (const element of elements) {
        try {
          const text = await element.evaluate((el) => (el.textContent || '').trim().toLowerCase());
          if (!text) continue;

          const matches = targetTexts.some((targetText) => text.includes(targetText));
          if (!matches) continue;

          if (await element.isVisible()) {
            await element.click();
            clientLog(`Account chooser action clicked: ${text}`, 'info', index);
            await page.waitForTimeout(2000);
            return { status: true, message: 'account_chooser_handled' };
          }
        } catch (_) {
          continue;
        }
      }
    }

    clientLog('Account chooser detected but no usable action was found', 'warning', index);
    return { status: false, message: 'account_chooser_action_not_found' };
  } catch (error) {
    clientLog(`Account chooser handler error: ${error.message}`, 'warning', index);
    return { status: false, message: `account_chooser_error: ${error.message}` };
  }
}

async function inputPassword(page, password, index) {
  try {
    await page.waitForSelector('input[type="password"]:visible', { timeout: 15000 });
    await page.fill('input[type="password"]:visible', password);
    const initialUrl = page.url();
    clientLog(`Clicking next button for password input`, "info", index);
    await page.click("#passwordNext");
    await page.waitForTimeout(3000);
    const hasCaptcha = await checkForTextCaptcha(page);
    if (hasCaptcha) {
      clientLog("Text Captcha Detected", "failed", index);
      return { status: false, message: "text_captcha" };
    }
    const urlChangeResult = await waitForUrlChange(page, initialUrl, 10000);
    if (!urlChangeResult.changed) {
      const errorCheck = await checkForErrors(page);
      if (errorCheck.hasError) {
        clientLog(`Password error detected: ${errorCheck.message}`, "failed", index);
        return { status: false, message: errorCheck.type };
      }
      clientLog(`URL did not change after password input`, "failed", index);
      return { status: false, message: "password_input_timeout" };
    }
    const finalUrl = await waitForStableUrl(page, 5000);
    
    if (finalUrl.includes('/rejected') || finalUrl.includes('signin/rejected')) {
      clientLog(`Account rejected by Google (blocked/restricted)`, "failed", index);
      return { status: false, message: "challenge_login" };
    }
    
    const errorCheck = await checkForErrors(page);
    if (errorCheck.hasError) {
      clientLog(`Password error detected: ${errorCheck.message}`, "failed", index);
      return { status: false, message: errorCheck.type };
    }
    clientLog(`Password input completed, final URL: ${finalUrl}`, "info", index);
    return { status: true, message: "password_input_completed", finalUrl: finalUrl };
  } catch (error) {
    clientLog(`Password input error: ${error.message}`, "failed", index);
    return { status: false, message: `password_input_error: ${error.message}` };
  }
}

async function handleChallengeSelection(page, recovery, index) {
  try {
    clientLog("Looking for recovery email challenge option (data-challengeid=5, data-challengetype=12)", "info", index);
    
    let optionClicked = false;
    try {
      const allChallengeElements = await page.$$('div[data-challengeid][data-challengetype]');
      clientLog(`Found ${allChallengeElements.length} challenge options`, "info", index);
      
      for (let i = 0; i < allChallengeElements.length; i++) {
        const challengeId = await allChallengeElements[i].evaluate(el => el.getAttribute('data-challengeid'));
        const challengeType = await allChallengeElements[i].evaluate(el => el.getAttribute('data-challengetype'));
        clientLog(`Challenge option ${i}: challengeid=${challengeId}, challengetype=${challengeType}`, "info", index);
        
        if (challengeId === "5") {
          await allChallengeElements[i].click();
          optionClicked = true;
          clientLog(`Clicked recovery email challenge option (element ${i}, type=${challengeType})`, "info", index);
          break;
        }
      }
    } catch (e) {
      clientLog(`Error finding recovery email challenge option: ${e.message}`, "warning", index);
    }
    
    if (!optionClicked) {
      try {
        const allElements = await page.$$('div[data-challengeid][data-challengetype]');
        for (let i = 0; i < allElements.length; i++) {
          const challengeId = await allElements[i].evaluate(el => el.getAttribute('data-challengeid'));
          clientLog(`Fallback check - element ${i}: challengeid=${challengeId}`, "info", index);
          
          if (challengeId === "5") {
            const challengeType = await allElements[i].evaluate(el => el.getAttribute('data-challengetype')).catch(() => 'unknown');
            await allElements[i].click();
            optionClicked = true;
            clientLog(`Clicked recovery email option (challengeid=5, challengetype=${challengeType})`, "info", index);
            break;
          }
        }
      } catch (e) {
        clientLog(`Error in fallback search: ${e.message}`, "warning", index);
      }
    }
    
    if (!optionClicked) {
      clientLog("Recovery email option not found - no valid challengeid=5 option available", "warning", index);
      return { status: false, message: "challenge_login_recovery_unavailable" };
    }
    
    await page.waitForTimeout(2000);
    
    const recoveryInputSelectors = [
      "#knowledge-preregistered-email-response", 
      'input[name="knowledgePreregisteredEmailResponse"]', 
      'input[type="email"]', 
      'input[aria-label*="recovery"]',
      'input[aria-label*="pemulihan"]'
    ];
    let inputFound = false;
    for (const inputSelector of recoveryInputSelectors) {
      try {
        await page.waitForSelector(inputSelector, { timeout: 10000 });
        await page.fill(inputSelector, recovery);
        inputFound = true;
        clientLog(`Filled recovery email: ${recovery} using selector: ${inputSelector}`, "info", index);
        break;
      } catch (e) {
        continue;
      }
    }
    if (!inputFound) {
      return { status: false, message: "recovery_input_not_found" };
    }
    
    const nextButtonSelectors = [
      'button[jsname="LgbsSe"]',
      'xpath=//*[@id="yDmH0d"]/c-wiz/main/div[3]/div/div[1]/div/div/button',
      'button[type="button"]:has-text("Berikutnya")',
      'button[type="button"]:has-text("Next")'
    ];
    let nextClicked = false;
    for (const selector of nextButtonSelectors) {
      try {
        await page.waitForSelector(selector, { timeout: 5000 });
        await page.click(selector);
        nextClicked = true;
        clientLog(`Clicked next button using selector: ${selector}`, "info", index);
        break;
      } catch (e) {
        continue;
      }
    }
    
    if (!nextClicked) {
      try {
        const inputSelector = recoveryInputSelectors[0];
        await page.press(inputSelector, "Enter");
        clientLog("Pressed Enter on recovery email input as fallback", "info", index);
      } catch (e) {
        clientLog("Could not click next button or press Enter", "warning", index);
      }
    }
    
    await page.waitForTimeout(5000);
    
    const afterSubmitUrl = page.url();
    if (afterSubmitUrl.includes("signin/rejected")) {
      clientLog("Recovery email rejected - account cannot be recovered", "failed", index);
      return { status: false, message: "recovery_email_rejected" };
    }
    
    return { status: true, message: "recovery_submitted" };
  } catch (error) {
    clientLog(`Challenge selection error: ${error.message}`, "failed", index);
    return { status: false, message: `challenge_selection_error: ${error.message}` };
  }
}

async function clickBackupCodeOption(page, index) {
  clientLog("Looking for backup code option (data-challengetype=8)", "info", index);
  let optionClicked = false;
  try {
    const allChallengeElements = await page.$$('div[data-challengeid][data-challengetype]');
    clientLog(`Found ${allChallengeElements.length} challenge options`, "info", index);
    for (let i = 0; i < allChallengeElements.length; i++) {
      const challengeId = await allChallengeElements[i].evaluate(el => el.getAttribute('data-challengeid'));
      const challengeType = await allChallengeElements[i].evaluate(el => el.getAttribute('data-challengetype'));
      clientLog(`Option ${i}: challengeid=${challengeId}, challengetype=${challengeType}`, "info", index);
      
      if (challengeType === "8") {
        await allChallengeElements[i].click();
        optionClicked = true;
        clientLog(`✓ Clicked backup code option (challengeid=${challengeId}, type=8)`, "info", index);
        break;
      }
    }
    
    if (!optionClicked) {
      clientLog("Backup code option (challengetype=8) not found in available options", "warning", index);
    }
  } catch (e) {
    clientLog(`Error finding backup code option: ${e.message}`, "warning", index);
  }
  return optionClicked;
}

async function inputBackupCode(page, backupCode, index, codeNumber) {
  const inputSelectors = ['#backupCodePin', 'input[name="Pin"]', 'input[type="tel"][jsname="YPqjbf"]'];
  let inputFound = false;
  for (const selector of inputSelectors) {
    try {
      await page.waitForSelector(selector, { timeout: 5000 });
      await page.fill(selector, backupCode);
      inputFound = true;
      clientLog(`Filled ${codeNumber} backup code: ${backupCode}`, "info", index);
      break;
    } catch (e) {
      continue;
    }
  }
  if (!inputFound) {
    clientLog("Could not find backup code input field", "warning", index);
    return false;
  }
  const nextSelectors = ['#backupCodeNext button', 'button[jsname="LgbsSe"]'];
  let nextClicked = false;
  for (const selector of nextSelectors) {
    try {
      await page.waitForSelector(selector, { timeout: 5000 });
      await page.click(selector);
      nextClicked = true;
      clientLog("Clicked next button", "info", index);
      break;
    } catch (e) {
      continue;
    }
  }
  return nextClicked;
}

async function handleBackupCodeChallenge(page, backupCode1, backupCode2, index) {
  try {
    clientLog("Backup code challenge handler started", "info", index);
    await page.waitForTimeout(1000);
    const currentUrl = page.url();
    
    let finalUrl = currentUrl;
    let alreadyClickedBackupOption = false;
    
    clientLog(`Current URL: ${currentUrl}`, "info", index);
    
    if (currentUrl.includes("challenge/selection")) {
      clientLog("✓ Already at selection page, no need to click 'Try another way'", "info", index);
      clientLog("→ Proceeding directly to backup code option selection", "info", index);
      
      const backupOptionClicked = await clickBackupCodeOption(page, index);
      
      if (!backupOptionClicked) {
        clientLog("Could not find backup code option on selection page", "warning", index);
        return { status: false, message: "backup_code_option_not_found" };
      }
      
      alreadyClickedBackupOption = true;
      await page.waitForTimeout(3000);
      finalUrl = await waitForStableUrl(page, 10000);
    }
    else if (currentUrl.includes("challenge/ipp") || currentUrl.includes("challenge/ootp") || currentUrl.includes("challenge/dp")) {
      const challengeType = currentUrl.includes("challenge/ipp") ? "IPP" : 
                           currentUrl.includes("challenge/ootp") ? "OOTP" : "DP";
      clientLog(`At ${challengeType} challenge page, clicking 'Try another way' button`, "info", index);
      
      let buttonClicked = false;
      
      try {
        clientLog("Searching for 'Try another way' button using page.evaluate", "info", index);
        
        const clicked = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          const targetButton = buttons.find(btn => {
            const text = btn.textContent.trim();
            const hasCorrectText = text.includes('Coba cara lain') || text.includes('Try another way');
            const isNotNext = !text.includes('Berikutnya') && !text.includes('Next');
            return hasCorrectText && isNotNext;
          });
          
          if (targetButton) {
            targetButton.click();
            return true;
          }
          return false;
        });
        
        if (clicked) {
          buttonClicked = true;
          clientLog("Clicked 'Try another way' button using page.evaluate", "info", index);
        } else {
          clientLog("Button not found using page.evaluate", "warning", index);
        }
      } catch (e) {
        clientLog(`Error with page.evaluate: ${e.message}`, "warning", index);
      }
      
      if (!buttonClicked) {
        try {
          clientLog("Trying Playwright getByRole with text filter", "info", index);
          
          const tryAnotherButtons = await page.getByRole('button').all();
          
          for (const btn of tryAnotherButtons) {
            try {
              const text = await btn.textContent();
              if (!text) continue;
              
              const hasCorrectText = text.includes('Coba cara lain') || text.includes('Try another way');
              const isNotNext = !text.includes('Berikutnya') && !text.includes('Next');
              
              if (hasCorrectText && isNotNext) {
                const isVisible = await btn.isVisible();
                if (isVisible) {
                  await btn.click();
                  buttonClicked = true;
                  clientLog(`Clicked 'Try another way' button with text: "${text.trim()}"`, "info", index);
                  break;
                }
              }
            } catch (e) {
              continue;
            }
          }
        } catch (e) {
          clientLog(`Error with getByRole: ${e.message}`, "warning", index);
        }
      }
      
      if (!buttonClicked) {
        clientLog("Could not find or click 'Try another way' button", "warning", index);
        return { status: false, message: "try_another_way_button_not_found" };
      }
      
      await page.waitForTimeout(3000);
      
      const afterClickUrl = await waitForStableUrl(page, 15000);
      clientLog(`After 'Try another way' click, current URL: ${afterClickUrl}`, "info", index);
      
      if (currentUrl === afterClickUrl || afterClickUrl.includes("challenge/ipp/collect") || afterClickUrl.includes("challenge/ootp") || afterClickUrl.includes("challenge/dp")) {
        clientLog("URL did not change after clicking button, button click may have failed", "warning", index);
        
        try {
          clientLog("Attempting force click with evaluate", "info", index);
          await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const targetButton = buttons.find(btn => 
              btn.textContent.includes('Coba cara lain') || 
              btn.textContent.includes('Try another way') ||
              btn.getAttribute('jsname') === 'LgbsSe'
            );
            if (targetButton) {
              targetButton.click();
              return true;
            }
            return false;
          });
          
          await page.waitForTimeout(5000);
          const retryUrl = await waitForStableUrl(page, 10000);
          clientLog(`After retry click, URL: ${retryUrl}`, "info", index);
          
          if (retryUrl === currentUrl || retryUrl.includes("challenge/ipp/collect") || retryUrl.includes("challenge/ootp") || retryUrl.includes("challenge/dp")) {
            clientLog("Still on same page after retry, treating as button not found", "warning", index);
            return { status: false, message: "try_another_way_button_click_failed" };
          }
          finalUrl = retryUrl;
        } catch (e) {
          clientLog(`Force click failed: ${e.message}`, "warning", index);
          return { status: false, message: "try_another_way_button_click_failed" };
        }
      } else {
        finalUrl = afterClickUrl;
        clientLog(`✓ Successfully navigated from ${challengeType} to selection page`, "info", index);
      }
    }
    else {
      clientLog(`⚠️ Unexpected challenge URL: ${currentUrl}`, "warning", index);
      clientLog("Attempting to proceed with backup code selection anyway", "info", index);
      finalUrl = currentUrl;
    }
    
    clientLog(`Final URL after all attempts: ${finalUrl}`, "info", index);
    
    if (!finalUrl.includes("challenge/selection") && !finalUrl.includes("challenge/bc")) {
      clientLog("Did not navigate to selection page or backup code page as expected", "warning", index);
      return { status: false, message: `unexpected_url_after_try_another_way: ${finalUrl}` };
    }
    
    if (finalUrl.includes("challenge/selection")) {
      if (alreadyClickedBackupOption) {
        clientLog("✓ Backup code option already clicked in previous step, skipping", "info", index);
      } else {
        clientLog("At selection page, looking for backup code option", "info", index);
        const backupOptionClicked = await clickBackupCodeOption(page, index);
        
        if (!backupOptionClicked) {
          clientLog("Could not find backup code option on selection page", "warning", index);
          return { status: false, message: "backup_code_option_not_found" };
        }
        
        await page.waitForTimeout(3000);
      }
    } else if (finalUrl.includes("challenge/bc")) {
      clientLog("✓ Already at backup code input page, skipping selection", "info", index);
    }
    
    const bcUrl = await waitForStableUrl(page, 10000);
    clientLog(`Current URL after selection: ${bcUrl}`, "info", index);
    
    if (!bcUrl.includes("challenge/bc")) {
      clientLog("Did not reach backup code input page", "warning", index);
      return { status: false, message: `did_not_reach_backup_code_page: ${bcUrl}` };
    }
    
    clientLog("At backup code input page", "info", index);
    
    if (!backupCode1) {
      clientLog("No backup codes available", "failed", index);
      return { status: false, message: "no_backup_codes_provided" };
    }
    
    clientLog(`Trying first backup code: ${backupCode1}`, "info", index);
    const inputSuccess = await inputBackupCode(page, backupCode1, index, "first");
    
    if (!inputSuccess) {
      return { status: false, message: "backup_code_input_failed" };
    }
    
    await page.waitForTimeout(3000);
    const afterFirstCode = await waitForStableUrl(page, 10000);
    
    if (afterFirstCode.includes("myaccount.google.com") || afterFirstCode.includes("gds.google.com/web/recoveryoptions")) {
      clientLog("✅ Login successful with first backup code", "success", index);
      return { status: true, message: "login_successful_with_backup_code" };
    }
    
    if (afterFirstCode.includes("challenge/bc")) {
      clientLog("⚠️ First backup code failed or incorrect", "warning", index);
      
      if (!backupCode2) {
        clientLog("❌ No second backup code available - backup code challenge failed", "failed", index);
        return { status: false, message: "backup_code_challenge_failed" };
      }
      
      clientLog(`Trying second backup code: ${backupCode2}`, "info", index);
      const secondInputSuccess = await inputBackupCode(page, backupCode2, index, "second");
      
      if (!secondInputSuccess) {
        clientLog("❌ Could not input second backup code", "failed", index);
        return { status: false, message: "backup_code_challenge_failed" };
      }
      
      await page.waitForTimeout(3000);
      const afterSecondCode = await waitForStableUrl(page, 10000);
      
      if (afterSecondCode.includes("myaccount.google.com") || afterSecondCode.includes("gds.google.com/web/recoveryoptions")) {
        clientLog("✅ Login successful with second backup code", "success", index);
        return { status: true, message: "login_successful_with_backup_code" };
      }
      
      clientLog("❌ Both backup codes failed - backup code challenge failed", "failed", index);
      return { status: false, message: "backup_code_challenge_failed" };
    }
    
    clientLog(`Unexpected URL after first backup code: ${afterFirstCode}`, "warning", index);
    return { status: false, message: `unexpected_url_after_backup_code: ${afterFirstCode}` };
    
  } catch (error) {
    clientLog(`Backup code challenge error: ${error.message}`, "failed", index);
    return { status: false, message: `backup_code_error: ${error.message}` };
  }
}

async function handleTOTPChallenge(page, secretKey, twoFactorUrl, index) {
  try {
    clientLog("TOTP challenge handler started", "info", index);
    await page.waitForTimeout(1000);
    const currentUrl = page.url();
    
    if (currentUrl.includes("challenge/dp")) {
      clientLog("At DP challenge page, clicking 'Try another way' button", "info", index);
      
      let buttonClicked = false;
      
      try {
        clientLog("Searching for 'Try another way' button using page.evaluate", "info", index);
        
        const clicked = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          const targetButton = buttons.find(btn => {
            const text = btn.textContent.trim();
            const hasCorrectText = text.includes('Coba cara lain') || text.includes('Try another way');
            const isNotNext = !text.includes('Berikutnya') && !text.includes('Next');
            return hasCorrectText && isNotNext;
          });
          
          if (targetButton) {
            targetButton.click();
            return true;
          }
          return false;
        });
        
        if (clicked) {
          buttonClicked = true;
          clientLog("Clicked 'Try another way' button using page.evaluate", "info", index);
        } else {
          clientLog("Button not found using page.evaluate", "warning", index);
        }
      } catch (e) {
        clientLog(`Error with page.evaluate: ${e.message}`, "warning", index);
      }
      
      if (!buttonClicked) {
        try {
          const tryAnotherButtons = await page.getByRole('button').all();
          
          for (const btn of tryAnotherButtons) {
            try {
              const text = await btn.textContent();
              if (!text) continue;
              
              const hasCorrectText = text.includes('Coba cara lain') || text.includes('Try another way');
              const isNotNext = !text.includes('Berikutnya') && !text.includes('Next');
              
              if (hasCorrectText && isNotNext) {
                const isVisible = await btn.isVisible();
                if (isVisible) {
                  await btn.click();
                  buttonClicked = true;
                  clientLog(`Clicked 'Try another way' button with text: "${text.trim()}"`, "info", index);
                  break;
                }
              }
            } catch (e) {
              continue;
            }
          }
        } catch (e) {
          clientLog(`Error with getByRole: ${e.message}`, "warning", index);
        }
      }
      
      if (!buttonClicked) {
        clientLog("Could not find or click 'Try another way' button", "warning", index);
        return { status: false, message: "try_another_way_button_not_found" };
      }
      
      await page.waitForTimeout(3000);
    }
    
    const afterClickUrl = await waitForStableUrl(page, 15000);
    clientLog(`After 'Try another way' click, current URL: ${afterClickUrl}`, "info", index);
    
    if (afterClickUrl.includes("challenge/selection")) {
      clientLog("At selection page, looking for Google Authenticator option", "info", index);
      
      let optionClicked = false;
      try {
        const allChallengeElements = await page.$$('div[data-challengeid][data-challengetype]');
        clientLog(`Found ${allChallengeElements.length} challenge options`, "info", index);
        
        for (let i = 0; i < allChallengeElements.length; i++) {
          const challengeId = await allChallengeElements[i].evaluate(el => el.getAttribute('data-challengeid'));
          const challengeType = await allChallengeElements[i].evaluate(el => el.getAttribute('data-challengetype'));
          clientLog(`Option ${i}: challengeid=${challengeId}, challengetype=${challengeType}`, "info", index);
          
          if (challengeId === "2" && challengeType === "6") {
            await allChallengeElements[i].click();
            optionClicked = true;
            clientLog(`Clicked Google Authenticator option (element ${i})`, "info", index);
            break;
          }
        }
      } catch (e) {
        clientLog(`Error finding Google Authenticator option: ${e.message}`, "warning", index);
      }
      
      if (!optionClicked) {
        clientLog("Could not find Google Authenticator option", "warning", index);
        return { status: false, message: "authenticator_option_not_found" };
      }
      
      await page.waitForTimeout(3000);
    }
    
    const totpUrl = await waitForStableUrl(page, 10000);
    clientLog(`Current URL after selection: ${totpUrl}`, "info", index);
    
    if (!totpUrl.includes("challenge/totp")) {
      clientLog("Did not reach TOTP input page", "warning", index);
      return { status: false, message: `did_not_reach_totp_page: ${totpUrl}` };
    }
    
    clientLog("At TOTP input page, looking for TOTP input field", "info", index);
    
    let totpCode = null;
    
    if (twoFactorUrl) {
      clientLog(`Fetching TOTP code from external URL: ${twoFactorUrl}`, "info", index);
      try {
        totpCode = await fetchTwoFactorCode(twoFactorUrl);
        clientLog(`Fetched TOTP code: ${totpCode}`, "info", index);
      } catch (fetchError) {
        clientLog(`Failed to fetch TOTP code from URL: ${fetchError.message}`, "failed", index);
        return { status: false, message: `two_factor_url_fetch_failed: ${fetchError.message}` };
      }
    } else if (secretKey) {
      const totp = new TOTP({
        secret: secretKey,
        algorithm: "SHA1",
        digits: 6,
        period: 30
      });
      totpCode = totp.generate();
      clientLog(`Generated TOTP code from secret key: ${totpCode}`, "info", index);
    } else {
      clientLog("No secret key or twoFactorUrl provided for TOTP", "failed", index);
      return { status: false, message: "no_totp_method_provided" };
    }
    
    const totpInputSelectors = ['#totpPin', 'input[name="totpPin"]', 'input[type="tel"][jsname="YPqjbf"]'];
    let inputFound = false;
    
    for (const selector of totpInputSelectors) {
      try {
        await page.waitForSelector(selector, { timeout: 5000 });
        await page.fill(selector, totpCode);
        inputFound = true;
        clientLog(`Filled TOTP code using selector: ${selector}`, "info", index);
        break;
      } catch (e) {
        continue;
      }
    }
    
    if (!inputFound) {
      clientLog("Could not find TOTP input field", "warning", index);
      return { status: false, message: "totp_input_not_found" };
    }
    
    // Wait a bit before submitting
    await page.waitForTimeout(1000);
    
    // Try pressing Enter first (some forms submit on Enter)
    try {
      await page.keyboard.press('Enter');
      clientLog("Pressed Enter to submit TOTP code", "info", index);
      await page.waitForTimeout(2000);
    } catch (e) {
      clientLog("Could not press Enter", "warning", index);
    }
    
    const currentUrlAfterEnter = page.url();
    if (currentUrlAfterEnter.includes("myaccount.google.com") || currentUrlAfterEnter.includes("gds.google.com/web/recoveryoptions")) {
      clientLog("✅ Login successful with TOTP code (Enter)", "success", index);
      return { status: true, message: "login_successful_with_totp" };
    }
    
    // If Enter didn't work, try clicking next button
    const nextSelectors = ['button[jsname="LgbsSe"]', 'button:has-text("Next")', 'button:has-text("Berikutnya")'];
    let nextClicked = false;
    
    for (const selector of nextSelectors) {
      try {
        await page.waitForSelector(selector, { timeout: 5000 });
        await page.click(selector);
        nextClicked = true;
        clientLog("Clicked next button", "info", index);
        break;
      } catch (e) {
        continue;
      }
    }
    
    if (!nextClicked) {
      clientLog("Could not click next button, trying Enter again", "warning", index);
      await page.keyboard.press('Enter');
    }
    
    await page.waitForTimeout(3000);
    
    const afterCodeUrl = await waitForStableUrl(page, 10000);
    
    try {
      const errorElement = await page.$('div[jsname="NuIDSd"]');
      if (errorElement) {
        const errorText = await errorElement.evaluate(el => el.textContent.trim());
        if (errorText.includes('Wrong code') || errorText.includes('Kode salah')) {
          clientLog("Wrong TOTP code - marking as 2FA required", "failed", index);
          return { status: false, message: "2fa_required" };
        }
      }
    } catch (e) {
    }
    
    if (afterCodeUrl.includes("myaccount.google.com") || afterCodeUrl.includes("gds.google.com/web/recoveryoptions")) {
      clientLog("✅ Login successful with TOTP code", "success", index);
      return { status: true, message: "login_successful_with_totp" };
    }
    
    if (afterCodeUrl.includes("challenge/totp")) {
      clientLog("Still on TOTP page after code submission - code might be wrong", "failed", index);
      return { status: false, message: "2fa_required" };
    }
    
    clientLog(`Unexpected URL after TOTP code: ${afterCodeUrl}`, "warning", index);
    return { status: false, message: `unexpected_url_after_totp: ${afterCodeUrl}` };
    
  } catch (error) {
    clientLog(`TOTP challenge error: ${error.message}`, "failed", index);
    return { status: false, message: `totp_error: ${error.message}` };
  }
}

async function solveRecaptchaAfterPrimaryAuth(page, index, contextLabel = "") {
  const contextText = contextLabel ? ` ${contextLabel}` : "";
  clientLog(`reCAPTCHA challenge detected${contextText}, attempting to solve...`, "info", index);

  const captchaResult = await solveGoogleRecaptchaChallenge(page, index);
  if (!captchaResult.status) {
    clientLog(`reCAPTCHA solve failed: ${captchaResult.message}`, "failed", index);
    return { status: false, url: page.url() };
  }

  clientLog("reCAPTCHA challenge solved, waiting for redirect...", "info", index);
  await page.waitForTimeout(3000);

  const currentUrl = await waitForStableUrl(page, 10000);
  if (currentUrl.includes("challenge/recaptcha")) {
    clientLog("Still on reCAPTCHA page after solve attempt", "failed", index);
    return { status: false, url: currentUrl };
  }

  return { status: true, url: currentUrl };
}

/**
 * Halaman "speedbump" Google (passkey enrollment, selfie verification,
 * verifikasi tambahan) BUKAN kegagalan login: cukup tekan opsi "Lain kali /
 * Not now / Skip". Dulu halaman ini tidak dikenali sehingga akun dianggap gagal.
 */
async function dismissSpeedbump(page, index) {
  // Struktur asli Google (dari HTML halaman selfie/passkey):
  //   <a class="WpHeLc" aria-label="Lain kali" href="..."><span aria-hidden="true">Lain kali</span></a>
  // Jadi tombolnya adalah ANCHOR beraria-label, teksnya aria-hidden sehingga
  // `a:has-text()` GAGAL. Buang dulu coba-coba: baca href lalu navigasi.
  const SKIP_LABELS = ['Lain kali', 'Not now', 'Skip', 'Nanti saja', 'Lewati', 'Bukan sekarang'];

  // 1) Jalan paling andal: ambil href dari anchor beraria-label 'Lain kali'.
  const href = await page
    .evaluate(labels => {
      const anchors = Array.from(document.querySelectorAll('a[href]'));
      const rx = new RegExp(labels.join('|'), 'i');
      const hit = anchors.find(
        a => rx.test(a.getAttribute('aria-label') || '') || rx.test((a.innerText || '').trim())
      );
      return hit ? hit.getAttribute('href') : null;
    }, SKIP_LABELS)
    .catch(() => null);

  if (href) {
    clientLog(`Speedbump: ikuti anchor "Lain kali" (${String(href).slice(0, 70)})`, 'info', index);
    try {
      await page.goto(new URL(href, page.url()).toString(), {
        waitUntil: 'domcontentloaded',
        timeout: 45000
      });
      await page.waitForTimeout(2500);
      return true;
    } catch (e) {
      clientLog(`Speedbump: goto anchor gagal (${e.message.slice(0, 60)}), coba klik`, 'warning', index);
    }
  }

  // 2) Klik elemen apa pun (button / div role=button / a) yang beraria-label cocok.
  for (const label of SKIP_LABELS) {
    const byAria = `[aria-label="${label}"]`;
    const byText = `button:has-text("${label}"), div[role="button"]:has-text("${label}")`;
    for (const sel of [byAria, byText]) {
      try {
        const el = page.locator(sel).first();
        if ((await el.count()) === 0) continue;
        await el.click({ timeout: 4000, force: true });
        clientLog(`Speedbump dilewati lewat "${label}" (${sel})`, 'info', index);
        await page.waitForTimeout(2500);
        return true;
      } catch (_) {}
    }
  }

  return false;
}

async function login(page, email, password, recovery, index, backupCode1 = null, backupCode2 = null, secretKey = null, isCanceled = null, twoFactorUrl = null) {
  let retryCount = 0;
  const maxRetries = 2;
  while (retryCount <= maxRetries) {
    if (isCanceled && isCanceled()) {
      clientLog("Login process canceled by user", "warning", index);
      return { status: false, message: "process_canceled" };
    }
    
    try {
      if (!page || page.isClosed()) {
        throw new Error("Page is closed or invalid");
      }
      clientLog(`Login attempt ${retryCount + 1}/${maxRetries + 1}`, "info", index);
      await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
      clientLog(`Navigated to ${loginUrl}`, "info", index);
      await page.waitForTimeout(3000);
      let currentUrl = page.url();
      if (currentUrl.includes("myaccount.google.com")) {
        clientLog("Already logged in", "success", index);
        return { status: true, message: "already_logged_in" };
      }

      if (currentUrl.includes("accountchooser") || currentUrl.includes("signinchooser")) {
        clientLog(`Google account chooser detected: ${currentUrl}`, "info", index);
        const chooserResult = await handleAccountChooser(page, index);
        if (!chooserResult.status) {
          return chooserResult;
        }
        currentUrl = page.url();
      }
      
      if (currentUrl.includes("confirmidentifier")) {
        try {
          const verificationHeading = await page.$('h1[id="headingText"], h1.vAV9bf, h1[jsname="r4nke"]');
          if (verificationHeading) {
            const headingText = await verificationHeading.evaluate(el => el.textContent.trim().toLowerCase());
            if (headingText.includes('verifikasi') || headingText.includes('verify')) {
              const emailDisplay = await page.$('[data-email], .yAlK0b[jsname="bQIQze"], [jsname="bQIQze"]');
              if (emailDisplay) {
                clientLog("Identity verification challenge detected (Verify yourself page)", "info", index);
                return { status: false, message: "identity_verification_challenge" };
              }
            }
          }
        } catch (verifyCheckError) {
          clientLog(`Error checking for identity verification: ${verifyCheckError.message}`, "warning", index);
        }
      }
      
      const isEmailInputPage = currentUrl.includes("signin/identifier") || 
                               currentUrl.includes("signin/confirmidentifier") ||
                               currentUrl.includes("v3/signin/confirmidentifier") ||
                               currentUrl.includes("accountchooser") ||
                               currentUrl.includes("signinchooser");
      
      if (isEmailInputPage) {
        const emailResult = await inputEmail(page, email, index);
        if (!emailResult.status) {
          // `captcha_login` WAJIB masuk daftar ini. Dulu tidak, sehingga captcha
          // dianggap error biasa dan login diulang 3x (persis keluhan Arkan).
          const terminalEmail = [
            "email_not_found",
            "email_rejected",
            "recaptcha_challenge",
            "captcha_login",
            "text_captcha",
            "wrong_password"
          ];
          if (terminalEmail.includes(emailResult.message)) {
            return emailResult;
          }
          if (retryCount < maxRetries) {
            retryCount++;
            continue;
          }
          return emailResult;
        }
        if (emailResult.message === "already_logged_in") {
          return { status: true, message: "login_successful" };
        }
      } else {
        clientLog(`Unexpected URL after navigation: ${currentUrl}`, "failed", index);
        if (retryCount < maxRetries) {
          retryCount++;
          continue;
        }
        return { status: false, message: `unexpected_url: ${currentUrl}` };
      }
      await page.waitForTimeout(3000);
      currentUrl = page.url();
      if (currentUrl.includes("challenge/recaptcha")) {
        clientLog("reCAPTCHA detected before password step - not solving (pre-login challenge)", "failed", index);
        return { status: false, message: "captcha_login" };
      }
      if (currentUrl.includes("speedbump/") || currentUrl.includes("verification/")) {
        clientLog(`Speedbump Google terdeteksi setelah email: ${currentUrl.slice(0, 80)}`, "info", index);
        const lewat = await dismissSpeedbump(page, index);
        if (lewat) {
          await page.waitForTimeout(2500);
          currentUrl = page.url();
          clientLog(`Setelah speedbump: ${currentUrl.slice(0, 80)}`, "info", index);
        }
      }
      if (currentUrl.includes("myaccount.google.com")) {
        clientLog("Login successful after email", "success", index);
        return { status: true, message: "login_successful" };
      }
      const visiblePasswordFields = await page.locator('input[type="password"]:visible').count();
      if (visiblePasswordFields === 0) {
        await page.waitForTimeout(5000);
        const passwordFieldRetry = await page.locator('input[type="password"]:visible').count();
        if (passwordFieldRetry === 0) {
          clientLog("Password field not available", "failed", index);
          if (retryCount < maxRetries) {
            retryCount++;
            continue;
          }
          return { status: false, message: "password_field_not_available" };
        }
      }
      if (!page || page.isClosed()) {
        throw new Error("Page closed before password input");
      }
      const passwordResult = await inputPassword(page, password, index);
      if (!passwordResult.status) {
        if (passwordResult.message === "wrong_password" || passwordResult.message === "recaptcha_challenge" || passwordResult.message === "text_captcha") {
          return passwordResult;
        }
        if (retryCount < maxRetries) {
          retryCount++;
          continue;
        }
        return passwordResult;
      }
      await page.waitForTimeout(5000);
      currentUrl = await waitForStableUrl(page, 15000);

      if (currentUrl.includes("challenge/recaptcha")) {
        // FINAL & LANGSUNG KELUAR: statusnya dibuat lewat label khusus supaya
        // loop `while (retryCount <= maxRetries)` di bawah tidak mengulang.
        clientLog("reCAPTCHA detected after password — akun dilepas (tidak diulang)", "failed", index);
        return { status: false, message: "captcha_login", final: true };
      }
      
      if (currentUrl.includes("signin/rejected")) {
        clientLog("Account rejected by Google (cannot recover)", "failed", index);
        return { status: false, message: "challenge_login_account_rejected", final: true };
      } else if (currentUrl.includes("challenge/recaptcha")) {
        clientLog("Captcha Detected", "failed", index);
        return { status: false, message: "recaptcha_challenge" };
      } else if (currentUrl.includes("speedbump/passkeyenrollment") ||
                 currentUrl.includes("verification/selfie") ||
                 currentUrl.includes("speedbump/") ||
                 currentUrl.includes("verification/")) {
        // Halaman ini cuma tawaran (passkey/selfie), bukan penolakan. Klik
        // "Lain kali"/"Not now" lalu lanjut, jangan langsung menyerah.
        clientLog(`Speedbump Google terdeteksi: ${currentUrl.slice(0, 90)}`, "info", index);

        // PENTING: halaman speedbump muncul SETELAH kredensial diterima. Jadi
        // jangan pernah `continue` (itu mengulang page.goto dari awal = retry
        // tanpa akhir). Cukup lewati tawarannya lalu anggap login selesai.
        let sudah = await dismissSpeedbump(page, index);
        if (!sudah) {
          // coba sekali lagi: kadang tombol baru aktif setelah render
          await page.waitForTimeout(2000);
          sudah = await dismissSpeedbump(page, index);
        }

        await page.waitForTimeout(2500);
        currentUrl = await waitForStableUrl(page, 10000);
        clientLog(`Setelah speedbump: ${currentUrl.slice(0, 90)}`, "info", index);

        if (currentUrl.includes("challenge/recaptcha")) {
          return { status: false, message: "captcha_login" };
        }
        if (currentUrl.includes("signin/rejected")) {
          return { status: false, message: "challenge_login_account_rejected", final: true };
        }
        if (currentUrl.includes("challenge/pwd") || currentUrl.includes("signin/identifier")) {
          // benar-benar kembali ke form login: sesi tidak diterima
          return { status: false, message: "session_not_accepted" };
        }

        clientLog(
          sudah
            ? "Speedbump dilewati — login dianggap selesai"
            : "Speedbump tanpa tombol lewati — tetap lanjut (kredensial sudah diterima)",
          "success",
          index
        );
        return { status: true, message: "login_successful" };
      } else if (["speedbump/idvreenable", "challenge/ipp", "challenge/iap", "challenge/dp", "challenge/totp", "signin/deletedaccount", "challenge/ootp", "/challenge/ipp/verify"].some(c => currentUrl.includes(c))) {
        clientLog(`Login challenge detected: ${currentUrl}`, "info", index);
        
        if ((currentUrl.includes("challenge/totp") || currentUrl.includes("challenge/dp")) && (secretKey || twoFactorUrl)) {
          clientLog(`TOTP challenge detected, attempting TOTP flow`, "info", index);
          
          const totpResult = await handleTOTPChallenge(page, secretKey, twoFactorUrl, index);
          
          if (totpResult.status) {
            clientLog("TOTP challenge successful", "success", index);
            return { status: true, message: "login_successful_with_totp" };
          } else {
            clientLog(`TOTP challenge failed: ${totpResult.message}`, "failed", index);
            return { status: false, message: totpResult.message };
          }
        }
        
        if ((currentUrl.includes("challenge/ipp") || currentUrl.includes("challenge/ootp") || currentUrl.includes("challenge/dp")) && (backupCode1 || backupCode2)) {
          const challengeType = currentUrl.includes("challenge/ipp") ? "IPP" : 
                               currentUrl.includes("challenge/ootp") ? "OOTP" : "DP";
          clientLog(`${challengeType} challenge detected, attempting backup code flow`, "info", index);
          
          const backupResult = await handleBackupCodeChallenge(page, backupCode1, backupCode2, index);
          
          if (backupResult.status) {
            clientLog("Backup code challenge successful", "success", index);
            return { status: true, message: "login_successful_with_backup_code" };
          } else {
            clientLog(`Backup code challenge failed: ${backupResult.message}`, "failed", index);
            return { status: false, message: `challenge_login_backup_code_failed: ${backupResult.message}` };
          }
        }
        
        if (currentUrl.includes("challenge/iap")) {
          return { status: false, message: "otp_required" };
        } else if (currentUrl.includes("challenge/totp") && !secretKey && !twoFactorUrl) {
          return { status: false, message: "2fa_required" };
        } else if (!currentUrl.includes("challenge/selection")) {
          return { status: false, message: "challenge_login" };
        }
      } else if (currentUrl.includes("signin/challenge/selection")) {
        clientLog("Challenge selection page detected - analyzing available options", "info", index);
        
        let hasRecoveryEmailOption = false;
        let hasBackupCodeOption = false;
        let hasAuthenticatorOption = false;
        
        try {
          const allChallengeElements = await page.$$('div[data-challengeid][data-challengetype]');
          clientLog(`Found ${allChallengeElements.length} challenge options available`, "info", index);
          
          for (let i = 0; i < allChallengeElements.length; i++) {
            const challengeId = await allChallengeElements[i].evaluate(el => el.getAttribute('data-challengeid'));
            const challengeType = await allChallengeElements[i].evaluate(el => el.getAttribute('data-challengetype'));
            clientLog(`Challenge option ${i}: challengeid=${challengeId}, challengetype=${challengeType}`, "info", index);
            
            if (challengeId === "5") hasRecoveryEmailOption = true;
            if (challengeId === "2" && challengeType === "8") hasBackupCodeOption = true;
            if (challengeId === "2" && challengeType === "6") hasAuthenticatorOption = true;
          }
        } catch (e) {
          clientLog(`Error detecting challenge options: ${e.message}`, "warning", index);
        }
        
        const hasRecoveryEmail = recovery && recovery.trim() !== "";
        const hasBackupCode = (backupCode1 && backupCode1.trim() !== "") || (backupCode2 && backupCode2.trim() !== "");
        const hasTwoFactorUrl = twoFactorUrl && twoFactorUrl.trim() !== "";
        
        clientLog(`Available data: recoveryEmail=${hasRecoveryEmail}, backupCode=${hasBackupCode}, twoFactorUrl=${hasTwoFactorUrl}`, "info", index);
        clientLog(`Available options: recoveryEmailOption=${hasRecoveryEmailOption}, backupCodeOption=${hasBackupCodeOption}, authenticatorOption=${hasAuthenticatorOption}`, "info", index);
        
        if (hasRecoveryEmail && hasRecoveryEmailOption) {
          clientLog("Attempting to use recovery email (option available)", "info", index);
          const recoveryResult = await handleChallengeSelection(page, recovery, index);
          if (recoveryResult.status) {
            clientLog("Recovery email submitted successfully", "info", index);
            await page.waitForTimeout(5000);
            const afterRecoveryUrl = page.url();
            clientLog(`URL after recovery email: ${afterRecoveryUrl}`, "info", index);
            
            if (afterRecoveryUrl.includes("signin/rejected")) {
              clientLog("Account rejected after recovery email submission", "failed", index);
              return { status: false, message: "challenge_login_recovery_rejected" };
            }
            
            if (afterRecoveryUrl.includes("myaccount.google.com") || afterRecoveryUrl.includes("gds.google.com/web/recoveryoptions")) {
              clientLog("Login successful after recovery email", "success", index);
              return { status: true, message: "login_successful_with_recovery_email" };
            } else if (afterRecoveryUrl.includes("challenge")) {
              clientLog("Still in challenge after recovery email", "warning", index);
              return { status: false, message: "challenge_after_recovery_email" };
            } else {
              if (retryCount < maxRetries) {
                retryCount++;
                await page.waitForTimeout(3000);
                continue;
              }
              return { status: false, message: `unexpected_url_after_recovery: ${afterRecoveryUrl}` };
            }
          } else {
            clientLog(`Recovery email submission failed: ${recoveryResult.message}`, "failed", index);
            if (recoveryResult.message === "recovery_email_rejected") {
              return { status: false, message: "challenge_login_recovery_rejected" };
            }
            if (recoveryResult.message.startsWith("challenge_login_")) {
              return { status: false, message: recoveryResult.message };
            }
            // If recovery email failed, try 2FA if available
            if (hasTwoFactorUrl && hasAuthenticatorOption) {
              clientLog("Recovery email failed, trying 2FA as fallback", "info", index);
            } else {
              return { status: false, message: `recovery_email_failed: ${recoveryResult.message}` };
            }
          }
        }
        
        if (hasBackupCode && hasBackupCodeOption) {
          clientLog("Attempting to use backup code (option available)", "info", index);
          const backupResult = await handleBackupCodeChallenge(page, backupCode1, backupCode2, index);
          if (backupResult.status) {
            clientLog("Backup code submitted successfully", "success", index);
            return { status: true, message: "login_successful_with_backup_code" };
          } else {
            clientLog(`Backup code submission failed: ${backupResult.message}`, "failed", index);
            return { status: false, message: `backup_code_failed: ${backupResult.message}` };
          }
        }
        
        if (((secretKey && secretKey.trim() !== "") || hasTwoFactorUrl) && hasAuthenticatorOption) {
          clientLog("Attempting to use 2FA (option available)", "info", index);
          const totpResult = await handleTOTPChallenge(page, secretKey || null, twoFactorUrl, index);
          if (totpResult.status) {
            clientLog("2FA submitted successfully", "success", index);
            return { status: true, message: "login_successful_with_totp" };
          } else {
            clientLog(`2FA submission failed: ${totpResult.message}`, "failed", index);
            return { status: false, message: `totp_failed: ${totpResult.message}` };
          }
        }
      } else if (currentUrl.includes("myaccount.google.com") || currentUrl.includes("gds.google.com/web/recoveryoptions")) {
        clientLog("Login successful", "success", index);
        return { status: true, message: "login_successful" };
      } else if (currentUrl.includes("challenge/pwd") || currentUrl.includes("signin/challenge")) {
        clientLog(`Still in challenge state: ${currentUrl}`, "warning", index);
        if (retryCount < maxRetries) {
          retryCount++;
          await page.waitForTimeout(5000);
          continue;
        }
        return { status: false, message: "challenge_timeout" };
      }
      clientLog(`Final URL check: ${currentUrl}`, "info", index);
      if (currentUrl.includes("challenge/recaptcha")) {
        // jaring pengaman: kalau captcha terdeteksi di sini pun, jangan retry
        clientLog("reCAPTCHA pada pemeriksaan akhir — akun dilepas", "failed", index);
        return { status: false, message: "captcha_login", final: true };
      }
      if (currentUrl.includes("accounts.google.com") && (!currentUrl.includes("myaccount") && !currentUrl.includes("gds.google.com/web/recoveryoptions"))) {
        if (retryCount < maxRetries) {
          clientLog(`Still on login page, retrying...`, "warning", index);
          retryCount++;
          await page.waitForTimeout(5000);
          continue;
        }
      }
      return { status: false, message: `unexpected_final_url: ${currentUrl}` };
    } catch (error) {
      clientLog(`Login error (attempt ${retryCount + 1}): ${error.message}`, "err", index);
      // Captcha bukan error yang bisa diperbaiki dengan mengulang login.
      if (/recaptcha|captcha/i.test(String(error.message || ''))) {
        return { status: false, message: "captcha_login" };
      }
      if (!page || page.isClosed()) {
        throw error;
      }
      await page.waitForTimeout(3000);
      if (retryCount < maxRetries) {
        retryCount++;
        await page.waitForTimeout(5000);
        continue;
      }
      throw error;
    }
  }
}

module.exports = login;