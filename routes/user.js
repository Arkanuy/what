const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const {
    getDashboard,
    uploadFile,
    getProcessDetail,
    cancelProcess,
    downloadSuccessExcel,
    downloadSuccessPipeSeparated,
    upload
} = require('../controllers/userController');

router.use(requireAuth);

router.get('/', getDashboard);

router.post('/upload', upload.single('file'), uploadFile);

router.get('/process/:processorId', getProcessDetail);

router.post('/cancel/:processorId', cancelProcess);

router.get('/download-success-excel/:processorId', downloadSuccessExcel);

router.get('/download-success-txt/:processorId', downloadSuccessPipeSeparated);

module.exports = router;