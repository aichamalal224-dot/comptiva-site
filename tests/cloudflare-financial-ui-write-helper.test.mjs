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

test('expense and credit-sale cancellation payloads match strict Worker schemas', () => {
  const expenseStart = source.indexOf("callComptivaStoreWriteOperation(organization.id,storeId,'expense-record',{");
  const cancelStart = source.indexOf("callComptivaStoreWriteOperation(organization.id,storeId,'credit-sale-cancel',{");
  assert.notEqual(expenseStart, -1, 'expense write call must exist');
  assert.notEqual(cancelStart, -1, 'credit-sale cancellation write call must exist');
  const expensePayload = source.slice(expenseStart, source.indexOf('});', expenseStart));
  const cancelPayload = source.slice(cancelStart, source.indexOf('});', cancelStart));
  assert.match(expensePayload, /expenseId:'expense_'/);
  assert.match(expensePayload, /idempotencyKey:pending\.id/);
  assert.doesNotMatch(expensePayload, /orgId:|storeId,/,
    'organization and store are already encoded in the API route, not accepted in expense JSON');
  assert.match(cancelPayload, /saleId,idempotencyKey:pending\.id/);
  assert.doesNotMatch(cancelPayload, /orgId:|storeId,/,
    'organization and store are already encoded in the API route, not accepted in cancellation JSON');
});
