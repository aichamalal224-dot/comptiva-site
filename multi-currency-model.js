'use strict';

/**
 * COMPTIVA currency domain primitives.
 * Pure helpers only: no persisted merchant data is migrated or rewritten.
 * Legacy financial records without a currency remain GNF.
 */
const CURRENCIES = Object.freeze({
  GNF: Object.freeze({ code: 'GNF', name: 'Franc guinéen', symbol: 'GNF', fractionDigits: 0 }),
  XOF: Object.freeze({ code: 'XOF', name: 'Franc CFA d’Afrique de l’Ouest', symbol: 'FCFA', fractionDigits: 0 })
});

const STORE_CURRENCY_MODES = Object.freeze({
  GNF_ONLY: Object.freeze(['GNF']),
  XOF_ONLY: Object.freeze(['XOF']),
  GNF_AND_XOF: Object.freeze(['GNF', 'XOF'])
});

function normalizeCurrencyCode(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CURRENCIES, value.trim().toUpperCase())
    ? value.trim().toUpperCase()
    : null;
}

function normalizeStoreCurrencyConfig(input) {
  if (input === undefined || input === null) {
    return { valid: true, mode: 'GNF_ONLY', primaryCurrency: 'GNF', acceptedCurrencies: ['GNF'], legacyDefault: true };
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, reason: 'currency_config_not_object' };
  }
  const mode = input.mode;
  const accepted = STORE_CURRENCY_MODES[mode];
  const primaryCurrency = normalizeCurrencyCode(input.primaryCurrency);
  if (!accepted || !primaryCurrency || !accepted.includes(primaryCurrency)) {
    return { valid: false, reason: 'invalid_store_currency_config' };
  }
  return { valid: true, mode, primaryCurrency, acceptedCurrencies: [...accepted], legacyDefault: false };
}

function isCurrencyAccepted(storeConfig, currency) {
  const code = normalizeCurrencyCode(currency);
  const config = normalizeStoreCurrencyConfig(storeConfig);
  return !!(config.valid && code && config.acceptedCurrencies.includes(code));
}

function resolveRecordCurrency(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.currency === undefined || record.currency === null || record.currency === '') {
    return 'GNF';
  }
  return normalizeCurrencyCode(record.currency);
}

function validateCurrencyAmount(amount, currency, options = {}) {
  const code = normalizeCurrencyCode(currency);
  const allowZero = options.allowZero !== false;
  if (!code) return { valid: false, reason: 'unsupported_currency' };
  if (!Number.isSafeInteger(amount) || (allowZero ? amount < 0 : amount <= 0)) {
    return { valid: false, reason: 'invalid_currency_amount' };
  }
  return { valid: true, currency: code, amount };
}

function isValidIsoDate(value) {
  return typeof value === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
}

/**
 * rate.xofPerGnf means how many XOF equal one GNF. A positive, dated rate is
 * mandatory for conversion. This helper never fetches or invents an FX rate.
 */
function convertCurrencyAmount(amount, fromCurrency, toCurrency, rate) {
  const from = normalizeCurrencyCode(fromCurrency);
  const to = normalizeCurrencyCode(toCurrency);
  if (!from || !to || !Number.isSafeInteger(amount) || amount < 0) {
    return { valid: false, reason: 'invalid_conversion_input' };
  }
  if (from === to) return { valid: true, amount, fromCurrency: from, toCurrency: to, rateApplied: null };
  const xofPerGnf = Number(rate && rate.xofPerGnf);
  if (!Number.isFinite(xofPerGnf) || xofPerGnf <= 0 || !isValidIsoDate(rate && rate.asOf)) {
    return { valid: false, reason: 'explicit_dated_exchange_rate_required' };
  }
  const converted = from === 'GNF' ? Math.round(amount * xofPerGnf) : Math.round(amount / xofPerGnf);
  if (!Number.isSafeInteger(converted) || converted < 0) return { valid: false, reason: 'converted_amount_out_of_range' };
  return { valid: true, amount: converted, fromCurrency: from, toCurrency: to,
    rateApplied: { xofPerGnf, asOf: rate.asOf } };
}

function formatCurrencyAmount(amount, currency, locale = 'fr-FR') {
  const code = normalizeCurrencyCode(currency);
  if (!code || !Number.isSafeInteger(amount)) return '—';
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(amount);
  return code === 'XOF' ? `${formatted} FCFA` : `${formatted} GNF`;
}

const api = Object.freeze({ CURRENCIES, STORE_CURRENCY_MODES, normalizeCurrencyCode,
  normalizeStoreCurrencyConfig, isCurrencyAccepted, resolveRecordCurrency,
  validateCurrencyAmount, convertCurrencyAmount, formatCurrencyAmount });

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'ComptivaCurrencyModel', {
    value: api, configurable: false, enumerable: false, writable: false
  });
}
