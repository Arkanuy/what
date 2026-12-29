const path = require('path');
const xlsx = require('xlsx');
const bcrypt = require('bcrypt');
const User = require('../models/User');
const Process = require('../models/Process');
const SuccessBatch = require('../models/SuccessBatch');
const { generatePassword } = require('../services/passwordGenerator');
const { v4: uuidv4 } = require('uuid');
const { getSettings, updateSetting } = require('../config/settings');

const getDashboard = async (req, res) => {
    try {
        console.log('[AdminController] getDashboard: starting...');
        const users = await User.find({ role: 'user' }).sort({ createdAt: -1 });
        console.log('[AdminController] getDashboard: users fetched -', users.length);

        const processDashboardLimit = parseInt(process.env.ADMIN_DASHBOARD_PROCESS_LIMIT || '200', 10);
        const batchDashboardLimit = parseInt(process.env.ADMIN_DASHBOARD_BATCH_LIMIT || '200', 10);

        const [processes, successBatches] = await Promise.all([
            Process.find({})
                .sort({ startTime: -1, createdAt: -1 })
                .limit(processDashboardLimit)
                .select('processorId username fileName status stats startTime checked')
                .lean(),
            SuccessBatch.find({})
                .sort({ createdAt: -1 })
                .limit(batchDashboardLimit)
                .select('batchId createdAt batchType totalSuccess downloaded')
                .lean()
        ]);

        console.log('[AdminController] getDashboard: processes fetched -', processes.length);
        console.log('[AdminController] getDashboard: success batches fetched -', successBatches.length);

        const settings = getSettings();
        const { renderAdminDashboard } = require('../views/admin/dashboard');
        console.log('[AdminController] getDashboard: rendering HTML...');
        const html = renderAdminDashboard(req.session.username, users, processes, successBatches, settings);
        console.log('[AdminController] getDashboard: sending response...');
        res.send(html);
        console.log('[AdminController] getDashboard: complete!');
    } catch (error) {
        console.error('[AdminController] ❌ getDashboard error:', error.message);
        console.error(error.stack);
        res.status(500).send('Error loading dashboard');
    }
};

const createUser = async (req, res) => {
    try {
        const { username, password } = req.body;
        const existingUser = await User.findOne({ username });

        if (existingUser) {
            return res.status(400).send('Username already exists');
        }

        const finalPassword = password || generatePassword();
        const hashedPassword = await bcrypt.hash(finalPassword, 10);

        await User.create({
            username,
            password: hashedPassword,
            role: 'user',
            createdBy: req.session.username
        });

        const { renderUserCreated } = require('../views/admin/userCreated');
        res.send(renderUserCreated(username, finalPassword));
    } catch (error) {
        console.error('Error creating user:', error);
        res.status(500).send('Error creating user');
    }
};

const getUserHistory = async (req, res) => {
    try {
        const user = await User.findById(req.params.userId);
        if (!user) {
            return res.status(404).send('User not found');
        }

        const processes = await Process.find({ userId: user._id.toString() }).sort({ startTime: -1 });
        const { renderUserHistory } = require('../views/admin/userHistory');
        res.send(renderUserHistory(user, processes));
    } catch (error) {
        console.error('Error loading user history:', error);
        res.status(500).send('Error loading user history');
    }
};

const getProcessDetail = async (req, res) => {
    try {
        const process = await Process.findOne({ processorId: req.params.processorId });
        if (!process) {
            return res.status(404).send('Process not found');
        }

        const { renderAdminProcessDetail } = require('../views/admin/processDetail');
        res.send(renderAdminProcessDetail(process));
    } catch (error) {
        console.error('Error loading process detail:', error);
        res.status(500).send('Error loading process detail');
    }
};

const cancelProcess = async (req, res) => {
    try {
        const { processorId } = req.params;
        const globalQueueManager = req.app.get('globalQueueManager');
        
        const canceled = globalQueueManager.cancelTask(processorId);
        if (canceled) {
            await Process.findOneAndUpdate(
                { processorId },
                { canceled: true, status: 'canceled' }
            );
        }

        res.redirect(`/admin/process/${processorId}`);
    } catch (error) {
        console.error('Error canceling process:', error);
        res.status(500).send('Error canceling process');
    }
};

