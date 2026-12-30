const express = require('express');
const requireMerchantAuth = require('../middleware/requireMerchantAuth');
const merchantController = require('../controllers/merchant.controller');

const router = express.Router();

router.get('/analytics', requireMerchantAuth, merchantController.getAnalytics);

module.exports = router;
