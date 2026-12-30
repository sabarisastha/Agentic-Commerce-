const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');
const productModel = require('../../src/models/product.model');
const catalogService = require('../../src/services/catalog.service');
const seedProducts = require('../../src/models/seed');

const SAMPLE_PRODUCTS = [
  { id: 'LP01', name: 'Student Laptop', category: 'laptop', price: 45000, stock: 10, ram_gb: 8, storage_gb: 512, rating: 4.4, tags: ['student', 'office'], description: 'Great for college' },
  { id: 'LP02', name: 'Pro Creator Laptop', category: 'laptop', price: 95000, stock: 5, ram_gb: 16, storage_gb: 1024, rating: 4.8, tags: ['creator', 'oled'], description: 'Fast laptop' },
  { id: 'LP03', name: 'Budget Laptop', category: 'laptop', price: 32000, stock: 0, ram_gb: 8, storage_gb: 256, rating: 4.0, tags: ['budget', 'student'], description: 'Entry level' },
  { id: 'BG01', name: 'Out of Stock Bag', category: 'laptop-bag', price: 2000, stock: 0, rating: 4.9, tags: ['bag'] },
  { id: 'MS01', name: 'Standard Mouse', category: 'wireless-mouse', price: 1500, stock: 15, rating: 4.1, tags: ['mouse'] },
  { id: 'MS02', name: 'Top Rated Mouse', category: 'wireless-mouse', price: 2500, stock: 15, rating: 4.9, tags: ['mouse'] },
];

describe('Catalog Service & Product Model', () => {
  let db = null;

  beforeEach(() => {
    db = setupTestDb(SAMPLE_PRODUCTS);
  });

  afterEach(() => {
    teardownTestDb(db);
    db = null;
  });

  it('seed data provides varied product ratings instead of uniform 4.3', () => {
    const uniqueRatings = new Set(seedProducts.map((p) => p.rating).filter((r) => r !== undefined));
    assert.ok(uniqueRatings.size > 3);
  });

  it('normalises category aliases and handles empty/non-string input', () => {
    assert.equal(catalogService.normaliseCategory('Earbuds'), 'audio');
    assert.equal(catalogService.normaliseCategory(' notebook '), 'laptop');
    assert.equal(catalogService.normaliseCategory(''), null);
    assert.equal(catalogService.normaliseCategory(null), null);
  });

  it('ranks with 4 meaningful factors without constant featureMatch=100', () => {
    const res = catalogService.searchProducts({
      category: 'laptops',
      max_price: 50000,
      min_ram: 8,
      keywords: ['student'],
    });

    assert.equal(res.items.length, 2);
    assert.equal(res.items[0].id, 'LP01');
    assert.equal(res.items[0].scoreBreakdown.featureMatch, undefined);
    assert.ok(res.items[0].scoreBreakdown.budgetFit > 0);
    assert.ok(res.items[0].scoreBreakdown.valueScore > 0);
  });

  it('falls back to LIKE search when category does not match directly', () => {
    const res = catalogService.searchProducts({ category: 'college', max_price: 50000 });
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].id, 'LP01');
  });

  it('does not count the 8-item UI cap inside filtered_by_constraints', () => {
    const many = [];
    for (let i = 10; i >= 1; i--) {
      many.push({
        id: `P${String(i).padStart(2, '0')}`,
        name: 'Same Spec Phone',
        category: 'mobile',
        price: 20000,
        stock: 5,
        ram_gb: 8,
        storage_gb: 128,
        rating: 4.5,
        tags: ['5g'],
      });
    }
    teardownTestDb(db);
    db = setupTestDb(many);

    const res = catalogService.searchProducts({ category: 'mobile' });
    assert.equal(res.items.length, 8);
    assert.equal(res.items[0].id, 'P01');
    assert.equal(res.meta.total_matches, 10);
    assert.equal(res.meta.filtered_by_constraints, 0);
  });

  it('rejects negative or non-numeric max_price and min_ram with AppError(400)', () => {
    assert.throws(
      () => catalogService.searchProducts({ max_price: -500 }),
      (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
    );
    assert.throws(
      () => catalogService.searchProducts({ min_ram: 'invalid' }),
      (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
    );
  });

  it('handles missing products and malformed tags JSON safely', () => {
    db.prepare(
      "INSERT INTO Product (id, name, category, price, stock, tags) VALUES ('BAD1', 'Broken Tag', 'audio', 1000, 1, 'not-json')"
    ).run();

    const broken = catalogService.getProductDetails('BAD1');
    assert.equal(broken.id, 'BAD1');
    assert.deepEqual(broken.tags, []);
    assert.equal(catalogService.getProductDetails('UNKNOWN'), null);
  });

  it('selects highest-rated in-stock cross-sell product instead of first row', () => {
    const crossSell = catalogService.getCrossSell('LP01');
    assert.ok(crossSell);
    assert.equal(crossSell.id, 'MS02'); // MS02 (4.9) beats MS01 (4.1), BG01 is out of stock
    assert.equal(catalogService.getCrossSell('MS01'), null);
  });

  it('counts all and in-stock products accurately in product model', () => {
    assert.equal(productModel.countAll(), 6);
    assert.equal(productModel.countInStock(), 4);
  });
});
