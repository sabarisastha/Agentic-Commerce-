const express = require('express');
const validateSession = require('../middleware/validateSession');
const sessionController = require('../controllers/session.controller');

const router = express.Router();

router.get('/:sessionId/cart', validateSession, sessionController.getCart);
router.get('/:sessionId/state', validateSession, sessionController.getState);
router.get('/:sessionId/audit', validateSession, sessionController.getAuditLogs);
router.get('/:sessionId/history', validateSession, sessionController.getHistory);
router.get('/:sessionId/orders', validateSession, sessionController.getOrders);
router.post('/:sessionId/authorize', validateSession, sessionController.authorize);
router.post('/:sessionId/verify-payment', validateSession, sessionController.verifyPayment);
router.post('/:sessionId/reset', validateSession, sessionController.reset);
router.get('/:sessionId/receipt/:orderId', validateSession, sessionController.getReceipt);

module.exports = router;
