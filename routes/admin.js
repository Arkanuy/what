const express = require('express');
const multer = require('multer');
const router = express.Router();
const { requireAuth, requireAdmin } = require('../middleware/auth');
const tokenLookupUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }
});
const {
    getDashboard,
    createUser,
    getUserHistory,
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
    deleteProcessors,
    getUserSuccessEmails,
    downloadUserSuccessEmails,
    downloadUserSuccessWithBackupCode,
    downloadUserSuccessWithoutBackupCode
} = require('../controllers/adminController');
const { getProcessScreening, getAllProcessScreening } = require('../controllers/screeningController');

router.use(requireAuth);
router.use(requireAdmin);

router.get('/', getDashboard);

// Token per email & bulk lookup (admin)
router.get('/token-lookup', getTokenLookup);
router.post('/token-lookup', tokenLookupUpload.single('file'), postBulkTokenLookup);

router.post('/create-user', createUser);

router.get('/user-history/:userId', getUserHistory);

router.get('/user-settings/:userId', getUserSettings);

router.post('/user-settings', updateUserSettings);

router.get('/process/:processorId', getProcessDetail);

router.post('/cancel/:processorId', cancelProcess);

router.post('/delete-by-date', deleteProcessByDate);

router.post('/create-new-batch', createNewBatch);

router.get('/download-batch/:batchId', downloadSuccessBatch);

router.get('/download-batch-with-backup/:batchId', downloadBatchWithBackupCode);

router.get('/download-batch-without-backup/:batchId', downloadBatchWithoutBackupCode);

router.delete('/delete-batch/:batchId', deleteSuccessBatch);

router.get('/user-success-emails/:userId', getUserSuccessEmails);

router.get('/download-user-success/:userId', downloadUserSuccessEmails);

router.get('/download-user-success-with-backup/:userId', downloadUserSuccessWithBackupCode);

router.get('/download-user-success-without-backup/:userId', downloadUserSuccessWithoutBackupCode);

router.get('/download-success/:processorId', downloadSuccess);

router.get('/download-success-excel/:processorId', downloadSuccessExcel);

router.get('/download-connected/:processorId', downloadConnected);

router.get('/download-database/:processorId', downloadDatabase);

router.post('/update-checked', updateChecked);

router.post('/toggle-change-password', toggleChangePassword);

router.post('/toggle-download-permission', toggleDownloadPermission);

router.get('/success-stats', getSuccessStats);

router.post('/reset-success-count', resetSuccessCount);

router.post('/reset-pass-stats-count', resetPassStatsCount);

router.post('/reset-fake-failures', resetFakeFailures);

router.get('/worker-status', getWorkerStatus);

router.post('/disconnect-worker/:workerId', disconnectWorker);

router.post('/delete-processors', deleteProcessors);

router.get('/screening', getAllProcessScreening);
router.get('/screening/:processId', getProcessScreening);

module.exports = router;