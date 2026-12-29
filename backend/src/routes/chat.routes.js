const express = require('express');
const validateSession = require('../middleware/validateSession');
const chatController = require('../controllers/chat.controller');

const router = express.Router();

router.get('/stream/:sessionId', validateSession, chatController.stream);
router.post('/message/:sessionId', validateSession, chatController.sendMessage);

module.exports = router;
