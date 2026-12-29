const process_account = require('../utils/account_processor_bot');
const { loadProxyList } = require('../utils/helpers');
const { checkEmailExists } = require('../utils/database');
const login = require('../utils/loginGoogle');
const BrowserInit = require('../helpers/initBrowser');

class ThreadManager {
  constructor(threadId, proxy, globalQueueManager) {
    this.threadId = threadId;
    this.proxy = proxy;
    this.isActive = false;
    this.isCanceled = false; // Add this
    this.cancelReason = null;
    this.currentBatch = null;
    this.globalQueueManager = globalQueueManager;
    this.page = null;
    this.screenshotInterval = null;

    // Register this processor
    this.globalQueueManager.registerProcessor(threadId, this);
  }

  trackBrowser(browser) {
    if (this.globalQueueManager && typeof this.globalQueueManager.registerBrowser === 'function' && browser) {
      this.globalQueueManager.registerBrowser(this.threadId, browser);
    }
  }

  untrackBrowser(browser) {
    if (this.globalQueueManager && typeof this.globalQueueManager.unregisterBrowser === 'function' && browser) {
      this.globalQueueManager.unregisterBrowser(this.threadId, browser);
    }
  }

  async start(task) {
    this.isActive = true;
    this.isCanceled = false; // Reset cancel flag
    this.cancelReason = null;
    
    try {
      // Process the task
      await this.processBatch(task);
    } catch (error) {
      console.error(`Thread ${this.threadId} error:`, error);
    } finally {
      this.isActive = false;
      this.globalQueueManager.releaseThreadSlot();
    }
  }

  cancel(reason = 'manual_cancel') {
    this.cancelReason = reason;
    console.log(`[ThreadManager ${this.threadId}] ⚠️ CANCEL called - reason: ${reason}`);
    this.isCanceled = true;
    this.isActive = false;
  }

  async processBatch(batch) {
    const processorId = this.threadId;
    
    this.globalQueueManager.emitProcessorLog(processorId, `Starting batch ${batch._id}`, 'info');
    this.globalQueueManager.updateProcessorStats(processorId, {
      currentBatch: batch._id,
      status: 'initializing'
    });

    let browserInit = null;

    try {
      // Initialize browser using BrowserInit class
      browserInit = new BrowserInit(this.proxy, this.threadId, `thread_${this.threadId}`, false, false);
      const success = await browserInit.initBrowser();
      
      if (!success || !browserInit.page) {
        throw new Error("Browser initialization failed");
      }
      
      const page = browserInit.page;
      const browser = browserInit.browser;
      
      this.page = page;
      this.browser = browser;
      this.browserInit = browserInit;
      this.trackBrowser(browser);
      
      this.globalQueueManager.emitProcessorLog(processorId, 'Browser initialized', 'info');
      this.globalQueueManager.updateProcessorStats(processorId, {
        status: 'browser_initialized'
      });

      // Start screenshot interval with re-entrancy guard
      let screenshotBusy = false;
      this.screenshotInterval = setInterval(async () => {
        if (this.isCanceled) {
          clearInterval(this.screenshotInterval);
          this.screenshotInterval = null;
          return;
        }
        if (screenshotBusy) return;
        screenshotBusy = true;
        try {
          if (this.page && !this.page.isClosed()) {
            const screenshot = await this.page.screenshot({ 
              encoding: 'base64',
              type: 'jpeg',
              quality: 60
            });
            this.globalQueueManager.emitProcessorUpdate(processorId, {
              status: 'processing'
            }, screenshot);
          }
        } catch (e) {
          // Ignore screenshot errors
        } finally {
          screenshotBusy = false;
        }
      }, 2000);

      // Process each account in batch
      for (let i = 0; i < batch.data.length; i++) {
        const account = batch.data[i];
        
        // Check if email already exists in database
        const emailExists = await checkEmailExists(account.email);
        
        if (emailExists) {
          this.globalQueueManager.emitProcessorLog(
            processorId, 
            `⏭️ Skipped ${i + 1}/${batch.data.length}: ${account.email} (already in database)`,
            'warning'
          );
          this.globalQueueManager.incrementSkipped(processorId);
          continue; // Skip to next account
        }
        
        this.globalQueueManager.emitProcessorLog(
          processorId, 
          `Processing account ${i + 1}/${batch.data.length}: ${account.email}`,
          'info'
        );

        const loginResult = await login(
          page, 
          account.email, 
          account.password, 
          account.recoveryEmail || "", 
          processorId,
          account.backupCode1 || null,
          account.backupCode2 || null,
          account.secretKey || null,
          () => this.isCanceled, // Pass cancel callback
          account.twoFactorUrl || null
        );

        // Check for cancellation after login
        if (this.isCanceled) {
          this.globalQueueManager.emitProcessorLog(
            processorId, 
            'Process canceled by user',
            'warning'
          );
          // Cleanup before breaking
          if (this.screenshotInterval) {
            clearInterval(this.screenshotInterval);
            this.screenshotInterval = null;
          }
          if (browserInit) {
            this.untrackBrowser(browserInit.browser);
            await browserInit.close();
            browserInit = null;
          }
          this.globalQueueManager.updateProcessorStats(processorId, {
            status: 'canceled',
            currentBatch: null
          });
          return;
        }

        if (!loginResult.status) {
          this.globalQueueManager.emitProcessorError(
            processorId,
            loginResult.message,
            this.getErrorType(loginResult.message)
          );
          this.globalQueueManager.incrementFailed(processorId);
        } else {
          this.globalQueueManager.emitProcessorLog(
            processorId,
            `✓ Success: ${account.email}`,
            'info'
          );
          this.globalQueueManager.incrementSuccess(processorId);
        }

        // Take screenshot after each account
        try {
          const screenshot = await page.screenshot({ 
            encoding: 'base64',
            type: 'jpeg',
            quality: 60
          });
          this.globalQueueManager.emitProcessorUpdate(processorId, {
            status: 'processing',
            currentAccount: `${i + 1}/${batch.data.length}`
          }, screenshot);
        } catch (e) {}
      }

      clearInterval(this.screenshotInterval);
      this.screenshotInterval = null;
      if (browserInit) {
        this.untrackBrowser(browserInit.browser);
        await browserInit.close();
      }
      
      this.globalQueueManager.emitProcessorLog(processorId, 'Batch completed', 'info');
      this.globalQueueManager.updateProcessorStats(processorId, {
        status: 'completed',
        currentBatch: null
      });
      
      // Return to exit function properly
      return;

    } catch (error) {
      this.globalQueueManager.emitProcessorError(
        processorId,
        error.message,
        'exception'
      );
      
      // Cleanup on error
      if (this.screenshotInterval) {
        clearInterval(this.screenshotInterval);
        this.screenshotInterval = null;
      }
      
      if (browserInit) {
        try {
          this.untrackBrowser(browserInit.browser);
          await browserInit.close();
        } catch (e) {
          console.error(`Error closing browser: ${e.message}`);
        }
      }
      
      this.globalQueueManager.updateProcessorStats(processorId, {
        status: 'error',
        currentBatch: null
      });
    }
  }

