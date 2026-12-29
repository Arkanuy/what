const { Client, GatewayIntentBits, SlashCommandBuilder, AttachmentBuilder, EmbedBuilder } = require('discord.js');
const fs = require('fs').promises;
const path = require('path');
const { MongoClient } = require('mongodb');
const process_account = require('./utils/account_processor_bot');
const { createTable, closeClient, checkEmailExists } = require('./utils/database');
require('dotenv').config();
const xlsx = require('xlsx');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages
  ]
});

const OWNER_ID = process.env.OWNER_ID;
const BALANCE_MONGO_URI = process.env.BALANCE_MONGO_URI;
const MAX_THREAD = parseInt(process.env.MAX_THREAD) || 10;

let balanceClient;
let balanceDb;
let balCollection;
let settingsCollection;

async function initializeDatabase() {
  balanceClient = new MongoClient(BALANCE_MONGO_URI);
  await balanceClient.connect();
  balanceDb = balanceClient.db("test");
  balCollection = balanceDb.collection("bals");
  settingsCollection = balanceDb.collection("settings");
}

async function deductBalance(discordId, amount) {
  const parsedAmount = parseFloat(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) return null;
  const idStr = discordId.toString();
  const result = await balCollection.findOneAndUpdate(
    { DiscordID: idStr, Balance: { $gte: parsedAmount } },
    { $inc: { Balance: -parsedAmount } },
    { returnDocument: "after" }
  );
  if (!result) {
    // Ensure user doc exists with 0 balance if absent
    await balCollection.updateOne(
      { DiscordID: idStr },
      { $setOnInsert: { DiscordID: idStr, Balance: 0 } },
      { upsert: true }
    );
    return null;
  }
  const doc = result.value !== undefined ? result.value : result;
  return doc ? (parseFloat(doc.Balance) || 0) : null;
}

async function refundBalance(discordId, amount) {
  const parsedAmount = parseFloat(amount);
  if (isNaN(parsedAmount) || parsedAmount <= 0) return false;
  await balCollection.updateOne(
    { DiscordID: discordId.toString() },
    { $inc: { Balance: parsedAmount } },
    { upsert: true }
  );
  return true;
}

async function getBalance(discordId) {
  const user = await balCollection.findOne({ DiscordID: discordId.toString() });
  const balance = user ? parseFloat(user.Balance) || 0 : 0;
  return balance;
}

async function getTokenCost() {
  const settings = await settingsCollection.findOne({ key: "bypass_cost" });
  const cost = settings ? parseFloat(settings.value) : 1.0;
  return cost;
}

async function getAllowedChannels() {
  const settings = await settingsCollection.findOne({ key: "allowed_channels" });
  return settings ? settings.value : [];
}

async function setTokenCost(newCost) {
  await settingsCollection.updateOne(
    { key: "bypass_cost" },
    { $set: { value: parseFloat(newCost) } },
    { upsert: true }
  );
  return true;
}

async function addAllowedChannel(channelId) {
  await settingsCollection.updateOne(
    { key: "allowed_channels" },
    { $addToSet: { value: String(channelId) } },
    { upsert: true }
  );
  return true;
}

async function removeAllowedChannel(channelId) {
  await settingsCollection.updateOne(
    { key: "allowed_channels" },
    { $pull: { value: { $in: [String(channelId), parseInt(channelId, 10)] } } },
    { upsert: true }
  );
  return true;
}

