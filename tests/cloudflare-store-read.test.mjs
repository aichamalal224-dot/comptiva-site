import test from "node:test";
import assert from "node:assert/strict";
import {
  createComptivaReadOnlyStoreOperations,
  getStoreIncomingTransfersReadOnly,
  getStoreSupplierReturnablePurchasesReadOnly,
  getStoreCustomerReturnableSalesReadOnly,
  getStoreCancellableCreditSalesReadOnly,
  getStoreOpenDebtsReadOnly,
  getStoreSaleCatalogReadOnly,
  getStoreTransferProductsReadOnly
} from "../cloudflare-store-read.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const orgId = "org-1";
const storeId = "store-1";

function firestoreValue(value) {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isInteger(value)) return { integerValue: String(value) };
  if (typeof value === "number") return { doubleValue: value };
  if (value === null) return { nullValue: null };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(firestoreValue) } };
  if (value && typeof value === "object") {
    return { mapValue: { fields: Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, firestoreValue(nested)])
    ) } };
  }
  throw new TypeError("Unsupported test fixture value");
}

function doc(id, fields) {
  return {
    name: "projects/comptiva-6c3cb/databases/(default)/documents/organizations/org-1/stores/store-1/" + id,
    fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, firestoreValue(value)]))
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
  assert.equal(requestedLimit, 100);
  assert.deepEqual(result, {
    products: [{ productId: "prod-1", name: "Riz", sku: "RZ", quantity: 12.5, currency: "GNF", salePrice: 5000, salePrices: { GNF: 5000 } }],
    currencyMode: "GNF_ONLY",
    primaryCurrency: "GNF",
    acceptedCurrencies: ["GNF"],
    truncated: false,
    nextPageToken: null
  });
});

test("sale catalog exposes only valid explicit GNF/XOF prices and supports XOF-only products", async () => {
  const query = async () => [
    doc("xof-only", { organizationId: orgId, storeId, name: "Produit XOF", quantity: 2, currency: "XOF", salePrices: { XOF: 2500, GNF: 0, XAF: 900 } }),
    doc("bad-price", { organizationId: orgId, storeId, name: "Prix invalide", quantity: 2, salePrices: { XOF: -10 } }),
    doc("legacy", { organizationId: orgId, storeId, name: "Ancien produit", quantity: 1, salePrice: 7000 })
  ];
  const result = await getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query);
  assert.deepEqual(result.products, [
    { productId: "xof-only", name: "Produit XOF", sku: "", quantity: 2, currency: "XOF", salePrice: 2500, salePrices: { XOF: 2500 } },
    { productId: "bad-price", name: "Prix invalide", sku: "", quantity: 2, currency: "GNF", salePrice: null, salePrices: {} },
    { productId: "legacy", name: "Ancien produit", sku: "", quantity: 1, currency: "GNF", salePrice: 7000, salePrices: { GNF: 7000 } }
  ]);
});

test("sale catalog returns the authenticated store currency policy and rejects inconsistent configuration", async () => {
  const query = async () => [
    doc("prod-1", { organizationId: orgId, storeId, name: "Riz", quantity: 2, salePrices: { GNF: 5000, XOF: 2500 } })
  ];
  const result = await getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query, undefined, {
    role: "owner",
    store: { currencyMode: "GNF_AND_XOF", primaryCurrency: "XOF", acceptedCurrencies: ["GNF", "XOF"] }
  });
  assert.equal(result.currencyMode, "GNF_AND_XOF");
  assert.equal(result.primaryCurrency, "XOF");
  assert.deepEqual(result.acceptedCurrencies, ["GNF", "XOF"]);
  await assert.rejects(getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query, undefined, {
    store: { currencyMode: "GNF_ONLY", primaryCurrency: "GNF", acceptedCurrencies: ["GNF", "XOF"] }
  }), /Configuration des devises/);
});

