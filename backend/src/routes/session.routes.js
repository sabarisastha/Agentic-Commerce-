const express = require('express');
const validateSession = require('../middleware/validateSession');
const requireSessionAuth = require('../middleware/requireSessionAuth');
const sessionController = require('../controllers/session.controller');

const router = express.Router();

router.post('/init', sessionController.initSession);

router.get('/:sessionId/cart', validateSession, requireSessionAuth, sessionController.getCart);
router.get('/:sessionId/state', validateSession, requireSessionAuth, sessionController.getState);
router.get('/:sessionId/audit', validateSession, requireSessionAuth, sessionController.getAuditLogs);
router.get('/:sessionId/history', validateSession, requireSessionAuth, sessionController.getHistory);
router.get('/:sessionId/orders', validateSession, requireSessionAuth, sessionController.getOrders);
router.post('/:sessionId/authorize', validateSession, requireSessionAuth, sessionController.authorize);
router.post('/:sessionId/verify-payment', validateSession, requireSessionAuth, sessionController.verifyPayment);
router.post('/:sessionId/payment-failed', validateSession, requireSessionAuth, sessionController.recordPaymentFailure);
router.post('/:sessionId/reset', validateSession, requireSessionAuth, sessionController.reset);
router.get('/:sessionId/receipt/:orderId', validateSession, requireSessionAuth, sessionController.getReceipt);

module.exports = router;
