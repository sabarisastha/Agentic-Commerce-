const sessionModel = require('../models/session.model');
const auditModel = require('../models/audit.model');
const productModel = require('../models/product.model');
const cartModel = require('../models/cart.model');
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
  const trustEvents = auditModel.findRecentTrustEvents(20);

  return {
    totalEnforcements: trustEvents.length,
    stateGuards: trustEvents.filter(
      (e) =>
        e.payload &&
        (e.payload.includes('AUTHORIZED') || e.payload.includes('state') || e.payload.includes('State'))
    ).length,
    stockFilterGuards: trustEvents.filter(
      (e) => e.payload && (e.payload.includes('STOCK_ERROR') || e.payload.includes('stock'))
    ).length,
    priceIntegrityGuards: trustEvents.filter(
      (e) => e.payload && (e.payload.includes('PRICE_ERROR') || e.payload.includes('price'))
    ).length,
    recentEvents: trustEvents.slice(0, 5).map((e) => ({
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

  const totalCartSessions = cartModel.countDistinctSessions();
  const multiItemSessions = cartModel.countSessionsWithMinItems(3);
  const bundleUptakeRate =
    totalCartSessions > 0 ? Math.round((multiItemSessions / totalCartSessions) * 100) : 0;

  return {
    metrics: {
      aiAssistedRevenue: totalRevenue,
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
    topProducts: cartModel.findTopCartedProducts(6),
    recentOrders: orderModel.findRecentOrders(10),
  };
}

module.exports = {
  getMerchantAnalytics,
};
