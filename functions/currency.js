'use strict';

const STORE_CURRENCY_MODES = Object.freeze({
  GNF_ONLY: Object.freeze(['GNF']),
  XOF_ONLY: Object.freeze(['XOF']),
  GNF_AND_XOF: Object.freeze(['GNF','XOF'])
});

function normalizeCurrency(value) {
  return typeof value === 'string' && ['GNF','XOF'].includes(value.trim().toUpperCase())
    ? value.trim().toUpperCase() : null;
}

function normalizeStoreCurrencyConfig(store) {
  const value = store && typeof store === 'object' && !Array.isArray(store) ? store : {};
  if (value.currencyMode === undefined && value.acceptedCurrencies === undefined && value.primaryCurrency === undefined) {
    return { valid:true, mode:'GNF_ONLY', primaryCurrency:'GNF', acceptedCurrencies:['GNF'], legacyDefault:true };
  }
  const accepted = Object.prototype.hasOwnProperty.call(STORE_CURRENCY_MODES, value.currencyMode) ? STORE_CURRENCY_MODES[value.currencyMode] : null;
  const primaryCurrency = normalizeCurrency(value.primaryCurrency);
  if (!accepted || !primaryCurrency || !accepted.includes(primaryCurrency) ||
      (value.acceptedCurrencies !== undefined &&
       (!Array.isArray(value.acceptedCurrencies) ||
        JSON.stringify(value.acceptedCurrencies) !== JSON.stringify(accepted)))) {
    return { valid:false, reason:'invalid_store_currency_config' };
  }
  return { valid:true, mode:value.currencyMode, primaryCurrency,
    acceptedCurrencies:[...accepted], legacyDefault:false };
}

function getProductPrice(product, currency) {
  const code = normalizeCurrency(currency);
  if (!code || !product || typeof product !== 'object' || Array.isArray(product)) return null;
  const prices = product.salePrices;
  if (prices !== undefined && prices !== null) {
    if (typeof prices !== 'object' || Array.isArray(prices)) return null;
    const value = prices[code];
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  const legacyCurrency = product.currency === undefined || product.currency === null || product.currency === ''
    ? 'GNF' : normalizeCurrency(product.currency);
  return legacyCurrency === code && Number.isSafeInteger(product.salePrice) && product.salePrice > 0
    ? product.salePrice : null;
}

function getProductPurchasePrice(product, currency) {
  const code = normalizeCurrency(currency);
  if (!code || !product || typeof product !== 'object' || Array.isArray(product)) return null;
  const prices = product.purchasePrices;
  if (prices !== undefined && prices !== null) {
    if (typeof prices !== 'object' || Array.isArray(prices)) return null;
    const value = prices[code];
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  const legacyCurrency = product.currency === undefined || product.currency === null || product.currency === ''
    ? 'GNF' : normalizeCurrency(product.currency);
  return legacyCurrency === code && Number.isSafeInteger(product.purchasePrice) && product.purchasePrice > 0
    ? product.purchasePrice : null;
}

function listProductSalePrices(product) {
  const result = {};
  for (const code of ['GNF','XOF']) {
    const price = getProductPrice(product, code);
    if (price !== null) result[code] = price;
  }
  return result;
}

function listProductPurchasePrices(product) {
  const result = {};
  for (const code of ['GNF','XOF']) {
    const price = getProductPurchasePrice(product, code);
    if (price !== null) result[code] = price;
  }
  return result;
}

module.exports = { STORE_CURRENCY_MODES, normalizeCurrency, normalizeStoreCurrencyConfig,
  getProductPrice, listProductSalePrices, getProductPurchasePrice, listProductPurchasePrices };
