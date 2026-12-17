/**
 * Merchant trial creation and Creator multi-store entitlement migration.
 * Both operations use Firestore transactions and stay TEST-only.
 */
import {
  authenticateFirebaseRequest,
  beginFirestoreTransaction,
  getFirestoreDocumentInTransaction,
  commitFirestoreTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const CREATOR_EMAIL = "mamadoumalald214@gmail.com";
const TRIAL_MS = 14 * 24 * 60 * 60 * 1000;

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
function decode(document) {
  return document && document.fields ? decodeFields(document.fields) : null;
}
function isCreator(principal) {
  if (!principal || !safeId(principal.uid) || !principal.claims ||
      principal.claims.sub !== principal.uid) return false;
  const email = typeof principal.claims.email === "string"
    ? principal.claims.email.trim().toLowerCase() : "";
  return principal.uid === CREATOR_UID ||
    (principal.claims.email_verified === true && email === CREATOR_EMAIL);
}
function s(value) { return { stringValue: String(value) }; }
function b(value) { return { booleanValue: !!value }; }
function ts(value) { return { timestampValue: new Date(value).toISOString() }; }

export function createComptivaSubscriptionHandlers(dependencies = {}) {
  const authenticate = dependencies.authenticate || authenticateFirebaseRequest;
  const begin = dependencies.beginTransaction || beginFirestoreTransaction;
  const get = dependencies.getDocument || getFirestoreDocumentInTransaction;
  const commit = dependencies.commitTransaction || commitFirestoreTransaction;
  const rollback = dependencies.rollbackTransaction || rollbackFirestoreTransaction;
  const now = dependencies.now || (() => Date.now());
  const uuid = dependencies.uuid || (() => crypto.randomUUID());
  const requireMerchant = dependencies.requireMerchant || (async (principal, env) =>
    createComptivaAuthorizer(env).requireMerchant(principal, { allowExpired: true }));

  async function startTrial(request, env) {
    if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
    if (!env || env.COMPTIVA_ENVIRONMENT !== "test" || env.FIREBASE_PROJECT_ID !== "comptiva-test") {
      return json({ error: "Service d'abonnement TEST non configuré." }, 503);
    }
    let principal, merchant;
    try {
      principal = await authenticate(request, env.FIREBASE_PROJECT_ID);
      merchant = await requireMerchant(principal, env);
    } catch (_) { return json({ error: "Compte commerçant non autorisé." }, 403); }
    if (!merchant || merchant.uid !== principal.uid || !safeId(merchant.uid)) {
      return json({ error: "Compte commerçant non autorisé." }, 403);
    }
    let transaction = null, committed = false;
    try {
      transaction = await begin(env);
      const directoryDocument = await get(env, "merchantDirectory/" + merchant.uid, transaction);
      const directory = decode(directoryDocument);
      if (!directory || directory.uid !== merchant.uid) return json({ error: "Compte marchand introuvable." }, 409);
      const subscriptionDocument = await get(env, "merchantSubscriptions/" + merchant.uid, transaction);
      if (subscriptionDocument) return json({ ok: true, created: false }, 200);
      const start = now();
      if (!Number.isFinite(start)) return json({ error: "Horloge serveur indisponible." }, 500);
      const trialStart = start;
      const trialEnd = start + TRIAL_MS;
      await commit(env, transaction, [{
        type: "create",
        path: "merchantSubscriptions/" + merchant.uid,
        fields: {
          uid: s(merchant.uid),
          status: s("trial"),
          trialStart: ts(trialStart),
          trialEnd: ts(trialEnd)
        },
        transforms: [
          { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
          { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
        ]
      }]);
      committed = true;
      return json({ ok: true, created: true, uid: merchant.uid, status: "trial" }, 201);
    } catch (_) {
      return json({ error: "Création de l'essai impossible pour le moment." }, 500);
    } finally {
      if (transaction && !committed) {
        try { await rollback(env, transaction); } catch (_) { /* Firestore expires an unclosed transaction. */ }
      }
    }
  }

  async function setMultiStoreEntitlement(request, env) {
    if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
    if (!env || env.COMPTIVA_ENVIRONMENT !== "test" || env.FIREBASE_PROJECT_ID !== "comptiva-test") {
      return json({ error: "Service d'abonnement TEST non configuré." }, 503);
    }
    let body;
    try {
      const raw = await request.text();
      if (raw.length > 2048) return json({ error: "Demande trop volumineuse." }, 413);
      body = JSON.parse(raw);
    } catch (_) { return json({ error: "Format de demande invalide." }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["merchantUid", "enabled"].includes(key)) ||
        !safeId(body.merchantUid) || typeof body.enabled !== "boolean") {
      return json({ error: "Commerçant ou autorisation multi-magasins invalide." }, 400);
    }
    let principal;
    try { principal = await authenticate(request, env.FIREBASE_PROJECT_ID); }
    catch (_) { return json({ error: "Authentification requise." }, 401); }
    if (!isCreator(principal)) return json({ error: "Réservé au compte Créateur COMPTIVA." }, 403);

    let transaction = null, committed = false;
    try {
      transaction = await begin(env);
      const directoryDocument = await get(env, "merchantDirectory/" + body.merchantUid, transaction);
      const directory = decode(directoryDocument);
      if (!directory) return json({ error: "Commerçant introuvable dans le répertoire." }, 404);
      const subscriptionDocument = await get(env, "merchantSubscriptions/" + body.merchantUid, transaction);
      const current = decode(subscriptionDocument);
      if (!current) return json({ error: "La fiche d'abonnement du commerçant doit exister." }, 409);
      const auditId = uuid();
      if (!safeId(auditId)) return json({ error: "Identifiant d'audit invalide." }, 500);
      await commit(env, transaction, [
        {
          type: "update",
          path: "merchantSubscriptions/" + body.merchantUid,
          fields: {
            multiStoreEnabled: b(body.enabled),
            multiStoreEntitlementUpdatedBy: s(principal.uid)
          },
          updateMask: ["multiStoreEnabled", "multiStoreEntitlementUpdatedBy"],
          transforms: [{ fieldPath: "multiStoreEntitlementUpdatedAt", setToServerValue: "REQUEST_TIME" }]
        },
        {
          type: "create",
          path: "creatorAuditLog/" + auditId,
          fields: {
            action: s("merchant_multi_store_entitlement_changed"),
            merchantUid: s(body.merchantUid),
            previousValue: b(current.multiStoreEnabled === true),
            newValue: b(body.enabled),
            actorUid: s(principal.uid)
          },
          transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
        }
      ]);
      committed = true;
      return json({ ok: true, merchantUid: body.merchantUid, multiStoreEnabled: body.enabled }, 200);
    } catch (_) {
      return json({ error: "Modification du droit multi-magasins impossible." }, 500);
    } finally {
      if (transaction && !committed) {
        try { await rollback(env, transaction); } catch (_) { /* Firestore expires an unclosed transaction. */ }
      }
    }
  }

  return Object.freeze({ startTrial, setMultiStoreEntitlement });
}

const handlers = createComptivaSubscriptionHandlers();
export const handleComptivaStartTrial = handlers.startTrial;
export const handleComptivaSetMultiStoreEntitlement = handlers.setMultiStoreEntitlement;
