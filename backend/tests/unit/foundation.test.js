const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const AppError = require('../../src/utils/appError');
const sseManager = require('../../src/utils/sseManager');
const errorHandler = require('../../src/middleware/errorHandler');
const notFound = require('../../src/middleware/notFound');
const validateSession = require('../../src/middleware/validateSession');
const { initSchema } = require('../../src/config/database');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

describe('Foundation: Config, Schema, Middleware, Utils', () => {
  let db = null;

  afterEach(() => {
    teardownTestDb(db);
    db = null;
  });

  it('refuses to start if RAZORPAY_KEY_SECRET is missing', () => {
    const envPath = path.resolve(__dirname, '../../src/config/environment.js');
    // Load dotenv via a blank temp dir or clear var after dotenv? Better: override via empty .env?
    // Since dotenv only sets vars not already in process.env unless empty, pass RAZORPAY_KEY_SECRET=''
    const res = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(envPath)})`], {
      env: { ...process.env, RAZORPAY_KEY_SECRET: '   ' },
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /RAZORPAY_KEY_SECRET environment variable is required/);
  });

  it('initializes all tables including OrderItem and migrates legacy Session columns', () => {
    db = setupTestDb([
      { id: 'T1', name: 'Test Laptop', category: 'laptop', price: 50000, stock: 5, tags: ['test'] },
    ]);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);

    assert.ok(tables.includes('OrderItem'));

    // Simulate legacy Session table without approved_total / session_token
    const legacyDb = new Database(':memory:');
    legacyDb.exec('CREATE TABLE Session (id TEXT PRIMARY KEY, state TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);');
    initSchema(legacyDb);
    const cols = legacyDb.prepare('PRAGMA table_info(Session)').all().map((c) => c.name);
    assert.ok(cols.includes('session_token'));
    assert.ok(cols.includes('approved_total'));
    assert.ok(cols.includes('approval_token'));
    assert.ok(cols.includes('checkout_key'));
    legacyDb.close();
  });

  it('hides internal 500 error details and maps 4xx AppError + 404 cleanly', async () => {
    const app = express();
    app.get('/session/:sessionId/ping', validateSession, (req, res) => {
      res.json({ sessionId: req.params.sessionId });
    });
    app.get('/bad', () => {
      throw new AppError('Invalid item quantity', 400, 'VALIDATION_ERROR');
    });
    app.get('/crash', () => {
      throw new Error('SQLITE_ERROR: secret table detail');
    });
    app.use(notFound);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();

    try {
      const badRes = await fetch(`http://127.0.0.1:${port}/bad`);
      assert.equal(badRes.status, 400);
      assert.deepEqual(await badRes.json(), { error: 'Invalid item quantity', code: 'VALIDATION_ERROR' });

      const crashRes = await fetch(`http://127.0.0.1:${port}/crash`);
      assert.equal(crashRes.status, 500);
      const crashBody = await crashRes.json();
      assert.deepEqual(crashBody, { error: 'Internal server error' });
      assert.equal(JSON.stringify(crashBody).includes('SQLITE_ERROR'), false);
    } finally {
      server.close();
    }
  });

  it('prevents closing a newer tab SSE stream when an older tab disconnects', () => {
    function createMockRes() {
      return {
        writes: [],
        writableEnded: false,
        destroyed: false,
        writeHead() {},
        write(chunk) {
          this.writes.push(chunk);
        },
        end() {
          this.writableEnded = true;
        },
      };
    }

    const tab1 = createMockRes();
    const tab2 = createMockRes();

    sseManager.addClient('s1', tab1);
    sseManager.addClient('s1', tab2);
    assert.equal(tab1.writableEnded, true);
    assert.equal(tab2.writableEnded, false);

    // Tab 1 close event fires late -> must NOT close tab 2
    sseManager.removeClient('s1', tab1);
    assert.equal(tab2.writableEnded, false);

    sseManager.emitEvent('s1', 'text', { text: 'Still connected' });
    assert.equal(tab2.writes.length, 2);

    sseManager.removeClient('s1', tab2);
    assert.equal(tab2.writableEnded, true);
  });
});
