const AppError = require('../utils/appError');
const productModel = require('../models/product.model');

const CATEGORY_ALIASES = {
  headphone: 'audio',
  headphones: 'audio',
  earphone: 'audio',
  earphones: 'audio',
  earbuds: 'audio',
  earbud: 'audio',
  speaker: 'audio',
  speakers: 'audio',
  audio: 'audio',
  sound: 'audio',
  noise: 'audio',
  'noise-cancelling': 'audio',
  'in-ear': 'audio',
  'over-ear': 'audio',
  wireless: 'audio',
  laptop: 'laptop',
  laptops: 'laptop',
  notebook: 'laptop',
  computer: 'laptop',
  computers: 'laptop',
  pc: 'laptop',
  'gaming laptop': 'laptop',
  mouse: 'wireless-mouse',
  mice: 'wireless-mouse',
  keyboard: 'accessory',
  keyboards: 'accessory',
  monitor: 'accessory',
  monitors: 'accessory',
  bag: 'laptop-bag',
  sleeve: 'laptop-bag',
  backpack: 'laptop-bag',
  case: 'carrying-case',
  accessory: 'accessory',
  accessories: 'accessory',
  charger: 'accessory',
  mobile: 'mobile',
  phone: 'mobile',
  smartphone: 'mobile',
  iphone: 'mobile',
  tablet: 'tablet',
  ipad: 'tablet',
  smartwatch: 'smartwatch',
  watch: 'smartwatch',
  wearable: 'smartwatch',
  'fitness band': 'smartwatch',
  powerbank: 'powerbank',
  battery: 'powerbank',
  'power bank': 'powerbank',
};

const WEIGHTS = {
  w1_budgetFit: 0.25,
  w2_useCaseMatch: 0.25,
  w3_valueScore: 0.20,
  w4_featureMatch: 0.15,
  w5_avgRating: 0.15,
};

const CROSS_SELL_MAP = {
  laptop: ['laptop-bag', 'wireless-mouse'],
  audio: ['powerbank', 'accessory'],
  mobile: ['smartwatch', 'powerbank'],
  tablet: ['accessory', 'powerbank'],
};

function normaliseCategory(category) {
  if (typeof category !== 'string') return null;
  const cleaned = category.toLowerCase().trim();
  if (!cleaned) return null;
  return CATEGORY_ALIASES[cleaned] || cleaned;
}

function parseOptionalNumber(value, fieldName) {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new AppError(`${fieldName} must be a valid non-negative number`, 400, 'VALIDATION_ERROR');
  }
  return num;
}

function countMatchedKeywords(product, keywords) {
  const tagsText = Array.isArray(product.tags) ? product.tags.join(' ') : '';
  const searchable = `${product.name} ${product.description || ''} ${tagsText}`.toLowerCase();

  let matched = 0;
  for (const keyword of keywords) {
    if (typeof keyword === 'string' && keyword.trim()) {
      if (searchable.includes(keyword.toLowerCase().trim())) {
        matched += 1;
      }
    }
  }
  return matched;
}

function getSpecScore(product) {
  const ram = product.ram_gb || 4;
  const storage = product.storage_gb || 64;
  const rating = product.rating ?? 4.3;
  return ram * 4 + storage / 16 + rating * 5;
}

