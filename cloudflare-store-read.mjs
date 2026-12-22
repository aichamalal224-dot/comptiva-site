/**
 * Read-only Cloudflare implementations for store-scoped operations.
 * Mounted through the dispatcher on the isolated business Worker.
 * This does not enable these operations on the public Worker.
 */
import { firestoreCollectionQuery } from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

function documentId(document) {
  const name = document && typeof document.name === "string" ? document.name : "";
  const parts = name.split("/");
  return parts.length >= 2 ? parts[parts.length - 1] : "";
}

function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function nonNegativeQty(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 &&
    Number.isSafeInteger(Math.round(value * 100)) &&
    Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
}

function readFields(document) {
  if (!document || !document.fields || typeof document.fields !== "object") return null;
  return decodeFields(document.fields);
}

export async function getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery, pageToken, access) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/products", { limit: 100, pagination: true, ...(pageToken ? { pageToken } : {}) });
  const products = docs.map(document => {
    const productId = documentId(document);
    const p = readFields(document);
    if (!safeId(productId) || !p || p.organizationId !== orgId || p.storeId !== storeId ||
        (p.productId && p.productId !== productId) || !nonNegativeQty(p.quantity)) return null;
    const configured = p.salePrices && typeof p.salePrices === "object" && !Array.isArray(p.salePrices)
      ? p.salePrices : {};
    const salePrices = {};
    for (const currency of ["GNF", "XOF"]) {
      const amount = configured[currency];
      if (positiveInt(amount)) salePrices[currency] = amount;
    }
    const legacyPrice = positiveInt(p.salePrice) ? p.salePrice : null;
    if (!salePrices.GNF && legacyPrice) salePrices.GNF = legacyPrice;
    const currency = p.currency === undefined || p.currency === null || p.currency === "" ? "GNF" : p.currency;
    if (!["GNF", "XOF"].includes(currency)) return null;
    return {
      productId,
      name: typeof p.name === "string" ? p.name : productId,
      sku: typeof p.sku === "string" ? p.sku : "",
      quantity: p.quantity,
      currency,
      salePrice: salePrices.GNF || salePrices[currency] || null,
      salePrices
    };
  }).filter(Boolean);
  const store = access && access.store && typeof access.store === "object" ? access.store : {};
  const modes = { GNF_ONLY: ["GNF"], XOF_ONLY: ["XOF"], GNF_AND_XOF: ["GNF", "XOF"] };
  const currencyMode = store.currencyMode === undefined ? "GNF_ONLY" : store.currencyMode;
  const acceptedCurrencies = modes[currencyMode];
  if (!acceptedCurrencies ||
      (store.acceptedCurrencies !== undefined &&
       JSON.stringify(store.acceptedCurrencies) !== JSON.stringify(acceptedCurrencies))) {
    throw new Error("Configuration des devises du magasin invalide.");
  }
  const primaryCurrency = store.primaryCurrency === undefined
    ? (acceptedCurrencies.length === 1 ? acceptedCurrencies[0] : "GNF")
    : store.primaryCurrency;
  if (!acceptedCurrencies.includes(primaryCurrency)) {
    throw new Error("Devise principale du magasin invalide.");
  }
  return {
    products,
    currencyMode,
    primaryCurrency,
    acceptedCurrencies,
    truncated: docs.length === 100 && (!Object.prototype.hasOwnProperty.call(docs, "nextPageToken") || !!docs.nextPageToken),
    nextPageToken: docs.nextPageToken || null
  };
}

export async function getStoreOpenDebtsReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery, pageToken) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/debts", { limit: 100, pagination: true, ...(pageToken ? { pageToken } : {}) });
  const debts = docs.map(document => {
    const debtId = documentId(document);
    const d = readFields(document);
    if (!safeId(debtId) || !d || d.organizationId !== orgId || d.storeId !== storeId ||
        d.cancelledAt || !safeId(d.clientId) || !positiveInt(d.amount)) return null;
    const paid = d.paidAmount === undefined ? 0 : d.paidAmount;
    const remaining = d.remaining === undefined ? d.amount - paid : d.remaining;
    if (!Number.isSafeInteger(paid) || paid < 0 || paid > d.amount ||
        !Number.isSafeInteger(remaining) || remaining !== d.amount - paid || remaining <= 0 ||
        !["unpaid", "partial", undefined].includes(d.status)) return null;
    return {
      debtId,
      clientId: d.clientId,
      amount: d.amount,
      paidAmount: paid,
      remaining,
      status: d.status || (paid ? "partial" : "unpaid")
    };
  }).filter(Boolean);
  return { debts, truncated: docs.length === 100 && (!Object.prototype.hasOwnProperty.call(docs, "nextPageToken") || !!docs.nextPageToken), nextPageToken: docs.nextPageToken || null };
}

