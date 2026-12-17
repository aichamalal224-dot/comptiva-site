'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const currency = require('../multi-currency-model.js');

test('supports only GNF and West African CFA XOF', () => {
  assert.equal(currency.normalizeCurrencyCode('gnf'), 'GNF');
  assert.equal(currency.normalizeCurrencyCode(' XOF '), 'XOF');
  assert.equal(currency.normalizeCurrencyCode('XAF'), null);
  assert.equal(currency.normalizeCurrencyCode('EUR'), null);
});

test('legacy stores and records remain GNF without rewriting data', () => {
  const config = currency.normalizeStoreCurrencyConfig(undefined);
  assert.deepEqual(config.acceptedCurrencies, ['GNF']);
  assert.equal(config.legacyDefault, true);
  assert.equal(currency.resolveRecordCurrency({ amount: 2500 }), 'GNF');
  assert.equal(currency.resolveRecordCurrency({ amount: 2500, currency: 'XOF' }), 'XOF');
});

test('store modes constrain accepted currencies and primary currency', () => {
  assert.deepEqual(currency.normalizeStoreCurrencyConfig({ mode: 'GNF_ONLY', primaryCurrency: 'GNF' }).acceptedCurrencies, ['GNF']);
  assert.deepEqual(currency.normalizeStoreCurrencyConfig({ mode: 'XOF_ONLY', primaryCurrency: 'XOF' }).acceptedCurrencies, ['XOF']);
  assert.deepEqual(currency.normalizeStoreCurrencyConfig({ mode: 'GNF_AND_XOF', primaryCurrency: 'XOF' }).acceptedCurrencies, ['GNF', 'XOF']);
  assert.equal(currency.normalizeStoreCurrencyConfig({ mode: 'GNF_ONLY', primaryCurrency: 'XOF' }).valid, false);
  assert.equal(currency.isCurrencyAccepted({ mode: 'GNF_AND_XOF', primaryCurrency: 'GNF' }, 'XOF'), true);
  assert.equal(currency.isCurrencyAccepted({ mode: 'GNF_ONLY', primaryCurrency: 'GNF' }, 'XOF'), false);
});

test('financial amounts must be safe integer amounts in a supported currency', () => {
  assert.equal(currency.validateCurrencyAmount(15000, 'XOF').valid, true);
  assert.equal(currency.validateCurrencyAmount(0, 'GNF').valid, true);
  assert.equal(currency.validateCurrencyAmount(0, 'GNF', { allowZero: false }).valid, false);
  assert.equal(currency.validateCurrencyAmount(1.5, 'XOF').valid, false);
  assert.equal(currency.validateCurrencyAmount(Number.MAX_SAFE_INTEGER + 1, 'GNF').valid, false);
  assert.equal(currency.validateCurrencyAmount(100, 'XAF').valid, false);
});

test('conversion requires an explicit positive dated XOF-per-GNF rate', () => {
  assert.equal(currency.convertCurrencyAmount(1000, 'GNF', 'XOF', null).valid, false);
  assert.equal(currency.convertCurrencyAmount(1000, 'GNF', 'XOF', { xofPerGnf: 1.2, asOf: '2026-12-16' }).amount, 1200);
  assert.equal(currency.convertCurrencyAmount(1200, 'XOF', 'GNF', { xofPerGnf: 1.2, asOf: '2026-12-16' }).amount, 1000);
  assert.equal(currency.convertCurrencyAmount(1000, 'GNF', 'XOF', { xofPerGnf: 0, asOf: '2026-12-16' }).valid, false);
  assert.equal(currency.convertCurrencyAmount(1000, 'GNF', 'XOF', { xofPerGnf: 1.2, asOf: 'not-a-date' }).valid, false);
  assert.equal(currency.convertCurrencyAmount(1000, 'GNF', 'GNF', null).amount, 1000);
});

test('formats amounts with their own currency and never labels XOF as GNF', () => {
  assert.match(currency.formatCurrencyAmount(125000, 'GNF'), /GNF$/);
  assert.match(currency.formatCurrencyAmount(125000, 'XOF'), /FCFA$/);
  assert.equal(currency.formatCurrencyAmount(125000, 'XAF'), '—');
});
