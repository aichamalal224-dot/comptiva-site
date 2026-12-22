import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaStoreWriteOperations } from "../cloudflare-store-write.mjs";

const access = {
  uid: "seller-1",
  role: "seller",
  member: { uid: "seller-1", role: "seller" }
};

test("seller presence writes only the authenticated seller and server timestamp", async () => {
  let captured;
  const operations = createComptivaStoreWriteOperations(async (...args) => { captured = args; },
    () => new Date("2026-12-07T10:00:00.000Z"));
  const result = await operations["seller-presence"].execute({
    request: new Request("https://worker.test", {
      method: "POST",
      body: JSON.stringify({ online: true }),
      headers: { "Content-Type": "application/json" }
    }),
    env: { FIREBASE_PROJECT_ID: "comptiva-test" },
    orgId: "org-1",
    access
  });
  assert.deepEqual(result, { ok: true, online: true });
  assert.equal(captured[1], "organizations/org-1/members/seller-1");
  assert.equal(captured[2].method, "PATCH");
  assert.deepEqual(captured[2].updateMask, ["online", "lastSeenAt"]);
  assert.deepEqual(captured[2].body.fields, {
    online: { booleanValue: true },
    lastSeenAt: { timestampValue: "2026-12-07T10:00:00.000Z" }
  });
});

test("seller presence rejects forged UID, role and extra client-controlled fields", async () => {
  let writes = 0;
  const operation = createComptivaStoreWriteOperations(async () => { writes++; })["seller-presence"];
  for (const body of [
    { online: true, uid: "victim" },
    { online: true, role: "owner" },
    { online: "yes" },
    { online: true, padding: "x".repeat(2000) },
    null
  ]) {
    await assert.rejects(operation.execute({
      request: new Request("https://worker.test", {
        method: "POST", body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" }
      }),
      env: {}, orgId: "org-1", access
    }), /Informations de présence invalides/);
  }
  assert.equal(writes, 0);
});

test("seller presence refuses owner and mismatched membership contexts", async () => {
  let writes = 0;
  const operation = createComptivaStoreWriteOperations(async () => { writes++; })["seller-presence"];
  await assert.rejects(operation.execute({
    request: new Request("https://worker.test", { method: "POST", body: JSON.stringify({ online: true }) }),
    env: {}, orgId: "org-1", access: { uid: "owner-1", role: "owner", member: null }
  }), { code: "permission-denied" });
  await assert.rejects(operation.execute({
    request: new Request("https://worker.test", { method: "POST", body: JSON.stringify({ online: true }) }),
    env: {}, orgId: "org-1", access: { uid: "seller-1", role: "seller", member: { uid: "other-user" } }
  }), { code: "permission-denied" });
  assert.equal(writes, 0);
});

const ownerAccess = { uid: "owner-1", role: "owner", orgId: "org-1", storeId: "store-1" };
const testEnv = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
function priceUpdateRequest(body) {
  return new Request("https://worker.test", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" }
  });
}
function firestoreProduct(fields = {}) {
  return { fields: {
    organizationId: { stringValue: "org-1" },
    storeId: { stringValue: "store-1" },
    productId: { stringValue: "product-1" },
    quantity: { doubleValue: 4 },
    salePrice: { integerValue: "5000" },
    ...fields
  } };
}

test("owner updates XOF product price atomically while preserving legacy GNF price and auditing", async () => {
  let committed;
  const operations = createComptivaStoreWriteOperations(undefined, undefined, {
    begin: async () => "tx-1",
    getInTransaction: async (_env, path, tx) => {
      assert.equal(path, "organizations/org-1/stores/store-1/products/product-1");
      assert.equal(tx, "tx-1");
      return firestoreProduct();
    },
    commit: async (_env, tx, writes) => { committed = { tx, writes }; },
    rollback: async () => { throw new Error("rollback should not run"); },
    makeId: () => "audit-price-1"
  });
  const result = await operations["product-prices-update"].execute({
    request: priceUpdateRequest({ productId: "product-1", currency: "XOF", amount: 2500 }),
    env: testEnv,
    orgId: "org-1", storeId: "store-1", access: ownerAccess
  });
  assert.deepEqual(result, {
    ok: true, productId: "product-1", currency: "XOF",
    amount: 2500, previousPrice: null, auditId: "audit-price-1"
  });
  assert.equal(committed.tx, "tx-1");
  assert.equal(committed.writes.length, 3);
  assert.deepEqual(committed.writes[0].updateMask, ["salePrices"]);
  assert.deepEqual(committed.writes[0].fields.salePrices, {
    mapValue: { fields: { GNF: { integerValue: "5000" }, XOF: { integerValue: "2500" } } }
  });
  assert.equal(committed.writes[0].path, "organizations/org-1/stores/store-1/products/product-1");
  assert.equal(committed.writes[1].fields.action.stringValue, "product_sale_price_updated");
  assert.equal(committed.writes[2].path, "creatorAuditLog/audit-price-1");
});

