const crypto = require('crypto');
const environment = require('../config/environment');
const AppError = require('../utils/appError');

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function requireMerchantAuth(req, res, next) {
  const configuredKey = environment.merchantApiKey;
  if (!configuredKey) {
    return next(new AppError('Merchant analytics access is not configured', 401, 'UNAUTHORIZED'));
  }

  const providedKey = req.get('x-merchant-key');
  if (!safeEqual(providedKey, configuredKey)) {
    return next(new AppError('Unauthorized merchant access', 401, 'UNAUTHORIZED'));
  }

  return next();
}

module.exports = requireMerchantAuth;
