import test from 'node:test';
import assert from 'node:assert/strict';
import currency from '../multi-currency-model.js';

test('legacy records default to GNF without changing their stored value', () => {
  assert.equal(currency.resolveRecordCurrency({ amount: 10 }), 'GNF');
  assert.deepEqual(currency.normalizeStoreCurrencyConfig(null), {
    valid: true, mode: 'GNF_ONLY', primaryCurrency: 'GNF',
    acceptedCurrencies: ['GNF'], legacyDefault: true
  });
});

test('store configuration rejects an unsupported primary currency', () => {
  assert.equal(currency.normalizeStoreCurrencyConfig({ mode: 'GNF_ONLY', primaryCurrency: 'XOF' }).valid, false);
  assert.equal(currency.normalizeStoreCurrencyConfig({ mode: 'GNF_AND_XOF', primaryCurrency: 'XOF' }).valid, true);
});

test('transaction currency must be accepted by the store and amount is a safe integer', () => {
  const config = { mode: 'GNF_AND_XOF', primaryCurrency: 'GNF' };
  assert.equal(currency.validateTransactionCurrency(config, { currency: 'XOF', amount: 2500 }).valid, true);
  assert.equal(currency.validateTransactionCurrency({ mode: 'GNF_ONLY', primaryCurrency: 'GNF' }, { currency: 'XOF', amount: 2500 }).reason, 'currency_not_accepted_by_store');
  assert.equal(currency.validateTransactionCurrency(config, { currency: 'GNF', amount: 1.5 }).reason, 'invalid_currency_amount');
});

test('totals remain separated and never add GNF to XOF', () => {
  const result = currency.sumByCurrency([{ amount: 100 }, { currency: 'XOF', amount: 50 }], row => row.amount);
  assert.deepEqual(result, { valid: true, totals: { GNF: 100, XOF: 50 } });
  assert.match(currency.formatCurrencyTotals(result.totals, 'GNF'), /50 FCFA/);
});

test('debt repayments must use the debt currency and cannot overpay', () => {
  const debt = { id: 'd1', amount: 1000, currency: 'XOF' };
  assert.equal(currency.calculateDebtBalance(debt, [{ id: 'p1', debtId: 'd1', amount: 300, currency: 'XOF' }]).remaining, 700);
  assert.equal(currency.calculateDebtBalance(debt, [{ id: 'p1', debtId: 'd1', amount: 300, currency: 'GNF' }]).reason, 'currency_mismatch');
  assert.equal(currency.calculateDebtBalance(debt, [{ id: 'p1', debtId: 'd1', amount: 1100, currency: 'XOF' }]).reason, 'payments_exceed_debt');
});

test('refunds must match the original currency and remaining refundable amount', () => {
  const original = { amount: 500, currency: 'GNF' };
  assert.equal(currency.validateRefundCurrency(original, { amount: 100, currency: 'GNF' }, 200).remaining, 200);
  assert.equal(currency.validateRefundCurrency(original, { amount: 100, currency: 'XOF' }).reason, 'currency_mismatch');
  assert.equal(currency.validateRefundCurrency(original, { amount: 400, currency: 'GNF' }, 200).reason, 'refund_exceeds_original_amount');
});

test('financial summaries validate dates and keep currency subtotals separate', () => {
  const rows = [
    { id: 'a', amount: 1000, currency: 'GNF', date: '2026-12-01' },
    { id: 'b', amount: 250, currency: 'XOF', date: '2026-12-02' }
  ];
  assert.deepEqual(currency.summarizeFinancialRecords(rows, 'expense', '2026-12'), {
    valid: true, totals: { GNF: 1000, XOF: 250 }, counts: { GNF: 1, XOF: 1 }
  });
  assert.equal(currency.summarizeFinancialRecords([{ ...rows[0], date: '2026-02-30' }], 'expense').valid, false);
});
