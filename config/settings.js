// Read and update runtime settings backed by environment variables
function getSettings() {
  return {
    CHANGE_PASSWORD: process.env.CHANGE_PASSWORD === 'true',
    NEW_PASSWORD: process.env.NEW_PASSWORD || ''
  };
}

// Get a specific setting from environment variables
function getSetting(key) {
  const settings = getSettings();
  return settings[key];
}

// Update a single setting at runtime and propagate to connected workers
function updateSetting(key, value) {
  const allowedKeys = new Set(['CHANGE_PASSWORD', 'NEW_PASSWORD']);
  if (!allowedKeys.has(key)) {
    return false;
  }
  process.env[key] = String(value);
  if (typeof global.__hermesPushWorkerConfig === 'function') {
    try {
      global.__hermesPushWorkerConfig(`updateSetting:${key}`);
    } catch (_) {}
  }
  return true;
}

function updateSettings(newSettings) {
  if (!newSettings || typeof newSettings !== 'object') return false;
  let updated = false;
  for (const [k, v] of Object.entries(newSettings)) {
    if (updateSetting(k, v)) updated = true;
  }
  return updated;
}

module.exports = {
  getSettings,
  getSetting,
  updateSetting,
  updateSettings
};
