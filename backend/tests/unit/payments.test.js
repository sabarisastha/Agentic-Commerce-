const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const environment = require('../../src/config/environment');
const errorHandler = require('../../src/middleware/errorHandler');
const cartService = require('../../src/services/cart.service');
const orderService = require('../../src/services/order.service');
const orderModel = require('../../src/models/order.model');
const productModel = require('../../src/models/product.model');
const paymentService = require('../../src/services/payment.service');
const sessionRoutes = require('../../src/routes/session.routes');
const sessionController = require('../../src/controllers/session.controller');
const agentService = require('../../src/services/agent/agent.service');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

const PRODUCTS = [
  { id: 'P1', name: 'Laptop', category: 'laptop', price: 50000, stock: 5, tags: ['laptop'] },
  { id: 'P2', name: 'Mouse', category: 'wireless-mouse', price: 1500, stock: 5, tags: ['mouse'] },
];

function signOrder(orderId, paymentId) {
  return crypto
    .createHmac('sha256', environment.razorpayKeySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function authorizeSession(sessionId) {
  const req = orderService.requestPaymentAuthorization(sessionId);
  orderService.authorizeOrder(sessionId, { approved: true, approvalToken: req.approvalToken });
}

describe('Payments Service, Webhooks & Stock/OrderItem Integrity', () => {
  let db = null;
  let originalRunAgent;
  let originalSimulate;
  let createCalls = 0;

  beforeEach(() => {
    db = setupTestDb(PRODUCTS);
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

  it('enforces approved_total and resets to CART_BUILDING if cart total changed after approval', async () => {
    cartService.addToCart('s-amt', 'P1', 1); // 50,000 approved
    authorizeSession('s-amt');

    cartService.addToCart('s-amt', 'P2', 1); // now 51,500
    await assert.rejects(
      () => paymentService.createPaymentOrder('s-amt'),
      (err) => err.statusCode === 409 && err.code === 'AMOUNT_MISMATCH'
    );
    assert.equal(orderService.getState('s-amt'), 'CART_BUILDING');
  });

  it('locks concurrent createPaymentOrder calls per session', async () => {
    let release;
    paymentService.setRazorpayClient({
      orders: {
        create: () =>
          new Promise((resolve) => {
            release = () => resolve({ id: 'order_slow_1', amount: 5000000, status: 'created' });
          }),
      },
    });

    cartService.addToCart('s-lock', 'P1', 1);
    authorizeSession('s-lock');

    const firstPromise = paymentService.createPaymentOrder('s-lock');
    await assert.rejects(
      () => paymentService.createPaymentOrder('s-lock'),
      (err) => err.statusCode === 409 && err.code === 'PAYMENT_IN_PROGRESS'
    );

    release();
    const first = await firstPromise;
    assert.equal(first.order_id, 'order_slow_1');
  });

  it('reuses pending order via idempotency_key, persists OrderItem, and decrements stock on capture', async () => {
    cartService.addToCart('s1', 'P1', 2);
    authorizeSession('s1');

    const first = await paymentService.createPaymentOrder('s1');
    assert.equal(first.order_id, 'order_mock_1');
    assert.equal(createCalls, 1);

    const savedOrder = orderModel.findByRazorpayOrderId(first.order_id);
    const items = orderModel.findItemsByOrderId(savedOrder.id);
    assert.equal(items.length, 1);
    assert.equal(items[0].quantity, 2);

    // Same checkout_key retries idempotently without calling Razorpay again
    orderService.transition('s1', 'CART_BUILDING');
    orderService.transition('s1', 'AWAITING_USER_APPROVAL');
    orderService.transition('s1', 'AUTHORIZED');
    const second = await paymentService.createPaymentOrder('s1');
    assert.equal(second.order_id, 'order_mock_1');
    assert.equal(createCalls, 1);

    // Capture decrements Product.stock from 5 -> 3
    const sig = signOrder(first.order_id, 'pay_stock_1');
    paymentService.completeVerifiedPayment('s1', {
      razorpay_order_id: first.order_id,
      razorpay_payment_id: 'pay_stock_1',
      razorpay_signature: sig,
    });
    assert.equal(productModel.findById('P1').stock, 3);
  });

  it('checkPaymentStatus requires order belonging to session and rejects unknown ids', async () => {
    cartService.addToCart('s1', 'P1', 1);
    authorizeSession('s1');
    const created = await paymentService.createPaymentOrder('s1');

    assert.equal(paymentService.checkPaymentStatus('s1', created.order_id).status, 'created');
    assert.throws(() => paymentService.checkPaymentStatus('other-session', created.order_id), (e) => e.statusCode === 404);
    assert.throws(() => paymentService.checkPaymentStatus('s1', 'simulated_fail'), (e) => e.statusCode === 404);
  });

  it('rejects replaying an old captured signature while a newer order is pending', async () => {
    const { sessionId, sessionToken } = orderService.initSession();
    const app = express();
    app.use(express.json());
    app.use('/session', sessionRoutes);
    app.use(errorHandler);
    agentService.runAgent = async () => {};

    cartService.addToCart(sessionId, 'P1', 1);
    authorizeSession(sessionId);
    const order1 = await paymentService.createPaymentOrder(sessionId);
    const sig1 = signOrder(order1.order_id, 'pay_1');
    paymentService.completeVerifiedPayment(sessionId, {
      razorpay_order_id: order1.order_id,
      razorpay_payment_id: 'pay_1',
      razorpay_signature: sig1,
    });

    cartService.addToCart(sessionId, 'P1', 1);
    authorizeSession(sessionId);
    const order2 = await paymentService.createPaymentOrder(sessionId);

    const server = app.listen(0);
    const { port } = server.address();
    try {
      const replayRes = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/verify-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-token': sessionToken },
        body: JSON.stringify({
          razorpay_order_id: order1.order_id,
          razorpay_payment_id: 'pay_1',
          razorpay_signature: sig1,
        }),
      });

      assert.equal(replayRes.status, 409);
      assert.equal(cartService.getCart(sessionId).length, 1);
      assert.equal(orderService.getState(sessionId), 'PAYMENT_CREATED');
      assert.equal(paymentService.checkPaymentStatus(sessionId, order2.order_id).status, 'created');
    } finally {
      server.close();
    }
  });

  it('records checkout failures and handles verified Razorpay webhooks', async () => {
    const { sessionId, sessionToken } = orderService.initSession();
    const app = express();
    app.post('/webhooks/razorpay', express.raw({ type: 'application/json' }), sessionController.razorpayWebhook);
    app.use(express.json());
    app.use('/session', sessionRoutes);
    app.use(errorHandler);
    agentService.runAgent = async () => {};

    cartService.addToCart(sessionId, 'P1', 1);
    authorizeSession(sessionId);
    const created = await paymentService.createPaymentOrder(sessionId);

    const server = app.listen(0);
    const { port } = server.address();

    try {
      // 1. Frontend reports payment.failed
      const failRes = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/payment-failed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-token': sessionToken },
        body: JSON.stringify({ razorpay_order_id: created.order_id, reason: 'Card declined' }),
      });
      assert.equal(failRes.status, 200);
      assert.equal(orderService.getState(sessionId), 'PAYMENT_FAILED');
      assert.equal(paymentService.checkPaymentStatus(sessionId, created.order_id).status, 'PAYMENT_FAILED');

      // 2. Webhook rejects invalid signature and captures valid payment.captured on a fresh order
      const retried = orderService.retryPayment(sessionId);
      orderService.authorizeOrder(sessionId, { approved: true, approvalToken: retried.approvalToken });
      const created2 = await paymentService.createPaymentOrder(sessionId);

      const payload = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_wh_1', order_id: created2.order_id } } },
      });

      const badWh = await fetch(`http://127.0.0.1:${port}/webhooks/razorpay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'bad' },
        body: payload,
      });
      assert.equal(badWh.status, 401);

      const validWhSig = crypto
        .createHmac('sha256', environment.razorpayWebhookSecret)
        .update(payload)
        .digest('hex');

      const goodWh = await fetch(`http://127.0.0.1:${port}/webhooks/razorpay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': validWhSig },
        body: payload,
      });
      assert.equal(goodWh.status, 200);
      assert.equal(paymentService.checkPaymentStatus(sessionId, created2.order_id).status, 'PAYMENT_CAPTURED');
      assert.equal(productModel.findById('P1').stock, 4);
    } finally {
      server.close();
    }
  });
});
