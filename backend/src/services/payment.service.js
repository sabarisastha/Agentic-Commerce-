const crypto = require('crypto');
const Razorpay = require('razorpay');
const { v4: uuidv4 } = require('uuid');
const environment = require('../config/environment');
const { getDb } = require('../config/database');
const AppError = require('../utils/appError');
const { emitEvent } = require('../utils/sseManager');
const auditModel = require('../models/audit.model');
const orderModel = require('../models/order.model');
const sessionModel = require('../models/session.model');
const productModel = require('../models/product.model');
const cartService = require('./cart.service');
const orderService = require('./order.service');

let razorpayClient = new Razorpay({
  key_id: environment.razorpayKeyId,
  key_secret: environment.razorpayKeySecret,
});

// Per-session lock preventing concurrent createPaymentOrder calls from racing
const inFlightPayments = new Set();

function setRazorpayClient(client) {
  razorpayClient = client;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

async function createPaymentOrder(sessionId) {
  if (inFlightPayments.has(sessionId)) {
    throw new AppError('Payment creation already in progress for this session', 409, 'PAYMENT_IN_PROGRESS');
  }

  inFlightPayments.add(sessionId);
  try {
    const currentState = orderService.getState(sessionId);
    if (currentState !== 'AUTHORIZED') {
      throw new AppError(
        `Cannot create payment. Order state must be AUTHORIZED, but is currently ${currentState}.`,
        409,
        'STATE_ERROR'
      );
    }

    const session = sessionModel.findById(sessionId);
    const cartTotal = cartService.calculateTotal(sessionId);
    if (cartTotal <= 0) {
      throw new AppError('Cannot create payment for an empty cart', 400, 'EMPTY_CART');
    }

    // Enforce exact approved total from requestPaymentAuthorization / retryPayment
    if (session.approved_total === null || session.approved_total === undefined || cartTotal !== session.approved_total) {
      orderService.transition(sessionId, 'CANCELLED');
      orderService.transition(sessionId, 'CART_BUILDING');
      sessionModel.clearApproval(sessionId);
      auditModel.logEvent(sessionId, 'trust_boundary_enforced', {
        tool: 'create_payment',
        reason: `PRICE_ERROR: Cart total ₹${cartTotal} does not match approved total ₹${session.approved_total}`,
      });
      throw new AppError(
        'Cart total changed after approval. Please authorize payment again.',
        409,
        'AMOUNT_MISMATCH'
      );
    }

    const amount = cartTotal * 100;
    const idempotencyKey = session.checkout_key || uuidv4();

    // True idempotency using session + checkout idempotency_key
    const existingByKey = orderModel.findBySessionAndIdempotencyKey(sessionId, idempotencyKey);
    if (existingByKey && existingByKey.razorpay_order_id && existingByKey.status === 'created') {
      orderService.transition(sessionId, 'PAYMENT_CREATED');
      return {
        order_id: existingByKey.razorpay_order_id,
        amount: existingByKey.total_amount,
        status: existingByKey.status,
        note: 'Returned existing order due to idempotency.',
      };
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

    const cartItems = cartService.getCart(sessionId);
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

    const internalOrderId = uuidv4();
    const persistOrder = getDb().transaction(() => {
      orderModel.create({
        id: internalOrderId,
        sessionId,
        razorpayOrderId: order.id,
        idempotencyKey,
        totalAmount: amount,
        status: order.status,
      });
      orderModel.insertOrderItems(internalOrderId, cartItems);
    });
    persistOrder();

    const newState = orderService.transition(sessionId, 'PAYMENT_CREATED');
    auditModel.logEvent(sessionId, 'state_transition', {
      from: 'AUTHORIZED',
      to: newState,
      reason: 'Order created in Razorpay',
    });

    return { order_id: order.id, amount: order.amount, status: order.status };
  } finally {
    inFlightPayments.delete(sessionId);
  }
}

function checkPaymentStatus(sessionId, orderId) {
  if (!isNonEmptyString(orderId)) {
    throw new AppError('order_id is required', 400, 'VALIDATION_ERROR');
  }
  const existing = orderModel.findBySessionAndRazorpayOrderId(sessionId, orderId);
  if (!existing) {
    throw new AppError('Order not found for this session', 404, 'NOT_FOUND');
  }
  return { order_id: existing.razorpay_order_id, status: existing.status };
}

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function captureOrderTransaction(sessionId, order, paymentId, signature, { allowNonLatest = false } = {}) {
  const captureTx = getDb().transaction(() => {
    const updatedRows = orderModel.markCaptured({
      sessionId,
      razorpayOrderId: order.razorpay_order_id,
      paymentId,
      signature,
    });

    if (updatedRows === 0) {
      throw new AppError('Order could not be captured in its current state', 409, 'INVALID_ORDER_STATE');
    }

    const items = orderModel.findItemsByOrderId(order.id);
    for (const item of items) {
      const decremented = productModel.decrementStock(item.product_id, item.quantity);
      if (decremented === 0) {
        throw new AppError(
          `STOCK_ERROR: Insufficient stock for "${item.name}" during capture`,
          409,
          'STOCK_ERROR'
        );
      }
    }

    const state = orderService.getState(sessionId);
    if (!allowNonLatest || state === 'PAYMENT_CREATED') {
      orderService.transition(sessionId, 'PAYMENT_CAPTURED');
      cartService.clearCart(sessionId);
      sessionModel.clearApproval(sessionId);
    }

    auditModel.logEvent(sessionId, 'payment_verified', {
      orderId: order.razorpay_order_id,
      paymentId,
    });
  });

  captureTx();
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

  if (!safeEqual(expectedSignature, signature)) {
    return false;
  }

  const order = orderModel.findBySessionAndRazorpayOrderId(sessionId, orderId);
  if (!order) {
    throw new AppError('Order not found for this session', 404, 'NOT_FOUND');
  }

  if (order.status === 'PAYMENT_CAPTURED') {
    throw new AppError('Order has already been captured', 409, 'ORDER_ALREADY_CAPTURED');
  }

  const latestOrder = orderModel.findLatestBySessionId(sessionId);
  if (!latestOrder || latestOrder.razorpay_order_id !== orderId || latestOrder.status !== 'created') {
    throw new AppError(
      'Order is not the latest pending order for this session',
      409,
      'INVALID_ORDER_STATE'
    );
  }

  captureOrderTransaction(sessionId, order, paymentId, signature);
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

  if (orderService.getState(sessionId) === 'PAYMENT_CAPTURED') {
    orderService.transition(sessionId, 'CART_BUILDING');
  }

  emitEvent(sessionId, 'payment_result', { order });

  return {
    order,
    receiptUrl: orderService.buildReceiptUrl(sessionId, razorpay_order_id),
  };
}

function recordPaymentFailure(sessionId, { razorpay_order_id, razorpay_payment_id, reason } = {}) {
  const failReason = reason || 'Payment failed in Razorpay Checkout';
  if (isNonEmptyString(razorpay_order_id)) {
    orderModel.markFailed({
      sessionId,
      razorpayOrderId: razorpay_order_id,
      paymentId: razorpay_payment_id || null,
    });
  }

  if (orderService.getState(sessionId) === 'PAYMENT_CREATED') {
    orderService.transition(sessionId, 'PAYMENT_FAILED');
  }

  auditModel.logEvent(sessionId, 'payment_failed', {
    orderId: razorpay_order_id || null,
    paymentId: razorpay_payment_id || null,
    reason: failReason,
  });

  emitEvent(sessionId, 'payment_result', {
    order: {
      razorpay_order_id,
      status: 'PAYMENT_FAILED',
      reason: failReason,
    },
  });

  return { status: 'PAYMENT_FAILED', reason: failReason };
}

function handleRazorpayWebhook(rawBody, signature) {
  if (!isNonEmptyString(signature)) {
    throw new AppError('Missing webhook signature', 401, 'UNAUTHORIZED');
  }

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const expectedSig = crypto
    .createHmac('sha256', environment.razorpayWebhookSecret)
    .update(bodyStr)
    .digest('hex');

  if (!safeEqual(expectedSig, signature)) {
    throw new AppError('Invalid webhook signature', 401, 'UNAUTHORIZED');
  }

  let event;
  try {
    event = JSON.parse(bodyStr);
  } catch {
    throw new AppError('Invalid webhook JSON payload', 400, 'VALIDATION_ERROR');
  }

  const paymentEntity = event?.payload?.payment?.entity || {};
  const razorpayOrderId = paymentEntity.order_id;
  const paymentId = paymentEntity.id;

  if (!razorpayOrderId) {
    return { handled: false, reason: 'No order_id in event' };
  }

  const order = orderModel.findByRazorpayOrderId(razorpayOrderId);
  if (!order) {
    return { handled: false, reason: 'Order not found' };
  }

  if (event.event === 'payment.captured') {
    if (order.status === 'PAYMENT_CAPTURED') {
      return { handled: true, status: 'already_captured' };
    }
    if (order.status === 'created' || order.status === 'ABANDONED') {
      // Allow capturing even if modal was closed earlier (late payment)
      if (order.status === 'ABANDONED') {
        getDb().prepare("UPDATE Orders SET status = 'created' WHERE id = ?").run(order.id);
      }
      captureOrderTransaction(order.session_id, order, paymentId || 'webhook', signature, {
        allowNonLatest: true,
      });
      if (orderService.getState(order.session_id) === 'PAYMENT_CAPTURED') {
        orderService.transition(order.session_id, 'CART_BUILDING');
      }
      emitEvent(order.session_id, 'payment_result', {
        order: orderModel.findByRazorpayOrderId(razorpayOrderId),
      });
      return { handled: true, status: 'captured' };
    }
  }

  if (event.event === 'payment.failed') {
    if (order.status === 'created') {
      const reason = paymentEntity.error_description || paymentEntity.error_reason || 'Payment failed';
      recordPaymentFailure(order.session_id, {
        razorpay_order_id: razorpayOrderId,
        razorpay_payment_id: paymentId,
        reason,
      });
      return { handled: true, status: 'failed' };
    }
  }

  return { handled: false, event: event.event };
}

module.exports = {
  setRazorpayClient,
  createPaymentOrder,
  checkPaymentStatus,
  verifyPaymentSignature,
  completeVerifiedPayment,
  recordPaymentFailure,
  handleRazorpayWebhook,
};
