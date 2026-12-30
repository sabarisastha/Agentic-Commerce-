function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  const statusCode = err.statusCode || err.status || 500;
  if (statusCode >= 500) {
    console.error('[ERROR]', err);
  }

  const message =
    statusCode >= 500
      ? 'Internal server error'
      : err.message || 'Request failed';

  const response = { error: message };
  if (statusCode < 500 && err.code) {
    response.code = err.code;
  }

  return res.status(statusCode).json(response);
}

module.exports = errorHandler;
