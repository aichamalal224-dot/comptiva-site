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
test('transaction currency must be accepted by the store configuration', () => {
  const both = { mode: 'GNF_AND_XOF', primaryCurrency: 'GNF' };
  assert.deepEqual(currency.validateTransactionCurrency(both, { amount: 12500, currency: 'XOF' }), {
    valid: true, currency: 'XOF', amount: 12500, storeMode: 'GNF_AND_XOF'
  });
  assert.equal(currency.validateTransactionCurrency(
    { mode: 'GNF_ONLY', primaryCurrency: 'GNF' }, { amount: 12500, currency: 'XOF' }
  ).reason, 'currency_not_accepted_by_store');
  assert.equal(currency.validateTransactionCurrency(
    undefined, { amount: 12500 }
  ).currency, 'GNF');
  assert.equal(currency.validateTransactionCurrency(
    { mode: 'XOF_ONLY', primaryCurrency: 'GNF' }, { amount: 12500, currency: 'XOF' }
  ).reason, 'invalid_store_currency_config');
  assert.equal(currency.validateTransactionCurrency(
    both, { amount: 1.5, currency: 'XOF' }
  ).reason, 'invalid_currency_amount');
  assert.equal(currency.validateTransactionCurrency(
    both, { amount: 1, currency: 'XAF' }
  ).reason, 'unsupported_currency');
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


test('purchases and expenses keep GNF and XOF totals separate', () => {
  const purchases = [
    { id: 'A1', amount: 80000, date: '2026-12-01', currency: 'GNF', quantity: 2 },
    { id: 'A2', amount: 6000, date: '2026-12-02', currency: 'XOF', quantity: 1 },
    { id: 'A3', amount: 20000, date: '2026-11-30', quantity: 1 }
  ];
  assert.deepEqual(currency.summarizeFinancialRecords(purchases, 'purchase', '2026-12'), {
    valid: true, totals: { GNF: 80000, XOF: 6000 }, counts: { GNF: 1, XOF: 1 }
  });
  const expenses = [
    { id: 'D1', amount: 25000, date: '2026-12-03' },
    { id: 'D2', amount: 1500, date: '2026-12-03', currency: 'XOF' }
  ];
  assert.deepEqual(currency.summarizeFinancialRecords(expenses, 'expense').totals, { GNF: 25000, XOF: 1500 });
  assert.equal(currency.summarizeFinancialRecords([{ ...expenses[0], currency: 'XAF' }], 'expense').valid, false);
  assert.equal(currency.summarizeFinancialRecords([expenses[0], expenses[0]], 'expense').reason, 'duplicate_record_id');
});
test('refunds must match the source currency and remain within the original amount', () => {
  const source = { id: 'S1', amount: 10000, currency: 'XOF' };
  assert.deepEqual(currency.validateRefundCurrency(source, { amount: 2500, currency: 'XOF' }, 1000), {
    valid: true, currency: 'XOF', totalRefunded: 3500, remaining: 6500
  });
  assert.equal(currency.validateRefundCurrency(source, { amount: 500, currency: 'GNF' }).reason, 'currency_mismatch');
  assert.equal(currency.validateRefundCurrency(source, { amount: 9500, currency: 'XOF' }, 1000).reason, 'refund_exceeds_original_amount');
  assert.equal(currency.validateRefundCurrency({ id: 'legacy', amount: 3000 }, { amount: 500 }).currency, 'GNF');
});


test('financial records reject impossible dates and invalid purchase quantities', () => {
  assert.equal(currency.validateFinancialRecord({ id: 'A4', amount: 100, date: '2026-02-29' }, 'purchase').reason, 'invalid_financial_record_date');
  assert.equal(currency.validateFinancialRecord({ id: 'A5', amount: 100, date: '2024-02-29' }, 'purchase').valid, true);
  assert.equal(currency.validateFinancialRecord({ id: 'A6', amount: 100, date: '2026-12-01', quantity: -1 }, 'purchase').reason, 'invalid_purchase_quantity');
  assert.equal(currency.validateFinancialRecord({ id: 'A7', amount: 100, date: '2026-12-01', quantity: 1.5 }, 'purchase').valid, true);
});


test('dashboard totals follow the merchant primary currency without hiding non-zero secondary balances', () => {
  assert.equal(currency.formatCurrencyTotals({ GNF: 0, XOF: 0 }, 'GNF'), '0 GNF');
  assert.equal(currency.formatCurrencyTotals({ GNF: 0, XOF: 0 }, 'XOF'), '0 FCFA');
  assert.equal(currency.formatCurrencyTotals({ GNF: 125000, XOF: 0 }, 'GNF'), '125 000 GNF');
  assert.equal(currency.formatCurrencyTotals({ GNF: 0, XOF: 5000 }, 'XOF'), '5 000 FCFA');
  assert.equal(currency.formatCurrencyTotals({ GNF: 125000, XOF: 5000 }, 'XOF'), '5 000 FCFA · 125 000 GNF');
  assert.equal(currency.formatCurrencyTotals({ GNF: -2500, XOF: 0 }, 'GNF', true), '-2 500 GNF');
  assert.equal(currency.formatCurrencyTotals({ GNF: -2500, XOF: 0 }, 'GNF'), 'À vérifier');
  assert.equal(currency.formatCurrencyTotals({ GNF: 0, XOF: 0 }, 'XAF'), 'À vérifier');
});
