const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const environment = require('../../src/config/environment');
const errorHandler = require('../../src/middleware/errorHandler');
const authService = require('../../src/services/auth.service');
const cartService = require('../../src/services/cart.service');
const orderService = require('../../src/services/order.service');
const paymentService = require('../../src/services/payment.service');
const sessionRoutes = require('../../src/routes/session.routes');
const agentService = require('../../src/services/agent/agent.service');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

const PRODUCTS = [
  { id: 'P1', name: 'Laptop', category: 'laptop', price: 50000, stock: 5, tags: ['laptop'] },
];

function signOrder(orderId, paymentId) {
  return crypto
    .createHmac('sha256', environment.razorpayKeySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function authorizeSession(sessionId) {
  orderService.requestPaymentAuthorization(sessionId);
  const token = authService.issueConfirmationToken(sessionId, true);
  orderService.authorizeOrder(sessionId, { approved: true, passkeyToken: token });
}

describe('Payments Service & Verify Endpoint', () => {
  let db = null;
  let originalRunAgent;
  let originalSimulate;
  let createCalls = 0;

  beforeEach(() => {
    db = setupTestDb(PRODUCTS);
    authService.clearTokens();
    originalRunAgent = agentService.runAgent;
    originalSimulate = process.env.SIMULATE_FAILURE;
    delete process.env.SIMULATE_FAILURE;
    createCalls = 0;

    paymentService.setRazorpayClient({
      orders: {
        create: async (opts) => {
          createCalls += 1;
          return { id: `order_mock_${createCalls}`, amount: opts.amount, status: 'created' };
        },
      },
    });
  });

  afterEach(() => {
    agentService.runAgent = originalRunAgent;
    authService.clearTokens();
    if (originalSimulate === undefined) delete process.env.SIMULATE_FAILURE;
    else process.env.SIMULATE_FAILURE = originalSimulate;
    teardownTestDb(db);
    db = null;
  });

  it('rejects createPaymentOrder when session is not AUTHORIZED', async () => {
    await assert.rejects(
      () => paymentService.createPaymentOrder('s1'),
      (err) => err.statusCode === 409 && err.code === 'STATE_ERROR'
    );
  });

  it('creates Razorpay order and reuses it on idempotent retry with same amount', async () => {
    cartService.addToCart('s1', 'P1', 1);
    authorizeSession('s1');

    const first = await paymentService.createPaymentOrder('s1');
    assert.equal(first.order_id, 'order_mock_1');
    assert.equal(first.amount, 5000000);
    assert.equal(createCalls, 1);

    orderService.transition('s1', 'CART_BUILDING');
    authorizeSession('s1');

    const second = await paymentService.createPaymentOrder('s1');
    assert.equal(second.order_id, 'order_mock_1');
    assert.match(second.note, /idempotency/);
    assert.equal(createCalls, 1);
  });

  it('handles SIMULATE_FAILURE=true by transitioning to PAYMENT_FAILED', async () => {
    process.env.SIMULATE_FAILURE = 'true';
    cartService.addToCart('s1', 'P1', 1);
    authorizeSession('s1');

    const res = await paymentService.createPaymentOrder('s1');
    assert.equal(res.status, 'payment_failed');
    assert.equal(orderService.getState('s1'), 'PAYMENT_FAILED');
    assert.equal(createCalls, 0);
  });

  it('verifies HMAC signature safely and rejects tampered or missing fields', async () => {
    cartService.addToCart('s1', 'P1', 1);
    authorizeSession('s1');
    const created = await paymentService.createPaymentOrder('s1');

    assert.throws(
      () => paymentService.verifyPaymentSignature('s1', '', 'pay_1', 'sig'),
      (err) => err.statusCode === 400
    );

    assert.equal(paymentService.verifyPaymentSignature('s1', created.order_id, 'pay_1', 'wrong_sig'), false);

    const validSig = signOrder(created.order_id, 'pay_1');
    assert.equal(paymentService.verifyPaymentSignature('s1', created.order_id, 'pay_1', validSig), true);
    assert.equal(orderService.getState('s1'), 'PAYMENT_CAPTURED');
  });

  it('serves POST /session/:sessionId/verify-payment and resets cart & state', async () => {
    const prompts = [];
    agentService.runAgent = async (_sid, prompt) => {
      prompts.push(prompt);
    };

    cartService.addToCart('s-pay', 'P1', 1);
    authorizeSession('s-pay');
    const created = await paymentService.createPaymentOrder('s-pay');

    const app = express();
    app.use(express.json());
    app.use('/session', sessionRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();

    try {
      const badRes = await fetch(`http://127.0.0.1:${port}/session/s-pay/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          razorpay_order_id: created.order_id,
          razorpay_payment_id: 'pay_123',
          razorpay_signature: 'invalid',
        }),
      });
      assert.equal(badRes.status, 400);

      const goodRes = await fetch(`http://127.0.0.1:${port}/session/s-pay/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          razorpay_order_id: created.order_id,
          razorpay_payment_id: 'pay_123',
          razorpay_signature: signOrder(created.order_id, 'pay_123'),
        }),
      });
      assert.equal(goodRes.status, 200);
      assert.deepEqual(await goodRes.json(), { success: true, status: 'verified' });
      assert.deepEqual(cartService.getCart('s-pay'), []);
      assert.equal(orderService.getState('s-pay'), 'CART_BUILDING');
      assert.equal(prompts.length, 1);
    } finally {
      server.close();
    }
  });
});
