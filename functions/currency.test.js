'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCurrency, normalizeStoreCurrencyConfig, getProductPrice, listProductSalePrices, getProductPurchasePrice, listProductPurchasePrices } = require('./currency');

test('legacy store currency configuration remains GNF-only',()=>{
  assert.deepEqual(normalizeStoreCurrencyConfig({}),{
    valid:true,mode:'GNF_ONLY',primaryCurrency:'GNF',acceptedCurrencies:['GNF'],legacyDefault:true
  });
});
test('supports the three approved store currency modes',()=>{
  assert.deepEqual(normalizeStoreCurrencyConfig({currencyMode:'GNF_ONLY',primaryCurrency:'GNF',acceptedCurrencies:['GNF']}).acceptedCurrencies,['GNF']);
  assert.deepEqual(normalizeStoreCurrencyConfig({currencyMode:'XOF_ONLY',primaryCurrency:'XOF',acceptedCurrencies:['XOF']}).acceptedCurrencies,['XOF']);
  assert.deepEqual(normalizeStoreCurrencyConfig({currencyMode:'GNF_AND_XOF',primaryCurrency:'XOF',acceptedCurrencies:['GNF','XOF']}).acceptedCurrencies,['GNF','XOF']);
});
test('rejects invalid and inconsistent store currency configuration',()=>{
  assert.equal(normalizeStoreCurrencyConfig({currencyMode:'XOF_ONLY',primaryCurrency:'GNF'}).valid,false);
  assert.equal(normalizeStoreCurrencyConfig({currencyMode:'GNF_ONLY',primaryCurrency:'GNF',acceptedCurrencies:['XOF']}).valid,false);
  assert.equal(normalizeStoreCurrencyConfig({currencyMode:'toString',primaryCurrency:'GNF'}).valid,false);
  assert.equal(normalizeCurrency('XAF'),null);
});
test('legacy product prices are GNF and cannot be silently sold in XOF',()=>{
  const product={salePrice:45000};
  assert.equal(getProductPrice(product,'GNF'),45000);
  assert.equal(getProductPrice(product,'XOF'),null);
});
test('multi-currency product prices are explicit and validated',()=>{
  const product={salePrice:45000,salePrices:{GNF:45000,XOF:2800,XAF:900,EUR:4,BAD:0}};
  assert.equal(getProductPrice(product,'GNF'),45000);
  assert.equal(getProductPrice(product,'XOF'),2800);
  assert.equal(getProductPrice(product,'XAF'),null);
  assert.deepEqual(listProductSalePrices(product),{GNF:45000,XOF:2800});
});
test('product currency field can explicitly designate legacy single-currency XOF pricing',()=>{
  const product={currency:'XOF',salePrice:2800};
  assert.equal(getProductPrice(product,'XOF'),2800);
  assert.equal(getProductPrice(product,'GNF'),null);
});

test('purchase prices are kept separate by currency and legacy purchase prices remain GNF',()=>{
  assert.equal(getProductPurchasePrice({purchasePrice:3000},'GNF'),3000);
  assert.equal(getProductPurchasePrice({purchasePrice:3000},'XOF'),null);
  const product={purchasePrice:3000,purchasePrices:{GNF:3000,XOF:180,XAF:50}};
  assert.equal(getProductPurchasePrice(product,'XOF'),180);
  assert.deepEqual(listProductPurchasePrices(product),{GNF:3000,XOF:180});
});
