const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const environment = require('../../src/config/environment');
const errorHandler = require('../../src/middleware/errorHandler');
const auditModel = require('../../src/models/audit.model');
const orderModel = require('../../src/models/order.model');
const cartService = require('../../src/services/cart.service');
const orderService = require('../../src/services/order.service');
const merchantService = require('../../src/services/merchant.service');
const merchantRoutes = require('../../src/routes/merchant.routes');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

const PRODUCTS = [
  { id: 'P1', name: 'Phone', category: 'mobile', price: 20000, stock: 5, rating: 4.5, tags: ['5g'] },
  { id: 'P2', name: 'Watch', category: 'smartwatch', price: 3000, stock: 0, rating: 4.0, tags: ['watch'] },
];

describe('Merchant Service & Routes', () => {
  let db = null;

  beforeEach(() => {
    db = setupTestDb([]);
  });

  afterEach(() => {
    teardownTestDb(db);
    db = null;
  });

  it('reports zero counts on an empty DB without fallbacks', () => {
    const data = merchantService.getMerchantAnalytics();

    assert.deepEqual(data.metrics, {
      totalCapturedRevenue: 0,
      capturedOrdersCount: 0,
      averageOrderValue: 0,
      bundleDiscountUptakeRate: 0,
      activeCatalogProducts: 0,
      inStockCatalogProducts: 0,
    });
    assert.equal(data.trustBoundary.totalEnforcements, 0);
  });

  it('computes bundle uptake and top products from OrderItem after cart is cleared, and counts only trust_boundary_enforced & user_authorization', () => {
    teardownTestDb(db);
    db = setupTestDb(PRODUCTS);

    auditModel.logEvent('s1', 'tool_call', { name: 'search_products' });
    auditModel.logEvent('s1', 'tool_result', { name: 'search_products' });
    auditModel.logEvent('s1', 'user_authorization', { approved: true });
    auditModel.logEvent('s1', 'user_authorization', { approved: false });
    // Generic tool_error should NOT inflate trustBoundary.totalEnforcements; >20 events should NOT cap total
    auditModel.logEvent('s1', 'tool_error', { name: 'search_products', error: 'bad input' });
    for (let i = 0; i < 22; i += 1) {
      auditModel.logEvent('s1', 'trust_boundary_enforced', { tool: 'add_to_cart', reason: 'STOCK_ERROR: low' });
    }

    // Create captured order with OrderItem, then clear cart (simulating post-checkout)
    orderService.getState('s1');
    orderModel.create({
      id: 'o1',
      sessionId: 's1',
      razorpayOrderId: 'rzp_1',
      idempotencyKey: 'k1',
      totalAmount: 5400000,
      status: 'PAYMENT_CAPTURED',
    });
    orderModel.insertOrderItems('o1', [{ productId: 'P1', name: 'Phone', quantity: 3, price: 20000 }]);
    cartService.clearCart('s1');

    const data = merchantService.getMerchantAnalytics();
    assert.equal(data.funnel.searches, 1);
    assert.equal(data.funnel.authorizationsApproved, 1);
    assert.equal(data.metrics.totalCapturedRevenue, 54000);
    assert.equal(data.metrics.bundleDiscountUptakeRate, 100);
    assert.equal(data.topProducts.length, 1);
    assert.equal(data.topProducts[0].totalQty, 3);
    assert.equal(data.trustBoundary.totalEnforcements, 22);
    assert.equal(data.trustBoundary.stockFilterGuards, 22);
  });

  it('protects GET /merchant/analytics with x-merchant-key', async () => {
    const app = express();
    app.use('/merchant', merchantRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();
    try {
      const unauth = await fetch(`http://127.0.0.1:${port}/merchant/analytics`);
      assert.equal(unauth.status, 401);

      const ok = await fetch(`http://127.0.0.1:${port}/merchant/analytics`, {
        headers: { 'x-merchant-key': environment.merchantApiKey },
      });
      assert.equal(ok.status, 200);
      const body = await ok.json();
      assert.ok('totalCapturedRevenue' in body.metrics);
    } finally {
      server.close();
    }
  });
});
