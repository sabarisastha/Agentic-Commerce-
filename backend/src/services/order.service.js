const crypto = require('crypto');
const environment = require('../config/environment');
const { getDb } = require('../config/database');
const AppError = require('../utils/appError');
const { emitEvent } = require('../utils/sseManager');
const sessionModel = require('../models/session.model');
const auditModel = require('../models/audit.model');
const conversationModel = require('../models/conversation.model');
const cartModel = require('../models/cart.model');
const orderModel = require('../models/order.model');
const catalogService = require('./catalog.service');
const cartService = require('./cart.service');

const ALLOWED_TRANSITIONS = {
  CART_BUILDING: ['AWAITING_USER_APPROVAL'],
  AWAITING_USER_APPROVAL: ['AUTHORIZED', 'CANCELLED'],
  AUTHORIZED: ['PAYMENT_CREATED', 'PAYMENT_FAILED', 'CANCELLED'],
  PAYMENT_CREATED: ['PAYMENT_CAPTURED', 'PAYMENT_FAILED', 'CART_BUILDING'],
  PAYMENT_CAPTURED: ['CART_BUILDING'],
  PAYMENT_FAILED: ['AWAITING_USER_APPROVAL', 'CANCELLED', 'CART_BUILDING'],
  CANCELLED: ['CART_BUILDING'],
};

function requireSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new AppError('Valid sessionId is required', 400, 'VALIDATION_ERROR');
  }
}