test("owner updating GNF also synchronizes the legacy salePrice field", async () => {
  let writes;
  const operations = createComptivaStoreWriteOperations(undefined, undefined, {
    begin: async () => "tx-2",
    getInTransaction: async () => firestoreProduct(),
    commit: async (_env, _tx, value) => { writes = value; },
    makeId: () => "audit-price-2"
  });
  await operations["product-prices-update"].execute({
    request: priceUpdateRequest({ productId: "product-1", currency: "GNF", amount: 7000 }),
    env: testEnv, orgId: "org-1", storeId: "store-1", access: ownerAccess
  });
  assert.deepEqual(writes[0].updateMask, ["salePrices", "salePrice"]);
  assert.deepEqual(writes[0].fields.salePrice, { integerValue: "7000" });
  assert.deepEqual(writes[0].fields.salePrices.mapValue.fields, {
    GNF: { integerValue: "7000" }
  });
});

test("product price updates reject sellers, malformed prices, and foreign products without writes", async () => {
  let begins = 0, writes = 0;
  const operations = createComptivaStoreWriteOperations(undefined, undefined, {
    begin: async () => { begins++; return "tx-3"; },
    getInTransaction: async () => firestoreProduct(),
    commit: async () => { writes++; },
    rollback: async () => {}
  });
  const operation = operations["product-prices-update"];
  await assert.rejects(operation.execute({
    request: priceUpdateRequest({ productId: "product-1", currency: "XOF", amount: 2500 }),
    env: testEnv, orgId: "org-1", storeId: "store-1",
    access: { uid: "seller-1", role: "seller", orgId: "org-1", storeId: "store-1" }
  }), { code: "permission-denied" });
  for (const body of [
    { productId: "product-1", currency: "XAF", amount: 2500 },
    { productId: "product-1", currency: "XOF", amount: 0 },
    { productId: "product-1", currency: "XOF", amount: 1.5 },
    { productId: "product-1", currency: "XOF", amount: 2500, actorUid: "owner-1" }
  ]) {
    await assert.rejects(operation.execute({
      request: priceUpdateRequest(body), env: testEnv, orgId: "org-1", storeId: "store-1", access: ownerAccess
    }), /Informations de prix produit invalides/);
  }
  assert.equal(begins, 0);
  assert.equal(writes, 0);
});

test("product price update rolls back if the product is absent", async () => {
  let rolledBack = false, committed = false;
  const operations = createComptivaStoreWriteOperations(undefined, undefined, {
    begin: async () => "tx-4",
    getInTransaction: async () => null,
    commit: async () => { committed = true; },
    rollback: async (_env, tx) => { rolledBack = tx === "tx-4"; },
    makeId: () => "audit-price-4"
  });
  await assert.rejects(operations["product-prices-update"].execute({
    request: priceUpdateRequest({ productId: "product-1", currency: "XOF", amount: 2500 }),
    env: testEnv, orgId: "org-1", storeId: "store-1", access: ownerAccess
  }), /Produit introuvable/);
  assert.equal(committed, false);
  assert.equal(rolledBack, true);
});

test("replaying an identical product price update creates no duplicate audit entry", async () => {
  let commits = 0, rollbacks = 0;
  const operations = createComptivaStoreWriteOperations(undefined, undefined, {
    begin: async () => "tx-5",
    getInTransaction: async () => firestoreProduct({
      salePrices: { mapValue: { fields: { GNF: { integerValue: "5000" }, XOF: { integerValue: "2500" } } } }
    }),
    commit: async () => { commits++; },
    rollback: async () => { rollbacks++; },
    makeId: () => "audit-price-5"
  });
  const result = await operations["product-prices-update"].execute({
    request: priceUpdateRequest({ productId: "product-1", currency: "XOF", amount: 2500 }),
    env: testEnv, orgId: "org-1", storeId: "store-1", access: ownerAccess
  });
  assert.equal(result.alreadyApplied, true);
  assert.equal(result.auditId, null);
  assert.equal(commits, 0);
  assert.equal(rollbacks, 1);
});

test("product price updates accept the exact Production pair and reject crossed credentials", async () => {
  let begins = 0, writes = 0;
  const operations = createComptivaStoreWriteOperations(undefined, undefined, {
    begin: async () => { begins++; return "tx-prod"; },
    getInTransaction: async () => firestoreProduct(),
    commit: async () => { writes++; },
    rollback: async () => {}
  });
  const production = { COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-6c3cb" };
  const result = await operations["product-prices-update"].execute({
    request: priceUpdateRequest({ productId: "product-1", currency: "XOF", amount: 2500 }),
    env: production, orgId: "org-1", storeId: "store-1", access: ownerAccess
  });
  assert.equal(result.ok, true);
  assert.equal(writes, 1);
  await assert.rejects(operations["product-prices-update"].execute({
    request: priceUpdateRequest({ productId: "product-1", currency: "XOF", amount: 2500 }),
    env: { ...production, FIREBASE_PROJECT_ID: "comptiva-test" },
    orgId: "org-1", storeId: "store-1", access: ownerAccess
  }), { code: "permission-denied" });
  assert.equal(begins, 1);
});
