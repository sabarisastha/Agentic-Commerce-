const Database = require('better-sqlite3');
const environment = require('./environment');
const productsSeed = require('../models/seed');

let activeDb = null;

function ensureColumn(db, tableName, columnName, columnDef) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
  }
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS Product (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price INTEGER NOT NULL,
      stock INTEGER NOT NULL,
      ram_gb INTEGER,
      storage_gb INTEGER,
      weight_kg REAL,
      brand TEXT,
      tags TEXT,
      image_url TEXT,
      description TEXT,
      rating REAL DEFAULT 4.3
    );

    CREATE TABLE IF NOT EXISTS CartItem (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      price_at_add INTEGER,
      FOREIGN KEY (product_id) REFERENCES Product(id)
    );

    CREATE TABLE IF NOT EXISTS Session (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      session_token TEXT,
      approved_total INTEGER,
      approval_token TEXT,
      checkout_key TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS Orders (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      razorpay_order_id TEXT,
      razorpay_payment_id TEXT,
      razorpay_signature TEXT,
      idempotency_key TEXT,
      total_amount INTEGER,
      status TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (session_id) REFERENCES Session(id)
    );

    CREATE TABLE IF NOT EXISTS OrderItem (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES Orders(id),
      FOREIGN KEY (product_id) REFERENCES Product(id)
    );

    CREATE TABLE IF NOT EXISTS AuditLog (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      event_type TEXT,
      payload TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ConversationMessage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      tool_calls TEXT,
      tool_call_id TEXT,
      name TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Safe migrations for existing catalog.db instances
  ensureColumn(db, 'Session', 'session_token', 'TEXT');
  ensureColumn(db, 'Session', 'approved_total', 'INTEGER');
  ensureColumn(db, 'Session', 'approval_token', 'TEXT');
  ensureColumn(db, 'Session', 'checkout_key', 'TEXT');
}

function seedProducts(db, products = productsSeed) {
  const row = db.prepare('SELECT COUNT(*) as count FROM Product').get();
  if (row.count > 0) return;

  console.log('Seeding Product database...');
  const insert = db.prepare(`
    INSERT INTO Product (id, name, category, price, stock, ram_gb, storage_gb, weight_kg, brand, tags, image_url, description, rating)
    VALUES (@id, @name, @category, @price, @stock, @ram_gb, @storage_gb, @weight_kg, @brand, @tags, @image_url, @description, @rating)
  `);

  const insertMany = db.transaction((items) => {
    for (const p of items) {
      insert.run({
        id: p.id,
        name: p.name,
        category: p.category,
        price: p.price,
        stock: p.stock,
        ram_gb: p.ram_gb ?? null,
        storage_gb: p.storage_gb ?? null,
        weight_kg: p.weight_kg ?? null,
        brand: p.brand ?? null,
        tags: JSON.stringify(p.tags || []),
        image_url: p.image_url ?? null,
        description: p.description ?? null,
        rating: p.rating ?? 4.3,
      });
    }
  });

  insertMany(products);
  console.log('Seed complete.');
}

function createDatabase(dbPath = environment.dbPath, options = {}) {
  const { seed = true, products = productsSeed } = options;
  const db = new Database(dbPath);
  initSchema(db);
  if (seed) {
    seedProducts(db, products);
  }
  return db;
}

function getDb() {
  if (!activeDb) {
    activeDb = createDatabase(environment.dbPath, { seed: true });
  }
  return activeDb;
}

function setDb(db) {
  activeDb = db;
}

module.exports = {
  initSchema,
  seedProducts,
  createDatabase,
  getDb,
  setDb,
};
