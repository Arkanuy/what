const { spawn } = require('child_process');
const clientLog = require('./clientLog');

/**
 * Validate a single proxy by attempting a quick tunnel connection
 * @param {Object} proxy - Proxy object with {ip, port, username, password}
 * @param {number} timeout - Timeout in ms (default 10000)
 * @returns {Promise<boolean>} - True if proxy is valid, false otherwise
 */
async function validateProxy(proxy, timeout = 10000) {
  return new Promise((resolve) => {
    const randomPort = Math.floor(Math.random() * (55000 - 50000 + 1)) + 50000;
    const tunnelCommand = [
      'tunnel.exe',
      `-L=:${randomPort}`,
      `-F=socks5://${proxy.username}:${proxy.password}@${proxy.ip}:${proxy.port}`,
    ];
    
    const tunnelProcess = spawn(tunnelCommand[0], tunnelCommand.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
    let hasResolved = false;
    
    const cleanup = () => {
      if (!tunnelProcess.killed) {
        try {
          tunnelProcess.kill('SIGTERM');
          setTimeout(() => {
            if (!tunnelProcess.killed) {
              tunnelProcess.kill('SIGKILL');
            }
          }, 1000);
        } catch (err) {
          // Ignore cleanup errors
        }
      }
    };
    
    tunnelProcess.on('error', () => {
      if (!hasResolved) {
        hasResolved = true;
        cleanup();
        resolve(false);
      }
    });
    
    tunnelProcess.on('exit', (code) => {
      if (!hasResolved && code !== 0) {
        hasResolved = true;
        resolve(false);
      }
    });
    
    // Wait a shorter time for validation (3 seconds)
    setTimeout(() => {
      if (!hasResolved) {
        hasResolved = true;
        const isValid = tunnelProcess.exitCode === null;
        cleanup();
        resolve(isValid);
      }
    }, 3000);
    
    // Overall timeout
    setTimeout(() => {
      if (!hasResolved) {
        hasResolved = true;
        cleanup();
        resolve(false);
      }
    }, timeout);
  });
}

/**
 * Filter proxy list to only include valid proxies
 * @param {Array} proxyList - Array of proxy objects
 * @param {number} maxConcurrent - Maximum concurrent validations (default 5)
 * @returns {Promise<Array>} - Filtered array of valid proxies
 */
async function filterValidProxies(proxyList, maxConcurrent = 5) {
  if (!proxyList || proxyList.length === 0) {
    return [];
  }
  
  console.log(`\n🔍 Validating ${proxyList.length} proxies (${maxConcurrent} concurrent)...`);
  const validProxies = [];
  
  // Process proxies in batches
  for (let i = 0; i < proxyList.length; i += maxConcurrent) {
    const batch = proxyList.slice(i, i + maxConcurrent);
    const results = await Promise.all(
      batch.map(async (proxy) => {
        const isValid = await validateProxy(proxy);
        const status = isValid ? '✅' : '❌';
        console.log(`  ${status} ${proxy.ip}:${proxy.port}`);
        return { proxy, isValid };
      })
    );
    
    validProxies.push(...results.filter(r => r.isValid).map(r => r.proxy));
  }
  
  console.log(`✓ Validation complete: ${validProxies.length}/${proxyList.length} proxies are working\n`);
  return validProxies;
}

/**
 * Get next working proxy from the list, cycling through them
 * @param {Array} proxyList - Array of proxy objects
 * @param {number} currentIndex - Current proxy index
 * @param {number} maxAttempts - Maximum attempts to find working proxy (default 3)
 * @returns {Promise<Object>} - {proxy, newIndex} or null if no working proxy found
 */
async function getNextWorkingProxy(proxyList, currentIndex, maxAttempts = 3) {
  if (!proxyList || proxyList.length === 0) {
    return null;
  }
  
  let attempts = 0;
  let index = currentIndex;
  
  while (attempts < Math.min(maxAttempts, proxyList.length)) {
    index = (index + 1) % proxyList.length;
    const proxy = proxyList[index];
    
    const isValid = await validateProxy(proxy, 8000);
    if (isValid) {
      return { proxy, newIndex: index };
    }
    
    attempts++;
  }
  
  return null;
}

module.exports = {
  validateProxy,
  filterValidProxies,
  getNextWorkingProxy
};