test("sale catalog explicitly signals when the 100-document query cap may hide more products", async () => {
  const query = async (_env, _path, options) => {
    assert.equal(options.limit, 100);
    return Array.from({ length: 100 }, (_, index) =>
      doc("product-" + index, {
        organizationId: orgId, storeId, name: "Product " + index,
        quantity: 1, salePrice: 100
      })
    );
  };
  const result = await getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query);
  assert.equal(result.products.length, 100);
  assert.equal(result.truncated, true);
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
    truncated: false,
  nextPageToken: null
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


test("incoming transfers query only the authorized destination and receivable statuses", async () => {
  let requestedPath = "";
  let requestedOptions;
  const query = async (_env, path, options) => {
    requestedPath = path;
    requestedOptions = options;
    return [
      doc("transfer-1", {
        organizationId: orgId, toStoreId: storeId, fromStoreId: "store-2",
        productId: "prod-1", productSnapshot: { name: "Riz" },
        quantity: 10, accountedQuantity: 3, status: "partially_received"
      }),
      doc("transfer-2", {
        organizationId: orgId, toStoreId: storeId, fromStoreId: "store-3",
        productId: "prod-2", quantity: 4, status: "in_transit"
      }),
      doc("transfer-foreign", {
        organizationId: "org-foreign", toStoreId: storeId, fromStoreId: "store-2",
        productId: "prod-3", quantity: 4, status: "in_transit"
      }),
      doc("transfer-wrong-status", {
        organizationId: orgId, toStoreId: storeId, fromStoreId: "store-2",
        productId: "prod-4", quantity: 4, status: "received"
      }),
      doc("transfer-invalid", {
        organizationId: orgId, toStoreId: storeId, fromStoreId: "../other",
        productId: "prod-5", quantity: 4, status: "in_transit"
      }),
      doc("transfer-zero-quantity", {
        organizationId: orgId, toStoreId: storeId, fromStoreId: "store-2",
        productId: "prod-6", quantity: 0, status: "in_transit"
      }),
      doc("transfer-over-accounted", {
        organizationId: orgId, toStoreId: storeId, fromStoreId: "store-2",
        productId: "prod-7", quantity: 4, accountedQuantity: 5, status: "partially_received"
      })
    ];
  };
  const result = await getStoreIncomingTransfersReadOnly(env, { orgId, storeId }, query);
  assert.equal(requestedPath, "organizations/org-1/transfers");
  assert.equal(requestedOptions.limit, 100);
  assert.deepEqual(requestedOptions.where, [
    { fieldPath: "toStoreId", op: "EQUAL", value: { stringValue: storeId } },
    { fieldPath: "status", op: "IN", value: { arrayValue: { values: [
      { stringValue: "in_transit" }, { stringValue: "partially_received" }
    ] } } }
  ]);
  assert.deepEqual(result, {
    transfers: [
      { transferId: "transfer-1", fromStoreId: "store-2", productId: "prod-1",
        productName: "Riz", quantity: 10, accountedQuantity: 3, status: "partially_received" },
      { transferId: "transfer-2", fromStoreId: "store-3", productId: "prod-2",
        productName: "prod-2", quantity: 4, accountedQuantity: 0, status: "in_transit" }
    ],
    truncated: false,
  nextPageToken: null
  });
});

test("incoming transfers reject invalid organization or store before querying", async () => {
  let called = false;
  const query = async () => { called = true; return []; };
  await assert.rejects(getStoreIncomingTransfersReadOnly(env, { orgId, storeId: "../foreign" }, query), /invalide/);
  assert.equal(called, false);
});


test("transfer product catalog is owner-only and returns only valid local stock", async () => {
  let queried = false;
  const query = async (_env, path, options) => {
    queried = true;
    assert.equal(path, "organizations/org-1/stores/store-1/products");
    assert.equal(options.limit, 100);
    return [
      doc("prod-1", { organizationId: orgId, storeId, name: "Riz", sku: "RZ", quantity: 5.5 }),
      doc("foreign", { organizationId: orgId, storeId: "store-2", name: "Other", quantity: 4 }),
      doc("invalid", { organizationId: orgId, storeId, name: "Bad", quantity: -2 })
    ];
  };
  const access = { role: "owner", orgId, storeId };
  const result = await getStoreTransferProductsReadOnly(env, { orgId, storeId, access }, query);
  assert.deepEqual(result, {
    products: [{ productId: "prod-1", name: "Riz", sku: "RZ", quantity: 5.5 }],
    truncated: false,
  nextPageToken: null
  });
  assert.equal(queried, true);
});

test("transfer product catalog refuses sellers and mismatched access before querying", async () => {
  let queried = false;
  const query = async () => { queried = true; return []; };
  await assert.rejects(getStoreTransferProductsReadOnly(env, {
    orgId, storeId, access: { role: "seller", orgId, storeId }
  }, query), /patron/);
  await assert.rejects(getStoreTransferProductsReadOnly(env, {
    orgId, storeId, access: { role: "owner", orgId, storeId: "store-2" }
  }, query), /patron/);
  assert.equal(queried, false);
});


test("open debts explicitly signals when the 100-document query cap may hide more debts", async () => {
  const query = async (_env, _path, options) => {
    assert.equal(options.limit, 100);
    return Array.from({ length: 100 }, (_, index) =>
      doc("debt-" + index, {
        organizationId: orgId, storeId, clientId: "client-" + index,
        amount: 1000, paidAmount: 0, remaining: 1000, status: "unpaid"
      })
    );
  };
  const result = await getStoreOpenDebtsReadOnly(env, { orgId, storeId }, query);
  assert.equal(result.debts.length, 100);
  assert.equal(result.truncated, true);
});

test("incoming transfers explicitly signals when the 100-document query cap may hide more transfers", async () => {
  const query = async (_env, _path, options) => {
    assert.equal(options.limit, 100);
    return Array.from({ length: 100 }, (_, index) =>
      doc("transfer-" + index, {
        organizationId: orgId, toStoreId: storeId, fromStoreId: "store-2",
        productId: "product-" + index, quantity: 2, accountedQuantity: 0, status: "in_transit"
      })
    );
  };
  const result = await getStoreIncomingTransfersReadOnly(env, { orgId, storeId }, query);
  assert.equal(result.transfers.length, 100);
  assert.equal(result.truncated, true);
});

test("transfer product catalog explicitly signals when the 100-document query cap may hide more products", async () => {
  const query = async (_env, _path, options) => {
    assert.equal(options.limit, 100);
    return Array.from({ length: 100 }, (_, index) =>
      doc("product-" + index, {
        organizationId: orgId, storeId, name: "Product " + index, quantity: 1
      })
    );
  };
  const result = await getStoreTransferProductsReadOnly(
    env, { orgId, storeId, access: { role: "owner", orgId, storeId } }, query
  );
  assert.equal(result.products.length, 100);
  assert.equal(result.truncated, true);
});


test("supplier returnable purchases expose only verified paid, remaining purchase quantities", async () => {
  let requestedPath = "";
  const query = async (_env, path, options) => {
    requestedPath = path;
    assert.equal(options.limit, 200);
    return [
      doc("purchase-1", {
        id: "purchase-1", organizationId: orgId, storeId, productId: "prod-1",
        item: "Riz", supplier: "Fournisseur A", quantity: 10, returnedQuantity: 2,
        unitPrice: 500, amount: 5000, paidAmount: 3000, returnedAmount: 500, currency: "GNF"
      }),
      doc("purchase-unpaid", {
        id: "purchase-unpaid", organizationId: orgId, storeId, productId: "prod-2",
        quantity: 2, unitPrice: 100, amount: 200, method: "Crédit fournisseur"
      }),
      doc("purchase-foreign", {
        id: "purchase-foreign", organizationId: orgId, storeId: "store-2", productId: "prod-3",
        quantity: 2, unitPrice: 100, amount: 200, paidAmount: 200
      })
    ];
  };
  const result = await getStoreSupplierReturnablePurchasesReadOnly(env, { orgId, storeId }, query);
  assert.equal(requestedPath, "organizations/org-1/stores/store-1/purchases");
  assert.deepEqual(result, {
    purchases: [{
      purchaseId: "purchase-1", productId: "prod-1", item: "Riz", supplier: "Fournisseur A",
      quantity: 10, returnedQuantity: 2, remainingQuantity: 8, unitPrice: 500,
      paidAmount: 3000, currency: "GNF"
    }],
    truncated: false
  });
});

test("customer returnable sales reject foreign, cancelled, over-returned and inconsistent sales", async () => {
  const query = async (_env, path, options) => {
    assert.equal(path, "organizations/org-1/stores/store-1/sales");
    assert.equal(options.limit, 200);
    return [
      doc("sale-1", {
        id: "sale-1", organizationId: orgId, storeId, productId: "prod-1",
        productName: "Riz", quantity: 5, returnedQuantity: 1, unitPrice: 1000,
        total: 5000, paidAmount: 2500, currency: "GNF", clientId: "client-1", clientName: "Client"
      }),
      doc("sale-cancelled", {
        id: "sale-cancelled", organizationId: orgId, storeId, productId: "prod-2",
        quantity: 2, unitPrice: 100, total: 200, cancelledAt: "2026-12-01"
      }),
      doc("sale-over-returned", {
        id: "sale-over-returned", organizationId: orgId, storeId, productId: "prod-3",
        quantity: 2, returnedQuantity: 2, unitPrice: 100, total: 200
      }),
      doc("sale-foreign", {
        id: "sale-foreign", organizationId: orgId, storeId: "store-2", productId: "prod-4",
        quantity: 2, unitPrice: 100, total: 200
      })
    ];
  };
  const result = await getStoreCustomerReturnableSalesReadOnly(env, { orgId, storeId }, query);
  assert.deepEqual(result, {
    sales: [{
      saleId: "sale-1", productId: "prod-1", productName: "Riz", quantity: 5,
      returnedQuantity: 1, remainingQuantity: 4, maxReturnQuantity: 4,
      unitPrice: 1000, total: 5000, paidAmount: 2500, currency: "GNF",
      clientId: "client-1", clientName: "Client"
    }],
    truncated: false
  });
});

test("cancellable credit sales require a zero-paid valid credit sale and matching debt", async () => {
  const query = async () => [
    doc("sale-credit", {
      id: "sale-credit", organizationId: orgId, storeId, saleType: "credit",
      paidAmount: 0, debtId: "debt-1", productId: "prod-1", quantity: 2,
      total: 1000, creditAmount: 1000, date: "2026-12-17"
    }),
    doc("sale-partial", {
      id: "sale-partial", organizationId: orgId, storeId, saleType: "credit",
      paidAmount: 100, debtId: "debt-2", productId: "prod-2", quantity: 1
    }),
    doc("sale-cash", {
      id: "sale-cash", organizationId: orgId, storeId, saleType: "cash",
      paidAmount: 0, debtId: "debt-3", productId: "prod-3", quantity: 1
    })
  ];
  const result = await getStoreCancellableCreditSalesReadOnly(env, { orgId, storeId }, query);
  assert.deepEqual(result, {
    sales: [{
      saleId: "sale-credit", productName: "sale-credit", quantity: 2,
      total: 1000, creditAmount: 1000, date: "2026-12-17"
    }],
    truncated: false
  });
});

test("return and cancellation read operations declare the same least-privilege actions as Firebase callables", () => {
  const operations = createComptivaReadOnlyStoreOperations(async () => []);
  assert.equal(operations["supplier-returnable-purchases"].action, "purchases:create");
  assert.equal(operations["customer-returnable-sales"].action, "sales:cancel");
  assert.equal(operations["cancellable-credit-sales"].action, "sales:read");
});


test("returnable-read operations require a supported and correctly paired project environment", async () => {
  const operations = createComptivaReadOnlyStoreOperations(async () => []);
  const access = { role: "owner", orgId, storeId };
  const production = { COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-6c3cb" };
  for (const name of ["supplier-returnable-purchases", "customer-returnable-sales", "cancellable-credit-sales"]) {
    const result = await operations[name].execute({ env: production, orgId, storeId, access });
    assert.deepEqual(result, name === "supplier-returnable-purchases" ? { purchases: [], truncated: false } :
      name === "customer-returnable-sales" ? { sales: [], truncated: false } : { sales: [], truncated: false });
    await assert.rejects(operations[name].execute({
      env: { ...production, FIREBASE_PROJECT_ID: "comptiva-test" }, orgId, storeId, access
    }), { code: "permission-denied" });
  }
});