async function loadProxyList() {
  const proxyFilePath = path.join(__dirname, 'proxy.txt');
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

client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}!`);
  console.log(`Max threads configured: ${MAX_THREAD}`);
  await createTable();
  await initializeDatabase();
});

const bypassCommand = new SlashCommandBuilder()
  .setName('bypassemail')
  .setDescription('Upload a file with email|pw format to bypass accounts')
  .addAttachmentOption(option =>
    option.setName('file')
      .setDescription('The file containing email|pw (.txt or .xlsx)')
      .setRequired(true)
  )
  .addBooleanOption(option =>
    option.setName('change_password')
      .setDescription('Whether to change the password after successful bypass')
      .setRequired(false)
  )
  .addStringOption(option =>
    option.setName('new_password')
      .setDescription('The new password to set if change_password is true')
      .setRequired(false)
  )
  .addBooleanOption(option =>
    option.setName('force_bypass')
      .setDescription('Whether to force bypass without checking connection')
      .setRequired(false)
  );

const setPriceCommand = new SlashCommandBuilder()
  .setName('setprice')
  .setDescription('Set the cost per successful token generation (Owner only)')
  .addNumberOption(option =>
    option.setName('cost')
      .setDescription('The new cost per successful token')
      .setRequired(true)
  );

const addChannelCommand = new SlashCommandBuilder()
  .setName('addchannel')
  .setDescription('Add a channel to the allowed channels list (Owner only)')
  .addStringOption(option =>
    option.setName('channel_id')
      .setDescription('The ID of the channel to add')
      .setRequired(true)
  );

const removeChannelCommand = new SlashCommandBuilder()
  .setName('removechannel')
  .setDescription('Remove a channel from the allowed channels list (Owner only)')
  .addStringOption(option =>
    option.setName('channel_id')
      .setDescription('The ID of the channel to remove')
      .setRequired(true)
  );

const stopCommand = new SlashCommandBuilder()
  .setName('stop')
  .setDescription('Stop a running process by its processor ID')
  .addStringOption(option =>
    option.setName('processor_id')
      .setDescription('The ID of the process to stop')
      .setRequired(true)
  );

async function registerCommands() {
  await client.application.commands.set([bypassCommand, setPriceCommand, addChannelCommand, removeChannelCommand, stopCommand]);
}

client.once('ready', () => {
  registerCommands();
});

function isValidPassword(password) {
  if (!password) return false;
  if (password.length < 8) return false;
  if (!/[A-Z]/.test(password)) return false;
  if (!/[a-z]/.test(password)) return false;
  if (!/\d/.test(password)) return false;
  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password)) return false;
  return true;
}

function generateSixDigitId() {
  const id = Math.floor(100000 + Math.random() * 900000).toString();
  return id;
}

class ProcessingLogger {
  constructor(userId, interaction, processorId) {
    this.userId = userId;
    this.interaction = interaction;
    this.logs = [];
    this.startTime = Date.now() / 1000;
    this.lastMessage = null;
    this.webhookExpired = false;
    this.channelId = interaction.channelId;
    this.channel = interaction.channel;
    this.processorId = processorId;
    this.lastUpdateTime = 0;
    this.updateLock = false;
    this.forceUpdate = false;
  }

  log(message) {
    const elapsed = (Date.now() / 1000) - this.startTime;
    const logMessage = `[${elapsed.toFixed(1)}s] [Processor ${this.processorId}] ${message}`;
    this.logs.push(logMessage);
    console.log(`User ${this.userId}: ${logMessage}`);
  }

  async updateStatus(embed, forceUpdate = false) {
    if (this.updateLock && !forceUpdate) return;
    
    const now = Date.now();
    if (!forceUpdate && now - this.lastUpdateTime < 3000) return;
    
    this.updateLock = true;
    this.lastUpdateTime = now;
    
    try {
      if (this.webhookExpired) {
        try {
          if (this.lastMessage && !this.lastMessage.deleted) {
            await this.lastMessage.edit({ embeds: [embed] });
          } else {
            this.lastMessage = await this.channel.send({ embeds: [embed] });
          }
        } catch (error) {
          console.error(`Failed to update fallback message: ${error.message}`);
          this.log(`Status update failed: ${embed.data.title}`);
        }
      } else {
        try {
          await this.interaction.editReply({ embeds: [embed] });
        } catch (error) {
          if (error.code === 10008 || error.code === 10015 || error.message.includes('Invalid Webhook Token') || error.message.includes('Unknown Webhook')) {
            console.warn('Webhook token expired, switching to fallback mode.');
            this.webhookExpired = true;
            try {
              this.lastMessage = await this.channel.send({ embeds: [embed] });
            } catch (sendError) {
              console.error(`Failed to send fallback message: ${sendError.message}`);
            }
          } else {
            console.error(`Failed to update status: ${error.message}`);
            try {
              if (!this.lastMessage || this.lastMessage.deleted) {
                this.lastMessage = await this.channel.send({ embeds: [embed] });
              } else {
                await this.lastMessage.edit({ embeds: [embed] });
              }
            } catch (fallbackError) {
              console.error(`Fallback also failed: ${fallbackError.message}`);
            }
          }
        }
      }
    } catch (error) {
      console.error(`Critical error in updateStatus: ${error.message}`);
    } finally {
      this.updateLock = false;
    }
  }

  async sendFinalMessage(content, embed, files = []) {
    try {
      if (this.webhookExpired) {
        await this.channel.send({ content, embeds: [embed], files });
      } else {
        try {
          await this.interaction.editReply({ content, embeds: [embed], files });
        } catch (error) {
          if (error.code === 10008 || error.code === 10015 || error.message.includes('Invalid Webhook Token') || error.message.includes('Unknown Webhook')) {
            await this.channel.send({ content, embeds: [embed], files });
          } else {
            throw error;
          }
        }
      }
    } catch (error) {
      console.error(`Failed to send final message: ${error.message}`);
      try {
        await this.channel.send({ content, embeds: [embed], files });
      } catch (fallbackError) {
        console.error(`Final fallback failed: ${fallbackError.message}`);
      }
    }
  }
}

class ThreadManager {
  constructor(options, globalQueueManager, task) {
    this.options = options;
    this.globalQueueManager = globalQueueManager;
    this.task = task;
    this.results = [];
    this.stats = null;
    this.logger = null;
  }

  async processAll(emailList, stats, logger) {
    this.stats = stats;
    this.logger = logger;
    this.results = [];
    const proxyList = await loadProxyList();
    const isCanceled = () => this.task.canceled;
    
    const tasks = emailList.map(([email, password], index) => async () => {
      while (!this.globalQueueManager.requestThreadSlot()) {
        if (this.task.canceled) {
          return { email: email || 'unknown', password: password || 'unknown', status: false, message: 'Task canceled' };
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      
      try {
        if (this.task.canceled) {
          this.stats.skipped++;
          this.stats.processed++;
          const result = { email: email || 'unknown', password: password || 'unknown', status: false, message: 'Task canceled' };
          this.results.push(result);
          this.logger.log(`🚫 Task canceled: ${email}`);
          return result;
        }
        
        if (!email || !password) {
          this.stats.failed++;
          this.stats.processed++;
          const result = { email: email || 'unknown', password: password || 'unknown', status: false, message: 'Invalid format' };
          this.results.push(result);
          this.logger.log(`🚫 Invalid format: ${email || 'unknown'}`);
          return result;
        }
        
        const existsInDb = await checkEmailExists(email);
        if (existsInDb) {
          this.stats.alreadyInDatabase++;
          this.stats.processed++;
          const result = { email, password, status: false, message: 'Already in database' };
          this.results.push(result);
          this.logger.log(`🗃️ Already in database: ${email}`);
          return result;
        }
        
        let accountTimer = null;
        let result;
        try {
          result = await Promise.race([
            process_account(email, password, proxyList, index, 5, { ...this.options, isCanceled, processorId: this.task.processorId }),
            new Promise((_, reject) => {
              accountTimer = setTimeout(() => reject(new Error('Process timeout')), 560000);
            })
          ]);
        } finally {
          if (accountTimer) clearTimeout(accountTimer);
        }
        
        this.stats.processed++;
        this.results.push({ email, password, status: !!(result && result.status), message: result?.message || '' });
        
        if (!result || !result.status) {
          const messageLower = String(result?.message || '').toLowerCase();
          if (messageLower.includes('email_not_found')) {
            this.stats.notFound++;
            this.logger.log(`🚫 Not Found: ${email}`);
          } else if (messageLower.includes('wrong_password')) {
            this.stats.wrongPassword++;
            this.logger.log(`🔑 Wrong Password: ${email}`);
          } else if (messageLower.includes('recaptcha_challenge') || messageLower.includes('captcha_or_rate_limit')) {
            this.stats.captcha++;
            this.logger.log(`🤖 Captcha Detected: ${email}`);
          } else if (messageLower.includes('2fa_required') || messageLower.includes('otp_required')) {
            this.stats.twoFA++;
            this.logger.log(`🔐 2FA Required: ${email}`);
          } else if (messageLower.includes('already_connected')) {
            this.stats.alreadyConnected++;
            this.logger.log(`🔗 Already Connected: ${email}`);
          } else if (messageLower.includes('challenge_login')) {
            this.stats.challengeLogin++;
            this.logger.log(`🔐 Challenge Login: ${email}`);
          } else {
            this.stats.failed++;
            this.logger.log(`❌ Failed: ${email} - ${result.message}`);
          }
        } else if (result.saveToSuccess) {
          this.stats.success++;
          this.logger.log(`✅ Success: ${email}`);
        }
        
        return result;
      } catch (error) {
        if (error.message === 'Task canceled') {
          this.stats.skipped++;
          this.stats.processed++;
          const result = { email, password, status: false, message: 'Task canceled' };
          this.results.push(result);
          this.logger.log(`🚫 Task canceled during processing: ${email}`);
          return result;
        }
        
        this.stats.failed++;
        this.stats.processed++;
        const result = { email, password, status: false, message: error.message };
        this.results.push(result);
        this.logger.log(`❌ Error processing ${email}: ${error.message}`);
        return result;
      } finally {
        this.globalQueueManager.releaseThreadSlot();
      }
    });
    
    const promises = tasks.map(task => task());
    await Promise.all(promises);
    return this.results;
  }
}

class GlobalQueueManager {
  constructor(maxThreads = MAX_THREAD) {
    this.maxThreads = maxThreads;
    this.activeThreads = 0;
    this.queue = [];
    this.isProcessing = false;
    this.activeTasks = new Map();
  }

  requestThreadSlot() {
    if (this.activeThreads < this.maxThreads) {
      this.activeThreads++;
      return true;
    }
    return false;
  }

  releaseThreadSlot() {
    this.activeThreads = Math.max(0, this.activeThreads - 1);
  }

  async enqueueCommand(interaction, emailList, options, tokenCost) {
    const processorId = generateSixDigitId();
    const task = {
      interaction,
      emailList,
      options,
      tokenCost,
      processorId,
      userId: interaction.user.id,
      canceled: false
    };
    this.queue.push(task);
    const position = this.queue.length;
    
    if (position > 1) {
      const queueEmbed = new EmbedBuilder()
        .setTitle('⏳ Account Uploaded')
        .setDescription(`Your request has been added to the queue. Position: ${position}\nProcessor ID: ${processorId}`)
        .setColor(0xffff00)
        .setFooter({ text: 'Please wait for your turn...' });
      await interaction.editReply({ embeds: [queueEmbed] });
    }
    
    if (!this.isProcessing) {
      this.processQueue();
    }
  }

  async processQueue() {
    if (this.queue.length === 0) {
      this.isProcessing = false;
      return;
    }
    
    this.isProcessing = true;
    const task = this.queue.shift();
    
    if (task.canceled) {
      try {
        const refundTotal = (task.emailList?.length || 0) * (task.tokenCost || 0);
        if (refundTotal > 0) await refundBalance(task.userId, refundTotal);
        if (task.options?.filePath) await fs.unlink(task.options.filePath).catch(() => {});
        await task.interaction.editReply({ content: `Task ${task.processorId} was canceled while queued. Balance refunded.` }).catch(() => {});
      } catch (_) {}
      this.processQueue();
      return;
    }
    
    this.activeTasks.set(task.processorId, task);
    
    try {
      await this.processUserRequest(task);
    } finally {
      this.activeTasks.delete(task.processorId);
      this.processQueue();
    }
  }

  async processUserRequest(task) {
    const { interaction, emailList, options, tokenCost, processorId, userId } = task;
    const logger = new ProcessingLogger(userId, interaction, processorId);
    const uploadsDir = path.join(__dirname, 'Uploads');
    await fs.mkdir(uploadsDir, { recursive: true });
    
    const filePath = path.join(uploadsDir, interaction.options.getAttachment('file').name);
    const failedFilePath = path.join(uploadsDir, `failed_${userId}.txt`);
    const notFoundFilePath = path.join(uploadsDir, `not_found_${userId}.txt`);
    const successFilePath = path.join(uploadsDir, `success_${userId}.txt`);
    const unprocessFilePath = path.join(uploadsDir, `unprocess_${userId}.txt`);
    
    const stats = {
      total: emailList.length,
      processed: 0,
      success: 0,
      failed: 0,
      notFound: 0,
      alreadyInDatabase: 0,
      alreadyConnected: 0,
      wrongPassword: 0,
      captcha: 0,
      twoFA: 0,
      challengeLogin: 0,
      skipped: 0
    };
    
    logger.log(`Initialized processing for ${stats.total} accounts with ${this.maxThreads} threads`);
    
    const initialEmbed = new EmbedBuilder()
      .setTitle('🔄 Processing Accounts')
      .setColor(0x00ff00)
      .addFields(
        { name: 'Progress', value: `0/${stats.total} (0.0%)`, inline: false },
        { name: 'Status', value: `✅ Success: 0\n❌ Failed: 0\n🚫 Not Found: 0\n🗃️ Already in Database: 0\n🔗 Already Connected: 0\n🔑 Wrong Password: 0\n🤖 Captcha: 0\n🔐 OTP/2FA: 0`, inline: false },
        { name: 'Threading', value: `🧵 Max Threads: ${this.maxThreads}\n⚡ Active: ${this.activeThreads}`, inline: false },
        { name: 'Time', value: '⏱️ Elapsed: 0s', inline: false },
        { name: 'Cost', value: `${(stats.total * tokenCost).toFixed(2)} <a:wl:1295031147134193795> deducted`, inline: false },
        { name: 'Processor ID', value: `📌 ${processorId}`, inline: false }
      )
      .setFooter({ text: 'Processing...' });
      
    await logger.updateStatus(initialEmbed, true);
    
    let updateInterval;
    let lastProcessed = 0;
    
    const updateProgress = async (force = false) => {
      if (task.canceled && !force) return;
      
      const currentProcessed = stats.processed;
      if (!force && currentProcessed === lastProcessed) return;
      lastProcessed = currentProcessed;
      
      const progressPercentage = stats.total > 0 ? (currentProcessed / stats.total) * 100 : 0;
      const elapsed = (Date.now() / 1000) - logger.startTime;
      const avgTime = elapsed / Math.max(currentProcessed, 1);
      const eta = currentProcessed < stats.total ? avgTime * (stats.total - currentProcessed) : 0;
      
      const progressBarLength = 20;
      const filledLength = Math.round(progressBarLength * currentProcessed / stats.total);
      const bar = '█'.repeat(filledLength) + '░'.repeat(progressBarLength - filledLength);
      
      const updatedEmbed = new EmbedBuilder()
        .setTitle('🔄 Processing Accounts')
        .setColor(0x00ff00)
        .addFields(
          { name: 'Progress', value: `${currentProcessed}/${stats.total} (${progressPercentage.toFixed(1)}%)`, inline: false },
          { name: 'Status', value: `✅ Success: ${stats.success}\n❌ Failed: ${stats.failed}\n🚫 Not Found: ${stats.notFound}\n🗃️ Already in Database: ${stats.alreadyInDatabase}\n🔗 Already Connected: ${stats.alreadyConnected}\n🔑 Wrong Password: ${stats.wrongPassword}\n🤖 Captcha: ${stats.captcha}\n🔐 OTP/2FA: ${stats.twoFA + stats.challengeLogin}\n[${bar}]`, inline: false },
          { name: 'Threading', value: `🧵 Max Threads: ${this.maxThreads}\n⚡ Active: ${this.activeThreads}`, inline: false },
          { name: 'Time', value: `⏱️ Elapsed: ${elapsed.toFixed(1)}s${eta > 0 ? `\n🔮 ETA: ${eta.toFixed(1)}s` : ''}\n⚡ Avg: ${avgTime.toFixed(1)}s/account`, inline: false },
          { name: 'Cost', value: `${(stats.total * tokenCost).toFixed(2)} <a:wl:1295031147134193795> deducted`, inline: false },
          { name: 'Processor ID', value: `📌 ${processorId}`, inline: false }
        )
        .setFooter({ text: 'Processing...' });
        
      await logger.updateStatus(updatedEmbed, force);
    };
    
    const threadManager = new ThreadManager(options, this, task);
    
    try {
      updateInterval = setInterval(async () => {
        if (task.canceled) {
          clearInterval(updateInterval);
          return;
        }
        await updateProgress();
      }, 2000);
      
      const results = await threadManager.processAll(emailList, stats, logger);
      clearInterval(updateInterval);
      
      for (const result of results) {
        const { email, password, status, message } = result;
        if (!status) {
          const messageLower = message.toLowerCase();
          if (messageLower.includes('email_not_found')) {
            await fs.appendFile(notFoundFilePath, `${email}|${password}|Email not found\n`);
          } else if (messageLower.includes('already in database')) {
            await fs.appendFile(failedFilePath, `${email}|${password}|Already in database\n`);
          } else if (messageLower.includes('task canceled')) {
            await fs.appendFile(failedFilePath, `${email}|${password}|Task canceled\n`);
          } else {
            await fs.appendFile(failedFilePath, `${email}|${password}|${message}\n`);
          }
        } else {
          await fs.appendFile(successFilePath, `${email}\n`);
        }
      }
      
      const refundAmount = (stats.failed + stats.notFound + stats.alreadyInDatabase + stats.alreadyConnected + stats.wrongPassword + stats.captcha + stats.twoFA + stats.challengeLogin + stats.skipped) * tokenCost;
      if (refundAmount > 0) {
        await refundBalance(interaction.user.id, refundAmount);
        logger.log(`Refunded ${refundAmount.toFixed(2)} <a:wl:1295031147134193795> for failed accounts`);
      }
      
      const successRate = stats.total > 0 ? (stats.success / stats.total) * 100 : 0;
      const elapsed = (Date.now() / 1000) - logger.startTime;
      const avgTime = stats.processed > 0 ? elapsed / stats.processed : 0;
      
      const finalEmbed = new EmbedBuilder()
        .setTitle('🎉 Processing Completed')
        .setColor(0x00ff00)
        .addFields(
          { name: 'Results', value: `${stats.processed}/${stats.total} (100.0%)`, inline: false },
          { name: 'Status', value: `✅ Success: ${stats.success}\n❌ Failed: ${stats.failed}\n🚫 Not Found: ${stats.notFound}\n🗃️ Already in Database: ${stats.alreadyInDatabase}\n🔗 Already Connected: ${stats.alreadyConnected}\n🔑 Wrong Password: ${stats.wrongPassword}\n🤖 Captcha: ${stats.captcha}\n🔐 OTP/2FA: ${stats.twoFA + stats.challengeLogin}\n🚫 Skipped: ${stats.skipped}`, inline: false },
          { name: 'Threading', value: `🧵 Max Threads Used: ${this.maxThreads}\n⚡ Peak Performance: ${Math.min(this.maxThreads, stats.total)} concurrent`, inline: false },
          { name: 'Success Rate', value: `📈 ${successRate.toFixed(1)}%`, inline: false },
          { name: 'Time', value: `⏱️ Total: ${elapsed.toFixed(1)}s\n⚡ Avg: ${avgTime.toFixed(1)}s/account`, inline: false },
          { name: 'Cost', value: `${(stats.success * tokenCost).toFixed(2)} <a:wl:1295031147134193795> deducted, ${refundAmount.toFixed(2)} <a:wl:1295031147134193795> refunded`, inline: false },
          { name: 'Results', value: '📬 Sent via DM', inline: false },
          { name: 'Processor ID', value: `📌 ${processorId}`, inline: false }
        )
        .setFooter({ text: 'Completed' });
      
      try {
        const dmChannel = await interaction.user.createDM();
        const files = [];
        
        if (stats.success > 0) {
          try {
            const successContent = await fs.readFile(successFilePath, 'utf8');
            if (successContent.trim()) {
              files.push(new AttachmentBuilder(Buffer.from(successContent), { name: `success_${userId}.txt` }));
            }
          } catch (err) {
            console.log('No success file found');
          }
        }
        
        if (stats.failed > 0 || stats.alreadyInDatabase > 0 || stats.alreadyConnected > 0 || stats.wrongPassword > 0 || stats.captcha > 0 || stats.twoFA > 0 || stats.challengeLogin > 0 || stats.skipped > 0) {
          try {
            const failedContent = await fs.readFile(failedFilePath, 'utf8');
            if (failedContent.trim()) {
              files.push(new AttachmentBuilder(Buffer.from(failedContent), { name: `failed_${userId}.txt` }));
            }
          } catch (err) {
            console.log('No failed file found');
          }
        }
        
        if (stats.notFound > 0) {
          try {
            const notFoundContent = await fs.readFile(notFoundFilePath, 'utf8');
            if (notFoundContent.trim()) {
              files.push(new AttachmentBuilder(Buffer.from(notFoundContent), { name: `not_found_${userId}.txt` }));
            }
          } catch (err) {
            console.log('No not found file found');
          }
        }
        
        if (files.length > 0) {
          await dmChannel.send({
            content: 'Bypass processing complete! Here are your results:',
            files
          });
        } else {
          await dmChannel.send({ content: 'No results to send. All accounts failed or were invalid.' });
        }
      } catch (dmError) {
        console.error('Could not send DM:', dmError.message);
        await interaction.followUp({ content: 'Processing complete but could not send DM. Please check your privacy settings.', ephemeral: true }).catch(() => {});
      }
      
      await logger.sendFinalMessage('Processing complete! Check your DM for the results.', finalEmbed);
      
    } catch (error) {
      clearInterval(updateInterval);
      
      if (error.message === 'Task canceled') {
        logger.log(`Task ${processorId} canceled by user`);
        
        const processedEmails = new Set(threadManager.results.map(result => result.email));
        const unprocessedAccounts = emailList.filter(([email]) => !processedEmails.has(email));
        
        if (unprocessedAccounts.length > 0) {
          const unprocessContent = unprocessedAccounts.map(([email, password]) => `${email}|${password}\n`).join('');
          await fs.writeFile(unprocessFilePath, unprocessContent);
        }
        
        for (const result of threadManager.results) {
          const { email, password, status, message } = result;
          if (!status) {
            const messageLower = message.toLowerCase();
            if (messageLower.includes('email_not_found')) {
              await fs.appendFile(notFoundFilePath, `${email}|${password}|Email not found\n`);
            } else if (messageLower.includes('already in database')) {
              await fs.appendFile(failedFilePath, `${email}|${password}|Already in database\n`);
            } else if (messageLower.includes('task canceled')) {
              await fs.appendFile(failedFilePath, `${email}|${password}|Task canceled\n`);
            } else {
              await fs.appendFile(failedFilePath, `${email}|${password}|${message}\n`);
            }
          } else {
            await fs.appendFile(successFilePath, `${email}\n`);
          }
        }
        
        const refundAmount = (stats.total - stats.success) * tokenCost;
        if (refundAmount > 0) {
          await refundBalance(interaction.user.id, refundAmount);
          logger.log(`Refunded ${refundAmount.toFixed(2)} <a:wl:1295031147134193795> for canceled task`);
        }
        
        const elapsed = (Date.now() / 1000) - logger.startTime;
        const finalEmbed = new EmbedBuilder()
          .setTitle('🛑 Processing Canceled')
          .setColor(0xff0000)
          .addFields(
            { name: 'Results', value: `${stats.processed}/${stats.total} (${((stats.processed / stats.total) * 100).toFixed(1)}%)`, inline: false },
            { name: 'Status', value: `✅ Success: ${stats.success}\n❌ Failed: ${stats.failed}\n🚫 Not Found: ${stats.notFound}\n🗃️ Already in Database: ${stats.alreadyInDatabase}\n🔗 Already Connected: ${stats.alreadyConnected}\n🔑 Wrong Password: ${stats.wrongPassword}\n🤖 Captcha: ${stats.captcha}\n🔐 OTP/2FA: ${stats.twoFA + stats.challengeLogin}\n🚫 Skipped: ${stats.skipped}`, inline: false },
            { name: 'Time', value: `⏱️ Total: ${elapsed.toFixed(1)}s`, inline: false },
            { name: 'Cost', value: `${(stats.success * tokenCost).toFixed(2)} <a:wl:1295031147134193795> deducted, ${refundAmount.toFixed(2)} <a:wl:1295031147134193795> refunded`, inline: false },
            { name: 'Processor ID', value: `📌 ${processorId}`, inline: false }
          )
          .setFooter({ text: 'Canceled' });
          
        try {
          const dmChannel = await interaction.user.createDM();
          const files = [];
          
          if (stats.success > 0) {
            try {
              const successContent = await fs.readFile(successFilePath, 'utf8');
              if (successContent.trim()) {
                files.push(new AttachmentBuilder(Buffer.from(successContent), { name: `success_${userId}.txt` }));
              }
            } catch (err) {
              console.log('No success file found');
            }
          }
          
          if (stats.failed > 0 || stats.alreadyInDatabase > 0 || stats.alreadyConnected > 0 || stats.wrongPassword > 0 || stats.captcha > 0 || stats.twoFA > 0 || stats.challengeLogin > 0 || stats.skipped > 0) {
            try {
              const failedContent = await fs.readFile(failedFilePath, 'utf8');
              if (failedContent.trim()) {
                files.push(new AttachmentBuilder(Buffer.from(failedContent), { name: `failed_${userId}.txt` }));
              }
            } catch (err) {
              console.log('No failed file found');
            }
          }
          
          if (stats.notFound > 0) {
            try {
              const notFoundContent = await fs.readFile(notFoundFilePath, 'utf8');
              if (notFoundContent.trim()) {
                files.push(new AttachmentBuilder(Buffer.from(notFoundContent), { name: `not_found_${userId}.txt` }));
              }
            } catch (err) {
              console.log('No not found file found');
            }
          }
          
          if (unprocessedAccounts.length > 0) {
            try {
              const unprocessContent = await fs.readFile(unprocessFilePath, 'utf8');
              if (unprocessContent.trim()) {
                files.push(new AttachmentBuilder(Buffer.from(unprocessContent), { name: `unprocess_${userId}.txt` }));
              }
            } catch (err) {
              console.log('No unprocess file found');
            }
          }
          
          if (files.length > 0) {
            await dmChannel.send({
              content: 'Bypass processing canceled. Here are the partial results:',
              files
            });
          } else {
            await dmChannel.send({ content: 'No results to send. Processing was canceled.' });
          }
        } catch (dmError) {
          console.error('Could not send DM:', dmError.message);
          await interaction.followUp({ content: 'Processing canceled but could not send DM. Please check your privacy settings.', ephemeral: true }).catch(() => {});
        }
        
        await logger.sendFinalMessage('Processing canceled. Check your DM for partial results.', finalEmbed);
      } else {
        console.error(`Processing error: ${error.message}`);
        const errorEmbed = new EmbedBuilder()
          .setTitle('❌ Processing Error')
          .setDescription(error.message)
          .setColor(0xff0000);
        await logger.sendFinalMessage('Processing failed due to an error.', errorEmbed);
      }
    } finally {
      for (const file of [filePath, successFilePath, failedFilePath, notFoundFilePath, unprocessFilePath]) {
        try {
          await fs.access(file);
          await fs.unlink(file);
        } catch (err) {
          if (err.code !== 'ENOENT') {
            console.error(`Failed to delete file ${file}: ${err.message}`);
          }
        }
      }
    }
  }
}

const globalQueueManager = new GlobalQueueManager(MAX_THREAD);

client.on('interactionCreate', async interaction => {
  if (!interaction.isCommand()) return;
  const { commandName } = interaction;
  
  if (commandName === 'setprice') {
    if (interaction.user.id !== OWNER_ID) {
      return interaction.reply({ content: 'Only the bot owner can use this command.', ephemeral: true });
    }
    const cost = interaction.options.getNumber('cost');
    if (!Number.isFinite(cost) || cost <= 0) {
      return interaction.reply({ content: 'Token cost must be a positive number.', ephemeral: true });
    }
    const success = await setTokenCost(cost);
    if (success) {
      await interaction.reply({ content: `Token cost set to ${cost.toFixed(2)} <a:wl:1295031147134193795>`, ephemeral: true });
    } else {
      await interaction.reply({ content: 'Failed to set token cost.', ephemeral: true });
    }
  }
  
  if (commandName === 'addchannel') {
    if (interaction.user.id !== OWNER_ID) {
      return interaction.reply({ content: 'Only the bot owner can use this command.', ephemeral: true });
    }
    const channelId = interaction.options.getString('channel_id');
    if (!/^\d+$/.test(channelId)) {
      return interaction.reply({ content: 'Invalid channel ID.', ephemeral: true });
    }
    const success = await addAllowedChannel(channelId);
    if (success) {
      await interaction.reply({ content: `Channel ${channelId} added to allowed channels.`, ephemeral: true });
    } else {
      return interaction.reply({ content: 'Failed to add channel.', ephemeral: true });
    }
  }
  
  if (commandName === 'removechannel') {
    if (interaction.user.id !== OWNER_ID) {
      return interaction.reply({ content: 'Only the bot owner can use this command.', ephemeral: true });
    }
    const channelId = interaction.options.getString('channel_id');
    if (!/^\d+$/.test(channelId)) {
      return interaction.reply({ content: 'Invalid channel ID.', ephemeral: true });
    }
    const success = await removeAllowedChannel(channelId);
    if (success) {
      await interaction.reply({ content: `Channel ${channelId} removed from allowed channels.`, ephemeral: true });
    } else {
      return interaction.reply({ content: 'Failed to remove channel.', ephemeral: true });
    }
  }
  
  if (commandName === 'stop') {
    const processorId = interaction.options.getString('processor_id');
    const taskInQueue = globalQueueManager.queue.find(t => t.processorId === processorId);
    const taskInActive = globalQueueManager.activeTasks.get(processorId);
    
    let task = null;
    if (taskInQueue) {
      task = taskInQueue;
    } else if (taskInActive) {
      task = taskInActive;
    }
    
    if (!task) {
      return interaction.reply({ content: 'Task not found.', ephemeral: true });
    }
    
    if (task.userId !== interaction.user.id) {
      return interaction.reply({ content: 'You do not have permission to stop this task.', ephemeral: true });
    }
    
    task.canceled = true;
    return interaction.reply({ content: `Task ${processorId} has been canceled.`, ephemeral: true });
  }
  
  if (commandName === 'bypassemail') {
    await interaction.deferReply();
    
    const allowedChannels = (await getAllowedChannels()).map(c => String(c));
    if (allowedChannels.length > 0 && !allowedChannels.includes(String(interaction.channelId))) {
      return interaction.editReply({ content: 'This command can only be used in specified channels.' });
    }
    
    const file = interaction.options.getAttachment('file');
    if (!file) {
      return interaction.editReply({ content: 'Please upload a file.' });
    }
    
    if (!file.name.endsWith('.txt') && !file.name.endsWith('.xlsx')) {
      return interaction.editReply({ content: 'Please upload a .txt or .xlsx file.' });
    }
    
    const changePassword = interaction.options.getBoolean('change_password') ?? false;
    const newPassword = interaction.options.getString('new_password')?.trim() || null;
    const forceBypass = interaction.options.getBoolean('force_bypass') ?? true;
    
    if (changePassword) {
      if (!newPassword || newPassword === '') {
        return interaction.editReply({ content: 'Please provide a new password when change_password is true.' });
      }
      if (!isValidPassword(newPassword)) {
        return interaction.editReply({ content: 'The new password must be at least 8 characters long, contain both uppercase and lowercase letters, at least one number, and at least one special character.' });
      }
    }
    
    try {
      const uploadsDir = path.join(__dirname, 'Uploads');
      await fs.mkdir(uploadsDir, { recursive: true });
      const filePath = path.join(uploadsDir, file.name);
      const response = await fetch(file.url);
      let emailList = [];
      
      if (file.name.endsWith('.txt')) {
        const fileContent = await response.text();
        await fs.writeFile(filePath, fileContent);
        emailList = fileContent
          .split('\n')
          .map(line => line.trim())
          .filter(line => line)
          .map(line => line.split('|'));
      } else if (file.name.endsWith('.xlsx')) {
        const arrayBuffer = await response.arrayBuffer();
        await fs.writeFile(filePath, Buffer.from(arrayBuffer));
        const workbook = xlsx.readFile(filePath);
        const sheetName = workbook.SheetNames[0];
        const sheet = workbook.Sheets[sheetName];
        const rows = xlsx.utils.sheet_to_json(sheet, { header: 1 });
        
        for (const row of rows) {
          if (row.length < 2) continue;
          const email = row[0] ? row[0].toString().trim() : '';
          let password = '';
          for (let i = 1; i < row.length; i++) {
            const cellValue = row[i] ? row[i].toString().trim() : '';
            if (cellValue !== '') {
              password = cellValue;
              break;
            }
          }
          if (email !== '' && password !== '') {
            emailList.push([email, password]);
          }
        }
      }
      
      if (emailList.length === 0) {
        return interaction.editReply({ content: 'The uploaded file is empty or not in the correct format.' });
      }
      
      const totalAccounts = emailList.length;
      const tokenCost = await getTokenCost();
      const totalCost = totalAccounts * tokenCost;
      const newBalance = await deductBalance(interaction.user.id, totalCost);
      
      if (newBalance === null) {
        const currentBalance = await getBalance(interaction.user.id);
        return interaction.editReply({ content: `Insufficient balance! You need ${totalCost.toFixed(2)} <a:wl:1295031147134193795> but you only have ${currentBalance.toFixed(2)} <a:wl:1295031147134193795>.` });
      }
      
      await globalQueueManager.enqueueCommand(interaction, emailList, { change_password: changePassword, new_password: newPassword, force_bypass: forceBypass }, tokenCost);
    } catch (error) {
      console.error(`Error processing file: ${error.message}`);
      const errorEmbed = new EmbedBuilder()
        .setTitle('❌ Processing Error')
        .setDescription(error.message)
        .setColor(0xff0000);
      await interaction.editReply({ embeds: [errorEmbed] });
    }
  }
});

async function loginBot() {
  try {
    await client.login(process.env.DISCORD_TOKEN);
  } catch (error) {
    console.error(`Failed to login: ${error.message}`);
    console.log('Retrying login in 5 seconds...');
    await new Promise(resolve => setTimeout(resolve, 5000));
    loginBot();
  }
}

loginBot();

process.on('SIGINT', async () => {
  await closeClient();
  if (balanceClient) {
    await balanceClient.close();
  }
  client.destroy();
  console.log('Bot shut down gracefully.');
  process.exit(0);
});

module.exports = {
  loadProxyList
}