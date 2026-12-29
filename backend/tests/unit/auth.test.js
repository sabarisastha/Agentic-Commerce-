const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const errorHandler = require('../../src/middleware/errorHandler');
const authService = require('../../src/services/auth.service');
const authRoutes = require('../../src/routes/auth.routes');

describe('Auth Service & Routes', () => {
  beforeEach(() => {
    authService.clearTokens();
  });

  afterEach(() => {
    authService.clearTokens();
  });

  it('issues single-use confirmation tokens and rejects invalid or missing confirmation', () => {
    assert.throws(
      () => authService.issueConfirmationToken('s1', false),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => authService.issueConfirmationToken('', true),
      (err) => err.statusCode === 400
    );

    const token = authService.issueConfirmationToken('s1', true);
    assert.ok(token);

    assert.equal(authService.validateToken('s1', 'wrong'), false);
    assert.equal(authService.validateToken('s1', token), true);
    // Single-use: second validation fails
    assert.equal(authService.validateToken('s1', token), false);
  });

  it('serves POST /auth/:sessionId/fallback-verify cleanly', async () => {
    const app = express();
    app.use(express.json());
    app.use('/auth', authRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();

    try {
      const badRes = await fetch(`http://127.0.0.1:${port}/auth/s-http/fallback-verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: false }),
      });
      assert.equal(badRes.status, 400);

      const okRes = await fetch(`http://127.0.0.1:${port}/auth/s-http/fallback-verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      assert.equal(okRes.status, 200);
      const data = await okRes.json();
      assert.equal(data.verified, true);
      assert.ok(data.token);
    } finally {
      server.close();
    }
  });
});
