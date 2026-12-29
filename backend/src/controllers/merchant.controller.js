const merchantService = require('../services/merchant.service');

function getAnalytics(req, res) {
  const data = merchantService.getMerchantAnalytics();
  res.json(data);
}

module.exports = {
  getAnalytics,
};
