const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const multer = require('multer');
const path = require('path');
const XLSX = require('xlsx');

// Configure multer for memory storage (no disk I/O)
// Worker doesn't need to save files to disk, just forward to main
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB max file size
  }
});

router.use(requireAuth);

// Dashboard - show local worker stats
router.get('/', async (req, res) => {
  try {
    const Process = require('../models/Process');
    const User = require('../models/User');
    
    const processes = await Process.find({ userId: req.session.userId })
      .sort({ createdAt: -1 })
      .limit(50);
    
    const user = await User.findById(req.session.userId);
    
    const { renderUserDashboard } = require('../views/user/dashboard');
    const workerId = process.env.WORKER_ID || 'worker';
    
    res.send(renderUserDashboard(
      req.session.username, 
      processes, 
      user,
      workerId,
      true // isWorker flag
    ));
  } catch (error) {
    console.error('Error loading dashboard:', error);
    res.status(500).send('Error loading dashboard');
  }
});

// Upload file - forward to main server
router.post('/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    const workerId = process.env.WORKER_ID;
    const fileExt = path.extname(req.file.originalname).toLowerCase();
    
    console.log(`[${workerId}] Processing upload: ${req.file.originalname} (${req.file.size} bytes, type: ${fileExt})`);
    
    let accounts = [];
    
    // Parse file based on extension
    if (fileExt === '.txt') {
      // Parse .txt file (email:password or email|password format)
      const fileContent = req.file.buffer.toString('utf-8');
      const lines = fileContent.split('\n').filter(line => line.trim());
      
      accounts = lines.map(line => {
        const separator = line.includes('|') ? '|' : ':';
        const parts = line.trim().split(separator);
        return {
          email: parts[0]?.trim(),
          password: parts.slice(1).join(separator).trim()
        };
      }).filter(acc => acc.email && acc.password);
      
    } else if (fileExt === '.xlsx') {
      // Parse .xlsx file (Excel)
      const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });
      
      accounts = data
        .filter(row => row && row.length >= 2)
        .map(row => ({
          email: row[0]?.toString().trim(),
          password: row[1]?.toString().trim()
        }))
        .filter(acc => acc.email && acc.password);
        
    } else {
      return res.status(400).json({ 
        message: 'Unsupported file format. Please upload .txt or .xlsx files.' 
      });
    }
    
    if (accounts.length === 0) {
      return res.status(400).json({ 
        message: 'No valid accounts found in file. Please check file format.' 
      });
    }
    
    console.log(`[${workerId}] Parsed ${accounts.length} accounts from ${req.file.originalname}`);
    
    // Get worker's mainSocket from app locals
    const mainSocket = req.app.get('mainSocket');
    
    if (!mainSocket || !mainSocket.connected) {
      return res.status(503).json({ 
        message: 'Worker not connected to main server. Please try again later.' 
      });
    }

    // Get user-specific settings if enabled, otherwise use global settings
    const User = require('../models/User');
    const user = await User.findById(req.session.userId);
    let changePassword, newPassword;

    if (user && user.customSettings && user.customSettings.enabled) {
      // Use user-specific custom settings
      changePassword = user.customSettings.changePassword;
      newPassword = user.customSettings.newPassword || process.env.NEW_PASSWORD;
      console.log(`[${workerId}] Using custom settings for user ${user.username}:`, {
        changePassword,
        customPassword: user.customSettings.newPassword ? 'Yes' : 'No (using default)'
      });
    } else {
      // Use global settings
      changePassword = process.env.CHANGE_PASSWORD === 'true';
      newPassword = process.env.NEW_PASSWORD;
      console.log(`[${workerId}] Using global settings for user ${user ? user.username : 'Unknown'}:`, {
        changePassword
      });
    }

    // Forward parsed accounts to main server
    console.log(`[${workerId}] Forwarding ${accounts.length} accounts to main server for processing`);
    
    // Check if connected to main server
    if (!mainSocket.connected) {
      console.error(`[${workerId}] ❌ Not connected to main server`);
      return res.status(503).send('Worker is not connected to main server. Please try again in a moment.');
    }
    
    // Wait for acknowledgement from main server with timeout
    const uploadPromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Main server response timeout (30s)'));
      }, 30000);
      
      mainSocket.emit('worker-upload', {
        workerId,
        userId: req.session.userId,
        username: req.session.username,
        fileName: req.file.originalname,
        accounts, // Send parsed accounts array, not raw file content
        options: {
          change_password: changePassword,
          new_password: newPassword
        }
      }, (response) => {
        clearTimeout(timeout);
        if (response && response.error) {
          reject(new Error(response.error));
        } else {
          resolve(response);
        }
      });
    });

    try {
      const result = await uploadPromise;
      console.log(`[${workerId}] Upload forwarded successfully, processorId: ${result.processorId}`);
      res.redirect('/user');
    } catch (err) {
      console.error(`[${workerId}] Upload forward failed: ${err.message}`);
      res.status(500).send(`Failed to forward upload to main server: ${err.message}`);
    }
  } catch (error) {
    console.error('[Worker] Upload error:', error);
    res.status(500).send(`Upload error: ${error.message}`);
  }
});

// Process detail - fetch from database (shared with main)
router.get('/process/:processorId', async (req, res) => {
  try {
    const Process = require('../models/Process');
    const User = require('../models/User');
    
    const [process, currentUser] = await Promise.all([
      Process.findOne({ processorId: req.params.processorId, userId: req.session.userId }),
      User.findById(req.session.userId).select('canDownloadSuccess')
    ]);
    
    if (!process) {
      return res.status(404).send('Process not found');
    }
    
    const { renderUserProcessDetail } = require('../views/user/processDetail');
    res.send(renderUserProcessDetail(process, currentUser?.canDownloadSuccess === true));
  } catch (error) {
    console.error('Error fetching process:', error);
    res.status(500).send('Error fetching process');
  }
});

// Cancel process - forward to main
router.post('/cancel/:processorId', async (req, res) => {
  try {
    const mainSocket = req.app.get('mainSocket');
    const workerId = process.env.WORKER_ID;
    
    if (!mainSocket || !mainSocket.connected) {
      return res.status(503).send('Not connected to main server. Please try again later.');
    }

    console.log(`[${workerId}] Forwarding cancel request for ${req.params.processorId} to main server`);
    
    mainSocket.emit('worker-cancel-process', {
      workerId,
      processorId: req.params.processorId,
      userId: req.session.userId
    });

    // Redirect back to dashboard after forwarding cancel request
    res.redirect('/user');
  } catch (error) {
    console.error('[Worker] Cancel error:', error);
    res.status(500).send(`Cancel error: ${error.message}`);
  }
});

// Download routes - direct database access (shared)
router.get('/download-success-excel/:processorId', async (req, res) => {
  const { downloadSuccessExcel } = require('../controllers/userController');
  return downloadSuccessExcel(req, res);
});

router.get('/download-success-txt/:processorId', async (req, res) => {
  const { downloadSuccessPipeSeparated } = require('../controllers/userController');
  return downloadSuccessPipeSeparated(req, res);
});

module.exports = router;
