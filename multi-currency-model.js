'use strict';

/** COMPTIVA currency rules. Legacy records without currency remain GNF. */
const CURRENCIES = Object.freeze({
  GNF: Object.freeze({ code: 'GNF', name: 'Franc guinéen', label: 'GNF' }),
  XOF: Object.freeze({ code: 'XOF', name: 'Franc CFA d’Afrique de l’Ouest', label: 'FCFA' })
});
const STORE_CURRENCY_MODES = Object.freeze({
  GNF_ONLY: Object.freeze(['GNF']),
  XOF_ONLY: Object.freeze(['XOF']),
  GNF_AND_XOF: Object.freeze(['GNF', 'XOF'])
});
function normalizeCurrencyCode(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CURRENCIES, value.trim().toUpperCase())
    ? value.trim().toUpperCase() : null;
}
function normalizeStoreCurrencyConfig(input) {
  if (input === undefined || input === null) return {
    valid: true, mode: 'GNF_ONLY', primaryCurrency: 'GNF',
    acceptedCurrencies: ['GNF'], legacyDefault: true
  };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { valid: false, reason: 'currency_config_not_object' };
  const accepted = STORE_CURRENCY_MODES[input.mode];
  const primaryCurrency = normalizeCurrencyCode(input.primaryCurrency);
  if (!accepted || !primaryCurrency || !accepted.includes(primaryCurrency)) return { valid: false, reason: 'invalid_store_currency_config' };
  return { valid: true, mode: input.mode, primaryCurrency, acceptedCurrencies: [...accepted], legacyDefault: false };
}
function isCurrencyAccepted(storeConfig, currency) {
  const code = normalizeCurrencyCode(currency), config = normalizeStoreCurrencyConfig(storeConfig);
  return !!(config.valid && code && config.acceptedCurrencies.includes(code));
}
function resolveRecordCurrency(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.currency === undefined || record.currency === null || record.currency === '') return 'GNF';
  return normalizeCurrencyCode(record.currency);
}
function validateCurrencyAmount(amount, currency, options = {}) {
  const code = normalizeCurrencyCode(currency), allowZero = options.allowZero !== false;
  if (!code) return { valid: false, reason: 'unsupported_currency' };
  if (!Number.isSafeInteger(amount) || (allowZero ? amount < 0 : amount <= 0)) return { valid: false, reason: 'invalid_currency_amount' };
  return { valid: true, currency: code, amount };
}
function formatCurrencyAmount(amount, currency, locale = 'fr-FR') {
  const code = normalizeCurrencyCode(currency);
  if (!code || !Number.isSafeInteger(amount)) return '—';
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(amount);
  return code === 'XOF' ? formatted + ' FCFA' : formatted + ' GNF';
}
function sumByCurrency(records, amountForRecord) {
  if (!Array.isArray(records) || typeof amountForRecord !== 'function') return { valid: false, reason: 'invalid_records' };
  const totals = { GNF: 0, XOF: 0 };
  for (const record of records) {
    const currency = resolveRecordCurrency(record), amount = amountForRecord(record);
    if (!currency || !Number.isSafeInteger(amount) || amount < 0) return { valid: false, reason: 'invalid_record_amount_or_currency' };
    totals[currency] += amount;
    if (!Number.isSafeInteger(totals[currency])) return { valid: false, reason: 'currency_total_out_of_range' };
  }
  return { valid: true, totals };
}
const api = Object.freeze({ CURRENCIES, STORE_CURRENCY_MODES, normalizeCurrencyCode,
  normalizeStoreCurrencyConfig, isCurrencyAccepted, resolveRecordCurrency,
  validateCurrencyAmount, formatCurrencyAmount, sumByCurrency });
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') Object.defineProperty(window, 'ComptivaCurrencyModel', {
  value: api, configurable: false, enumerable: false, writable: false
});
