import test from "node:test";
import assert from "node:assert/strict";
import {
  createComptivaReadOnlyStoreOperations,
  getStoreOpenDebtsReadOnly,
  getStoreSaleCatalogReadOnly
} from "../cloudflare-store-read.mjs";

const env = { FIREBASE_PROJECT_ID: "comptiva-6c3cb" };
const orgId = "org-1";
const storeId = "store-1";

function doc(id, fields) {
  return {
    name: "projects/comptiva-6c3cb/databases/(default)/documents/organizations/org-1/stores/store-1/" + id,
    fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => {
      if (typeof value === "string") return [key, { stringValue: value }];
      if (typeof value === "boolean") return [key, { booleanValue: value }];
      if (typeof value === "number" && Number.isInteger(value)) return [key, { integerValue: String(value) }];
      if (typeof value === "number") return [key, { doubleValue: value }];
      if (value === null) return [key, { nullValue: null }];
      return [key, { stringValue: String(value) }];
    }))
  };
}

test("sale catalog returns only valid products belonging to the authorized store", async () => {
  let requestedPath = "";
  let requestedLimit = 0;
  const query = async (_env, path, options) => {
    requestedPath = path;
    requestedLimit = options.limit;
    return [
      doc("prod-1", { organizationId: orgId, storeId, name: "Riz", sku: "RZ", quantity: 12.5, salePrice: 5000 }),
      doc("prod-other", { organizationId: orgId, storeId: "store-2", name: "Other", quantity: 3, salePrice: 100 }),
      doc("prod-bad", { organizationId: orgId, storeId, quantity: -1, salePrice: 100 })
    ];
  };
  const result = await getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query);
  assert.equal(requestedPath, "organizations/org-1/stores/store-1/products");
  assert.equal(requestedLimit, 200);
  assert.deepEqual(result, {
    products: [{ productId: "prod-1", name: "Riz", sku: "RZ", quantity: 12.5, salePrice: 5000 }],
    truncated: false
  });
});

test("open debts computes remaining balances and excludes cancelled, invalid and foreign records", async () => {
  const query = async () => [
    doc("debt-1", { organizationId: orgId, storeId, clientId: "client-1", amount: 1000, paidAmount: 250, remaining: 750, status: "partial" }),
    doc("debt-2", { organizationId: orgId, storeId, clientId: "client-2", amount: 500, status: "unpaid" }),
    doc("debt-3", { organizationId: orgId, storeId, clientId: "client-3", amount: 500, cancelledAt: "2026-01-01" }),
    doc("debt-4", { organizationId: orgId, storeId: "client-4", clientId: "client-4", amount: 500 }),
    doc("debt-5", { organizationId: orgId, storeId, clientId: "client-5", amount: 500, paidAmount: 700 })
  ];
  const result = await getStoreOpenDebtsReadOnly(env, { orgId, storeId }, query);
  assert.deepEqual(result, {
    debts: [
      { debtId: "debt-1", clientId: "client-1", amount: 1000, paidAmount: 250, remaining: 750, status: "partial" },
      { debtId: "debt-2", clientId: "client-2", amount: 500, paidAmount: 0, remaining: 500, status: "unpaid" }
    ],
    truncated: false
  });
});

test("read-only operations declare explicit least-privilege permissions", () => {
  const operations = createComptivaReadOnlyStoreOperations(async () => []);
  assert.equal(operations["sale-catalog"].action, "products:read");
  assert.equal(operations["open-debts"].action, "debts:read");
  assert.equal(Object.isFrozen(operations), true);
});

test("read-only store operations reject malformed identifiers before querying", async () => {
  let called = false;
  const query = async () => { called = true; return []; };
  await assert.rejects(getStoreSaleCatalogReadOnly(env, { orgId: "../other", storeId }, query), /invalide/);
  await assert.rejects(getStoreOpenDebtsReadOnly(env, { orgId, storeId: "" }, query), /invalide/);
  assert.equal(called, false);
});
