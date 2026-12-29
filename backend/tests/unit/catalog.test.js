const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');
const productModel = require('../../src/models/product.model');
const catalogService = require('../../src/services/catalog.service');

const SAMPLE_PRODUCTS = [
  { id: 'LP01', name: 'Student Laptop', category: 'laptop', price: 45000, stock: 10, ram_gb: 8, storage_gb: 512, rating: 4.4, tags: ['student', 'office'], description: 'Great for college' },
  { id: 'LP02', name: 'Pro Creator Laptop', category: 'laptop', price: 95000, stock: 5, ram_gb: 16, storage_gb: 1024, rating: 4.8, tags: ['creator', 'oled'], description: 'Fast laptop' },
  { id: 'LP03', name: 'Budget Laptop', category: 'laptop', price: 32000, stock: 0, ram_gb: 8, storage_gb: 256, rating: 4.0, tags: ['budget', 'student'], description: 'Entry level' },
  { id: 'AD01', name: 'ANC Earbuds', category: 'audio', price: 5000, stock: 20, rating: 4.5, tags: ['anc', 'earbuds'], description: 'Clear sound' },
  { id: 'BG01', name: 'Laptop Backpack', category: 'laptop-bag', price: 2000, stock: 0, rating: 4.2, tags: ['bag'], description: 'Out of stock bag' },
  { id: 'MS01', name: 'Wireless Mouse', category: 'wireless-mouse', price: 1500, stock: 15, rating: 4.6, tags: ['mouse', 'wireless'], description: 'Ergonomic mouse' },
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

  it('normalises category aliases and handles empty/non-string input', () => {
    assert.equal(catalogService.normaliseCategory('Earbuds'), 'audio');
    assert.equal(catalogService.normaliseCategory(' notebook '), 'laptop');
    assert.equal(catalogService.normaliseCategory('gaming laptop'), 'laptop');
    assert.equal(catalogService.normaliseCategory(''), null);
    assert.equal(catalogService.normaliseCategory(null), null);
  });

  it('filters by category, max_price, min_ram and returns ranked items with meta', () => {
    const res = catalogService.searchProducts({
      category: 'laptops',
      max_price: 50000,
      min_ram: 8,
      keywords: ['student'],
    });

    assert.equal(res.items.length, 2);
    assert.equal(res.items[0].id, 'LP01');
    assert.ok(res.items[0].score >= res.items[1].score);
    assert.ok(res.items[0].scoreBreakdown.totalPercent > 0);
    assert.equal(res.meta.top_scoring_breakdown.length, 2);
  });

  it('falls back to LIKE search when category does not match directly', () => {
    const res = catalogService.searchProducts({ category: 'college', max_price: 50000 });
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].id, 'LP01');
  });

  it('caps search results at 8 items and breaks ties deterministically by id', () => {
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
    assert.equal(res.items[7].id, 'P08');
    assert.equal(res.meta.filtered_by_constraints, 2);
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
    assert.equal(catalogService.getProductDetails(''), null);
    assert.equal(catalogService.getProductDetails(null), null);
  });

  it('returns an in-stock cross-sell product and skips out-of-stock candidates', () => {
    const crossSell = catalogService.getCrossSell('LP01');
    assert.ok(crossSell);
    assert.equal(crossSell.id, 'MS01');
    assert.equal(catalogService.getCrossSell('MS01'), null);
    assert.equal(catalogService.getCrossSell('NOPE'), null);
  });

  it('counts all and in-stock products accurately in product model', () => {
    assert.equal(productModel.countAll(), 6);
    assert.equal(productModel.countInStock(), 4);
  });
});
