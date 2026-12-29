const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const app = require('../../src/app');
const environment = require('../../src/config/environment');
const cartService = require('../../src/services/cart.service');
const orderService = require('../../src/services/order.service');
const paymentService = require('../../src/services/payment.service');
const authService = require('../../src/services/auth.service');
const agentService = require('../../src/services/agent/agent.service');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

const PRODUCTS = [
  { id: 'LP01', name: 'Nexus Laptop', category: 'laptop', price: 40000, stock: 5, rating: 4.5, tags: ['laptop'] },
];

describe('Full App Integration (src/app.js)', () => {
  let db = null;
  let originalRunAgent;

  beforeEach(() => {
    db = setupTestDb(PRODUCTS);
    authService.clearTokens();
    originalRunAgent = agentService.runAgent;
    agentService.runAgent = async () => {};
    paymentService.setRazorpayClient({
      orders: {
        create: async (opts) => ({ id: 'order_e2e_1', amount: opts.amount, status: 'created' }),
      },
    });
  });

  afterEach(() => {
    agentService.runAgent = originalRunAgent;
    authService.clearTokens();
    teardownTestDb(db);
    db = null;
  });

  it('serves /health, checkout flow with real token enforcement, and clean 400/404 handling', async () => {
    const server = app.listen(0);
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const sid = 'sess-e2e';

    try {
      const health = await fetch(`${base}/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { status: 'ok' });

      cartService.addToCart(sid, 'LP01', 1);
      const cartRes = await fetch(`${base}/session/${sid}/cart`);
      assert.equal(cartRes.status, 200);
      assert.equal((await cartRes.json()).total, 40000);

      orderService.requestPaymentAuthorization(sid);

      // Approving without calling /auth/:id/fallback-verify is blocked (401)
      const unauthApprove = await fetch(`${base}/session/${sid}/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approved: true }),
      });
      assert.equal(unauthApprove.status, 401);

      // Issue confirmation token and authorize cleanly
      const fallbackRes = await fetch(`${base}/auth/${sid}/fallback-verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      const { token } = await fallbackRes.json();
      assert.ok(token);

      const authRes = await fetch(`${base}/session/${sid}/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approved: true, passkey_token: token }),
      });
      assert.equal(authRes.status, 200);
      assert.equal((await authRes.json()).state, 'AUTHORIZED');

      const created = await paymentService.createPaymentOrder(sid);
      assert.equal(created.order_id, 'order_e2e_1');

      const sig = crypto
        .createHmac('sha256', environment.razorpayKeySecret)
        .update(`${created.order_id}|pay_e2e_1`)
        .digest('hex');

      const verifyRes = await fetch(`${base}/session/${sid}/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          razorpay_order_id: created.order_id,
          razorpay_payment_id: 'pay_e2e_1',
          razorpay_signature: sig,
        }),
      });
      assert.equal(verifyRes.status, 200);
      assert.deepEqual(await verifyRes.json(), { success: true, status: 'verified' });

      const receiptRes = await fetch(`${base}/session/${sid}/receipt/${created.order_id}`);
      assert.equal(receiptRes.status, 200);
      assert.match(await receiptRes.text(), /order_e2e_1/);

      const analyticsRes = await fetch(`${base}/merchant/analytics`);
      const analytics = await analyticsRes.json();
      assert.equal(analytics.metrics.aiAssistedRevenue, 40000);
      assert.equal(analytics.metrics.capturedOrdersCount, 1);

      const badJsonRes = await fetch(`${base}/chat/message/${sid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      assert.equal(badJsonRes.status, 400);

      const missingRouteRes = await fetch(`${base}/does-not-exist`);
      assert.equal(missingRouteRes.status, 404);
    } finally {
      server.close();
    }
  });
});
