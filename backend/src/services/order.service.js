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
const authService = require('./auth.service');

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

function getState(sessionId) {
  requireSessionId(sessionId);
  const existing = sessionModel.findById(sessionId);
  if (!existing) {
    sessionModel.create(sessionId, 'CART_BUILDING');
    return 'CART_BUILDING';
  }
  return existing.state;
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
  requireSessionId(sessionId);
  getState(sessionId);

  const runReset = getDb().transaction(() => {
    cartModel.deleteBySession(sessionId);
    conversationModel.deleteBySessionId(sessionId);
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

function requestPaymentAuthorization(sessionId) {
  const cart = validateCartForAuthorization(sessionId);
  const total = cartService.calculateTotal(sessionId);
  const currentState = getState(sessionId);
  const newState = transition(sessionId, 'AWAITING_USER_APPROVAL');

  auditModel.logEvent(sessionId, 'state_transition', {
    from: currentState,
    to: newState,
    reason: 'Requested payment auth',
  });

  emitEvent(sessionId, 'auth_request', { items: cart, total, status: 'pending' });

  return {
    status: 'AWAITING_USER_APPROVAL',
    total,
    message: 'Waiting for user to approve or deny via frontend UI.',
  };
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

  transition(sessionId, 'AWAITING_USER_APPROVAL');
  const cart = cartService.getCart(sessionId);
  const total = cartService.calculateTotal(sessionId);

  emitEvent(sessionId, 'auth_request', { items: cart, total, status: 'pending' });

  return {
    status: 'AWAITING_USER_APPROVAL',
    message: 'Ready for re-authorization. Waiting for user approval.',
  };
}

function authorizeOrder(sessionId, { approved, passkeyToken }) {
  requireSessionId(sessionId);
  if (typeof approved !== 'boolean') {
    throw new AppError('approved must be a boolean', 400, 'VALIDATION_ERROR');
  }

  const currentState = getState(sessionId);
  if (currentState !== 'AWAITING_USER_APPROVAL') {
    throw new AppError(`Cannot authorize in state ${currentState}`, 400, 'STATE_ERROR');
  }

  if (approved) {
    const tokenValid = authService.validateToken(sessionId, passkeyToken);
    if (!tokenValid) {
      throw new AppError('Valid payment authorization token is required', 401, 'UNAUTHORIZED');
    }

    transition(sessionId, 'AUTHORIZED');
    auditModel.logEvent(sessionId, 'user_authorization', {
      approved: true,
      token_verified: true,
    });
    emitEvent(sessionId, 'auth_request', { status: 'approved' });
  } else {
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
  requireSessionId(sessionId);
  const messages = conversationModel.findRawBySessionId(sessionId);
  const orders = orderModel.findBySessionId(sessionId);
  const cart = cartService.getCart(sessionId);
  const sessionState = getState(sessionId);

  return {
    messages,
    orders,
    cart,
    sessionState,
    hasHistory: messages.length > 0,
  };
}

function getOrders(sessionId) {
  requireSessionId(sessionId);
  return orderModel.findBySessionId(sessionId);
}

function buildReceiptUrl(sessionId, razorpayOrderId) {
  return `${environment.baseUrl}/session/${sessionId}/receipt/${razorpayOrderId}`;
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

  return `
========================================
       NEXUS COMMERCE - RECEIPT
========================================
Order ID: ${order.razorpay_order_id}
Payment ID: ${order.razorpay_payment_id || 'N/A'}
Date: ${order.created_at}
Status: ${order.status}

Amount Paid: ₹${(order.total_amount / 100).toLocaleString('en-IN')}

Thank you for shopping with Nexus!
========================================
  `.trim();
}

module.exports = {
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