function generateSecretToken() {
  return crypto.randomBytes(24).toString('hex');
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function initSession(existingSessionId = null, existingToken = null) {
  if (typeof existingSessionId === 'string' && existingSessionId.trim()) {
    const existing = sessionModel.findById(existingSessionId.trim());
    if (existing && existing.session_token && safeEqual(existingToken, existing.session_token)) {
      return { sessionId: existing.id, sessionToken: existing.session_token };
    }
  }

  const sessionId = `session_${crypto.randomUUID()}`;
  const sessionToken = generateSecretToken();
  sessionModel.create(sessionId, 'CART_BUILDING', sessionToken);
  return { sessionId, sessionToken };
}

function ensureSession(sessionId) {
  requireSessionId(sessionId);
  const existing = sessionModel.findById(sessionId);
  if (!existing) {
    const sessionToken = generateSecretToken();
    return sessionModel.create(sessionId, 'CART_BUILDING', sessionToken);
  }
  if (!existing.session_token) {
    const sessionToken = generateSecretToken();
    sessionModel.updateSessionToken(sessionId, sessionToken);
    return sessionModel.findById(sessionId);
  }
  return existing;
}

function getState(sessionId) {
  return ensureSession(sessionId).state;
}

function transition(sessionId, toState) {
  const currentState = getState(sessionId);
  const allowed = ALLOWED_TRANSITIONS[currentState] || [];

  if (!allowed.includes(toState)) {
    throw new AppError(
      `Invalid state transition from ${currentState} to ${toState}`,
      409,
      'STATE_ERROR'
    );
  }

  sessionModel.updateState(sessionId, toState);
  return toState;
}

function resetSession(sessionId) {
  ensureSession(sessionId);

  const runReset = getDb().transaction(() => {
    orderModel.abandonPendingOrders(sessionId);
    cartModel.deleteBySession(sessionId);
    conversationModel.deleteBySessionId(sessionId);
    sessionModel.clearApproval(sessionId);
    sessionModel.updateState(sessionId, 'CART_BUILDING');
  });

  runReset();
}

function validateCartForAuthorization(sessionId) {
  const cart = cartService.getCart(sessionId);
  if (cart.length === 0) {
    throw new AppError('Cart is empty', 400, 'EMPTY_CART');
  }

  for (const item of cart) {
    const product = catalogService.getProductDetails(item.productId);
    if (!product) {
      throw new AppError(`Product ${item.name} no longer exists in our catalog.`, 404, 'NOT_FOUND');
    }
    if (product.stock < item.quantity) {
      throw new AppError(
        `STOCK_ERROR: "${item.name}" is out of stock (Only ${product.stock} left). Please remove it from the cart or adjust quantity before proceeding.`,
        409,
        'STOCK_ERROR'
      );
    }
    if (item.current_price !== undefined && product.price !== item.price) {
      throw new AppError(
        `PRICE_ERROR: The price for "${item.name}" has changed from ₹${item.price.toLocaleString('en-IN')} to ₹${product.price.toLocaleString('en-IN')}. Please review the updated cart and try again.`,
        409,
        'PRICE_ERROR'
      );
    }
  }

  return cart;
}

function issueApprovalRequest(sessionId, fromState, cart, reason) {
  const total = cartService.calculateTotal(sessionId);
  const approvalToken = generateSecretToken();
  const checkoutKey = crypto.randomUUID();

  if (fromState !== 'AWAITING_USER_APPROVAL') {
    transition(sessionId, 'AWAITING_USER_APPROVAL');
    auditModel.logEvent(sessionId, 'state_transition', {
      from: fromState,
      to: 'AWAITING_USER_APPROVAL',
      reason,
    });
  }

  sessionModel.updateApproval(sessionId, {
    approvedTotal: total,
    approvalToken,
    checkoutKey,
  });

  emitEvent(sessionId, 'auth_request', {
    items: cart,
    total,
    approvalToken,
    status: 'pending',
  });

  return {
    status: 'AWAITING_USER_APPROVAL',
    total,
    approvalToken,
    message: 'Waiting for user to approve or deny via frontend UI.',
  };
}

function requestPaymentAuthorization(sessionId) {
  let currentState = getState(sessionId);

  // Recover from CANCELLED or abandoned Razorpay modal (PAYMENT_CREATED)
  if (currentState === 'CANCELLED' || currentState === 'PAYMENT_CREATED') {
    if (currentState === 'PAYMENT_CREATED') {
      orderModel.abandonPendingOrders(sessionId);
    }
    transition(sessionId, 'CART_BUILDING');
    sessionModel.clearApproval(sessionId);
    currentState = 'CART_BUILDING';
  }

  const cart = validateCartForAuthorization(sessionId);

  // Re-emit card if already awaiting approval (e.g. page reload or repeated checkout request)
  if (currentState === 'AWAITING_USER_APPROVAL') {
    return issueApprovalRequest(sessionId, 'AWAITING_USER_APPROVAL', cart, 'Re-emitted payment auth');
  }

  return issueApprovalRequest(sessionId, currentState, cart, 'Requested payment auth');
}

function retryPayment(sessionId) {
  const currentState = getState(sessionId);
  if (currentState !== 'PAYMENT_FAILED') {
    throw new AppError(
      `Cannot retry payment from state ${currentState}. Payment must have failed first.`,
      409,
      'STATE_ERROR'
    );
  }

  // Always re-run stock and price validation before re-authorizing
  const cart = validateCartForAuthorization(sessionId);
  return issueApprovalRequest(sessionId, 'PAYMENT_FAILED', cart, 'Retrying failed payment');
}

function authorizeOrder(sessionId, { approved, approvalToken }) {
  ensureSession(sessionId);
  if (typeof approved !== 'boolean') {
    throw new AppError('approved must be a boolean', 400, 'VALIDATION_ERROR');
  }

  const currentState = getState(sessionId);
  if (currentState !== 'AWAITING_USER_APPROVAL') {
    throw new AppError(`Cannot authorize in state ${currentState}`, 400, 'STATE_ERROR');
  }

  const session = sessionModel.findById(sessionId);

  if (approved) {
    if (!session.approval_token || !safeEqual(approvalToken, session.approval_token)) {
      throw new AppError('Valid one-time approval token is required', 401, 'UNAUTHORIZED');
    }

    const currentTotal = cartService.calculateTotal(sessionId);
    if (session.approved_total === null || currentTotal !== session.approved_total) {
      transition(sessionId, 'CANCELLED');
      transition(sessionId, 'CART_BUILDING');
      sessionModel.clearApproval(sessionId);
      emitEvent(sessionId, 'auth_request', { status: 'cancelled' });
      throw new AppError('Cart total changed after approval request. Please check out again.', 409, 'AMOUNT_MISMATCH');
    }

    // Consume one-time approval token while keeping approved_total & checkout_key for createPaymentOrder
    sessionModel.clearApprovalToken(sessionId);
    transition(sessionId, 'AUTHORIZED');
    auditModel.logEvent(sessionId, 'user_authorization', { approved: true });
    emitEvent(sessionId, 'auth_request', { status: 'approved' });
  } else {
    sessionModel.clearApproval(sessionId);
    transition(sessionId, 'CANCELLED');
    auditModel.logEvent(sessionId, 'user_authorization', { approved: false });
    emitEvent(sessionId, 'auth_request', { status: 'cancelled' });
  }

  return {
    approved,
    state: getState(sessionId),
  };
}

function getSessionHistory(sessionId) {
  const session = ensureSession(sessionId);
  const messages = conversationModel.findRawBySessionId(sessionId);
  const orders = orderModel.findBySessionId(sessionId);
  const cart = cartService.getCart(sessionId);

  let pendingAuth = null;
  if (session.state === 'AWAITING_USER_APPROVAL' && cart.length > 0) {
    pendingAuth = {
      items: cart,
      total: cartService.calculateTotal(sessionId),
      approvalToken: session.approval_token,
    };
  }

  return {
    messages,
    orders,
    cart,
    sessionState: session.state,
    pendingAuth,
    hasHistory: messages.length > 0,
  };
}

function getOrders(sessionId) {
  requireSessionId(sessionId);
  return orderModel.findBySessionId(sessionId);
}

function buildReceiptUrl(sessionId, razorpayOrderId) {
  const session = sessionModel.findById(sessionId);
  const tokenQuery = session?.session_token ? `?token=${encodeURIComponent(session.session_token)}` : '';
  return `${environment.baseUrl}/session/${sessionId}/receipt/${razorpayOrderId}${tokenQuery}`;
}

function getOrderHistoryForAgent(sessionId) {
  return getOrders(sessionId).map((order) => ({
    order_id: order.razorpay_order_id,
    total_amount: (order.total_amount || 0) / 100,
    status: order.status,
    date: order.created_at,
    receipt_url: buildReceiptUrl(sessionId, order.razorpay_order_id),
  }));
}

function getReceiptText(sessionId, orderId) {
  requireSessionId(sessionId);
  if (typeof orderId !== 'string' || !orderId.trim()) {
    throw new AppError('Valid orderId is required', 400, 'VALIDATION_ERROR');
  }

  const order = orderModel.findBySessionAndRazorpayOrderId(sessionId, orderId);
  if (!order) {
    throw new AppError('Order not found', 404, 'NOT_FOUND');
  }

  const items = orderModel.findItemsByOrderId(order.id);
  const itemsLines =
    items.length > 0
      ? `\nItems:\n${items.map((i) => `  - ${i.name} x${i.quantity} (₹${i.unit_price.toLocaleString('en-IN')})`).join('\n')}\n`
      : '\n';

  return `
========================================
       NEXUS COMMERCE - RECEIPT
========================================
Order ID: ${order.razorpay_order_id}
Payment ID: ${order.razorpay_payment_id || 'N/A'}
Date: ${order.created_at}
Status: ${order.status}
${itemsLines}
Amount Paid: ₹${(order.total_amount / 100).toLocaleString('en-IN')}

Thank you for shopping with Nexus!
========================================
  `.trim();
}

module.exports = {
  initSession,
  ensureSession,
  getState,
  transition,
  resetSession,
  requestPaymentAuthorization,
  retryPayment,
  authorizeOrder,
  getSessionHistory,
  getOrders,
  buildReceiptUrl,
  getOrderHistoryForAgent,
  getReceiptText,
};