const deleteProcessByDate = async (req, res) => {
    try {
        const { startDate, endDate } = req.body;
        
        const start = new Date(startDate);
        start.setHours(0, 0, 0, 0);
        
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);

        const result = await Process.deleteMany({
            startTime: {
                $gte: start,
                $lte: end
            }
        });

        res.json({ 
            success: true, 
            deletedCount: result.deletedCount,
            message: `Deleted ${result.deletedCount} processes`
        });
    } catch (error) {
        console.error('Error deleting processes:', error);
        res.status(500).json({ success: false, message: 'Error deleting processes' });
    }
};

const createNewBatch = async (req, res) => {
    try {
        const globalQueueManager = req.app.get('globalQueueManager');
        
        // Tandai batch lama sebagai downloaded untuk kedua tipe
        await SuccessBatch.findOneAndUpdate(
            { batchId: globalQueueManager.activeBatchIdPasswordChanged },
            { downloaded: true }
        );
        
        await SuccessBatch.findOneAndUpdate(
            { batchId: globalQueueManager.activeBatchIdPasswordUnchanged },
            { downloaded: true }
        );

        // Buat batch baru untuk kedua tipe
        await globalQueueManager.initializeActiveBatch();

        res.json({ 
            success: true, 
            message: 'New batches created successfully for both password types',
            batchIds: {
                passwordChanged: globalQueueManager.activeBatchIdPasswordChanged,
                passwordUnchanged: globalQueueManager.activeBatchIdPasswordUnchanged
            }
        });
    } catch (error) {
        console.error('Error creating new batch:', error);
        res.status(500).json({ 
            success: false, 
            message: `Error creating new batch: ${error.message}`
        });
    }
};

const downloadSuccessBatch = async (req, res) => {
    try {
        const batch = await SuccessBatch.findOne({ batchId: req.params.batchId });
        if (!batch) {
            return res.status(404).send('Batch not found');
        }

        await SuccessBatch.findOneAndUpdate(
            { batchId: req.params.batchId },
            { downloaded: true }
        );

        const content = batch.emails.join('\n');
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=success_batch_${batch.batchId}.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading batch:', error);
        res.status(500).send('Error downloading batch');
    }
};

const downloadBatchWithBackupCode = async (req, res) => {
    try {
        const batch = await SuccessBatch.findOne({ batchId: req.params.batchId });
        if (!batch) {
            return res.status(404).send('Batch not found');
        }

        const content = (batch.emailsWithBackupCode || []).join('\n');
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=success_with_backup_${batch.batchId}.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading batch:', error);
        res.status(500).send('Error downloading batch');
    }
};

const downloadBatchWithoutBackupCode = async (req, res) => {
    try {
        const batch = await SuccessBatch.findOne({ batchId: req.params.batchId });
        if (!batch) {
            return res.status(404).send('Batch not found');
        }

        const content = (batch.emailsWithoutBackupCode || []).join('\n');
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=success_without_backup_${batch.batchId}.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading batch:', error);
        res.status(500).send('Error downloading batch');
    }
};

const getUserSuccessEmails = async (req, res) => {
    try {
        const userId = req.params.userId;
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).send('User not found');
        }

        // Get all batches and extract emails for this user
        const batches = await SuccessBatch.find().sort({ createdAt: -1 });
        const userEmailsWithBackup = [];
        const userEmailsWithoutBackup = [];
        
        for (const batch of batches) {
            // Get emails from userSuccessMap
            const emails = batch.userSuccessMap?.get(userId) || [];
            
            // Separate based on backup code presence
            for (const email of emails) {
                if (batch.emailsWithBackupCode?.includes(email)) {
                    userEmailsWithBackup.push(email);
                } else if (batch.emailsWithoutBackupCode?.includes(email)) {
                    userEmailsWithoutBackup.push(email);
                }
            }
        }

        const uniqueWithBackup = [...new Set(userEmailsWithBackup)];
        const uniqueWithoutBackup = [...new Set(userEmailsWithoutBackup)];
        
        const { renderUserSuccessEmails } = require('../views/admin/userSuccessEmails');
        res.send(renderUserSuccessEmails(user, uniqueWithBackup, uniqueWithoutBackup));
    } catch (error) {
        console.error('Error getting user success emails:', error);
        res.status(500).send('Error loading user success emails');
    }
};

