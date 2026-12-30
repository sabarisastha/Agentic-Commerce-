const { emitEvent } = require('../../utils/sseManager');
const auditModel = require('../../models/audit.model');
const catalogService = require('../catalog.service');
const cartService = require('../cart.service');
const orderService = require('../order.service');
const paymentService = require('../payment.service');

function buildCartResponse(sessionId) {
  const summary = cartService.getCartSummary(sessionId);
  emitEvent(sessionId, 'cart_summary', {
    cart: summary.items,
    total: summary.total,
    rawSubtotal: summary.rawSubtotal,
    discountAmount: summary.discountAmount,
    discountApplied: summary.discountApplied,
  });
  return { items: summary.items, discount_status: summary.discount_status };
}

function getTrustBoundaryMessage(toolName, error) {
  const code = error.code || '';
  const msg = error.message || '';

  if (toolName === 'retry_payment' && (code === 'STATE_ERROR' || msg.includes('Cannot retry payment'))) {
    return '🛡 Backend blocked: Payment retry rejected (state conflict).';
  }
  if (code === 'STATE_ERROR' || msg.includes('Cannot create payment') || msg.includes('AUTHORIZED')) {
    return `🛡 Backend blocked: ${toolName} attempted in invalid state. Authorization gate enforced.`;
  }
  if (code === 'STOCK_ERROR' || msg.includes('STOCK_ERROR')) {
    return `🛡 Backend blocked: Real-time stock validation failed (${msg.replace('STOCK_ERROR: ', '')})`;
  }
  if (code === 'PRICE_ERROR' || msg.includes('PRICE_ERROR')) {
    return `🛡 Backend blocked: Price integrity protection triggered (${msg.replace('PRICE_ERROR: ', '')})`;
  }
  if (code === 'AMOUNT_MISMATCH') {
    return '🛡 Backend blocked: Cart total changed after payment approval.';
  }
  if (code === 'EMPTY_CART' || msg.includes('Cart is empty')) {
    return '🛡 Backend blocked: Payment authorization rejected because Cart is empty.';
  }
  return null;
}

async function runToolHandler(sessionId, toolName, input = {}) {
  switch (toolName) {
    case 'search_products': {
      const searchRes = catalogService.searchProducts(input);
      if (searchRes.items && searchRes.items.length > 0) {
        if (searchRes.meta?.filtered_by_constraints > 0) {
          emitEvent(sessionId, 'status', {
            label: `🛡 Backend filtered: ${searchRes.meta.filtered_by_constraints} result(s) excluded (keyword constraint)`,
            done: true,
          });
        }
      } else {
        emitEvent(sessionId, 'status', {
          label: 'No products matched these filters. Try broadening the search.',
          done: true,
        });
      }
      return searchRes;
    }

    case 'display_products': {
      const ids = Array.isArray(input.product_ids) ? input.product_ids : [];
      const displayItems = ids.map((id) => catalogService.getProductDetails(id)).filter(Boolean);
      if (displayItems.length > 0) {
        emitEvent(sessionId, 'products', { products: displayItems });
        return { status: 'displayed', count: displayItems.length };
      }
      return { status: 'failed', reason: 'no valid products found' };
    }

    case 'get_product_details':
      return catalogService.getProductDetails(input.product_id);

    case 'add_to_cart':
      cartService.addToCart(sessionId, input.product_id, input.quantity);
      return buildCartResponse(sessionId);

    case 'view_cart':
      return buildCartResponse(sessionId);

    case 'remove_from_cart':
      cartService.removeFromCart(sessionId, input.product_id);
      return buildCartResponse(sessionId);

    case 'get_cross_sell': {
      emitEvent(sessionId, 'status', { label: 'Checking for related items', done: false });
      const crossSellProduct = catalogService.getCrossSell(input.product_id);
      emitEvent(sessionId, 'status', { label: 'Finished checking related items', done: true });

      if (!crossSellProduct) {
        return { found: false, reason: 'no relevant cross-sell available' };
      }

      emitEvent(sessionId, 'products', { variant: 'cross_sell', products: [crossSellProduct] });
      return {
        found: true,
        product: crossSellProduct,
        instruction:
          'SHOW THIS AS A SUGGESTION ONLY. Do NOT call add_to_cart on this product. Wait for explicit user confirmation.',
      };
    }

    case 'request_payment_authorization':
      return orderService.requestPaymentAuthorization(sessionId);

    case 'create_payment': {
      const orderResult = await paymentService.createPaymentOrder(sessionId);
      emitEvent(sessionId, 'payment_result', { order: orderResult });
      return orderResult;
    }

    case 'check_payment_status':
      return paymentService.checkPaymentStatus(sessionId, input.order_id);

    case 'retry_payment':
      return orderService.retryPayment(sessionId);

    case 'check_order_history':
      return orderService.getOrderHistoryForAgent(sessionId);

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

async function executeTool(sessionId, toolName, input) {
  auditModel.logEvent(sessionId, 'tool_call', { name: toolName, input });
  emitEvent(sessionId, 'status', { label: `Executing ${toolName}`, done: false });

  try {
    const result = await runToolHandler(sessionId, toolName, input || {});
    emitEvent(sessionId, 'status', { label: `Completed ${toolName}`, done: true });
    auditModel.logEvent(sessionId, 'tool_result', { name: toolName, result });
    return result;
  } catch (error) {
    const trustBoundaryMsg = getTrustBoundaryMessage(toolName, error);
    if (trustBoundaryMsg) {
      auditModel.logEvent(sessionId, 'trust_boundary_enforced', {
        tool: toolName,
        reason: trustBoundaryMsg,
        rawError: error.message,
      });
      emitEvent(sessionId, 'trust_boundary', {
        toolName,
        label: trustBoundaryMsg,
        reason: error.message,
        timestamp: Date.now(),
      });
    }

    emitEvent(sessionId, 'status', { label: `Failed ${toolName}: ${error.message}`, done: true });
    auditModel.logEvent(sessionId, 'tool_error', { name: toolName, error: error.message });
    throw error;
  }
}

module.exports = {
  executeTool,
};
