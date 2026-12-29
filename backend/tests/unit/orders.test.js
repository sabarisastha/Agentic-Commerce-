const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const errorHandler = require('../../src/middleware/errorHandler');
const authService = require('../../src/services/auth.service');
const cartService = require('../../src/services/cart.service');
const orderService = require('../../src/services/order.service');
const orderModel = require('../../src/models/order.model');
const conversationModel = require('../../src/models/conversation.model');
const auditModel = require('../../src/models/audit.model');
const sessionRoutes = require('../../src/routes/session.routes');
const agentService = require('../../src/services/agent/agent.service');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

const PRODUCTS = [
  { id: 'P1', name: 'Headphones', category: 'audio', price: 2000, stock: 5, tags: ['audio'] },
];

describe('Orders Service & Session Routes', () => {
  let db = null;
  let originalRunAgent;

  beforeEach(() => {
    db = setupTestDb(PRODUCTS);
    authService.clearTokens();
    originalRunAgent = agentService.runAgent;
  });

  afterEach(() => {
    agentService.runAgent = originalRunAgent;
    authService.clearTokens();
    teardownTestDb(db);
    db = null;
  });

  it('enforces valid and invalid order state transitions', () => {
    assert.equal(orderService.getState('s1'), 'CART_BUILDING');

    assert.throws(
      () => orderService.transition('s1', 'AUTHORIZED'),
      (err) => err.statusCode === 409 && err.code === 'STATE_ERROR'
    );

    assert.equal(orderService.transition('s1', 'AWAITING_USER_APPROVAL'), 'AWAITING_USER_APPROVAL');
    assert.equal(orderService.transition('s1', 'AUTHORIZED'), 'AUTHORIZED');
  });

  it('blocks requestPaymentAuthorization on empty cart, stock shortage, or price change', () => {
    assert.throws(
      () => orderService.requestPaymentAuthorization('s1'),
      (err) => err.statusCode === 400 && err.code === 'EMPTY_CART'
    );

    cartService.addToCart('s1', 'P1', 2);

    db.prepare('UPDATE Product SET price = 2500 WHERE id = ?').run('P1');
    assert.throws(
      () => orderService.requestPaymentAuthorization('s1'),
      (err) => err.statusCode === 409 && err.code === 'PRICE_ERROR'
    );

    db.prepare('UPDATE Product SET price = 2000, stock = 1 WHERE id = ?').run('P1');
    assert.throws(
      () => orderService.requestPaymentAuthorization('s1'),
      (err) => err.statusCode === 409 && err.code === 'STOCK_ERROR'
    );

    db.prepare('UPDATE Product SET stock = 5 WHERE id = ?').run('P1');
    const authRes = orderService.requestPaymentAuthorization('s1');
    assert.equal(authRes.status, 'AWAITING_USER_APPROVAL');
    assert.equal(authRes.total, 4000);
  });

  it('requires a valid confirmation token when approving order and supports retry after failure', () => {
    cartService.addToCart('s1', 'P1', 1);
    orderService.requestPaymentAuthorization('s1');

    // Missing or invalid token is rejected with 401
    assert.throws(
      () => orderService.authorizeOrder('s1', { approved: true, passkeyToken: 'fake-token' }),
      (err) => err.statusCode === 401 && err.code === 'UNAUTHORIZED'
    );

    const token = authService.issueConfirmationToken('s1', true);
    const approved = orderService.authorizeOrder('s1', { approved: true, passkeyToken: token });
    assert.equal(approved.state, 'AUTHORIZED');

    orderService.transition('s1', 'PAYMENT_CREATED');
    orderService.transition('s1', 'PAYMENT_FAILED');

    const retry = orderService.retryPayment('s1');
    assert.equal(retry.status, 'AWAITING_USER_APPROVAL');

    const cancelled = orderService.authorizeOrder('s1', { approved: false });
    assert.equal(cancelled.state, 'CANCELLED');
  });

  it('resets cart, conversation messages, and state atomically in resetSession', () => {
    cartService.addToCart('s1', 'P1', 1);
    orderService.requestPaymentAuthorization('s1');
    conversationModel.insertMessage('s1', { role: 'user', content: 'hi' });

    orderService.resetSession('s1');

    assert.equal(orderService.getState('s1'), 'CART_BUILDING');
    assert.deepEqual(cartService.getCart('s1'), []);
    assert.deepEqual(conversationModel.findRawBySessionId('s1'), []);
  });

  it('builds receipt text and throws 404 when order does not exist', () => {
    orderService.getState('s1');
    orderModel.create({
      id: 'ord-1',
      sessionId: 's1',
      razorpayOrderId: 'order_rzp_123',
      idempotencyKey: 'idem-1',
      totalAmount: 200000,
      status: 'PAYMENT_CAPTURED',
    });

    const receipt = orderService.getReceiptText('s1', 'order_rzp_123');
    assert.match(receipt, /order_rzp_123/);
    assert.match(receipt, /PAYMENT_CAPTURED/);

    assert.throws(
      () => orderService.getReceiptText('s1', 'missing_order'),
      (err) => err.statusCode === 404 && err.code === 'NOT_FOUND'
    );
  });

  it('serves /session/:sessionId/* endpoints with expected HTTP contracts', async () => {
    const triggeredPrompts = [];
    agentService.runAgent = async (_sid, prompt) => {
      triggeredPrompts.push(prompt);
    };

    cartService.addToCart('s-http', 'P1', 1);
    conversationModel.insertMessage('s-http', { role: 'user', content: 'buy headphones' });
    auditModel.logEvent('s-http', 'tool_call', { name: 'add_to_cart' });

    const app = express();
    app.use(express.json());
    app.use('/session', sessionRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();

    try {
      const stateRes = await fetch(`http://127.0.0.1:${port}/session/s-http/state`);
      assert.deepEqual(await stateRes.json(), { state: 'CART_BUILDING' });

      const badAuthRes = await fetch(`http://127.0.0.1:${port}/session/s-http/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approved: true }),
      });
      assert.equal(badAuthRes.status, 400);

      orderService.requestPaymentAuthorization('s-http');
      const token = authService.issueConfirmationToken('s-http', true);
      const authRes = await fetch(`http://127.0.0.1:${port}/session/s-http/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approved: true, passkey_token: token }),
      });
      assert.equal(authRes.status, 200);
      assert.deepEqual(await authRes.json(), { success: true, state: 'AUTHORIZED' });
      assert.equal(triggeredPrompts.length, 1);

      const historyRes = await fetch(`http://127.0.0.1:${port}/session/s-http/history`);
      const history = await historyRes.json();
      assert.equal(history.hasHistory, true);
      assert.equal(history.sessionState, 'AUTHORIZED');

      const auditRes = await fetch(`http://127.0.0.1:${port}/session/s-http/audit`);
      assert.ok((await auditRes.json()).logs.length >= 2);

      const resetRes = await fetch(`http://127.0.0.1:${port}/session/s-http/reset`, { method: 'POST' });
      assert.deepEqual(await resetRes.json(), { success: true, state: 'CART_BUILDING' });
    } finally {
      server.close();
    }
  });
});