const downloadUserSuccessEmails = async (req, res) => {
    try {
        const userId = req.params.userId;
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).send('User not found');
        }

        // Get all batches and extract emails for this user
        const batches = await SuccessBatch.find().sort({ createdAt: -1 });
        const userEmails = [];
        
        for (const batch of batches) {
            const emails = batch.userSuccessMap?.get(userId) || [];
            userEmails.push(...emails);
        }

        const uniqueEmails = [...new Set(userEmails)];
        const content = uniqueEmails.join('\n');
        
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=success_${user.username}_all.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading user success emails:', error);
        res.status(500).send('Error downloading user success emails');
    }
};

const downloadUserSuccessWithBackupCode = async (req, res) => {
    try {
        const userId = req.params.userId;
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).send('User not found');
        }

        const batches = await SuccessBatch.find().sort({ createdAt: -1 });
        const userEmails = [];
        
        for (const batch of batches) {
            const emails = batch.userSuccessMap?.get(userId) || [];
            for (const email of emails) {
                if (batch.emailsWithBackupCode?.includes(email)) {
                    userEmails.push(email);
                }
            }
        }

        const uniqueEmails = [...new Set(userEmails)];
        const content = uniqueEmails.join('\n');
        
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=success_${user.username}_with_backup.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading user success emails:', error);
        res.status(500).send('Error downloading user success emails');
    }
};

const downloadUserSuccessWithoutBackupCode = async (req, res) => {
    try {
        const userId = req.params.userId;
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).send('User not found');
        }

        const batches = await SuccessBatch.find().sort({ createdAt: -1 });
        const userEmails = [];
        
        for (const batch of batches) {
            const emails = batch.userSuccessMap?.get(userId) || [];
            for (const email of emails) {
                if (batch.emailsWithoutBackupCode?.includes(email)) {
                    userEmails.push(email);
                }
            }
        }

        const uniqueEmails = [...new Set(userEmails)];
        const content = uniqueEmails.join('\n');
        
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=success_${user.username}_without_backup.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading user success emails:', error);
        res.status(500).send('Error downloading user success emails');
    }
};

const deleteSuccessBatch = async (req, res) => {
    try {
        const { batchId } = req.params;
        const result = await SuccessBatch.findOneAndDelete({ batchId });
        
        if (!result) {
            return res.status(404).json({ success: false, message: 'Batch not found' });
        }
        
        res.json({ success: true, message: 'Batch deleted successfully' });
    } catch (error) {
        console.error('Error deleting batch:', error);
        res.status(500).json({ success: false, message: 'Error deleting batch' });
    }
};

const downloadSuccess = async (req, res) => {
    try {
        const process = await Process.findOne({ processorId: req.params.processorId });
        if (!process || process.successEmails.length === 0) {
            return res.status(404).send('No success results found');
        }

        const content = process.successEmails.join('\n');
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=success_${process.processorId}.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading success results:', error);
        res.status(500).send('Error downloading results');
    }
};

const downloadConnected = async (req, res) => {
    try {
        const process = await Process.findOne({ processorId: req.params.processorId });
        if (!process || process.alreadyConnectedEmails.length === 0) {
            return res.status(404).send('No connected results found');
        }

        const content = process.alreadyConnectedEmails.join('\n');
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=connected_${process.processorId}.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading connected results:', error);
        res.status(500).send('Error downloading results');
    }
};

