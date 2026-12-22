import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../multi-store-app.js', import.meta.url), 'utf8');

test('financial store-write helper is not shadowed by product-price validation', () => {
  const financialDeclarations = source.match(/async function callComptivaStoreWriteOperation\(/g) || [];
  const priceDeclarations = source.match(/async function callComptivaStorePriceWriteOperation\(/g) || [];
  assert.equal(financialDeclarations.length, 1, 'one shared financial write helper must exist');
  assert.equal(priceDeclarations.length, 1, 'product-price writes must use a separate helper');

  for (const operation of [
    'expense-record',
    'credit-sale-cancel',
    'supplier-return',
    'customer-return',
    'customer-credit-apply',
  ]) {
    assert.match(
      source,
      new RegExp('callComptivaStoreWriteOperation\\(organization\\.id,storeId,\\x27' + operation + '\\x27,'),
      operation + ' must use the shared financial write helper',
    );
  }

  assert.match(
    source,
    /callComptivaStorePriceWriteOperation\(organization\.id,storeId,'product-prices-update'/,
    'product-price updates must use their dedicated helper',
  );
});