  getErrorType(message) {
    const errorMap = {
      // Process Control
      'process_canceled': 'Process Canceled',
      
      // Authentication Errors
      'email_not_found': 'Email Not Found',
      'wrong_password': 'Wrong Password',
      
      // Captcha/Security
      'recaptcha_challenge': 'Captcha Detected',
      'text_captcha': 'Text Captcha',
      'rate_limit': 'Rate Limited',
      'email_rejected': 'Email Rejected',
      
      // 2FA & Challenges (NO RETRY - final failures)
      'otp_required': '2FA Required',
      'challenge_login': 'Challenge Login',
      'identity_verification_challenge': 'Identity Verification Challenge',
      'challenge_login_backup_code_failed': 'Challenge - Backup Code Failed',
      'backup_code_option_not_found': 'Challenge - Backup Code Option Not Found',
      'backup_code_input_failed': 'Challenge - Backup Code Input Failed',
      'both_backup_codes_failed': 'Challenge - Both Backup Codes Failed',
      'first_backup_code_failed_no_second': 'Challenge - First Code Failed',
      'no_backup_codes_provided': 'Challenge - No Backup Codes',
      'try_another_way_button_not_found': 'Challenge - Button Not Found',
      'recovery_email_required': 'Challenge Login - Recovery Email',
      'challenge_login_recovery_unavailable': 'Challenge Login - Recovery Unavailable',
      'recovery_challenge_failed': 'Challenge Login - Recovery Failed',
      'challenge_timeout': 'Challenge Timeout',
      
      // Technical Errors
      'timeout': 'Timeout',
      'network_error': 'Network Error',
      'email_input_timeout': 'Email Input Timeout',
      'password_input_timeout': 'Password Input Timeout',
      'password_field_not_available': 'Password Field Error',
      'password_field_unavailable': 'Password Field Error',
      'unexpected_url': 'Unexpected URL',
      'unexpected_final_url': 'Unexpected Final URL',
      'tunnel_connection_failed': 'Tunnel Connection Failed'
    };
    
    // Check if message contains key
    const msg = String(message || '');
    for (const [key, value] of Object.entries(errorMap)) {
      if (msg.includes(key)) {
        return value;
      }
    }
    
    return 'Unknown Error';
  }
}

module.exports = ThreadManager;