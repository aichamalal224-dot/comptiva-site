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

test('supplier return, customer return and customer credit application send idempotent server payloads', () => {
  const expectedPayloads = [
    {
      operation: 'supplier-return',
      pattern: /purchaseId,returnId:'supplier_return_'\+pending\.id,idempotencyKey:pending\.id,quantity,method,reason/,
    },
    {
      operation: 'customer-return',
      pattern: /saleId,returnId:'customer_return_'\+pending\.id,\s*idempotencyKey:pending\.id,quantity,method,reason/,
    },
    {
      operation: 'customer-credit-apply',
      pattern: /debtId,creditId,paymentId:pending\.id,\s*idempotencyKey:pending\.id\+'_key',amount/,
    },
  ];

  for (const { operation, pattern } of expectedPayloads) {
    const call = "callComptivaStoreWriteOperation(organization.id,storeId,'" + operation + "',{";
    const start = source.indexOf(call);
    assert.notEqual(start, -1, operation + ' must call the server write helper');
    const bodyStart = source.indexOf('{', start);
    const bodyEnd = source.indexOf('});', bodyStart);
    assert.notEqual(bodyEnd, -1, operation + ' must have a complete server payload');
    assert.match(source.slice(bodyStart, bodyEnd), pattern,
      operation + ' must send its record IDs, idempotency key and validated values');
  }
});


test('financial write helper executes the authenticated HTTP contract', async () => {
  const vm = await import('node:vm');
  const start = source.indexOf('async function callComptivaStoreWriteOperation(');
  const end = source.indexOf('  async function callComptivaStoreReadOperation(', start);
  assert.notEqual(start, -1, 'financial helper must exist');
  assert.notEqual(end, -1, 'financial helper boundary must exist');
  const helperSource = source.slice(start, end) + '\\nglobalThis.__write = callComptivaStoreWriteOperation;';
  const calls = [];
  const context = {
    window: { COMPTIVA_ENV_CONFIG: { businessApiUrl: 'https://worker.test/' } },
    krediUser: { getIdToken: async () => 'firebase-test-token' },
    ready: () => true,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ data: { accepted: true } }) };
    },
    encodeURIComponent, JSON, Error,
  };
  vm.runInNewContext(helperSource, context);
  const result = await context.__write('org_1', 'store_2', 'expense-record', { amount: 125 });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { accepted: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://worker.test/api/stores/org_1/store_2/expense-record');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.mode, 'cors');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.cache, 'no-store');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer firebase-test-token');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].options.body, JSON.stringify({ amount: 125 }));
});

test('financial write helper rejects insecure endpoints and propagates Worker errors', async () => {
  const vm = await import('node:vm');
  const start = source.indexOf('async function callComptivaStoreWriteOperation(');
  const end = source.indexOf('  async function callComptivaStoreReadOperation(', start);
  const helperSource = source.slice(start, end) + '\\nglobalThis.__write = callComptivaStoreWriteOperation;';
  const makeContext = (api, response) => ({
    window: { COMPTIVA_ENV_CONFIG: { businessApiUrl: api } },
    krediUser: { getIdToken: async () => 'token' },
    ready: () => true,
    fetch: async () => response,
    encodeURIComponent, JSON, Error,
  });
  const insecure = makeContext('http://worker.test', { ok: true, json: async () => ({}) });
  vm.runInNewContext(helperSource, insecure);
  await assert.rejects(() => insecure.__write('org', 'store', 'expense-record', {}), /Service métier sécurisé TEST indisponible/);

  const rejected = makeContext('https://worker.test', {
    ok: false, status: 403, json: async () => ({ error: 'Accès vendeur refusé.' }),
  });
  vm.runInNewContext(helperSource, rejected);
  await assert.rejects(() => rejected.__write('org', 'store', 'expense-record', {}), /Accès vendeur refusé/);
});
