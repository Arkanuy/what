const fs = require('fs').promises;
const path = require('path');

async function listProfileDirs(root) {
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    const dirs = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(root, entry.name);
      try {
        const stat = await fs.stat(fullPath);
        dirs.push({ name: entry.name, fullPath, mtimeMs: stat.mtimeMs });
      } catch (_) {}
    }
    return dirs;
  } catch (_) {
    return [];
  }
}

async function pruneStaleProfiles({ root, retentionMs = 6 * 3600000, keep = [], onLog = null } = {}) {
  const summary = { scanned: 0, deleted: 0, skippedBusy: 0, skippedFresh: 0, failed: 0 };
  const keepSet = new Set(keep || []);
  const dirs = await listProfileDirs(root);
  const now = Date.now();
  summary.scanned = dirs.length;

  for (const dir of dirs) {
    if (keepSet.has(dir.name)) {
      summary.skippedFresh++;
      continue;
    }
    if (now - dir.mtimeMs <= retentionMs) {
      summary.skippedFresh++;
      continue;
    }
    try {
      await fs.rm(dir.fullPath, { recursive: true, force: true, maxRetries: 2 });
      summary.deleted++;
      if (onLog) onLog(`removed stale profile ${dir.name}`);
    } catch (err) {
      if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
        summary.skippedBusy++;
      } else {
        summary.failed++;
      }
    }
  }

  return summary;
}

module.exports = {
  listProfileDirs,
  pruneStaleProfiles
};