const downloadDatabase = async (req, res) => {
    try {
        const process = await Process.findOne({ processorId: req.params.processorId });
        if (!process || process.alreadyInDatabaseEmails.length === 0) {
            return res.status(404).send('No database results found');
        }

        const content = process.alreadyInDatabaseEmails.join('\n');
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename=database_${process.processorId}.txt`);
        res.send(content);
    } catch (error) {
        console.error('Error downloading database results:', error);
        res.status(500).send('Error downloading results');
    }
};

const downloadSuccessExcel = async (req, res) => {
    try {
        const xlsx = require('xlsx');
        const process = await Process.findOne({ processorId: req.params.processorId });
        
        if (!process || !process.successAccounts || process.successAccounts.length === 0) {
            return res.status(404).send('No success results found');
        }

        // Create Excel data with same format as upload
        // Format: Email | Password | App Pass/Recovery Email | Backup Code 1 | Backup Code 2
        const excelData = process.successAccounts.map(account => {
            return [
                account.email || '',
                account.password || '',
                account.recoveryEmail || '', // Column C: Recovery Email (or blank if not provided)
                account.backupCode1 || '',
                account.backupCode2 || ''
            ];
        });

        // Create workbook and worksheet
        const workbook = xlsx.utils.book_new();
        const worksheet = xlsx.utils.aoa_to_sheet(excelData);
        
        // Set column widths for better readability
        worksheet['!cols'] = [
            { wch: 30 }, // Email
            { wch: 20 }, // Password
            { wch: 30 }, // Recovery Email
            { wch: 15 }, // Backup Code 1
            { wch: 15 }  // Backup Code 2
        ];
        
        xlsx.utils.book_append_sheet(workbook, worksheet, 'Success');
        
        // Generate buffer
        const buffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
        
        // Send file
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=success_${process.processorId}.xlsx`);
        res.send(buffer);
    } catch (error) {
        console.error('Error downloading success Excel:', error);
        res.status(500).send('Error downloading Excel file');
    }
};

const updateChecked = async (req, res) => {
    try {
        const { processorId, checked } = req.body;
        await Process.findOneAndUpdate({ processorId }, { checked });
        res.json({ success: true });
    } catch (error) {
        console.error('Error updating checked status:', error);
        res.status(500).json({ success: false });
    }
};

const toggleChangePassword = async (req, res) => {
    try {
        const { enabled } = req.body;
        const success = updateSetting('CHANGE_PASSWORD', enabled);
        
        if (success) {
            res.json({ 
                success: true, 
                message: `Auto change password is now ${enabled ? 'enabled' : 'disabled'}. All new bypass processes will ${enabled ? '' : 'NOT '}change passwords automatically.`
            });
        } else {
            res.status(500).json({ 
                success: false, 
                message: 'Failed to update setting' 
            });
        }
    } catch (error) {
        console.error('Error toggling change password:', error);
        res.status(500).json({ 
            success: false, 
            message: error.message 
        });
    }
};

const getUserSettings = async (req, res) => {
    try {
        const user = await User.findById(req.params.userId);
        if (!user) {
            return res.status(404).send('User not found');
        }

        const { renderUserSettings } = require('../views/admin/userSettings');
        res.send(renderUserSettings(user));
    } catch (error) {
        console.error('Error loading user settings:', error);
        res.status(500).send('Error loading user settings');
    }
};

const updateUserSettings = async (req, res) => {
    try {
        const { userId, enabled, changePassword, newPassword } = req.body;
        
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        user.customSettings = {
            enabled: enabled === 'true' || enabled === true,
            changePassword: changePassword === 'true' || changePassword === true,
            newPassword: newPassword || ''
        };

        await user.save();

        res.json({ 
            success: true, 
            message: `Settings updated for user ${user.username}` 
        });
    } catch (error) {
        console.error('Error updating user settings:', error);
        res.status(500).json({ 
            success: false, 
            message: error.message 
        });
    }
};

