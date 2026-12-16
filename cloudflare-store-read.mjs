/**
 * First read-only Cloudflare implementations for store-scoped operations.
 * These are not mounted on the public Worker until a separately reviewed
 * route integration is approved.
 */
import { firestoreCollectionQuery } from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";

function documentId(document) {
  const name = document && typeof document.name === "string" ? document.name : "";
  const parts = name.split("/");
  return parts.length >= 2 ? parts[parts.length - 1] : "";
}

function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function currencyCode(value) { return typeof value === "string" && ["GNF", "XOF"].includes(value) ? value : null; }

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

export async function getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery, pageToken) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/products", { limit: 100, pagination: true, ...(pageToken ? { pageToken } : {}) });
  const products = docs.map(document => {
    const productId = documentId(document);
    const p = readFields(document);
    const legacyCurrency = p && (p.currency === undefined || p.currency === null || p.currency === "") ? "GNF" : currencyCode(p && p.currency);
    const rawPrices = p && p.salePrices && typeof p.salePrices === "object" && !Array.isArray(p.salePrices) ? p.salePrices : null;
    const salePrices = rawPrices ? Object.fromEntries(Object.entries(rawPrices).filter(([code, amount]) => currencyCode(code) && positiveInt(amount))) : null;
    const hasValidPrice = rawPrices ? Object.keys(salePrices).length > 0 : !!legacyCurrency && positiveInt(p && p.salePrice);
    if (!safeId(productId) || !p || p.organizationId !== orgId || p.storeId !== storeId ||
        (p.productId && p.productId !== productId) ||
        !nonNegativeQty(p.quantity) || !hasValidPrice) return null;
    return {
      productId,
      name: typeof p.name === "string" ? p.name : productId,
      sku: typeof p.sku === "string" ? p.sku : "",
      quantity: p.quantity,
      currency: legacyCurrency || null,
      salePrice: legacyCurrency && !rawPrices ? p.salePrice : (salePrices && salePrices.GNF || null),
      salePrices
    };
  }).filter(Boolean);
  return { products, truncated: docs.length === 100 && (!Object.prototype.hasOwnProperty.call(docs, "nextPageToken") || !!docs.nextPageToken), nextPageToken: docs.nextPageToken || null };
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
  return Object.freeze({
    "sale-catalog": Object.freeze({
      action: "products:read",
      execute: ({ request, env, orgId, storeId }) =>
        getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query, request.headers.get("X-COMPTIVA-PAGE-TOKEN") || undefined)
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
