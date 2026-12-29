const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();
const byProcessor = new Map();

function jalankanDenganSetelan(processorId, autoSolveCaptcha, fn) {
  const pref = {
    processorId: processorId || null,
    autoSolveCaptcha: typeof autoSolveCaptcha === 'boolean' ? autoSolveCaptcha : null
  };
  if (processorId) {
    byProcessor.set(processorId, pref.autoSolveCaptcha);
  }
  return storage.run(pref, async () => {
    try {
      return await fn();
    } finally {
      if (processorId) byProcessor.delete(processorId);
    }
  });
}

function getSetelanCaptcha(processorId = null) {
  const store = storage.getStore();
  if (store && typeof store.autoSolveCaptcha === 'boolean') {
    return store.autoSolveCaptcha;
  }
  if (processorId && byProcessor.has(processorId)) {
    const val = byProcessor.get(processorId);
    if (typeof val === 'boolean') return val;
  }
  return process.env.AUTO_SOLVE_CAPTCHA !== 'false';
}

module.exports = {
  jalankanDenganSetelan,
  getSetelanCaptcha,
  isAutoSolveCaptchaEnabled: getSetelanCaptcha
};
