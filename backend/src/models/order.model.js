const { getDb } = require('../config/database');

function findBySessionId(sessionId) {
  return getDb()
    .prepare('SELECT * FROM Orders WHERE session_id = ? ORDER BY created_at DESC')
    .all(sessionId);
}

function findLatestBySessionId(sessionId) {
  return (
    getDb()
      .prepare('SELECT razorpay_order_id, status, total_amount FROM Orders WHERE session_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(sessionId) || null
  );
}

function findByRazorpayOrderId(razorpayOrderId) {
  return getDb().prepare('SELECT * FROM Orders WHERE razorpay_order_id = ?').get(razorpayOrderId) || null;
}

function findBySessionAndRazorpayOrderId(sessionId, razorpayOrderId) {
  return (
    getDb()
      .prepare('SELECT * FROM Orders WHERE session_id = ? AND razorpay_order_id = ?')
      .get(sessionId, razorpayOrderId) || null
  );
}

function create({ id, sessionId, razorpayOrderId, idempotencyKey, totalAmount, status }) {
  getDb()
    .prepare(
      `INSERT INTO Orders (id, session_id, razorpay_order_id, idempotency_key, total_amount, status)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, sessionId, razorpayOrderId, idempotencyKey, totalAmount, status);
}

function markCaptured({ sessionId, razorpayOrderId, paymentId, signature }) {
  const result = getDb()
    .prepare(
      `UPDATE Orders
       SET status = 'PAYMENT_CAPTURED', razorpay_payment_id = ?, razorpay_signature = ?
       WHERE razorpay_order_id = ? AND session_id = ?`
    )
    .run(paymentId, signature, razorpayOrderId, sessionId);
  return result.changes;
}

function getCapturedRevenueStats() {
  return (
    getDb()
      .prepare(
        `SELECT COALESCE(SUM(total_amount), 0) as totalRevenuePaise, COUNT(*) as capturedCount
         FROM Orders
         WHERE status = 'PAYMENT_CAPTURED'`
      )
      .get() || { totalRevenuePaise: 0, capturedCount: 0 }
  );
}

function getStatusBreakdown() {
  return getDb()
    .prepare(
      `SELECT status, COUNT(*) as count, COALESCE(SUM(total_amount), 0) / 100 as sumAmount
       FROM Orders
       GROUP BY status`
    )
    .all();
}

function findRecentOrders(limit = 10) {
  return getDb()
    .prepare(
      `SELECT id, session_id, razorpay_order_id, razorpay_payment_id, total_amount / 100 as amount, status, created_at
       FROM Orders
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(limit);
}

module.exports = {
  findBySessionId,
  findLatestBySessionId,
  findByRazorpayOrderId,
  findBySessionAndRazorpayOrderId,
  create,
  markCaptured,
  getCapturedRevenueStats,
  getStatusBreakdown,
  findRecentOrders,
};
