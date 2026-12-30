const sessionModel = require('../models/session.model');
const auditModel = require('../models/audit.model');
const productModel = require('../models/product.model');
const orderModel = require('../models/order.model');

function parseAuditDetail(rawPayload) {
  try {
    const parsed = JSON.parse(rawPayload);
    return parsed.reason || parsed.error || parsed.message || JSON.stringify(parsed);
  } catch {
    return rawPayload || '';
  }
}

function getTrustBoundaryStats() {
  const recentEvents = auditModel.findRecentTrustEvents(20);

  return {
    totalEnforcements: auditModel.countTrustEnforcements(),
    stateGuards: auditModel.countTrustGuardsByPattern('state') + auditModel.countTrustGuardsByPattern('AUTHORIZED'),
    stockFilterGuards: auditModel.countTrustGuardsByPattern('STOCK_ERROR'),
    priceIntegrityGuards: auditModel.countTrustGuardsByPattern('PRICE_ERROR'),
    recentEvents: recentEvents.slice(0, 5).map((e) => ({
      type: e.event_type,
      detail: parseAuditDetail(e.payload),
      timestamp: e.timestamp,
    })),
  };
}

function getMerchantAnalytics() {
  const revRow = orderModel.getCapturedRevenueStats();
  const totalRevenue = (revRow.totalRevenuePaise || 0) / 100;
  const capturedCount = revRow.capturedCount || 0;
  const aov = capturedCount > 0 ? Math.round(totalRevenue / capturedCount) : 0;

  const sessionCount = sessionModel.countAll();
  const searchesCount = auditModel.countSearches();
  const cartAddsCount = auditModel.countCartAdds();
  const checkoutsCount = auditModel.countCheckoutsInitiated();
  const authApprovedCount = auditModel.countAuthApproved();

  const multiItemOrders = orderModel.countCapturedOrdersWithMinItems(3);
  const bundleUptakeRate =
    capturedCount > 0 ? Math.round((multiItemOrders / capturedCount) * 100) : 0;

  return {
    metrics: {
      totalCapturedRevenue: totalRevenue,
      capturedOrdersCount: capturedCount,
      averageOrderValue: aov,
      bundleDiscountUptakeRate: bundleUptakeRate,
      activeCatalogProducts: productModel.countAll(),
      inStockCatalogProducts: productModel.countInStock(),
    },
    funnel: {
      sessions: Math.max(sessionCount, searchesCount > 0 ? 1 : 0),
      searches: searchesCount,
      cartAdds: cartAddsCount,
      checkoutsInitiated: checkoutsCount,
      authorizationsApproved: authApprovedCount,
      paymentsCaptured: capturedCount,
    },
    trustBoundary: getTrustBoundaryStats(),
    orderStatusBreakdown: orderModel.getStatusBreakdown(),
    topProducts: orderModel.findTopPurchasedProducts(6),
    recentOrders: orderModel.findRecentOrders(10),
  };
}

module.exports = {
  getMerchantAnalytics,
};
