const clientLog = require('./clientLog');

const urlConnection = "https://myaccount.google.com/u/0/connections";

async function checkConnection(page, index) {
  try {
    clientLog('Checking connection', 'info', index);
    
    // Navigate with shorter timeout and better error handling
    try {
      await page.goto(urlConnection, { 
        waitUntil: 'domcontentloaded', 
        timeout: 12000 
      });
    } catch (navError) {
      clientLog(`Connection check navigation timeout, assuming not connected`, 'warning', index);
      return false;
    }
    
    // Check for empty state (no connections)
    const emptyState = await page.$('.ct8rhc').catch(() => null);
    if (emptyState) {
      clientLog('No third-party apps or services connected', 'info', index);
      return false;
    }
    
    // Wait for app list with timeout
    try {
      await page.waitForSelector('.OZ7tnf', { timeout: 10000 });
    } catch (selectorError) {
      clientLog('Connection list not loaded, assuming not connected', 'info', index);
      return false;
    }
    
    // Check for Growtopia connection
    const appElements = await page.$$('.mMsbvc').catch(() => []);
    for (const element of appElements) {
      try {
        const text = await element.evaluate(el => el.textContent.trim());
        if (text.includes('Growtopia')) {
          clientLog('Growtopia connection found', 'success', index);
          return true;
        }
      } catch (evalError) {
        // Skip this element
      }
    }
    
    clientLog('Growtopia connection not found', 'info', index);
    return false;
  } catch (e) {
    clientLog(`Error checking connections: ${e.message}`, 'warning', index);
    return false;
  }
}

module.exports = checkConnection;