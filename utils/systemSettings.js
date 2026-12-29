async function getSystemSettings() {
  return {
    autoSolveCaptcha: process.env.AUTO_SOLVE_CAPTCHA !== 'false',
    changePassword: process.env.CHANGE_PASSWORD === 'true',
    newPassword: process.env.NEW_PASSWORD || ''
  };
}

function terapkanKeEnv(settings = {}) {
  if (typeof settings.autoSolveCaptcha === 'boolean') {
    process.env.AUTO_SOLVE_CAPTCHA = String(settings.autoSolveCaptcha);
  }
  if (typeof settings.changePassword === 'boolean') {
    process.env.CHANGE_PASSWORD = String(settings.changePassword);
  }
  if (typeof settings.newPassword === 'string' && settings.newPassword) {
    process.env.NEW_PASSWORD = settings.newPassword;
  }
}

module.exports = {
  getSystemSettings,
  terapkanKeEnv
};
