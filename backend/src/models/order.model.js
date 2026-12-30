const { getDb } = require('../config/database');

function findBySessionId(sessionId) {
  return getDb()
    .prepare('SELECT * FROM Orders WHERE session_id = ? ORDER BY created_at DESC, rowid DESC')
    .all(sessionId);
}

function findLatestBySessionId(sessionId) {
  return (
    getDb()
      .prepare(
        'SELECT id, razorpay_order_id, idempotency_key, status, total_amount FROM Orders WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'
      )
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

function findBySessionAndIdempotencyKey(sessionId, idempotencyKey) {
  if (!idempotencyKey) return null;
  return (
    getDb()
      .prepare('SELECT * FROM Orders WHERE session_id = ? AND idempotency_key = ? ORDER BY rowid DESC LIMIT 1')
      .get(sessionId, idempotencyKey) || null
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

function insertOrderItems(orderId, items) {
  const stmt = getDb().prepare(
    `INSERT INTO OrderItem (order_id, product_id, name, quantity, unit_price)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const item of items) {
    stmt.run(orderId, item.productId, item.name, item.quantity, item.current_price ?? item.price);
  }
}

function findItemsByOrderId(orderId) {
  return getDb().prepare('SELECT * FROM OrderItem WHERE order_id = ?').all(orderId);
}

function markCaptured({ sessionId, razorpayOrderId, paymentId, signature }) {
  const result = getDb()
    .prepare(
      `UPDATE Orders
       SET status = 'PAYMENT_CAPTURED', razorpay_payment_id = ?, razorpay_signature = ?
       WHERE razorpay_order_id = ? AND session_id = ? AND status = 'created'`
    )
    .run(paymentId, signature, razorpayOrderId, sessionId);
  return result.changes;
}

function markFailed({ sessionId, razorpayOrderId, paymentId = null }) {
  const result = getDb()
    .prepare(
      `UPDATE Orders
       SET status = 'PAYMENT_FAILED', razorpay_payment_id = COALESCE(?, razorpay_payment_id)
       WHERE razorpay_order_id = ? AND session_id = ? AND status = 'created'`
    )
    .run(paymentId, razorpayOrderId, sessionId);
  return result.changes;
}

function abandonPendingOrders(sessionId) {
  getDb()
    .prepare("UPDATE Orders SET status = 'ABANDONED' WHERE session_id = ? AND status = 'created'")
    .run(sessionId);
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

function countCapturedOrdersWithMinItems(minQty) {
  const rows = getDb()
    .prepare(
      `SELECT o.id
       FROM Orders o
       JOIN OrderItem oi ON oi.order_id = o.id
       WHERE o.status = 'PAYMENT_CAPTURED'
       GROUP BY o.id
       HAVING SUM(oi.quantity) >= ?`
    )
    .all(minQty);
  return rows.length;
}

function findTopPurchasedProducts(limit = 6) {
  return getDb()
    .prepare(
      `SELECT p.id, p.name, p.category, p.price, p.rating,
              COUNT(DISTINCT oi.order_id) as orderCount,
              SUM(oi.quantity) as totalQty
       FROM OrderItem oi
       JOIN Orders o ON oi.order_id = o.id
       JOIN Product p ON oi.product_id = p.id
       WHERE o.status = 'PAYMENT_CAPTURED'
       GROUP BY p.id
       ORDER BY totalQty DESC
       LIMIT ?`
    )
    .all(limit);
}

function findRecentOrders(limit = 10) {
  return getDb()
    .prepare(
      `SELECT id, session_id, razorpay_order_id, razorpay_payment_id, total_amount / 100 as amount, status, created_at
       FROM Orders
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(limit);
}

module.exports = {
  findBySessionId,
  findLatestBySessionId,
  findByRazorpayOrderId,
  findBySessionAndRazorpayOrderId,
  findBySessionAndIdempotencyKey,
  create,
  insertOrderItems,
  findItemsByOrderId,
  markCaptured,
  markFailed,
  abandonPendingOrders,
  getCapturedRevenueStats,
  getStatusBreakdown,
  countCapturedOrdersWithMinItems,
  findTopPurchasedProducts,
  findRecentOrders,
};
