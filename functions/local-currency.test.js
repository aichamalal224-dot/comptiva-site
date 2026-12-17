'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { recordCurrency, sumRecordsByCurrency, sameCurrency, formatCurrencyAmount } = require('./local-currency');

test('legacy local records without currency remain GNF',()=>{
  assert.equal(recordCurrency({amount:100}), 'GNF');
  assert.equal(recordCurrency({currency:null}), 'GNF');
});
test('currency aggregation keeps GNF and XOF totals separate',()=>{
  const result=sumRecordsByCurrency([
    {id:'a',amount:1000},
    {id:'b',amount:2500,currency:'GNF'},
    {id:'c',amount:300,currency:'XOF'}
  ]);
  assert.equal(result.valid,true);
  assert.deepEqual(result.totals,{GNF:3500,XOF:300});
  assert.equal(result.count,3);
});
test('aggregation can filter records without combining unlike currencies',()=>{
  const result=sumRecordsByCurrency([
    {id:'a',amount:100,currency:'GNF',active:true},
    {id:'b',amount:250,currency:'XOF',active:false}
  ],'amount',x=>x.active);
  assert.deepEqual(result.totals,{GNF:100,XOF:0});
  assert.equal(result.count,1);
});
test('unsupported currencies and invalid amounts fail closed',()=>{
  assert.equal(recordCurrency({currency:'XAF'}),null);
  assert.equal(sumRecordsByCurrency([{id:'a',amount:10,currency:'XAF'}]).reason,'invalid_currency');
  assert.equal(sumRecordsByCurrency([{id:'a',amount:1.5,currency:'GNF'}]).reason,'invalid_amount');
  assert.equal(sumRecordsByCurrency([{id:'a',amount:Number.MAX_SAFE_INTEGER,currency:'GNF'},{id:'b',amount:1,currency:'GNF'}]).reason,'amount_overflow');
});
test('linked financial records must use the same currency',()=>{
  assert.equal(sameCurrency({amount:1},{amount:2,currency:'GNF'}),true);
  assert.equal(sameCurrency({amount:1,currency:'GNF'},{amount:2,currency:'XOF'}),false);
  assert.equal(sameCurrency({amount:1,currency:'XAF'},{amount:2,currency:'XAF'}),false);
});
test('currency formatter always shows the actual currency code',()=>{
  assert.equal(formatCurrencyAmount(12500,'GNF'),'12 500 GNF');
  assert.equal(formatCurrencyAmount(500,'XOF'),'500 XOF');
  assert.equal(formatCurrencyAmount(-1,'GNF'),'—');
});
