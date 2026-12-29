// Generates Growtopia Google login links. Reuses the project's own HTTP layer.
// usage: node gen-login-link.js [count]
const fs = require('fs');
const path = require('path');
const { loginPacket, getLoginLink } = require('./utils/getLoginUrl');

function loadProxies() {
  const proxyFile = path.join(__dirname, 'proxy.txt');
  if (!fs.existsSync(proxyFile)) return [];
  return fs.readFileSync(proxyFile, 'utf8').split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && l.includes(':') && !l.startsWith('ip:port'))
    .map(l => {
      const parts = l.split(':');
      if (parts.length < 4) return null;
      const [ip, port, username, ...passwordParts] = parts;
      return { ip: ip.trim(), port: port.trim(), username: username.trim(), password: passwordParts.join(':').trim(), type: 'socks5' };
    })
    .filter(Boolean);
}

(async () => {
  const count = Math.max(1, Number(process.argv[2] || 1) || 1);
  const proxies = loadProxies();
  if (!proxies.length) return console.error('proxy.txt kosong / masih placeholder');
  for (let i = 0; i < count; i++) {
    const proxy = proxies[i % proxies.length];
    const [body, mac, rid, wk] = await loginPacket(proxy);
    const link = await getLoginLink(body, proxy);
    console.log(link ? `${link}\n  device: ${mac}:${rid}:${wk}` : '  GAGAL dapat link');
  }
})().catch((err) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
