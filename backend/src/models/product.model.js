const { getDb } = require('../config/database');

function parseTags(rawTags) {
  if (!rawTags) return [];
  if (Array.isArray(rawTags)) return rawTags;

  try {
    const parsed = JSON.parse(rawTags);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapProduct(row) {
  if (!row) return null;
  return {
    ...row,
    tags: parseTags(row.tags),
  };
}

function findByFilters({ category, maxPrice, minRam }) {
  let query = 'SELECT * FROM Product WHERE 1=1';
  const params = {};

  if (category) {
    query += ' AND category = @category';
    params.category = category;
  }
  if (maxPrice !== undefined) {
    query += ' AND price <= @maxPrice';
    params.maxPrice = maxPrice;
  }
  if (minRam !== undefined) {
    query += ' AND ram_gb >= @minRam';
    params.minRam = minRam;
  }

  return getDb().prepare(query).all(params).map(mapProduct);
}

function findByKeywordFallback({ keyword, maxPrice, minRam }) {
  let query = 'SELECT * FROM Product WHERE (name LIKE @kw OR description LIKE @kw OR tags LIKE @kw)';
  const params = { kw: `%${keyword}%` };

  if (maxPrice !== undefined) {
    query += ' AND price <= @maxPrice';
    params.maxPrice = maxPrice;
  }
  if (minRam !== undefined) {
    query += ' AND ram_gb >= @minRam';
    params.minRam = minRam;
  }

  return getDb().prepare(query).all(params).map(mapProduct);
}

function findById(productId) {
  const row = getDb().prepare('SELECT * FROM Product WHERE id = ?').get(productId);
  return mapProduct(row);
}

function findFirstInStockByCategories(categories) {
  if (!Array.isArray(categories) || categories.length === 0) {
    return null;
  }

  const placeholders = categories.map(() => '?').join(',');
  const row = getDb()
    .prepare(
      `SELECT * FROM Product
       WHERE category IN (${placeholders}) AND stock > 0
       ORDER BY rating DESC, price ASC
       LIMIT 1`
    )
    .get(...categories);

  return mapProduct(row);
}

function decrementStock(productId, quantity) {
  const result = getDb()
    .prepare('UPDATE Product SET stock = stock - ? WHERE id = ? AND stock >= ?')
    .run(quantity, productId, quantity);
  return result.changes;
}

function countAll() {
  const row = getDb().prepare('SELECT COUNT(*) as cnt FROM Product').get();
  return row ? row.cnt : 0;
}

function countInStock() {
  const row = getDb().prepare('SELECT COUNT(*) as cnt FROM Product WHERE stock > 0').get();
  return row ? row.cnt : 0;
}

module.exports = {
  findByFilters,
  findByKeywordFallback,
  findById,
  findFirstInStockByCategories,
  decrementStock,
  countAll,
  countInStock,
};
