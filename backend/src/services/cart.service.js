const AppError = require('../utils/appError');
const catalogService = require('./catalog.service');
const cartModel = require('../models/cart.model');

const BUNDLE_MIN_ITEMS = 3;
const BUNDLE_DISCOUNT_MULTIPLIER = 0.9;

function requireSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new AppError('Valid sessionId is required', 400, 'VALIDATION_ERROR');
  }
}

function getCart(sessionId) {
  requireSessionId(sessionId);
  return cartModel.findItemsBySession(sessionId);
}

function addToCart(sessionId, productId, quantity) {
  requireSessionId(sessionId);

  if (typeof productId !== 'string' || !productId.trim()) {
    throw new AppError('Valid productId is required', 400, 'VALIDATION_ERROR');
  }
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
    throw new AppError('Quantity must be a positive integer', 400, 'VALIDATION_ERROR');
  }

  const product = catalogService.getProductDetails(productId);
  if (!product) {
    throw new AppError('Product not found', 404, 'NOT_FOUND');
  }

  const existing = cartModel.findItem(sessionId, productId);
  const totalRequested = (existing ? existing.quantity : 0) + quantity;

  if (product.stock < totalRequested) {
    throw new AppError(
      `Not enough stock available (requested ${totalRequested}, available ${product.stock})`,
      409,
      'STOCK_ERROR'
    );
  }

  if (existing) {
    cartModel.incrementQuantity(sessionId, productId, quantity);
  } else {
    cartModel.insertItem(sessionId, productId, quantity, product.price);
  }

  return getCart(sessionId);
}

function removeFromCart(sessionId, productId) {
  requireSessionId(sessionId);
  if (typeof productId !== 'string' || !productId.trim()) {
    throw new AppError('Valid productId is required', 400, 'VALIDATION_ERROR');
  }

  cartModel.deleteItem(sessionId, productId);
  return getCart(sessionId);
}

function calculateTotal(sessionId) {
  requireSessionId(sessionId);
  const { total, itemCount } = cartModel.getTotalsRaw(sessionId);

  if (itemCount >= BUNDLE_MIN_ITEMS) {
    return Math.floor(total * BUNDLE_DISCOUNT_MULTIPLIER);
  }
  return total;
}

function getCartSummary(sessionId) {
  const items = getCart(sessionId);
  const { total: rawSubtotal, itemCount } = cartModel.getTotalsRaw(sessionId);
  const total = itemCount >= BUNDLE_MIN_ITEMS
    ? Math.floor(rawSubtotal * BUNDLE_DISCOUNT_MULTIPLIER)
    : rawSubtotal;
  const discountApplied = itemCount >= BUNDLE_MIN_ITEMS;
  const discountAmount = discountApplied ? rawSubtotal - total : 0;

  return {
    items,
    rawSubtotal,
    discountAmount,
    total,
    itemCount,
    discountApplied,
    discount_status: discountApplied
      ? 'A 10% bundle discount has been automatically applied to the total!'
      : 'Add 3 or more items to get a 10% bundle discount.',
  };
}

function clearCart(sessionId) {
  requireSessionId(sessionId);
  cartModel.deleteBySession(sessionId);
}

module.exports = {
  getCart,
  addToCart,
  removeFromCart,
  calculateTotal,
  getCartSummary,
  clearCart,
};