export function createComptivaReadOnlyStoreOperations(query = firestoreCollectionQuery) {
  const assertSupportedEnvironment = env => {
    if (!isSupportedComptivaEnvironment(env)) {
      const error = new Error("Lecture financière indisponible pour cet environnement.");
      error.code = "permission-denied";
      throw error;
    }
  };
  return Object.freeze({
    "sale-catalog": Object.freeze({
      action: "products:read",
      execute: ({ request, env, orgId, storeId, access }) =>
        getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query, request.headers.get("X-COMPTIVA-PAGE-TOKEN") || undefined, access)
    }),
    "open-debts": Object.freeze({
      action: "debts:read",
      execute: ({ request, env, orgId, storeId }) =>
        getStoreOpenDebtsReadOnly(env, { orgId, storeId }, query, request.headers.get("X-COMPTIVA-PAGE-TOKEN") || undefined)
    }),
    "incoming-transfers": Object.freeze({
      action: "transfers:receive",
      execute: ({ request, env, orgId, storeId }) =>
        getStoreIncomingTransfersReadOnly(env, { orgId, storeId }, query, request.headers.get("X-COMPTIVA-PAGE-TOKEN") || undefined)
    }),
    "supplier-returnable-purchases": Object.freeze({
      action: "purchases:create",
      execute: async ({ env, orgId, storeId, access }) => {
        assertSupportedEnvironment(env);
        if (!access || access.role !== "owner" || access.orgId !== orgId || access.storeId !== storeId) {
          const error = new Error("Seul le patron du magasin peut consulter les achats à retourner.");
          error.code = "permission-denied";
          throw error;
        }
        return getStoreSupplierReturnablePurchasesReadOnly(env, { orgId, storeId }, query);
      }
    }),
    "customer-returnable-sales": Object.freeze({
      action: "sales:cancel",
      execute: async ({ env, orgId, storeId, access }) => {
        assertSupportedEnvironment(env);
        if (!access || access.orgId !== orgId || access.storeId !== storeId) {
          const error = new Error("Accès au magasin refusé.");
          error.code = "permission-denied";
          throw error;
        }
        return getStoreCustomerReturnableSalesReadOnly(env, { orgId, storeId }, query);
      }
    }),
    "cancellable-credit-sales": Object.freeze({
      action: "sales:read",
      execute: async ({ env, orgId, storeId }) => {
        assertSupportedEnvironment(env);
        return getStoreCancellableCreditSalesReadOnly(env, { orgId, storeId }, query);
      }
    }),
    "transfer-products": Object.freeze({
      action: "transfers:create",
      execute: ({ request, env, orgId, storeId, access }) =>
        getStoreTransferProductsReadOnly(env, { orgId, storeId, access }, query, request.headers.get("X-COMPTIVA-PAGE-TOKEN") || undefined)
    })
  });
}


export async function getStoreIncomingTransfersReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery, pageToken) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/transfers", {
    where: [
      { fieldPath: "toStoreId", op: "EQUAL", value: { stringValue: storeId } },
      { fieldPath: "status", op: "IN", value: { arrayValue: { values: [
        { stringValue: "in_transit" },
        { stringValue: "partially_received" }
      ] } } }
    ],
    limit: 100,
    pagination: true,
    ...(pageToken ? { pageToken } : {})
  });
  const transfers = docs.map(document => {
    const transferId = documentId(document);
    const t = readFields(document);
    const accountedQuantity = t && t.accountedQuantity === undefined ? 0 : t && t.accountedQuantity;
    if (!safeId(transferId) || !t || t.organizationId !== orgId || t.toStoreId !== storeId ||
        !safeId(t.fromStoreId) || !safeId(t.productId) ||
        !nonNegativeQty(t.quantity) || t.quantity <= 0 ||
        !nonNegativeQty(accountedQuantity) || accountedQuantity > t.quantity ||
        !["in_transit", "partially_received"].includes(t.status)) return null;
    const product = t.productSnapshot && typeof t.productSnapshot === "object" ? t.productSnapshot : {};
    return {
      transferId,
      fromStoreId: t.fromStoreId,
      productId: t.productId,
      productName: typeof product.name === "string" ? product.name : t.productId,
      quantity: t.quantity,
      accountedQuantity,
      status: t.status
    };
  }).filter(Boolean);
  return { transfers, truncated: docs.length === 100 && (!Object.prototype.hasOwnProperty.call(docs, "nextPageToken") || !!docs.nextPageToken), nextPageToken: docs.nextPageToken || null };
}


