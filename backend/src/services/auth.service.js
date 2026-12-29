const crypto = require('crypto');
const AppError = require('../utils/appError');

const TOKEN_TTL_MS = 90 * 1000; // 90 seconds single-use checkout confirmation token

// Short-lived in-memory store: sessionId -> { token, expiresAt }
const confirmationTokens = new Map();

function pruneExpiredTokens() {
  const now = Date.now();
  for (const [key, entry] of confirmationTokens.entries()) {
    if (now > entry.expiresAt) {
      confirmationTokens.delete(key);
    }
  }
}

function issueConfirmationToken(sessionId, confirmed) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new AppError('Valid sessionId is required', 400, 'VALIDATION_ERROR');
  }
  if (confirmed !== true) {
    throw new AppError('Explicit confirmation required', 400, 'VALIDATION_ERROR');
  }

  pruneExpiredTokens();
  const token = crypto.randomBytes(32).toString('hex');
  confirmationTokens.set(sessionId, {
    token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
  });

  return token;
}

function validateToken(sessionId, token) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
  if (typeof token !== 'string' || !token.trim()) return false;

  pruneExpiredTokens();
  const entry = confirmationTokens.get(sessionId);
  if (!entry) return false;
  if (Date.now() > entry.expiresAt || entry.token !== token) {
    return false;
  }

  // Single-use: consume token once verified
  confirmationTokens.delete(sessionId);
  return true;
}

function clearTokens() {
  confirmationTokens.clear();
}

module.exports = {
  issueConfirmationToken,
  validateToken,
  clearTokens,
};