function calculateMultiFactorScore(product, criteria, categoryMaxSpecPerRupee) {
  const { max_price, keywords, min_ram } = criteria;

  let budgetFit = 1.0;
  if (max_price !== undefined && max_price > 0) {
    budgetFit = product.price <= max_price ? product.price / max_price : 0.0;
  }

  let useCaseMatch = 1.0;
  const validKeywords = Array.isArray(keywords)
    ? keywords.filter((k) => typeof k === 'string' && k.trim())
    : [];
  if (validKeywords.length > 0) {
    useCaseMatch = countMatchedKeywords(product, validKeywords) / validKeywords.length;
  }

  const specPerRupee = getSpecScore(product) / (product.price || 1);
  const valueScore = categoryMaxSpecPerRupee > 0
    ? Math.min(1.0, specPerRupee / categoryMaxSpecPerRupee)
    : 0.8;

  let totalHardSpecs = 0;
  let metHardSpecs = 0;
  if (min_ram !== undefined) {
    totalHardSpecs += 1;
    if ((product.ram_gb || 0) >= min_ram) metHardSpecs += 1;
  }
  if (max_price !== undefined) {
    totalHardSpecs += 1;
    if (product.price <= max_price) metHardSpecs += 1;
  }
  const featureMatch = totalHardSpecs > 0 ? metHardSpecs / totalHardSpecs : 1.0;

  const ratingVal = product.rating !== undefined && product.rating !== null ? product.rating : 4.3;
  const avgRating = Math.min(1.0, Math.max(0.0, ratingVal / 5.0));

  const totalScore = Number(
    (
      WEIGHTS.w1_budgetFit * budgetFit +
      WEIGHTS.w2_useCaseMatch * useCaseMatch +
      WEIGHTS.w3_valueScore * valueScore +
      WEIGHTS.w4_featureMatch * featureMatch +
      WEIGHTS.w5_avgRating * avgRating
    ).toFixed(3)
  );

  return {
    totalScore,
    breakdown: {
      totalPercent: Math.round(totalScore * 100),
      budgetFit: Math.round(budgetFit * 100),
      useCaseMatch: Math.round(useCaseMatch * 100),
      valueScore: Math.round(valueScore * 100),
      featureMatch: Math.round(featureMatch * 100),
      avgRating: Math.round(avgRating * 100),
      rating: ratingVal,
    },
  };
}

function searchProducts(rawInput = {}) {
  const input = rawInput || {};
  const category = typeof input.category === 'string' ? input.category.trim() : '';
  const maxPrice = parseOptionalNumber(input.max_price, 'max_price');
  const minRam = parseOptionalNumber(input.min_ram, 'min_ram');
  const keywords = Array.isArray(input.keywords) ? input.keywords : [];

  const normCategory = normaliseCategory(category);
  let results = productModel.findByFilters({ category: normCategory, maxPrice, minRam });

  if (results.length === 0 && category) {
    results = productModel.findByKeywordFallback({ keyword: category, maxPrice, minRam });
  }

  let filteredByKeywords = 0;
  const validKeywords = keywords.filter((k) => typeof k === 'string' && k.trim());
  if (validKeywords.length > 0) {
    const beforeCount = results.length;
    const filtered = results.filter((p) => countMatchedKeywords(p, validKeywords) > 0);
    if (filtered.length > 0) {
      results = filtered;
      filteredByKeywords = beforeCount - filtered.length;
    }
  }

  let maxSpecPerRupee = 0;
  for (const product of results) {
    const spr = getSpecScore(product) / (product.price || 1);
    if (spr > maxSpecPerRupee) maxSpecPerRupee = spr;
  }

  for (const product of results) {
    const { totalScore, breakdown } = calculateMultiFactorScore(
      product,
      { max_price: maxPrice, keywords: validKeywords, min_ram: minRam },
      maxSpecPerRupee
    );
    product.score = totalScore;
    product.scoreBreakdown = breakdown;
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.id.localeCompare(b.id);
  });

  const finalResults = results.slice(0, 8);

  return {
    items: finalResults,
    meta: {
      filtered_by_constraints: results.length - finalResults.length + filteredByKeywords,
      scoring_model:
        'w1(0.25)*budgetFit + w2(0.25)*useCaseMatch + w3(0.20)*valueScore + w4(0.15)*featureMatch + w5(0.15)*avgRating',
      top_scoring_breakdown: finalResults.slice(0, 3).map((item) => ({
        id: item.id,
        name: item.name,
        price: item.price,
        score: item.score,
        breakdown: item.scoreBreakdown,
      })),
    },
  };
}

function getProductDetails(productId) {
  if (typeof productId !== 'string' || !productId.trim()) {
    return null;
  }
  return productModel.findById(productId.trim());
}

function getCrossSell(productId) {
  const product = getProductDetails(productId);
  if (!product) return null;

  const candidateCategories = CROSS_SELL_MAP[product.category] || [];
  if (candidateCategories.length === 0) return null;

  return productModel.findFirstInStockByCategories(candidateCategories);
}

module.exports = {
  normaliseCategory,
  searchProducts,
  getProductDetails,
  getCrossSell,
};
