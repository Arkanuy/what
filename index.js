const fs = require('fs').promises;
const path = require('path');
const pLimit = require('p-limit').default;
const process_account = require('./utils/account_processor_bot');
const { createTable, closeClient, checkEmailExists } = require('./utils/database');
const { sendWebhook, updateWebhook } = require('./utils/webhook');

require('dotenv').config();

async function loadEmailList() {
  const filePath = path.join(__dirname, process.env.FILE_EMAIL_LIST || 'mail.txt');
  try {
    const data = await fs.readFile(filePath, 'utf-8');
    return data
      .split('\n')
      .map(line => line.trim())
      .filter(line => line)
      .map(line => line.split('|'));
  } catch (error) {
    console.error(`Error loading email list: ${error.message}`);
    return [];
  }
}

async function loadProxyList() {
  const filePath = path.join(__dirname, 'proxy.txt');
  try {
    const data = await fs.readFile(filePath, 'utf-8');
    const proxies = data
      .split('\n')
      .map(line => line.trim())
      .filter(line => line)
      .map(line => {
        const parts = line.split(':');
        if (parts.length < 4) return null;
        const [ip, port, username, ...passwordParts] = parts;
        const password = passwordParts.join(':');
        return { ip: ip.trim(), port: port.trim(), username: username.trim(), password: password.trim() };
      })
      .filter(Boolean);
    if (proxies.length === 0) {
      console.warn('No proxies found in proxy.txt, using local network');
    }
    return proxies;
  } catch (error) {
    console.error(`Error loading proxy list: ${error.message}`);
    return [];
  }
}

async function readExistingEmails(filePath) {
  try {
    const data = await fs.readFile(filePath, 'utf-8');
    return new Set(
      data
        .split('\n')
        .map(line => line.trim())
        .filter(line => line)
        .map(line => line.split('|')[0])
    );
  } catch (error) {
    console.error(`Error reading existing emails: ${error.message}`);
    return new Set();
  }
}

async function updateMailFile(email, mailFile) {
  try {
    let mailData = await fs.readFile(mailFile, 'utf8');
    const mailLines = mailData.split('\n');
    const newMailLines = mailLines.filter(line => line.split('|')[0].trim() !== email);
    await fs.writeFile(mailFile, newMailLines.join('\n'), 'utf8');
  } catch (error) {
    console.error(`Error updating mail file: ${error.message}`);
  }
}

async function appendToFile(filePath, email, password) {
  const existingEmails = await readExistingEmails(filePath);
  if (!existingEmails.has(email)) {
    try {
      const isSuccessFile = path.basename(filePath) === 'success.txt';
      const content = isSuccessFile ? `${email}\n` : `${email}|${password}\n`;
      await fs.appendFile(filePath, content, 'utf8');
    } catch (error) {
      console.error(`Error appending to file ${filePath}: ${error.message}`);
    }
  }
}

async function retryWebhook(messageId, stats, maxRetries = 3) {
  let retryCount = 0;
  let delay = 1000;
  while (retryCount < maxRetries) {
    try {
      await updateWebhook(messageId, stats);
      return true;
    } catch (error) {
      retryCount++;
      if (retryCount === maxRetries) {
        console.error(`Webhook update failed after ${maxRetries} attempts: ${error.message}`);
        return false;
      }
      await new Promise(resolve => setTimeout(resolve, delay));
      delay *= 2;
    }
  }
}

