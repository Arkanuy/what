const fs = require('fs').promises;
const path = require('path');

async function loadProxyText() {
  const proxyFile = path.join(__dirname, '..', 'proxy.txt');
  try {
    const content = await fs.readFile(proxyFile, 'utf8');
    return content
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#') && !l.startsWith('ip:port'))
      .join('\n');
  } catch (_) {
    return '';
  }
}

async function loadProxyList() {
  const text = await loadProxyText();
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map(line => {
      const parts = line.split(':');
      if (parts.length < 2) return null;
      const [ip, port, username = '', ...passwordParts] = parts;
      return {
        ip: ip.trim(),
        port: port.trim(),
        username: username.trim(),
        password: passwordParts.join(':').trim()
      };
    })
    .filter(p => p && p.ip && p.port);
}

module.exports = {
  loadProxyText,
  loadProxyList
};
