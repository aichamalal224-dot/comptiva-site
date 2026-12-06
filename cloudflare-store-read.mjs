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

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function nonNegativeQty(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 &&\n    Number.isSafeInteger(Math.round(value * 100)) &&\n    Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
}

function readFields(document) {
  if (!document || !document.fields || typeof document.fields !== "object") return null;
  return decodeFields(document.fields);
}

export async function getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/products", { limit: 200 });
  const products = docs.map(document => {
    const productId = documentId(document);
    const p = readFields(document);
    if (!safeId(productId) || !p || p.organizationId !== orgId || p.storeId !== storeId ||
        (p.productId && p.productId !== productId) ||
        !nonNegativeQty(p.quantity) || !positiveInt(p.salePrice)) return null;
    return {
      productId,
      name: typeof p.name === "string" ? p.name : productId,
      sku: typeof p.sku === "string" ? p.sku : "",
      quantity: p.quantity,
      salePrice: p.salePrice
    };
  }).filter(Boolean);
  return { products, truncated: docs.length === 200 };
}

export async function getStoreOpenDebtsReadOnly(env, { orgId, storeId }, query = firestoreCollectionQuery) {
  if (!safeId(orgId) || !safeId(storeId)) throw new Error("Organisation ou magasin invalide.");
  const docs = await query(env, "organizations/" + orgId + "/stores/" + storeId + "/debts", { limit: 200 });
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
  return { debts, truncated: docs.length === 200 };
}

export function createComptivaReadOnlyStoreOperations(query = firestoreCollectionQuery) {
  return Object.freeze({
    "sale-catalog": Object.freeze({
      action: "products:read",
      execute: ({ env, orgId, storeId }) =>
        getStoreSaleCatalogReadOnly(env, { orgId, storeId }, query)
    }),
    "open-debts": Object.freeze({
      action: "debts:read",
      execute: ({ env, orgId, storeId }) =>
        getStoreOpenDebtsReadOnly(env, { orgId, storeId }, query)
    })
  });
}
