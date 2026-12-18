'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeStoreExpense } = require('./financial-ledger');

const valid = {
  category: 'Transport',
  description: 'Livraison fournisseur',
  amount: 125000,
  currency: 'GNF',
  date: '2026-12-16',
  method: 'Espèces',
  note: 'Course du matin'
};

test('normalizes a valid GNF expense and trims text fields', () => {
  assert.deepEqual(normalizeStoreExpense({ ...valid, category: ' Transport ', description: ' Livraison ', note: ' note ' }, { today: '2026-12-17' }), {
    category: 'Transport', description: 'Livraison', amount: 125000, currency: 'GNF',
    date: '2026-12-16', method: 'Espèces', note: 'note'
  });
});

test('accepts an XOF expense when currency authorization is enforced by the store transaction', () => {
  assert.equal(normalizeStoreExpense({ ...valid, currency: 'XOF' }, { today: '2026-12-17' }).currency, 'XOF');
});

test('rejects invalid amount, currency, method, category and description', () => {
  for (const patch of [
    { amount: 0 }, { amount: 1.5 }, { currency: 'EUR' }, { method: 'Crédit fournisseur' },
    { category: ' ' }, { description: '' }, { note: 'x'.repeat(501) }
  ]) assert.throws(() => normalizeStoreExpense({ ...valid, ...patch }, { today: '2026-12-17' }));
});

test('rejects malformed, impossible and future dates', () => {
  for (const date of ['2026-02-30', '17/12/2026', '2026-12-18']) {
    assert.throws(() => normalizeStoreExpense({ ...valid, date }, { today: '2026-12-17' }));
  }
});

test('rejects missing and malformed expense payloads', () => {
  assert.throws(() => normalizeStoreExpense(null, { today: '2026-12-17' }));
  assert.throws(() => normalizeStoreExpense({ ...valid, amount: Number.MAX_SAFE_INTEGER + 1 }, { today: '2026-12-17' }));
});
