/**
 * First write-side COMPTIVA operation migrated to the isolated Worker.
 * Seller presence is store-authorized and updates only the authenticated
 * seller's own membership document. No UID is accepted from request data.
 */
import {
  firestoreDocumentRequest, beginFirestoreTransaction,
  getFirestoreDocumentInTransaction, commitFirestoreTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

async function jsonBody(request) {
  try {
    const raw = await request.text();
    if (raw.length > 2048) return null;
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

export function createComptivaStoreWriteOperations(
  patchDocument = firestoreDocumentRequest,
  clock = () => new Date(),
  deps = {}
) {
  const begin = deps.begin || beginFirestoreTransaction;
  const getInTransaction = deps.getInTransaction || getFirestoreDocumentInTransaction;
  const commit = deps.commit || commitFirestoreTransaction;
  const rollback = deps.rollback || rollbackFirestoreTransaction;
  const makeId = deps.makeId || (() => crypto.randomUUID().replace(/-/g, ""));
  const isSupportedEnvironment = deps.isTestEnvironment || isSupportedComptivaEnvironment;
  return Object.freeze({
    "product-prices-update": Object.freeze({
      action: "products:manage",
      execute: async ({ request, env, orgId, storeId, access }) => {
        if (!isSupportedEnvironment(env)) {
          const error = new Error("Mise à jour des prix indisponible pour cet environnement.");
          error.code = "permission-denied";
          throw error;
        }
        if (!access || access.role !== "owner" || access.orgId !== orgId ||
            access.storeId !== storeId || typeof access.uid !== "string") {
          const error = new Error("Seul le patron du magasin peut modifier les prix produits.");
          error.code = "permission-denied";
          throw error;
        }
        const body = await jsonBody(request);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some(key => !["productId", "currency", "amount"].includes(key)) ||
            Object.keys(body).length !== 3 ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(body.productId || "") ||
            !["GNF", "XOF"].includes(body.currency) ||
            !Number.isSafeInteger(body.amount) || body.amount <= 0) {
          const error = new Error("Informations de prix produit invalides.");
          error.code = "invalid-argument";
          throw error;
        }
        const productPath = "organizations/" + orgId + "/stores/" + storeId + "/products/" + body.productId;
        const auditId = makeId();
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(auditId || "")) throw new Error("Identifiant d’audit invalide.");
        let transaction = null, committed = false;
        try {
          transaction = await begin(env);
          const document = await getInTransaction(env, productPath, transaction);
          if (!document || !document.fields) {
            const error = new Error("Produit introuvable dans ce magasin.");
            error.code = "not-found";
            throw error;
          }
          const product = decodeFields(document.fields);
          if (!product || product.organizationId !== orgId || product.storeId !== storeId ||
              (product.productId && product.productId !== body.productId) ||
              typeof product.quantity !== "number" || !Number.isFinite(product.quantity) || product.quantity < 0) {
            const error = new Error("Fiche produit invalide ou étrangère au magasin.");
            error.code = "failed-precondition";
            throw error;
          }
          if (product.salePrices !== undefined &&
              (!product.salePrices || typeof product.salePrices !== "object" || Array.isArray(product.salePrices))) {
            const error = new Error("Historique des prix produits invalide. Aucune modification effectuée.");
            error.code = "failed-precondition";
            throw error;
          }
          const prices = {};
          for (const code of ["GNF", "XOF"]) {
            const current = product.salePrices && product.salePrices[code];
            if (Number.isSafeInteger(current) && current > 0) prices[code] = current;
          }
          if (!prices.GNF && Number.isSafeInteger(product.salePrice) && product.salePrice > 0) {
            prices.GNF = product.salePrice;
          }
          const previousPrice = prices[body.currency] ?? null;
          if (previousPrice === body.amount) {
            return { ok: true, productId: body.productId, currency: body.currency,
              amount: body.amount, previousPrice, alreadyApplied: true, auditId: null };
          }
          prices[body.currency] = body.amount;
          const encodedPrices = Object.fromEntries(Object.entries(prices).map(([code, amount]) =>
            [code, { integerValue: String(amount) }]));
          const fields = { salePrices: { mapValue: { fields: encodedPrices } } };
          const updateMask = ["salePrices"];
          if (body.currency === "GNF") {
            fields.salePrice = { integerValue: String(body.amount) };
            updateMask.push("salePrice");
          }
          const timestamp = [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }];
          const auditFields = {
            action: { stringValue: "product_sale_price_updated" },
            organizationId: { stringValue: orgId },
            storeId: { stringValue: storeId },
            productId: { stringValue: body.productId },
            currency: { stringValue: body.currency },
            previousPrice: previousPrice === null ? { nullValue: null } : { integerValue: String(previousPrice) },
            amount: { integerValue: String(body.amount) },
            actorUid: { stringValue: access.uid }
          };
          await commit(env, transaction, [
            { type: "update", path: productPath, fields, updateMask, transforms: timestamp },
            { type: "create", path: "organizations/" + orgId + "/auditLogs/" + auditId,
              fields: auditFields, transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] },
            { type: "create", path: "creatorAuditLog/" + auditId,
              fields: auditFields, transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] }
          ]);
          committed = true;
          return { ok: true, productId: body.productId, currency: body.currency,
            amount: body.amount, previousPrice, auditId };
        } finally {
          if (transaction && !committed) {
            try { await rollback(env, transaction); } catch (_) {}
          }
        }
      }
    }),
    "seller-presence": Object.freeze({
      action: "store:read",
      execute: async ({ request, env, orgId, access }) => {
        if (!access || access.role !== "seller" ||
            typeof access.uid !== "string" ||
            !access.member || access.member.uid !== access.uid) {
          const error = new Error("Seul le vendeur authentifié peut modifier sa présence.");
          error.code = "permission-denied";
          throw error;
        }
        const body = await jsonBody(request);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).length !== 1 || typeof body.online !== "boolean") {
          const error = new Error("Informations de présence invalides.");
          error.code = "invalid-argument";
          throw error;
        }
        const now = clock();
        if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
          throw new Error("Horloge serveur indisponible.");
        }
        await patchDocument(env, "organizations/" + orgId + "/members/" + access.uid, {
          method: "PATCH",
          updateMask: ["online", "lastSeenAt"],
          body: {
            fields: {
              online: { booleanValue: body.online },
              lastSeenAt: { timestampValue: now.toISOString() }
            }
          }
        });
        return { ok: true, online: body.online };
      }
    })
  });
}
