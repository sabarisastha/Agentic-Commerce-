function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  const statusCode = err.statusCode || err.status || 500;
  if (statusCode >= 500) {
    console.error('[ERROR]', err);
  }

  const response = {
    error: err.message || 'Internal server error',
  };

  if (err.code) {
    response.code = err.code;
  }

  return res.status(statusCode).json(response);
}

module.exports = errorHandler;
