const express = require('express');
const validateSession = require('../middleware/validateSession');
const requireSessionAuth = require('../middleware/requireSessionAuth');
const chatController = require('../controllers/chat.controller');

const router = express.Router();

router.get('/stream/:sessionId', validateSession, requireSessionAuth, chatController.stream);
router.post('/message/:sessionId', validateSession, requireSessionAuth, chatController.sendMessage);

module.exports = router;
