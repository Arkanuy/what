const express = require('express');
const router = express.Router();
const { getGrowRedirectPage, handleGrowLogin } = require('../controllers/growController');

// Public route - no authentication needed
router.get('/mobile', getGrowRedirectPage);

router.post('/mobile-login', handleGrowLogin);

module.exports = router;
