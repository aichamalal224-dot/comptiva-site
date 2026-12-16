'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const currency = require('../multi-currency-model.js');

test('accepts GNF and West African CFA XOF only', () => {
  assert.equal(currency.normalizeCurrencyCode('gnf'), 'GNF');
  assert.equal(currency.normalizeCurrencyCode(' XOF '), 'XOF');
  assert.equal(currency.normalizeCurrencyCode('XAF'), null);
  assert.equal(currency.normalizeCurrencyCode('EUR'), null);
});
test('legacy store configuration and records default to GNF', () => {
  assert.deepEqual(currency.normalizeStoreCurrencyConfig(undefined).acceptedCurrencies, ['GNF']);
  assert.equal(currency.resolveRecordCurrency({ amount: 2500 }), 'GNF');
  assert.equal(currency.resolveRecordCurrency({ amount: 2500, currency: 'XOF' }), 'XOF');
});
test('store modes constrain accepted and primary currencies', () => {
  assert.deepEqual(currency.normalizeStoreCurrencyConfig({ mode: 'GNF_ONLY', primaryCurrency: 'GNF' }).acceptedCurrencies, ['GNF']);
  assert.deepEqual(currency.normalizeStoreCurrencyConfig({ mode: 'XOF_ONLY', primaryCurrency: 'XOF' }).acceptedCurrencies, ['XOF']);
  assert.deepEqual(currency.normalizeStoreCurrencyConfig({ mode: 'GNF_AND_XOF', primaryCurrency: 'XOF' }).acceptedCurrencies, ['GNF', 'XOF']);
  assert.equal(currency.normalizeStoreCurrencyConfig({ mode: 'GNF_ONLY', primaryCurrency: 'XOF' }).valid, false);
  assert.equal(currency.isCurrencyAccepted({ mode: 'GNF_ONLY', primaryCurrency: 'GNF' }, 'XOF'), false);
  assert.equal(currency.isCurrencyAccepted({ mode: 'GNF_AND_XOF', primaryCurrency: 'GNF' }, 'XOF'), true);
});
test('amounts are validated as safe integer values', () => {
  assert.equal(currency.validateCurrencyAmount(15000, 'XOF').valid, true);
  assert.equal(currency.validateCurrencyAmount(0, 'GNF').valid, true);
  assert.equal(currency.validateCurrencyAmount(0, 'GNF', { allowZero: false }).valid, false);
  assert.equal(currency.validateCurrencyAmount(1.5, 'XOF').valid, false);
  assert.equal(currency.validateCurrencyAmount(Number.MAX_SAFE_INTEGER + 1, 'GNF').valid, false);
  assert.equal(currency.validateCurrencyAmount(100, 'XAF').valid, false);
});
test('financial totals remain separate by currency', () => {
  const result = currency.sumByCurrency([
    { amount: 100000, currency: 'GNF' }, { amount: 5000, currency: 'XOF' }, { amount: 25000 }
  ], row => row.amount);
  assert.deepEqual(result, { valid: true, totals: { GNF: 125000, XOF: 5000 } });
  assert.equal(currency.sumByCurrency([{ amount: 1, currency: 'XAF' }], row => row.amount).valid, false);
});
test('formats each amount with its correct currency label', () => {
  assert.match(currency.formatCurrencyAmount(125000, 'GNF'), /GNF$/);
  assert.match(currency.formatCurrencyAmount(5000, 'XOF'), /FCFA$/);
  assert.equal(currency.formatCurrencyAmount(5000, 'XAF'), '—');
});

test('debt repayments must match the debt currency and cannot overpay', () => {
  const xofDebt = { id: 'D-XOF', amount: 12000, currency: 'XOF' };
  assert.deepEqual(currency.calculateDebtBalance(xofDebt, [
    { id: 'P1', debtId: 'D-XOF', amount: 5000, currency: 'XOF' },
    { id: 'P2', debtId: 'D-XOF', amount: 2000, currency: 'XOF' }
  ]), { valid: true, currency: 'XOF', amount: 12000, paid: 7000, remaining: 5000 });
  assert.equal(currency.calculateDebtBalance(xofDebt, [
    { id: 'P1', debtId: 'D-XOF', amount: 5000, currency: 'GNF' }
  ]).reason, 'currency_mismatch');
  assert.equal(currency.calculateDebtBalance(xofDebt, [
    { id: 'P1', debtId: 'D-XOF', amount: 13000, currency: 'XOF' }
  ]).reason, 'payments_exceed_debt');
  assert.equal(currency.calculateDebtBalance({ id: 'D-GNF', amount: 10000 }, [
    { id: 'P1', debtId: 'D-GNF', amount: 2500 }
  ]).remaining, 7500);
});
