const authService = require('../services/auth.service');

function fallbackVerify(req, res) {
  const { confirmed } = req.body || {};
  const token = authService.issueConfirmationToken(req.params.sessionId, confirmed);
  res.json({ verified: true, token });
}

module.exports = {
  fallbackVerify,
};
