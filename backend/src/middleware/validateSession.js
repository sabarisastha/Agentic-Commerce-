const AppError = require('../utils/appError');

function validateSession(req, res, next) {
  const { sessionId } = req.params;
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return next(new AppError('Valid sessionId is required', 400, 'VALIDATION_ERROR'));
  }
  req.params.sessionId = sessionId.trim();
  return next();
}

module.exports = validateSession;
