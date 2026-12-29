const express = require('express');
const validateSession = require('../middleware/validateSession');
const authController = require('../controllers/auth.controller');

const router = express.Router();

// Explicit checkout confirmation gate: issues a short-lived single-use token
router.post('/:sessionId/fallback-verify', validateSession, authController.fallbackVerify);

module.exports = router;
