const { getDb } = require('../config/database');

function findItemsBySession(sessionId) {
  const rows = getDb()
    .prepare(
      `SELECT c.product_id, c.quantity,
              COALESCE(c.price_at_add, p.price) as price,
              p.price as current_price,
              p.name
       FROM CartItem c
       JOIN Product p ON c.product_id = p.id
       WHERE c.session_id = ?`
    )
    .all(sessionId);

  return rows.map((item) => ({
    productId: item.product_id,
    quantity: item.quantity,
    price: item.price,
    current_price: item.current_price,
    name: item.name,
  }));
}

function findItem(sessionId, productId) {
  return (
    getDb()
      .prepare('SELECT id, quantity, price_at_add FROM CartItem WHERE session_id = ? AND product_id = ?')
      .get(sessionId, productId) || null
  );
}

function insertItem(sessionId, productId, quantity, priceAtAdd) {
  getDb()
    .prepare('INSERT INTO CartItem (session_id, product_id, quantity, price_at_add) VALUES (?, ?, ?, ?)')
    .run(sessionId, productId, quantity, priceAtAdd);
}

function incrementQuantity(sessionId, productId, quantity) {
  getDb()
    .prepare('UPDATE CartItem SET quantity = quantity + ? WHERE session_id = ? AND product_id = ?')
    .run(quantity, sessionId, productId);
}

function deleteItem(sessionId, productId) {
  getDb().prepare('DELETE FROM CartItem WHERE session_id = ? AND product_id = ?').run(sessionId, productId);
}

function deleteBySession(sessionId) {
  getDb().prepare('DELETE FROM CartItem WHERE session_id = ?').run(sessionId);
}

function getTotalsRaw(sessionId) {
  const row = getDb()
    .prepare(
      `SELECT COALESCE(SUM(p.price * c.quantity), 0) as total,
              COALESCE(SUM(c.quantity), 0) as itemCount
       FROM CartItem c
       JOIN Product p ON c.product_id = p.id
       WHERE c.session_id = ?`
    )
    .get(sessionId);

  return {
    total: row ? row.total : 0,
    itemCount: row ? row.itemCount : 0,
  };
}

function countSessionsWithMinItems(minQty) {
  const rows = getDb()
    .prepare('SELECT session_id FROM CartItem GROUP BY session_id HAVING SUM(quantity) >= ?')
    .all(minQty);
  return rows.length;
}

function countDistinctSessions() {
  const row = getDb().prepare('SELECT COUNT(DISTINCT session_id) as cnt FROM CartItem').get();
  return row ? row.cnt : 0;
}

function findTopCartedProducts(limit = 6) {
  return getDb()
    .prepare(
      `SELECT p.id, p.name, p.category, p.price, p.rating, COUNT(*) as cartCount, SUM(c.quantity) as totalQty
       FROM CartItem c
       JOIN Product p ON c.product_id = p.id
       GROUP BY p.id
       ORDER BY totalQty DESC
       LIMIT ?`
    )
    .all(limit);
}

module.exports = {
  findItemsBySession,
  findItem,
  insertItem,
  incrementQuantity,
  deleteItem,
  deleteBySession,
  getTotalsRaw,
  countSessionsWithMinItems,
  countDistinctSessions,
  findTopCartedProducts,
};
