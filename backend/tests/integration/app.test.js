const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const app = require('../../src/app');
const environment = require('../../src/config/environment');
const cartService = require('../../src/services/cart.service');
const orderService = require('../../src/services/order.service');
const productModel = require('../../src/models/product.model');
const paymentService = require('../../src/services/payment.service');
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
    teardownTestDb(db);
    db = null;
  });

  it('enforces session/merchant auth, CORS origin, approval token, stock decrement, and clean 400/404 handling', async () => {
    const server = app.listen(0);
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${base}/health`, {
        headers: { Origin: environment.clientOrigin },
      });
      assert.equal(health.status, 200);
      assert.equal(health.headers.get('access-control-allow-origin'), environment.clientOrigin);

      const initRes = await fetch(`${base}/session/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const { sessionId: sid, sessionToken } = await initRes.json();
      assert.ok(sid && sessionToken);

      const headers = { 'Content-Type': 'application/json', 'x-session-token': sessionToken };

      cartService.addToCart(sid, 'LP01', 1);
      const cartRes = await fetch(`${base}/session/${sid}/cart`, { headers });
      assert.equal(cartRes.status, 200);
      assert.equal((await cartRes.json()).total, 40000);

      const authReq = orderService.requestPaymentAuthorization(sid);

      const authRes = await fetch(`${base}/session/${sid}/authorize`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ approved: true, approval_token: authReq.approvalToken }),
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
        headers,
        body: JSON.stringify({
          razorpay_order_id: created.order_id,
          razorpay_payment_id: 'pay_e2e_1',
          razorpay_signature: sig,
        }),
      });
      assert.equal(verifyRes.status, 200);
      assert.equal(productModel.findById('LP01').stock, 4);

      const analyticsRes = await fetch(`${base}/merchant/analytics`, {
        headers: { 'x-merchant-key': environment.merchantApiKey },
      });
      const analytics = await analyticsRes.json();
      assert.equal(analytics.metrics.totalCapturedRevenue, 40000);
      assert.equal(analytics.metrics.capturedOrdersCount, 1);

      const badJsonRes = await fetch(`${base}/chat/message/${sid}`, {
        method: 'POST',
        headers,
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
