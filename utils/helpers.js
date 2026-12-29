const fs = require('fs').promises;
const path = require('path');

async function loadProxyList() {
  const proxyFilePath = path.join(__dirname, '../proxy.txt');
  try {
    const proxyContent = await fs.readFile(proxyFilePath, 'utf8');
    const proxyList = proxyContent
      .split('\n')
      .map(line => line.trim())
      .filter(line => line)
      .map(line => {
        const [ip, port, username, password] = line.split(':').map(p => p.trim());
        if (!ip || !port || !username || !password) return null;
        return { ip, port, username, password };
      })
      .filter(proxy => proxy !== null);
    return proxyList.length > 0 ? proxyList : [];
  } catch (error) {
    console.error(`Failed to load proxy list: ${error.message}`);
    return [];
  }
}

function generatePassword() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*';
    let password = '';
    password += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(Math.random() * 26)];
    password += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)];
    password += '0123456789'[Math.floor(Math.random() * 10)];
    password += '!@#$%^&*'[Math.floor(Math.random() * 8)];

    for (let i = 4; i < 12; i++) {
        password += chars[Math.floor(Math.random() * chars.length)];
    }

    return password.split('').sort(() => Math.random() - 0.5).join('');
}

module.exports = { generatePassword, loadProxyList };