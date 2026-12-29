const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const AppError = require('../../src/utils/appError');
const sseManager = require('../../src/utils/sseManager');
const errorHandler = require('../../src/middleware/errorHandler');
const notFound = require('../../src/middleware/notFound');
const validateSession = require('../../src/middleware/validateSession');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

describe('Foundation: Database, Middleware, Utils', () => {
  let db = null;

  afterEach(() => {
    teardownTestDb(db);
    db = null;
  });

  it('initializes SQLite tables in isolated test DB', () => {
    db = setupTestDb([
      { id: 'T1', name: 'Test Laptop', category: 'laptop', price: 50000, stock: 5, tags: ['test'] },
    ]);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);

    assert.ok(tables.includes('Product'));
    assert.ok(tables.includes('CartItem'));
    assert.ok(tables.includes('Session'));
    assert.ok(tables.includes('Orders'));
    assert.ok(tables.includes('AuditLog'));
    assert.ok(tables.includes('ConversationMessage'));
    assert.equal(db.prepare('SELECT COUNT(*) as cnt FROM Product').get().cnt, 1);
  });

  it('handles AppError, 404 notFound, and unexpected errors without crashing', async () => {
    const app = express();
    app.get('/session/:sessionId/ping', validateSession, (req, res) => {
      res.json({ sessionId: req.params.sessionId });
    });
    app.get('/bad', () => {
      throw new AppError('Invalid item quantity', 400, 'VALIDATION_ERROR');
    });
    app.get('/crash', () => {
      throw new Error('Unexpected failure');
    });
    app.use(notFound);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();

    try {
      const okRes = await fetch(`http://127.0.0.1:${port}/session/s1/ping`);
      assert.equal(okRes.status, 200);
      assert.deepEqual(await okRes.json(), { sessionId: 's1' });

      const emptySidRes = await fetch(`http://127.0.0.1:${port}/session/%20%20/ping`);
      assert.equal(emptySidRes.status, 400);

      const badRes = await fetch(`http://127.0.0.1:${port}/bad`);
      assert.equal(badRes.status, 400);
      assert.deepEqual(await badRes.json(), { error: 'Invalid item quantity', code: 'VALIDATION_ERROR' });

      const notFoundRes = await fetch(`http://127.0.0.1:${port}/missing-route`);
      assert.equal(notFoundRes.status, 404);

      const crashRes = await fetch(`http://127.0.0.1:${port}/crash`);
      assert.equal(crashRes.status, 500);
      assert.deepEqual(await crashRes.json(), { error: 'Unexpected failure' });
    } finally {
      server.close();
    }
  });

  it('manages SSE clients safely including reconnects and closed streams', () => {
    function createMockRes() {
      return {
        headers: null,
        writes: [],
        writableEnded: false,
        destroyed: false,
        writeHead(code, headers) {
          this.statusCode = code;
          this.headers = headers;
        },
        write(chunk) {
          this.writes.push(chunk);
        },
        end() {
          this.writableEnded = true;
        },
      };
    }

    const res1 = createMockRes();
    const res2 = createMockRes();

    sseManager.addClient('s1', res1);
    assert.equal(res1.statusCode, 200);
    assert.match(res1.writes[0], /"label":"Connected"/);

    sseManager.addClient('s1', res2);
    assert.equal(res1.writableEnded, true);

    sseManager.emitEvent('s1', 'text', { text: 'Hello' });
    assert.match(res2.writes[1], /"type":"text"/);

    sseManager.removeClient('s1');
    assert.equal(res2.writableEnded, true);
    sseManager.emitEvent('s1', 'text', { text: 'Ignored' });
    assert.equal(res2.writes.length, 2);
  });
});
