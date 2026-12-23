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
  const expenseBodyStart = source.indexOf('{', expenseStart);
  const cancelBodyStart = source.indexOf('{', cancelStart);
  const expensePayload = source.slice(expenseBodyStart, source.indexOf('});', expenseBodyStart));
  const cancelPayload = source.slice(cancelBodyStart, source.indexOf('});', cancelBodyStart));
  assert.match(expensePayload, /expenseId:'expense_'/);
  assert.match(expensePayload, /idempotencyKey:pending\.id/);
  assert.doesNotMatch(expensePayload, /\borgId\s*:|\bstoreId\s*(?::|,)/,
    'organization and store are already encoded in the API route, not accepted in expense JSON');
  assert.match(cancelPayload, /saleId,idempotencyKey:pending\.id/);
  assert.doesNotMatch(cancelPayload, /orgId:|storeId,/,
    'organization and store are already encoded in the API route, not accepted in cancellation JSON');
});


test('financial write helper requires a structured server success marker', async () => {
  const vm = await import('node:vm');
  const start = source.indexOf('async function callComptivaStoreWriteOperation(');
  const end = source.indexOf('  async function callComptivaStoreReadOperation(', start);
  assert.notEqual(start, -1, 'financial helper must exist');
  assert.notEqual(end, -1, 'financial helper boundary must exist');
  const helperSource = source.slice(start, end) + String.fromCharCode(10) + 'globalThis.__write = callComptivaStoreWriteOperation;';
  let responseBody = {};
  const context = {
    window: { COMPTIVA_ENV_CONFIG: { businessApiUrl: 'https://worker.test' } },
    krediUser: { getIdToken: async () => 'firebase-test-token' },
    ready: () => true,
    fetch: async () => ({ ok: true, status: 200, json: async () => responseBody }),
    encodeURIComponent, JSON, Error,
  };
  vm.runInNewContext(helperSource, context);
  for (const invalidBody of [null, {}, { data: null }, { data: [] }, { data: {} }, { data: { ok: false } }]) {
    responseBody = invalidBody;
    await assert.rejects(
      () => context.__write('org_1', 'store_2', 'expense-record', { amount: 125 }),
      /Réponse financière du serveur invalide/,
      'HTTP 200 without data.ok === true must never be treated as a successful financial write',
    );
  }
  responseBody = { data: { ok: true, alreadyApplied: false } };
  const result = await context.__write('org_1', 'store_2', 'expense-record', { amount: 125 });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: true, alreadyApplied: false });
});
