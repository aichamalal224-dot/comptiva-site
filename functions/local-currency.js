'use strict';

const SUPPORTED_LOCAL_CURRENCIES = Object.freeze(['GNF','XOF']);

function recordCurrency(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  if (record.currency === undefined || record.currency === null || record.currency === '') return 'GNF';
  return typeof record.currency === 'string' && SUPPORTED_LOCAL_CURRENCIES.includes(record.currency.trim().toUpperCase())
    ? record.currency.trim().toUpperCase() : null;
}

function sumRecordsByCurrency(records, amountField = 'amount', predicate = () => true) {
  if (!Array.isArray(records) || typeof amountField !== 'string' || typeof predicate !== 'function') {
    return { valid:false, totals:null, count:0, reason:'invalid_input' };
  }
  const totals = { GNF:0, XOF:0 };
  let count = 0;
  const ids = new Set();
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        (record.id !== undefined && (typeof record.id !== 'string' || !record.id || ids.has(record.id)))) {
      return { valid:false, totals:null, count, reason:'invalid_record' };
    }
    if (record.id !== undefined) ids.add(record.id);
    const currency = recordCurrency(record);
    const amount = record[amountField];
    if (!currency) return { valid:false, totals:null, count, reason:'invalid_currency' };
    if (!Number.isSafeInteger(amount) || amount < 0) return { valid:false, totals:null, count, reason:'invalid_amount' };
    if (!predicate(record)) continue;
    totals[currency] += amount;
    if (!Number.isSafeInteger(totals[currency])) return { valid:false, totals:null, count, reason:'amount_overflow' };
    count++;
  }
  return { valid:true, totals, count, reason:null };
}

function sameCurrency(left, right) {
  const a = recordCurrency(left), b = recordCurrency(right);
  return a !== null && b !== null && a === b;
}

function formatCurrencyAmount(amount, currency) {
  if (!Number.isSafeInteger(amount) || amount < 0 ||
      !SUPPORTED_LOCAL_CURRENCIES.includes(currency)) return '—';
  return amount.toLocaleString('fr-FR') + ' ' + currency;
}

module.exports = { SUPPORTED_LOCAL_CURRENCIES, recordCurrency, sumRecordsByCurrency, sameCurrency, formatCurrencyAmount };
