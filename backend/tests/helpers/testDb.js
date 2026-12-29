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
