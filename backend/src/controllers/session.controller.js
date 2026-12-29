const auditModel = require('../models/audit.model');
const cartService = require('../services/cart.service');
const orderService = require('../services/order.service');
const paymentService = require('../services/payment.service');
const agentService = require('../services/agent/agent.service');

function getCart(req, res) {
  const { sessionId } = req.params;
  const cart = cartService.getCart(sessionId);
  const total = cartService.calculateTotal(sessionId);
  res.json({ cart, total });
}

function getState(req, res) {
  const state = orderService.getState(req.params.sessionId);
  res.json({ state });
}

function getAuditLogs(req, res) {
  const logs = auditModel.getLogs(req.params.sessionId);
  res.json({ logs });
}

function getHistory(req, res) {
  const history = orderService.getSessionHistory(req.params.sessionId);
  res.json(history);
}

function getOrders(req, res) {
  const orders = orderService.getOrders(req.params.sessionId);
  res.json({ orders });
}

function authorize(req, res) {
  const { sessionId } = req.params;
  const { approved, passkey_token } = req.body || {};

  const result = orderService.authorizeOrder(sessionId, {
    approved,
    passkeyToken: passkey_token,
  });

  const agentPrompt = result.approved
    ? 'User has approved the payment authorization. Please proceed with creating the payment.'
    : 'User has denied the payment authorization. Do not create a payment. Let the user know the order is cancelled and their cart is still saved.';

  agentService.runAgent(sessionId, agentPrompt).catch(console.error);

  res.json({ success: true, state: result.state });
}

function verifyPayment(req, res) {
  const { sessionId } = req.params;
  const { razorpay_order_id } = req.body || {};

  const { receiptUrl } = paymentService.completeVerifiedPayment(sessionId, req.body || {});

  agentService
    .runAgent(
      sessionId,
      `The payment for order ${razorpay_order_id} was successfully verified and captured! Generate a natural language order summary for the user and give them this receipt link: [Download Receipt](${receiptUrl})`
    )
    .catch(console.error);

  res.json({ success: true, status: 'verified' });
}

function reset(req, res) {
  const { sessionId } = req.params;
  orderService.resetSession(sessionId);
  auditModel.logEvent(sessionId, 'session_reset', { reason: 'user_requested' });
  res.json({ success: true, state: 'CART_BUILDING' });
}

function getReceipt(req, res) {
  const { sessionId, orderId } = req.params;
  const receiptText = orderService.getReceiptText(sessionId, orderId);

  res.setHeader('Content-Type', 'text/plain');
  res.setHeader('Content-Disposition', `attachment; filename=receipt_${orderId}.txt`);
  res.send(receiptText);
}

module.exports = {
  getCart,
  getState,
  getAuditLogs,
  getHistory,
  getOrders,
  authorize,
  verifyPayment,
  reset,
  getReceipt,
};
