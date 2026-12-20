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
/** Validate an operation against the store's authoritative accepted-currency configuration. */
function validateTransactionCurrency(storeConfig, record, amountField = 'amount', options = {}) {
  const config = normalizeStoreCurrencyConfig(storeConfig);
  if (!config.valid) return { valid: false, reason: 'invalid_store_currency_config' };
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      typeof amountField !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(amountField)) {
    return { valid: false, reason: 'invalid_transaction_record' };
  }
  const currency = resolveRecordCurrency(record);
  if (!currency) return { valid: false, reason: 'unsupported_currency' };
  if (!config.acceptedCurrencies.includes(currency)) return { valid: false, reason: 'currency_not_accepted_by_store' };
  const amountCheck = validateCurrencyAmount(record[amountField], currency, options);
  if (!amountCheck.valid) return amountCheck;
  return { valid: true, currency, amount: amountCheck.amount, storeMode: config.mode };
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

/** A repayment must use the exact currency of its originating debt. */
function calculateDebtBalance(debt, payments) {
  if (!debt || typeof debt !== 'object' || Array.isArray(debt) || !Array.isArray(payments)) return { valid: false, reason: 'invalid_debt_ledger' };
  const currency = resolveRecordCurrency(debt);
  const amount = debt.amount;
  if (!currency || !Number.isSafeInteger(amount) || amount <= 0) return { valid: false, reason: 'invalid_debt_amount_or_currency' };
  let paid = 0;
  const ids = new Set();
  for (const payment of payments) {
    if (!payment || typeof payment !== 'object' || Array.isArray(payment) || payment.debtId !== debt.id) continue;
    if (typeof payment.id !== 'string' || !payment.id || ids.has(payment.id)) return { valid: false, reason: 'duplicate_or_missing_payment_id' };
    ids.add(payment.id);
    const paymentCurrency = resolveRecordCurrency(payment), paymentAmount = payment.amount;
    if (paymentCurrency !== currency) return { valid: false, reason: 'currency_mismatch' };
    if (!Number.isSafeInteger(paymentAmount) || paymentAmount <= 0) return { valid: false, reason: 'invalid_payment_amount' };
    paid += paymentAmount;
    if (!Number.isSafeInteger(paid) || paid > amount) return { valid: false, reason: 'payments_exceed_debt' };
  }
  return { valid: true, currency, amount, paid, remaining: amount - paid };
}


/** Validate purchases and expenses without assuming a single store currency. */
function validateFinancialRecord(record, kind) {
  if (!['purchase', 'expense'].includes(kind) || !record || typeof record !== 'object' || Array.isArray(record)) return { valid: false, reason: 'invalid_financial_record' };
  if (typeof record.id !== 'string' || !record.id || !Number.isSafeInteger(record.amount) || record.amount <= 0) return { valid: false, reason: 'invalid_financial_record_amount_or_id' };
  const currency = resolveRecordCurrency(record);
  if (!currency) return { valid: false, reason: 'unsupported_currency' };
  if (typeof record.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.date)) return { valid: false, reason: 'invalid_financial_record_date' };
  const dateParts = record.date.split('-').map(Number), date = new Date(Date.UTC(dateParts[0], dateParts[1] - 1, dateParts[2]));
  if (date.getUTCFullYear() !== dateParts[0] || date.getUTCMonth() + 1 !== dateParts[1] || date.getUTCDate() !== dateParts[2]) return { valid: false, reason: 'invalid_financial_record_date' };
  if (kind === 'purchase' && record.quantity !== undefined && (!Number.isFinite(record.quantity) || record.quantity < 0)) return { valid: false, reason: 'invalid_purchase_quantity' };
  return { valid: true, currency, amount: record.amount };
}
function summarizeFinancialRecords(records, kind, dateFilter) {
  if (!Array.isArray(records)) return { valid: false, reason: 'invalid_records' };
  const totals = { GNF: 0, XOF: 0 }, counts = { GNF: 0, XOF: 0 }, ids = new Set();
  for (const record of records) {
    const checked = validateFinancialRecord(record, kind);
    if (!checked.valid || ids.has(record.id)) return { valid: false, reason: checked.reason || 'duplicate_record_id' };
    ids.add(record.id);
    const matches = dateFilter === undefined || record.date === dateFilter || (typeof dateFilter === 'string' && dateFilter.length === 7 && record.date.slice(0, 7) === dateFilter);
    if (!matches) continue;
    totals[checked.currency] += checked.amount;
    counts[checked.currency] += 1;
    if (!Number.isSafeInteger(totals[checked.currency])) return { valid: false, reason: 'currency_total_out_of_range' };
  }
  return { valid: true, totals, counts };
}
/** Refunds stay in the original operation's currency and cannot exceed its remaining amount. */
/** Display totals in the merchant's primary currency first. Keep a non-zero
 * secondary-currency balance visible; never combine unlike currencies. */
function formatCurrencyTotals(totals, primaryCurrency = 'GNF', signed = false) {
  const primary = normalizeCurrencyCode(primaryCurrency);
  if (!primary || !totals || typeof totals !== 'object' || Array.isArray(totals)) return 'À vérifier';
  for (const code of ['GNF', 'XOF']) {
    if (!Number.isSafeInteger(totals[code]) || (!signed && totals[code] < 0)) return 'À vérifier';
  }
  const secondary = primary === 'GNF' ? 'XOF' : 'GNF';
  const parts = [formatCurrencyAmount(totals[primary], primary)];
  if (totals[secondary] !== 0) parts.push(formatCurrencyAmount(totals[secondary], secondary));
  return parts.join(' · ');
}

function validateRefundCurrency(original, refund, alreadyRefunded = 0) {
  if (!original || typeof original !== 'object' || !refund || typeof refund !== 'object' ||
      !Number.isSafeInteger(original.amount) || original.amount <= 0 ||
      !Number.isSafeInteger(refund.amount) || refund.amount <= 0 ||
      !Number.isSafeInteger(alreadyRefunded) || alreadyRefunded < 0) return { valid: false, reason: 'invalid_refund_ledger' };
  const originalCurrency = resolveRecordCurrency(original), refundCurrency = resolveRecordCurrency(refund);
  if (!originalCurrency || !refundCurrency) return { valid: false, reason: 'unsupported_currency' };
  if (originalCurrency !== refundCurrency) return { valid: false, reason: 'currency_mismatch' };
  const totalRefunded = alreadyRefunded + refund.amount;
  if (!Number.isSafeInteger(totalRefunded) || totalRefunded > original.amount) return { valid: false, reason: 'refund_exceeds_original_amount' };
  return { valid: true, currency: originalCurrency, totalRefunded, remaining: original.amount - totalRefunded };
}

const api = Object.freeze({ CURRENCIES, STORE_CURRENCY_MODES, normalizeCurrencyCode,
  normalizeStoreCurrencyConfig, isCurrencyAccepted, resolveRecordCurrency,
  validateCurrencyAmount, validateTransactionCurrency, formatCurrencyAmount, sumByCurrency, calculateDebtBalance, validateFinancialRecord, summarizeFinancialRecords, validateRefundCurrency, formatCurrencyTotals });
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') Object.defineProperty(window, 'ComptivaCurrencyModel', {
  value: api, configurable: false, enumerable: false, writable: false
});