async function main() {
  await createTable();
  const emailList = await loadEmailList();
  const proxyList = await loadProxyList();
  const maxThreads = parseInt(process.env.MAX_THREAD) || 100;
  const proxyPerThread = parseInt(process.env.PROXY_PER_THREAD) || 3;
  const maxAttempts = parseInt(process.env.MAX_LOGIN_ATTEMPTS) || 3;
  const limit = pLimit(maxThreads);

  const stats = {
    total: emailList.length,
    processed: 0,
    alreadyInDatabase: 0,
    alreadyConnected: 0,
    success: 0,
    failed: 0,
    wrongPassword: 0,
    captcha: 0,
    emailNotFound: 0,
    twoFA: 0,
    challengeLogin: 0
  };

  let messageId = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      messageId = await sendWebhook(stats);
      if (messageId) {
        console.log(`Webhook initialized successfully with message ID: ${messageId}`);
        break;
      }
      console.error(`Webhook initialization attempt ${attempt} failed. Retrying...`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    } catch (error) {
      console.error(`Webhook initialization attempt ${attempt} error: ${error.message}`);
    }
  }
  if (!messageId) {
    console.error('Failed to initialize webhook after 3 attempts. Continuing without webhook updates.');
  }

  const proxyUsage = new Map(proxyList.map(proxy => [proxy, 0]));
  const mailFile = path.join(__dirname, process.env.FILE_EMAIL_LIST || 'mail.txt');

  const processAccountWithRetries = async (email, password, index, attempt = 0) => {
    try {
      const existsInDb = await checkEmailExists(email);
      if (existsInDb) {
        stats.alreadyInDatabase++;
        stats.processed++;
        const outputFile = 'already_in_database.txt';
        const filePath = path.join(__dirname, outputFile);
        await appendToFile(filePath, email, password);
        await updateMailFile(email, mailFile);
        if (messageId) await retryWebhook(messageId, stats);
        console.log(`Account ${index}: Already in database`);
        return { status: true, message: "Already in database" };
      }

      if (attempt >= maxAttempts) {
        stats.failed++;
        stats.processed++;
        if (messageId) await retryWebhook(messageId, stats);
        return { status: false, message: "Max attempts reached without success" };
      }

      let selectedProxy = null;
      while (!selectedProxy && proxyList.length > 0) {
        for (const p of proxyList) {
          if (proxyUsage.get(p) < proxyPerThread) {
            selectedProxy = p;
            proxyUsage.set(p, proxyUsage.get(p) + 1);
            break;
          }
        }
        if (!selectedProxy) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }

      let result;
      try {
        result = await process_account(email, password, selectedProxy ? [selectedProxy] : [null], index, maxAttempts);
      } finally {
        if (selectedProxy) {
          proxyUsage.set(selectedProxy, Math.max(0, proxyUsage.get(selectedProxy) - 1));
        }
      }

      if (result && result.message === "Retry needed") {
        return processAccountWithRetries(email, password, index, attempt + 1);
      }

      stats.processed++;
      let outputFile = null;

      if (!result || !result.status) {
        const message = String(result?.message || '').toLowerCase();
        if (message.includes("email_not_found")) {
          outputFile = 'mail_not_found.txt';
          stats.emailNotFound++;
        } else if (message.includes("wrong_password")) {
          outputFile = 'wrong_pass.txt';
          stats.wrongPassword++;
        } else if (message.includes("recaptcha_challenge") || message.includes("captcha or rate limit")) {
          outputFile = 'captcha.txt';
          stats.captcha++;
        } else if (message.includes("2fa_required")) {
          outputFile = '2sv.txt';
          stats.challengeLogin++;
        } else if (message.includes("otp_required")) {
          outputFile = 'otp.txt';
          stats.twoFA++;
        } else if (message.includes("already_connected")) {
          outputFile = 'already_connected.txt';
          stats.alreadyConnected++;
        } else {
          outputFile = 'failed.txt';
          stats.failed++;
        }
      } else if (result.saveToSuccess) {
        outputFile = 'success.txt';
        stats.success++;
      }

      if (outputFile) {
        const filePath = path.join(__dirname, outputFile);
        await appendToFile(filePath, email, password);
        await updateMailFile(email, mailFile);
      }

      if (messageId) {
        await retryWebhook(messageId, stats);
      } else {
        console.warn(`Skipping webhook update for account ${index}: No valid messageId`);
        messageId = await sendWebhook(stats);
        if (messageId) console.log(`New webhook initialized with message ID: ${messageId}`);
      }
      console.log(`Account ${index}: ${result.message.includes("already_connected") ? 'Already connected' : result.status ? 'Success' : 'Failed'} - ${result.message}`);
      return result;
    } catch (error) {
      stats.failed++;
      stats.processed++;
      console.error(`Error processing account ${index}: ${error.message}`);
      if (messageId) await retryWebhook(messageId, stats);
      return { status: false, message: `Error: ${error.message}` };
    }
  };

  try {
    const promises = emailList.map((account, i) =>
      limit(() => processAccountWithRetries(account[0], account[1], i))
    );
    await Promise.all(promises);
  } catch (error) {
    console.error(`Fatal error in main loop: ${error.message}`);
  } finally {
    if (messageId) await retryWebhook(messageId, stats);
    await closeClient();
  }
}

main();