export async function getStoreTransferProductsReadOnly(env, { orgId, storeId, access }, query = firestoreCollectionQuery, pageToken) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  if (!access || access.role !== "owner" || access.orgId !== orgId || access.storeId !== storeId) {
    const error = new Error("Seul le patron du magasin autorisé peut préparer un transfert.");
    error.code = "permission-denied";
    throw error;
  }
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/products", { limit: 100, pagination: true, ...(pageToken ? { pageToken } : {}) });
  const products = docs.map(document => {
    const productId = documentId(document);
    const p = readFields(document);
    if (!safeId(productId) || !p || p.organizationId !== orgId || p.storeId !== storeId ||
        (p.productId && p.productId !== productId) || !nonNegativeQty(p.quantity)) return null;
    return {
      productId,
      name: typeof p.name === "string" ? p.name : productId,
      sku: typeof p.sku === "string" ? p.sku : "",
      quantity: p.quantity
    };
  }).filter(Boolean);
  return { products, truncated: docs.length === 100 && (!Object.prototype.hasOwnProperty.call(docs, "nextPageToken") || !!docs.nextPageToken), nextPageToken: docs.nextPageToken || null };
}


export async function getStoreSupplierReturnablePurchasesReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/purchases", { limit: 200 });
  const purchases = docs.map(document => {
    const purchaseId = documentId(document);
    const p = readFields(document);
    const returned = p && p.returnedQuantity === undefined ? 0 : p && p.returnedQuantity;
    const paidAmount = p && p.paidAmount === undefined
      ? (["Espèces", "Orange Money", "Mobile Money"].includes(p.method) ? p.amount : 0)
      : p && p.paidAmount;
    const returnedAmount = p && p.returnedAmount === undefined ? 0 : p && p.returnedAmount;
    if (!safeId(purchaseId) || !p || p.organizationId !== orgId || p.storeId !== storeId || p.id !== purchaseId ||
        !safeId(p.productId) || !nonNegativeQty(p.quantity) || p.quantity <= 0 ||
        !nonNegativeQty(returned) || returned > p.quantity || !positiveInt(p.unitPrice) ||
        !positiveInt(p.amount) || !Number.isSafeInteger(paidAmount) || paidAmount <= 0 ||
        paidAmount > p.amount || !Number.isSafeInteger(returnedAmount) || returnedAmount < 0 ||
        returnedAmount >= paidAmount || Math.round(returned * 100) >= Math.round(p.quantity * 100)) return null;
    return {
      purchaseId, productId: p.productId, item: p.item || p.productId,
      supplier: p.supplier || "", quantity: p.quantity, returnedQuantity: returned,
      remainingQuantity: Math.round((p.quantity - returned) * 100) / 100,
      unitPrice: p.unitPrice, paidAmount, currency: p.currency || "GNF"
    };
  }).filter(Boolean);
  return { purchases, truncated: docs.length === 200 };
}

export async function getStoreCustomerReturnableSalesReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/sales", { limit: 200 });
  const sales = docs.map(document => {
    const saleId = documentId(document);
    const sale = readFields(document);
    const returned = sale && sale.returnedQuantity === undefined ? 0 : sale && sale.returnedQuantity;
    const paidAmount = sale && sale.paidAmount === undefined ? 0 : sale && sale.paidAmount;
    if (!safeId(saleId) || !sale || sale.organizationId !== orgId || sale.storeId !== storeId || sale.id !== saleId ||
        sale.cancelledAt || !safeId(sale.productId) || !nonNegativeQty(sale.quantity) || sale.quantity <= 0 ||
        !positiveInt(sale.unitPrice) || !positiveInt(sale.total) ||
        sale.total !== Math.round(sale.quantity * sale.unitPrice) ||
        !nonNegativeQty(returned) || returned >= sale.quantity ||
        !Number.isSafeInteger(paidAmount) || paidAmount < 0 || paidAmount > sale.total) return null;
    const remainingQuantity = Math.round((sale.quantity - returned) * 100) / 100;
    return {
      saleId, productId: sale.productId,
      productName: typeof sale.productName === "string" ? sale.productName : sale.productId,
      quantity: sale.quantity, returnedQuantity: returned,
      remainingQuantity, maxReturnQuantity: remainingQuantity,
      unitPrice: sale.unitPrice, total: sale.total, paidAmount,
      currency: sale.currency || "GNF", clientId: sale.clientId || null,
      clientName: sale.clientName || ""
    };
  }).filter(Boolean);
  return { sales, truncated: docs.length === 200 };
}

export async function getStoreCancellableCreditSalesReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/sales", { limit: 200 });
  const sales = docs.map(document => {
    const saleId = documentId(document);
    const sale = readFields(document);
    if (!safeId(saleId) || !sale || sale.organizationId !== orgId || sale.storeId !== storeId ||
        sale.saleType !== "credit" || sale.paidAmount !== 0 || sale.cancelledAt ||
        sale.id !== saleId || !safeId(sale.debtId) || !safeId(sale.productId) ||
        !nonNegativeQty(sale.quantity)) return null;
    return {
      saleId, productName: typeof sale.productName === "string" ? sale.productName : saleId,
      quantity: sale.quantity, total: sale.total, creditAmount: sale.creditAmount,
      date: sale.date || null
    };
  }).filter(Boolean);
  return { sales, truncated: docs.length === 200 };
}
