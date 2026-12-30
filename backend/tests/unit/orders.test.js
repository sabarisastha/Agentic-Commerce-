const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const errorHandler = require('../../src/middleware/errorHandler');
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
  { id: 'P2', name: 'Mouse', category: 'wireless-mouse', price: 1000, stock: 5, tags: ['mouse'] },
];

describe('Orders Service & Session Routes', () => {
  let db = null;
  let originalRunAgent;

  beforeEach(() => {
    db = setupTestDb(PRODUCTS);
    originalRunAgent = agentService.runAgent;
  });

  afterEach(() => {
    agentService.runAgent = originalRunAgent;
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

  it('recovers from CANCELLED and PAYMENT_CREATED, and re-emits card in AWAITING_USER_APPROVAL', () => {
    cartService.addToCart('s1', 'P1', 1);

    // 1. User cancels checkout, then checks out again
    const first = orderService.requestPaymentAuthorization('s1');
    orderService.authorizeOrder('s1', { approved: false });
    assert.equal(orderService.getState('s1'), 'CANCELLED');

    const afterCancel = orderService.requestPaymentAuthorization('s1');
    assert.equal(afterCancel.status, 'AWAITING_USER_APPROVAL');
    assert.notEqual(afterCancel.approvalToken, first.approvalToken);

    // 2. User calls checkout again while already in AWAITING_USER_APPROVAL -> re-emits instead of failing
    const reemit = orderService.requestPaymentAuthorization('s1');
    assert.equal(reemit.status, 'AWAITING_USER_APPROVAL');

    // 3. Simulate abandoned PAYMENT_CREATED order -> marks old order ABANDONED and recovers
    orderService.authorizeOrder('s1', { approved: true, approvalToken: reemit.approvalToken });
    orderModel.create({
      id: 'ord-old',
      sessionId: 's1',
      razorpayOrderId: 'rzp_old',
      idempotencyKey: 'k1',
      totalAmount: 200000,
      status: 'created',
    });
    orderService.transition('s1', 'PAYMENT_CREATED');

    const afterAbandon = orderService.requestPaymentAuthorization('s1');
    assert.equal(afterAbandon.status, 'AWAITING_USER_APPROVAL');
    assert.equal(orderModel.findByRazorpayOrderId('rzp_old').status, 'ABANDONED');
  });

  it('enforces one-time approval token and detects amount change during authorization', () => {
    cartService.addToCart('s1', 'P1', 1);
    const req1 = orderService.requestPaymentAuthorization('s1');

    // Missing or wrong token rejected
    assert.throws(
      () => orderService.authorizeOrder('s1', { approved: true, approvalToken: 'wrong' }),
      (err) => err.statusCode === 401
    );

    // Add item after approval request -> mismatch moves to CART_BUILDING with 409
    cartService.addToCart('s1', 'P2', 1);
    assert.throws(
      () => orderService.authorizeOrder('s1', { approved: true, approvalToken: req1.approvalToken }),
      (err) => err.statusCode === 409 && err.code === 'AMOUNT_MISMATCH'
    );
    assert.equal(orderService.getState('s1'), 'CART_BUILDING');

    // Re-request and approve cleanly
    const req2 = orderService.requestPaymentAuthorization('s1');
    const approved = orderService.authorizeOrder('s1', { approved: true, approvalToken: req2.approvalToken });
    assert.equal(approved.state, 'AUTHORIZED');
  });

  it('runs stock and price checks inside retryPayment', () => {
    cartService.addToCart('s1', 'P1', 2);
    const req = orderService.requestPaymentAuthorization('s1');
    orderService.authorizeOrder('s1', { approved: true, approvalToken: req.approvalToken });
    orderService.transition('s1', 'PAYMENT_CREATED');
    orderService.transition('s1', 'PAYMENT_FAILED');

    db.prepare('UPDATE Product SET stock = 1 WHERE id = ?').run('P1');
    assert.throws(
      () => orderService.retryPayment('s1'),
      (err) => err.statusCode === 409 && err.code === 'STOCK_ERROR'
    );

    db.prepare('UPDATE Product SET stock = 5 WHERE id = ?').run('P1');
    const retried = orderService.retryPayment('s1');
    assert.equal(retried.status, 'AWAITING_USER_APPROVAL');
    assert.ok(retried.approvalToken);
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

  it('serves authenticated /session/* endpoints and protects receipt URLs', async () => {
    agentService.runAgent = async () => {};

    const { sessionId, sessionToken } = orderService.initSession();
    cartService.addToCart(sessionId, 'P1', 1);
    conversationModel.insertMessage(sessionId, { role: 'user', content: 'buy headphones' });
    auditModel.logEvent(sessionId, 'tool_call', { name: 'add_to_cart' });

    orderModel.create({
      id: 'ord-1',
      sessionId,
      razorpayOrderId: 'order_rzp_123',
      idempotencyKey: 'idem-1',
      totalAmount: 200000,
      status: 'PAYMENT_CAPTURED',
    });

    const app = express();
    app.use(express.json());
    app.use('/session', sessionRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();
    const headers = { 'Content-Type': 'application/json', 'x-session-token': sessionToken };

    try {
      const unauth = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/state`);
      assert.equal(unauth.status, 401);

      const stateRes = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/state`, { headers });
      assert.deepEqual(await stateRes.json(), { state: 'CART_BUILDING' });

      const authReq = orderService.requestPaymentAuthorization(sessionId);

      // History exposes pendingAuth for reload restoration
      const historyRes = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/history`, { headers });
      const history = await historyRes.json();
      assert.equal(history.hasHistory, true);
      assert.ok(history.pendingAuth);
      assert.equal(history.pendingAuth.approvalToken, authReq.approvalToken);

      const authRes = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/authorize`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ approved: true, approval_token: authReq.approvalToken }),
      });
      assert.equal(authRes.status, 200);
      assert.deepEqual(await authRes.json(), { success: true, state: 'AUTHORIZED' });

      // Receipt accepts ?token= query param as generated in buildReceiptUrl
      const receiptUrl = orderService.buildReceiptUrl(sessionId, 'order_rzp_123');
      const tokenParam = new URL(receiptUrl).searchParams.get('token');
      const receiptRes = await fetch(
        `http://127.0.0.1:${port}/session/${sessionId}/receipt/order_rzp_123?token=${tokenParam}`
      );
      assert.equal(receiptRes.status, 200);
      assert.match(await receiptRes.text(), /order_rzp_123/);

      const resetRes = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/reset`, {
        method: 'POST',
        headers,
      });
      assert.deepEqual(await resetRes.json(), { success: true, state: 'CART_BUILDING' });
    } finally {
      server.close();
    }
  });
});