const toggleDownloadPermission = async (req, res) => {
    try {
        const { userId, canDownload } = req.body;
        
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        user.canDownloadSuccess = canDownload === true || canDownload === 'true';
        await user.save();

        res.json({ 
            success: true, 
            message: `Download permission ${user.canDownloadSuccess ? 'granted to' : 'revoked from'} ${user.username}`
        });
    } catch (error) {
        console.error('Error toggling download permission:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

const getWorkerStatus = (req, res) => {
    try {
        const workerRegistry = req.app.get('workerRegistry');
        const workers = workerRegistry ? workerRegistry.getStatus() : [];
        res.json({ success: true, workers, count: workers.length });
    } catch (error) {
        res.json({ success: false, workers: [], count: 0 });
    }
};

const disconnectWorker = async (req, res) => {
    try {
        const { workerId } = req.params;
        if (!workerId) {
            return res.status(400).json({ success: false, message: 'workerId is required' });
        }

        const workerRegistry = req.app.get('workerRegistry');
        const globalQueueManager = req.app.get('globalQueueManager');

        if (!workerRegistry || !globalQueueManager) {
            return res.status(500).json({ success: false, message: 'Worker system not initialized' });
        }

        if (!workerRegistry.hasWorker(workerId)) {
            return res.status(404).json({ success: false, message: `Worker ${workerId} not found` });
        }

        const disconnectResult = await workerRegistry.requestDisconnect(workerId, `admin-disconnect:${req.session.username}`);
        const processorIdsFromWorker = disconnectResult?.activeJobIds || [];
        const redistribution = await globalQueueManager.redistributeWorkerTasks(workerId, processorIdsFromWorker);

        return res.json({
            success: true,
            message: `Worker ${workerId} disconnected and queue redistributed`,
            workerId,
            disconnected: disconnectResult,
            redistribution
        });
    } catch (error) {
        console.error('Error disconnecting worker:', error);
        return res.status(500).json({ success: false, message: error.message || 'Error disconnecting worker' });
    }
};

const getSuccessStats = async (req, res) => {
    try {
        const users = await User.find({ role: 'user' }).sort({ successMailCount: -1 });
        
        // Also compute per-user totals from Process collection as reference
        const processStats = await Process.aggregate([
            { $group: {
                _id: '$userId',
                totalSuccess: { $sum: '$accountSuccess' },
                totalProcesses: { $sum: 1 },
                totalFakeFailures: { $sum: '$stats.fakeFailures' }
            }}
        ]);

        const changedStats = await Process.aggregate([
            { $unwind: { path: '$successAccounts', preserveNullAndEmptyArrays: false } },
            { $group: {
                _id: '$userId',
                totalChangedPass: {
                    $sum: {
                        $cond: [
                            { $eq: ['$successAccounts.passwordChanged', true] },
                            1,
                            0
                        ]
                    }
                }
            }}
        ]);
        
        const statsMap = {};
        processStats.forEach(s => { statsMap[s._id] = s; });

        changedStats.forEach(s => {
            const userId = s._id;
            if (!statsMap[userId]) {
                statsMap[userId] = {
                    _id: userId,
                    totalSuccess: 0,
                    totalProcesses: 0,
                    totalFakeFailures: 0
                };
            }
            statsMap[userId].totalChangedPass = s.totalChangedPass || 0;
        });

        for (const key of Object.keys(statsMap)) {
            const totalSuccess = statsMap[key].totalSuccess || 0;
            const totalChangedPass = statsMap[key].totalChangedPass || 0;
            statsMap[key].totalChangedPass = totalChangedPass;
            statsMap[key].totalUnchangedPass = Math.max(totalSuccess - totalChangedPass, 0);
        }

        const summary = {
                totalAccountsCurrent: users.reduce((sum, user) => sum + (user.successMailCount || 0), 0),
                totalChangedPassCurrent: users.reduce((sum, user) => sum + (user.changedPassCount || 0), 0),
                totalUnchangedPassCurrent: users.reduce((sum, user) => sum + (user.unchangedPassCount || 0), 0),
                totalAccountsDb: users.reduce((sum, user) => {
                    const stat = statsMap[user._id.toString()] || {};
                    return sum + (stat.totalSuccess || 0);
                }, 0)
            };

        const { renderSuccessStats } = require('../views/admin/successStats');
        res.send(renderSuccessStats(users, statsMap, summary));
    } catch (error) {
        console.error('Error loading success stats:', error);
        res.status(500).send('Error loading success stats');
    }
};

const deleteProcessors = async (req, res) => {
    try {
        const { processorIds } = req.body;
        if (!Array.isArray(processorIds) || processorIds.length === 0) {
            return res.status(400).json({ success: false, message: 'No processor IDs provided' });
        }

        const result = await Process.deleteMany({ processorId: { $in: processorIds } });

        res.json({
            success: true,
            deletedCount: result.deletedCount,
            message: `Deleted ${result.deletedCount} processor(s)`
        });
    } catch (error) {
        console.error('Error deleting processors:', error);
        res.status(500).json({ success: false, message: 'Error deleting processors' });
    }
};

const resetSuccessCount = async (req, res) => {
    try {
        const { userId } = req.body;
        
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const oldCount = user.successMailCount;
        const oldChangedPassCount = user.changedPassCount || 0;
        const oldUnchangedPassCount = user.unchangedPassCount || 0;
        user.successMailCount = 0;
        user.changedPassCount = 0;
        user.unchangedPassCount = 0;
        await user.save();

        res.json({ 
            success: true, 
            message: `Reset success/pass counters for ${user.username} (success=${oldCount}, changed=${oldChangedPassCount}, unchanged=${oldUnchangedPassCount})`,
            oldCount,
            oldChangedPassCount,
            oldUnchangedPassCount
        });
    } catch (error) {
        console.error('Error resetting success count:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

const resetPassStatsCount = async (req, res) => {
    try {
        const { userId } = req.body;

        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const oldChangedPassCount = user.changedPassCount || 0;
        const oldUnchangedPassCount = user.unchangedPassCount || 0;
        user.changedPassCount = 0;
        user.unchangedPassCount = 0;
        await user.save();

        res.json({
            success: true,
            message: `Reset pass counters for ${user.username} (changed=${oldChangedPassCount}, unchanged=${oldUnchangedPassCount})`,
            oldChangedPassCount,
            oldUnchangedPassCount
        });
    } catch (error) {
        console.error('Error resetting pass stats count:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

const resetFakeFailures = async (req, res) => {
    try {
        const { userId } = req.body;
        
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        // Reset fake failures count in all processes for this user
        const result = await Process.updateMany(
            { userId: userId.toString() },
            { $set: { 'stats.fakeFailures': 0 } }
        );

        res.json({ 
            success: true, 
            message: `Reset fake failures for ${user.username} (${result.modifiedCount} processes updated)`,
            modifiedCount: result.modifiedCount
        });
    } catch (error) {
        console.error('Error resetting fake failures:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * Halaman admin: token Growtopia per email (+ refresh opsional).
 * GET /admin/token-lookup?email=...&refresh=1
 */
const getTokenLookup = async (req, res) => {
    try {
        const email = String(req.query.email || '').trim().toLowerCase();
        const { renderTokenLookup } = require('../views/admin/tokenLookup');
        let record = null;
        let refresh = null;
        let error = '';

        if (email) {
            const { getCollection } = require('../utils/database');
            const col = await getCollection();
            record = await col.findOne({ email });
            if (!record) {
                error = `Email ${email} tidak ada di database.`;
            } else if (req.query.refresh === '1') {
                const { refreshRecord } = require('../services/tokenRefresher');
                refresh = await refreshRecord(record);
                if (refresh.ok && refresh.token && refresh.token !== record.token) {
                    await col.updateOne(
                        { email },
                        { $set: { token: refresh.token, token_refreshed_at: new Date() } }
                    );
                    record.token = refresh.token;
                }
            }
        }

        res.send(renderTokenLookup({ email, record, refresh, error }));
    } catch (e) {
        res.status(500).send(`Token lookup error: ${e.message}`);
    }
};

const extractEmailsFromText = (rawText) => {
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
    const seen = new Set();
    const result = [];
    const lines = String(rawText || '').split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        // Take first column if pipe/tab/comma/---- separated, else scan for email
        const matches = trimmed.match(emailRegex);
        if (!matches) continue;
        for (const m of matches) {
            const norm = m.toLowerCase();
            if (!seen.has(norm)) {
                seen.add(norm);
                result.push(norm);
            }
        }
    }
    return result;
};

/**
 * POST /admin/token-lookup (bulk paste & file upload .txt/.csv/.xlsx)
 */
const postBulkTokenLookup = async (req, res) => {
    try {
        const { renderTokenLookup } = require('../views/admin/tokenLookup');
        const rawTextarea = String((req.body && req.body.emails) || '');
        const shouldRefresh = req.body && (req.body.refresh === '1' || req.body.refresh === 'on' || req.body.refresh === true);

        let combinedText = rawTextarea;
        let uploadedFileName = '';

        if (req.file && req.file.buffer) {
            uploadedFileName = req.file.originalname || 'uploaded_file';
            const ext = path.extname(uploadedFileName).toLowerCase();
            if (ext === '.xlsx' || ext === '.xls') {
                const wb = xlsx.read(req.file.buffer, { type: 'buffer' });
                const sheetName = wb.SheetNames[0];
                if (sheetName) {
                    const rows = xlsx.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1 });
                    const fileLines = [];
                    for (const row of rows) {
                        if (!Array.isArray(row)) continue;
                        for (const cell of row) {
                            if (cell !== null && cell !== undefined) fileLines.push(String(cell));
                        }
                    }
                    combinedText += '\n' + fileLines.join('\n');
                }
            } else {
                combinedText += '\n' + req.file.buffer.toString('utf8');
            }
        }

        const emails = extractEmailsFromText(combinedText);
        if (emails.length === 0) {
            return res.send(renderTokenLookup({
                mode: 'bulk',
                bulkInput: rawTextarea,
                uploadedFileName,
                error: 'Tidak ada email valid yang ditemukan di teks atau file yang di-upload.'
            }));
        }

        const { getCollection } = require('../utils/database');
        const col = await getCollection();
        const docs = await col.find({ email: { $in: emails } }).toArray();
        const docMap = new Map();
        for (const d of docs) {
            if (d && d.email) docMap.set(String(d.email).trim().toLowerCase(), d);
        }

        const items = emails.map(em => {
            const record = docMap.get(em) || null;
            const dev = (record && record.device_information) || {};
            const rid = record ? (record.rid || dev.rid || '') : '';
            const mac = record ? (record.mac || dev.mac || '') : '';
            const wk = record ? (record.wk || dev.wk || '') : '';
            const token = record ? String(record.token || '') : '';
            return {
                email: em,
                found: Boolean(record),
                hasToken: Boolean(token && token !== 'unregistered'),
                token,
                rid,
                mac,
                wk,
                record,
                refresh: null
            };
        });

        if (shouldRefresh) {
            const { refreshRecord } = require('../services/tokenRefresher');
            const concurrency = 5;
            const toRefresh = items.filter(it => it.found && it.record);
            let idx = 0;
            const workers = Array.from({ length: Math.min(concurrency, toRefresh.length) }, async () => {
                while (idx < toRefresh.length) {
                    const item = toRefresh[idx++];
                    try {
                        const r = await refreshRecord(item.record);
                        item.refresh = r;
                        if (r && r.ok && r.token && r.token !== item.token) {
                            await col.updateOne(
                                { email: item.email },
                                { $set: { token: r.token, token_refreshed_at: new Date() } }
                            );
                            item.token = r.token;
                            item.hasToken = Boolean(r.token && r.token !== 'unregistered');
                        }
                    } catch (err) {
                        item.refresh = { ok: false, dead: false, message: err.message };
                    }
                }
            });
            await Promise.all(workers);
        }

        const results = items.map(it => {
            const payload = it.found && it.token ? `${it.mac}:${it.rid}:${it.wk}:${it.token}` : '';
            const emailBundle = payload ? `${it.email}|${payload}` : '';
            return {
                email: it.email,
                found: it.found,
                hasToken: it.hasToken,
                token: it.token,
                rid: it.rid,
                mac: it.mac,
                wk: it.wk,
                bundle: emailBundle,
                rawPayload: payload,
                refresh: it.refresh
            };
        });

        const summary = {
            total: results.length,
            foundWithToken: results.filter(r => r.hasToken).length,
            foundNoToken: results.filter(r => r.found && !r.hasToken).length,
            notFound: results.filter(r => !r.found).length
        };

        res.send(renderTokenLookup({
            mode: 'bulk',
            bulkInput: rawTextarea,
            uploadedFileName,
            bulkRefresh: shouldRefresh,
            bulkResults: results,
            bulkSummary: summary
        }));
    } catch (e) {
        res.status(500).send(`Bulk token lookup error: ${e.message}`);
    }
};

module.exports = {
    getDashboard,
    createUser,
    getUserHistory,
    deleteProcessors,
    getProcessDetail,
    cancelProcess,
    deleteProcessByDate,
    createNewBatch,
    downloadSuccessBatch,
    downloadBatchWithBackupCode,
    downloadBatchWithoutBackupCode,
    deleteSuccessBatch,
    downloadSuccess,
    downloadConnected,
    downloadDatabase,
    downloadSuccessExcel,
    updateChecked,
    toggleChangePassword,
    getUserSettings,
    updateUserSettings,
    toggleDownloadPermission,
    getSuccessStats,
    resetSuccessCount,
    resetPassStatsCount,
    resetFakeFailures,
    disconnectWorker,
    getWorkerStatus,
    getTokenLookup,
    postBulkTokenLookup,
    getUserSuccessEmails,
    downloadUserSuccessEmails,
    downloadUserSuccessWithBackupCode,
    downloadUserSuccessWithoutBackupCode
};