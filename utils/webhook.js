const axios = require('axios');
require('dotenv').config();

const WEBHOOK_URL = process.env.WEBHOOK_URL ? `${process.env.WEBHOOK_URL}?wait=true` : null;

function createEmbed(stats) {
  return {
    embeds: [{
      title: "🔄 Bypass Progress",
      color: 0x00ff00,
      fields: [
        {
          name: "📊 Processing Status",
          value: `Processing ${stats.processed}/${stats.total} accounts`,
          inline: false
        },
        {
          name: "📋 Total Accounts",
          value: stats.total.toString(),
          inline: true
        },
        {
          name: "🗃️ Already in Database",
          value: stats.alreadyInDatabase.toString(),
          inline: true
        },
        {
          name: "🔗 Already Connected",
          value: stats.alreadyConnected.toString(),
          inline: true
        },
        {
          name: "✅ Success",
          value: stats.success.toString(),
          inline: true
        },
        {
          name: "❌ Failed",
          value: stats.failed.toString(),
          inline: true
        },
        {
          name: "🔑 Wrong Password",
          value: stats.wrongPassword.toString(),
          inline: true
        },
        {
          name: "🤖 Captcha Detected",
          value: stats.captcha.toString(),
          inline: true
        },
        {
          name: "📧 Email Not Found",
          value: stats.emailNotFound.toString(),
          inline: true
        },
        {
          name: "🔐 OTP Required",
          value: stats.twoFA.toString(),
          inline: true
        },
        {
          name: "🔒 2FA Login",
          value: stats.challengeLogin.toString(),
          inline: true
        }
      ],
      timestamp: new Date().toISOString(),
      footer: {
        text: "Bypass Bot Status"
      }
    }]
  };
}

async function sendWebhook(stats) {
  if (!WEBHOOK_URL) {
    console.error('WEBHOOK_URL is not defined in environment variables. Please check .env file.');
    return null;
  }
  try {
    const response = await axios.post(WEBHOOK_URL, createEmbed(stats), {
      headers: { 'Content-Type': 'application/json' },
      timeout: 10000
    });
    const messageId = response.data?.id || response.data?.message_id;
    console.log(`Webhook response:`, {
      status: response.status,
      messageId,
      data: JSON.stringify(response.data, null, 2)
    });
    if (!messageId) {
      console.error('No message ID found in response');
    }
    return messageId;
  } catch (error) {
    console.error(`Failed to send webhook: ${error.message}`, {
      status: error.response?.status,
      data: JSON.stringify(error.response?.data, null, 2),
      config: error.config?.url
    });
    return null;
  }
}

async function updateWebhook(messageId, stats) {
  if (!messageId || !WEBHOOK_URL) {
    console.error('Cannot update webhook: Invalid messageId or WEBHOOK_URL', { messageId, WEBHOOK_URL });
    return;
  }
  
  try {
    const webhookId = WEBHOOK_URL.split('?')[0].split('/')[5];
    const webhookToken = WEBHOOK_URL.split('?')[0].split('/')[6];
    const editUrl = `https://discord.com/api/webhooks/${webhookId}/${webhookToken}/messages/${messageId}`;
    
    const response = await axios.patch(editUrl, createEmbed(stats), {
      headers: { 'Content-Type': 'application/json' },
      timeout: 10000
    });
    // console.log(`Webhook update response:`, {
    //   status: response.status,
    //   data: JSON.stringify(response.data, null, 2)
    // });
  } catch (error) {
    console.error(`Failed to update webhook: ${error.message}`, {
      status: error.response?.status,
      data: JSON.stringify(error.response?.data, null, 2),
      config: error.config?.url
    });
    if (error.response?.status === 404) {
      console.warn('Webhook message not found. Attempting to send new webhook...');
      const newMessageId = await sendWebhook(stats);
      if (newMessageId) {
        console.log(`New webhook initialized with message ID: ${newMessageId}`);
        return newMessageId;
      }
    }
  }
}

module.exports = {
  sendWebhook,
  updateWebhook
};