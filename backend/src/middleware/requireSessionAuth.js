const crypto = require('crypto');
const AppError = require('../utils/appError');
const sessionModel = require('../models/session.model');

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function requireSessionAuth(req, res, next) {
  const { sessionId } = req.params;
  const session = sessionModel.findById(sessionId);

  if (!session || !session.session_token) {
    return next(new AppError('Unauthorized session', 401, 'UNAUTHORIZED'));
  }

  const providedToken = req.get('x-session-token') || req.query.token;
  if (!safeEqual(providedToken, session.session_token)) {
    return next(new AppError('Invalid session token', 401, 'UNAUTHORIZED'));
  }

  return next();
}

module.exports = requireSessionAuth;
