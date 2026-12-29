const express = require('express');
const merchantController = require('../controllers/merchant.controller');

const router = express.Router();

router.get('/analytics', merchantController.getAnalytics);

module.exports = router;
