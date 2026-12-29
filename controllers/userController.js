const crypto = require('crypto');
const multer = require('multer');
const path = require('path');
const fs = require('fs').promises;
const xlsx = require('xlsx');
const Process = require('../models/Process');
const User = require('../models/User');
const { getSettings } = require('../config/settings');

const storage = multer.diskStorage({
    destination: async (req, file, cb) => {
        const uploadDir = path.join(__dirname, '../uploads');
        try {
            await fs.mkdir(uploadDir, { recursive: true });
        } catch (error) {
            console.error('Error creating upload directory:', error);
        }
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(path.basename(file.originalname || '')).toLowerCase();
        const safeExt = ext === '.txt' || ext === '.xlsx' ? ext : '.tmp';
        cb(null, `${Date.now()}-${crypto.randomUUID()}${safeExt}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 50 * 1024 * 1024 }
});

const getDashboard = async (req, res) => {
    try {
        const user = await User.findById(req.session.userId);
        const processes = await Process.find({ userId: req.session.userId })
            .sort({ startTime: -1 })
            .select('-successEmails -alreadyConnectedEmails -alreadyInDatabaseEmails -originalAccounts -successAccounts -accountsWithBackupCodes -logs');
        const { renderUserDashboard } = require('../views/user/dashboard');
        res.send(renderUserDashboard(req.session.username, processes, user));
    } catch (error) {
        console.error('Error loading dashboard:', error);
        res.status(500).send('Error loading dashboard');
    }
};

const uploadFile = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).send('No file uploaded');
        }

        const filePath = req.file.path;
        const fileExt = path.extname(req.file.originalname).toLowerCase();
        let emailList = [];

        if (fileExt === '.txt') {
            const content = await fs.readFile(filePath, 'utf8');
            const lines = content.split('\n').map(line => line.trim()).filter(line => line);
            
            emailList = lines.map(line => {
                let email, password, recoveryEmail, backupCode1, backupCode2, twoFactorUrl, secretKey;
                
                const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                const urlPattern = /^https?:\/\/[^\s]+$/;
                
                let separator = null;
                if (line.includes('----')) {
                    separator = '----';
                } else if (line.includes('\t')) {
                    separator = '\t';
                } else if (line.includes('|')) {
                    separator = '|';
                } else if (line.includes(':')) {
                    separator = ':';
                } else {
                    console.warn('Invalid format (no separator found):', line);
                    return null;
                }
                
                const parts = line.split(separator);
                email = parts[0]?.trim();
                password = parts[1]?.trim();
                
                recoveryEmail = null;
                backupCode1 = null;
                backupCode2 = null;
                secretKey = null;
                twoFactorUrl = null;
                const backupCodePattern = /^\d{8}$/;
                const backupCodes = [];
                
                for (let i = 2; i < parts.length; i++) {
                    const field = parts[i]?.trim();
                    if (!field) continue;
                    
                    if (emailPattern.test(field)) {
                        recoveryEmail = field;
                        continue;
                    }
                    
                    if (urlPattern.test(field)) {
                        twoFactorUrl = field;
                        continue;
                    }
                    
                    if (backupCodePattern.test(field)) {
                        backupCodes.push(field);
                        continue;
                    }
                    
                    const fieldCleaned = field.replace(/\s+/g, '');
                    if ((fieldCleaned.length === 16 || fieldCleaned.length === 32) && /^[a-z2-7]+$/i.test(fieldCleaned)) {
                        secretKey = fieldCleaned.toUpperCase();
                        continue;
                    }
                }
                
                backupCode1 = backupCodes[0] || null;
                backupCode2 = backupCodes[1] || null;
                
                if (!email || !password) {
                    console.warn('Missing email or password:', line);
                    return null;
                }
                
                return { email, password, recoveryEmail, backupCode1, backupCode2, secretKey, twoFactorUrl };
            }).filter(account => account !== null);
            
        } else if (fileExt === '.xlsx') {
            const workbook = xlsx.readFile(filePath);
            const sheetName = workbook.SheetNames[0];
            const sheet = workbook.Sheets[sheetName];
            const data = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: null });
            
            emailList = data.map((row, rowIndex) => {
                if (!row || row.length === 0 || row.every(cell => cell === null || cell === undefined || cell === '')) {
                    return null;
                }
                
                const allCells = row.map(cell => {
                    if (cell === null || cell === undefined || cell === '') return null;
                    return cell.toString().trim();
                });
                
                const cleanedRow = allCells.filter(cell => cell !== null && cell.length > 0);
                if (cleanedRow.length === 0) return null;
                
                const firstCell = cleanedRow[0];
                
                if (cleanedRow.length >= 2) {
                    const email = cleanedRow[0] || null;
                    const password = cleanedRow[1] || null;
                    
                    if (!email || email.length === 0 || !password || password.length === 0) {
                        return null;
                    }
                    
                    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                    const backupCodePattern = /^\d{8}$/;
                    const urlPattern = /^https?:\/\/[^\s]+$/;
                    
                    let recoveryEmail = null;
                    let secretKey = null;
                    let twoFactorUrl = null;
                    const backupCodes = [];
                    
                    for (let i = 2; i < cleanedRow.length; i++) {
                        const field = cleanedRow[i];
                        if (!field) continue;
                        
                        if (emailPattern.test(field)) {
                            recoveryEmail = field;
                            continue;
                        }
                        
                        if (urlPattern.test(field)) {
                            twoFactorUrl = field;
                            continue;
                        }
                        
                        const fieldCleanedDigits = field.replace(/\s+/g, '');
                        if (backupCodePattern.test(fieldCleanedDigits)) {
                            backupCodes.push(fieldCleanedDigits);
                            continue;
                        }
                        
                        const fieldCleaned = field.replace(/\s+/g, '');
                        if ((fieldCleaned.length === 16 || fieldCleaned.length === 32) && /^[a-z2-7]+$/i.test(fieldCleaned)) {
                            secretKey = fieldCleaned.toUpperCase();
                            continue;
                        }
                    }
                    
                    const backupCode1 = backupCodes[0] || null;
                    const backupCode2 = backupCodes[1] || null;
                    
                    console.log(`Parsed: ${email} | Password: ${password.substring(0,4)}*** | Recovery: ${recoveryEmail || 'N/A'} | Backup1: ${backupCode1 || 'N/A'} | Backup2: ${backupCode2 || 'N/A'} | SecretKey: ${secretKey ? 'YES' : 'N/A'} | TwoFactorUrl: ${twoFactorUrl ? 'YES' : 'N/A'}`);
                    return { email, password, recoveryEmail, backupCode1, backupCode2, secretKey, twoFactorUrl };
                }
                
                if (firstCell.includes('|')) {
                    const pipeParts = firstCell.split('|').map(p => p.trim()).filter(p => p.length > 0);
                    const email = pipeParts[0] || null;
                    const password = pipeParts[1] || null;
                    
                    if (!email || !password) return null;
                    
                    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                    const backupCodePattern = /^\d{8}$/;
                    const urlPattern = /^https?:\/\/[^\s]+$/;
                    
                    let recoveryEmail = null;
                    let secretKey = null;
                    let twoFactorUrl = null;
                    const backupCodes = [];
                    
                    for (let i = 2; i < pipeParts.length; i++) {
                        const field = pipeParts[i];
                        if (!field) continue;
                        
                        if (emailPattern.test(field)) {
                            recoveryEmail = field;
                            continue;
                        }
                        
                        if (urlPattern.test(field)) {
                            twoFactorUrl = field;
                            continue;
                        }
                        
                        const fieldCleanedDigits = field.replace(/\s+/g, '');
                        if (backupCodePattern.test(fieldCleanedDigits)) {
                            backupCodes.push(fieldCleanedDigits);
                            continue;
                        }
                        
                        const fieldCleaned = field.replace(/\s+/g, '');
                        if ((fieldCleaned.length === 16 || fieldCleaned.length === 32) && /^[a-z2-7]+$/i.test(fieldCleaned)) {
                            secretKey = fieldCleaned.toUpperCase();
                            continue;
                        }
                    }
                    
                    const backupCode1 = backupCodes[0] || null;
                    const backupCode2 = backupCodes[1] || null;
                    
                    console.log(`Parsed (pipe): ${email} | Password: ${password.substring(0,4)}*** | Recovery: ${recoveryEmail || 'N/A'} | Backup1: ${backupCode1 || 'N/A'} | Backup2: ${backupCode2 || 'N/A'} | SecretKey: ${secretKey ? 'YES' : 'N/A'} | TwoFactorUrl: ${twoFactorUrl ? 'YES' : 'N/A'}`);
                    return { email, password, recoveryEmail, backupCode1, backupCode2, secretKey, twoFactorUrl };
                }
                
                let parts = [];
                if (cleanedRow.length === 1 && firstCell.includes(' ')) {
                    parts = firstCell.split(/\s+/).filter(p => p.length > 0);
                } else {
                    parts = cleanedRow;
                }
                
                if (parts.length === 0) return null;
                
                const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                const fourDigitPattern = /^\d{4}$/;
                const urlPattern = /^https?:\/\/[^\s]+$/;
                
                let email = null;
                let password = null;
                let recoveryEmail = null;
                let backupCode1 = null;
                let backupCode2 = null;
                let twoFactorUrl = null;
                
                const fourDigitGroups = [];
                const nonDigitParts = [];
                
                for (const part of parts) {
                    if (fourDigitPattern.test(part)) {
                        fourDigitGroups.push(part);
                    } else if (urlPattern.test(part)) {
                        twoFactorUrl = part;
                    } else {
                        nonDigitParts.push(part);
                    }
                }
                
                for (let i = 0; i < nonDigitParts.length; i++) {
                    const part = nonDigitParts[i];
                    
                    if (!email && emailPattern.test(part)) {
                        email = part;
                    }
                    else if (email && !recoveryEmail && emailPattern.test(part)) {
                        recoveryEmail = part;
                    }
                    else if (email && !password) {
                        password = part;
                    }
                }
                
                if (fourDigitGroups.length >= 4) {
                    backupCode1 = fourDigitGroups[0] + fourDigitGroups[1];
                    backupCode2 = fourDigitGroups[2] + fourDigitGroups[3];
                } else if (fourDigitGroups.length === 2) {
                    backupCode1 = fourDigitGroups[0];
                    backupCode2 = fourDigitGroups[1];
                }
                
                if (!email || !password) return null;
                
                let secretKey = null;
                for (let i = 0; i < parts.length - 7; i++) {
                    const eightGroups = parts.slice(i, i + 8).join('');
                    if (eightGroups.length === 32 && /^[a-z2-7]{32}$/i.test(eightGroups)) {
                        secretKey = eightGroups.toUpperCase();
                        break;
                    }
                }
                
                if (!secretKey) {
                    for (let i = 0; i < parts.length - 3; i++) {
                        const fourGroups = parts.slice(i, i + 4).join('');
                        if (fourGroups.length === 16 && /^[a-z2-7]{16}$/i.test(fourGroups)) {
                            secretKey = fourGroups.toUpperCase();
                            break;
                        }
                    }
                }
                
                console.log(`Parsed (space): ${email} | Password: ${password.substring(0,4)}*** | Backup1: ${backupCode1 || 'N/A'} | Backup2: ${backupCode2 || 'N/A'} | SecretKey: ${secretKey ? 'YES' : 'N/A'} | TwoFactorUrl: ${twoFactorUrl ? 'YES' : 'N/A'}`);
                return { email, password, recoveryEmail, backupCode1, backupCode2, secretKey, twoFactorUrl };
            }).filter(account => account !== null);
            
        } else {
            await fs.unlink(filePath);
            return res.status(400).send('Invalid file format');
        }

        if (emailList.length === 0) {
            await fs.unlink(filePath);
            return res.status(400).send('No valid email|password pairs found');
        }

        console.log(`Parsed ${emailList.length} accounts from ${req.file.originalname}`);
        console.log('Sample account:', emailList[0]);

        const user = await User.findById(req.session.userId);
        let changePassword, newPassword;

        if (user && user.customSettings && user.customSettings.enabled) {
            changePassword = user.customSettings.changePassword;
            newPassword = user.customSettings.newPassword || getSettings().NEW_PASSWORD;
            console.log(`Using custom settings for user ${user.username}:`, {
                changePassword,
                customPassword: user.customSettings.newPassword ? 'Yes' : 'No (using default)'
            });
        } else {
            const settings = getSettings();
            changePassword = settings.CHANGE_PASSWORD;
            newPassword = settings.NEW_PASSWORD;
            console.log(`Using global settings for user ${user ? user.username : 'Unknown'}:`, {
                changePassword
            });
        }
        
        const proxyFilePath = path.join(__dirname, '../proxy.txt');
        let proxyContent = '';
        try {
            proxyContent = await fs.readFile(proxyFilePath, 'utf8');
            console.log('Proxy file loaded successfully');
        } catch (error) {
            console.warn('Warning: proxy.txt not found, will use local network');
        }
        
        const options = {
            change_password: changePassword,
            new_password: newPassword,
            proxy: proxyContent
        };

        console.log('Processing with settings:', options.change_password ? 'Password change enabled' : 'Password change disabled');
        console.log('Proxy configured:', proxyContent ? `${proxyContent.split('\n').filter(p => p.trim()).length} proxies` : 'local network');

        const globalQueueManager = req.app.get('globalQueueManager');
        const processorId = await globalQueueManager.enqueueCommand(
            emailList,
            options,
            req.session.userId,
            req.session.username,
            req.file.originalname
        );

        // Simpan berkas di uploads/ (permintaan Arkan 2026-12-27): jangan dihapus,
        // supaya daftar akun yang dipakai bisa ditelusuri lagi.
        console.log(`[upload] disimpan: ${filePath}`);

        res.redirect(`/user/process/${processorId}`);
    } catch (error) {
        console.error('Error uploading file:', error);
        if (req.file) console.error(`[upload] berkas tetap disimpan: ${req.file.path}`);
        res.status(500).send('Error processing file');
    }
};

const getProcessDetail = async (req, res) => {
    try {
        const [process, currentUser] = await Promise.all([
            Process.findOne({ processorId: req.params.processorId, userId: req.session.userId }),
            User.findById(req.session.userId).select('canDownloadSuccess')
        ]);

        if (!process) {
            return res.status(404).send('Process not found');
        }

        const { renderUserProcessDetail } = require('../views/user/processDetail');

        // Rincian kegagalan per akun (alasan asli dari worker/node).
        const failedData = (process.failedData || []).map(f => ({
            email: f.email || '',
            errorType: f.errorType || f.message || 'unknown'
        }));

        // Alasan yang belum masuk kategori mana pun (penampung otherFailureReasons).
        const lainnya = Array.isArray(process.otherFailureReasons)
            ? process.otherFailureReasons
            : (process.otherFailureReasons ? [process.otherFailureReasons] : []);

        res.send(renderUserProcessDetail(
            process,
            currentUser?.canDownloadSuccess === true,
            { failedData, lainnya }
        ));
    } catch (error) {
        console.error('Error loading process detail:', error);
        res.status(500).send('Error loading process detail');
    }
};

const cancelProcess = async (req, res) => {
    try {
        const { processorId } = req.params;
        const process = await Process.findOne({ processorId, userId: req.session.userId });

        if (!process) {
            return res.status(404).send('Process not found');
        }

        const globalQueueManager = req.app.get('globalQueueManager');
        const canceled = globalQueueManager.cancelTask(processorId);

        if (canceled) {
            await Process.findOneAndUpdate(
                { processorId },
                { canceled: true, status: 'canceled' }
            );
        }

        res.redirect(`/user/process/${processorId}`);
    } catch (error) {
        console.error('Error canceling process:', error);
        res.status(500).send('Error canceling process');
    }
};

const downloadSuccessExcel = async (req, res) => {
    try {
        const currentUser = await User.findById(req.session.userId);
        if (!currentUser || !currentUser.canDownloadSuccess) {
            return res.status(403).send(`
                <!DOCTYPE html>
                <html><head><title>Access Denied</title>
                <script src="https://cdn.tailwindcss.com"></script></head>
                <body class="bg-gray-900 min-h-screen flex items-center justify-center">
                <div class="bg-gray-800 p-8 rounded-lg text-center max-w-md">
                    <div class="text-5xl mb-4">🔒</div>
                    <h2 class="text-white text-xl font-bold mb-2">Download Not Permitted</h2>
                    <p class="text-gray-400 mb-6">You do not have permission to download success files. Please contact your administrator.</p>
                    <a href="javascript:history.back()" class="bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700">Go Back</a>
                </div></body></html>`);
        }

        const process = await Process.findOne({ 
            processorId: req.params.processorId,
            userId: req.session.userId 
        });
        
        if (!process) {
            return res.status(404).send('Process not found');
        }
        
        if (!process.successAccounts || process.successAccounts.length === 0) {
            return res.status(404).send('No success results found');
        }

        const excelData = [
            ['Email', 'Password', 'Backup Code 1', 'Backup Code 2']
        ];
        
        process.successAccounts.forEach(account => {
            excelData.push([
                account.email || '',
                account.password || '',
                account.backupCode1 || '',
                account.backupCode2 || ''
            ]);
        });

        const workbook = xlsx.utils.book_new();
        const worksheet = xlsx.utils.aoa_to_sheet(excelData);
        
        worksheet['!cols'] = [
            { wch: 30 },
            { wch: 25 },
            { wch: 25 },
            { wch: 25 }
        ];
        
        worksheet['!freeze'] = { xSplit: 0, ySplit: 1 };
        
        xlsx.utils.book_append_sheet(workbook, worksheet, 'Success');
        
        const buffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
        
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=success_${process.processorId}.xlsx`);
        res.send(buffer);
    } catch (error) {
        console.error('Error downloading success Excel:', error);
        res.status(500).send('Error downloading Excel file');
    }
};

const downloadSuccessPipeSeparated = async (req, res) => {
    try {
        const currentUser = await User.findById(req.session.userId);
        if (!currentUser || !currentUser.canDownloadSuccess) {
            return res.status(403).send(`
                <!DOCTYPE html>
                <html><head><title>Access Denied</title>
                <script src="https://cdn.tailwindcss.com"></script></head>
                <body class="bg-gray-900 min-h-screen flex items-center justify-center">
                <div class="bg-gray-800 p-8 rounded-lg text-center max-w-md">
                    <div class="text-5xl mb-4">🔒</div>
                    <h2 class="text-white text-xl font-bold mb-2">Download Not Permitted</h2>
                    <p class="text-gray-400 mb-6">You do not have permission to download success files. Please contact your administrator.</p>
                    <a href="javascript:history.back()" class="bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700">Go Back</a>
                </div></body></html>`);
        }

        const process = await Process.findOne({ 
            processorId: req.params.processorId,
            userId: req.session.userId 
        });
        
        if (!process) {
            return res.status(404).send('Process not found');
        }
        
        if (!process.successAccounts || process.successAccounts.length === 0) {
            return res.status(404).send('No success results found');
        }

        const pipeSeparatedData = process.successAccounts.map(account => {
            const parts = [
                account.email || '',
                account.password || '',
                account.backupCode1 || '',
                account.backupCode2 || ''
            ];
            
            while (parts.length > 0 && parts[parts.length - 1] === '') {
                parts.pop();
            }
            
            return parts.join('|');
        }).join('\n');

        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename=success_${process.processorId}.txt`);
        res.send(pipeSeparatedData);
    } catch (error) {
        console.error('Error downloading pipe-separated results:', error);
        res.status(500).send('Error downloading file');
    }
};

module.exports = {
    getDashboard,
    uploadFile,
    getProcessDetail,
    cancelProcess,
    downloadSuccessExcel,
    downloadSuccessPipeSeparated,
    upload
};