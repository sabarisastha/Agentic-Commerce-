// Ensure test runs never depend on a default secret in source code
if (!process.env.RAZORPAY_KEY_SECRET) {
  process.env.RAZORPAY_KEY_SECRET = 'test_razorpay_secret_for_unit_tests';
}
if (!process.env.MERCHANT_API_KEY) {
  process.env.MERCHANT_API_KEY = 'test_merchant_key_for_unit_tests';
}

const { createDatabase, seedProducts, setDb } = require('../../src/config/database');

function setupTestDb(products = []) {
  const db = createDatabase(':memory:', { seed: false });
  if (products.length > 0) {
    seedProducts(db, products);
  }
  setDb(db);
  return db;
}

function teardownTestDb(db) {
  setDb(null);
  if (db) {
    db.close();
  }
}

module.exports = {
  setupTestDb,
  teardownTestDb,
};
