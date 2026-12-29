const crypto = require('crypto');
const Razorpay = require('razorpay');
const { v4: uuidv4 } = require('uuid');
const environment = require('../config/environment');
const AppError = require('../utils/appError');
const { emitEvent } = require('../utils/sseManager');
const auditModel = require('../models/audit.model');
const orderModel = require('../models/order.model');
const cartService = require('./cart.service');
const orderService = require('./order.service');

let razorpayClient = new Razorpay({
  key_id: environment.razorpayKeyId,
  key_secret: environment.razorpayKeySecret,
});

function setRazorpayClient(client) {
  razorpayClient = client;
}

async function createPaymentOrder(sessionId) {
  const currentState = orderService.getState(sessionId);
  if (currentState !== 'AUTHORIZED') {
    throw new AppError(
      `Cannot create payment. Order state must be AUTHORIZED, but is currently ${currentState}.`,
      409,
      'STATE_ERROR'
    );
  }

  const amount = cartService.calculateTotal(sessionId) * 100;
  if (amount <= 0) {
    throw new AppError('Cannot create payment for an empty cart', 400, 'EMPTY_CART');
  }

  // Idempotency: return existing pending order if amount has not changed
  const existing = orderModel.findLatestBySessionId(sessionId);
  if (existing && existing.razorpay_order_id && existing.status === 'created') {
    if (existing.total_amount === amount) {
      return {
        order_id: existing.razorpay_order_id,
        amount: existing.total_amount,
        status: existing.status,
        note: 'Returned existing order due to idempotency.',
      };
    }
  }

  if (environment.simulateFailure) {
    const isBankDecline = Math.random() > 0.5;
    const failReason = isBankDecline
      ? 'bank_decline: Issuer rejected transaction due to security policy'
      : 'insufficient_funds: Card does not have enough balance';

    orderService.transition(sessionId, 'PAYMENT_FAILED');
    auditModel.logEvent(sessionId, 'state_transition', {
      from: 'AUTHORIZED',
      to: 'PAYMENT_FAILED',
      reason: failReason,
    });
    return { status: 'payment_failed', reason: failReason };
  }

  const options = {
    amount,
    currency: 'INR',
    receipt: `receipt_${sessionId}_${Date.now()}`,
  };

  let order;
  try {
    order = await razorpayClient.orders.create(options);
  } catch (error) {
    throw new AppError(`Failed to create Razorpay order: ${error.message}`, 502, 'PAYMENT_GATEWAY_ERROR');
  }

  const idempotencyKey = uuidv4();
  orderModel.create({
    id: uuidv4(),
    sessionId,
    razorpayOrderId: order.id,
    idempotencyKey,
    totalAmount: amount,
    status: order.status,
  });

  const newState = orderService.transition(sessionId, 'PAYMENT_CREATED');
  auditModel.logEvent(sessionId, 'state_transition', {
    from: 'AUTHORIZED',
    to: newState,
    reason: 'Order created in Razorpay',
  });

  return { order_id: order.id, amount: order.amount, status: order.status };
}

function checkPaymentStatus(orderId) {
  if (orderId === 'simulated_fail') {
    return { status: 'failed', reason: 'Test bank declined' };
  }
  const existing = orderModel.findByRazorpayOrderId(orderId);
  return { status: existing ? existing.status : 'created' };
}

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function verifyPaymentSignature(sessionId, orderId, paymentId, signature) {
  if (!isNonEmptyString(orderId) || !isNonEmptyString(paymentId) || !isNonEmptyString(signature)) {
    throw new AppError(
      'razorpay_order_id, razorpay_payment_id, and razorpay_signature are required',
      400,
      'VALIDATION_ERROR'
    );
  }

  const expectedSignature = crypto
    .createHmac('sha256', environment.razorpayKeySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedSignature, 'utf8');
  const actualBuf = Buffer.from(signature, 'utf8');

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return false;
  }

  const updatedRows = orderModel.markCaptured({
    sessionId,
    razorpayOrderId: orderId,
    paymentId,
    signature,
  });

  if (updatedRows === 0) {
    throw new AppError('Order not found for this session', 404, 'NOT_FOUND');
  }

  orderService.transition(sessionId, 'PAYMENT_CAPTURED');
  auditModel.logEvent(sessionId, 'payment_verified', { orderId, paymentId });
  return true;
}

function completeVerifiedPayment(sessionId, payload = {}) {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = payload;

  const isVerified = verifyPaymentSignature(
    sessionId,
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature
  );

  if (!isVerified) {
    throw new AppError('Signature verification failed', 400, 'VALIDATION_ERROR');
  }

  const order = orderModel.findByRazorpayOrderId(razorpay_order_id);

  cartService.clearCart(sessionId);
  if (orderService.getState(sessionId) === 'PAYMENT_CAPTURED') {
    orderService.transition(sessionId, 'CART_BUILDING');
  }

  emitEvent(sessionId, 'payment_result', { order });

  return {
    order,
    receiptUrl: orderService.buildReceiptUrl(sessionId, razorpay_order_id),
  };
}

module.exports = {
  setRazorpayClient,
  createPaymentOrder,
  checkPaymentStatus,
  verifyPaymentSignature,
  completeVerifiedPayment,
};
