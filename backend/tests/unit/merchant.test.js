const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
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

  it('reports zero counts on an empty DB without arbitrary fallbacks', () => {
    const data = merchantService.getMerchantAnalytics();

    assert.deepEqual(data.metrics, {
      aiAssistedRevenue: 0,
      capturedOrdersCount: 0,
      averageOrderValue: 0,
      bundleDiscountUptakeRate: 0,
      activeCatalogProducts: 0,
      inStockCatalogProducts: 0,
    });
    assert.deepEqual(data.funnel, {
      sessions: 0,
      searches: 0,
      cartAdds: 0,
      checkoutsInitiated: 0,
      authorizationsApproved: 0,
      paymentsCaptured: 0,
    });
    assert.equal(data.trustBoundary.totalEnforcements, 0);
  });

  it('counts search_products once per tool_call and computes KPIs', () => {
    teardownTestDb(db);
    db = setupTestDb(PRODUCTS);

    auditModel.logEvent('s1', 'tool_call', { name: 'search_products', input: { category: 'mobile' } });
    auditModel.logEvent('s1', 'tool_result', { name: 'search_products', result: { items: [] } });
    auditModel.logEvent('s1', 'tool_call', { name: 'add_to_cart', input: { product_id: 'P1' } });
    auditModel.logEvent('s1', 'trust_boundary_enforced', {
      tool: 'add_to_cart',
      reason: 'STOCK_ERROR: out of stock',
    });

    cartService.addToCart('s1', 'P1', 3);
    orderService.getState('s1');
    orderModel.create({
      id: 'o1',
      sessionId: 's1',
      razorpayOrderId: 'rzp_1',
      idempotencyKey: 'k1',
      totalAmount: 5400000,
      status: 'PAYMENT_CAPTURED',
    });

    const data = merchantService.getMerchantAnalytics();
    assert.equal(data.funnel.searches, 1);
    assert.equal(data.funnel.cartAdds, 1);
    assert.equal(data.metrics.aiAssistedRevenue, 54000);
    assert.equal(data.metrics.capturedOrdersCount, 1);
    assert.equal(data.metrics.bundleDiscountUptakeRate, 100);
    assert.equal(data.metrics.activeCatalogProducts, 2);
    assert.equal(data.metrics.inStockCatalogProducts, 1);
    assert.equal(data.trustBoundary.totalEnforcements, 1);
    assert.equal(data.trustBoundary.stockFilterGuards, 1);
  });

  it('serves GET /merchant/analytics with expected JSON contract', async () => {
    const app = express();
    app.use('/merchant', merchantRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/merchant/analytics`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.ok(body.metrics);
      assert.ok(body.funnel);
      assert.ok(body.trustBoundary);
      assert.ok(Array.isArray(body.orderStatusBreakdown));
      assert.ok(Array.isArray(body.topProducts));
      assert.ok(Array.isArray(body.recentOrders));
    } finally {
      server.close();
    }
  });
});
