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
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isComptivaFirebaseEnvironment } from "./cloudflare-environment.mjs";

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

  async function startTrial(request, env) {
    if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
    if (!isComptivaFirebaseEnvironment(env)) {
      return json({ error: "Service d'abonnement TEST non configuré." }, 503);
    }
    let body;
    try {
      const raw = await request.text();
      if (raw.length > 2048) return json({ error: "Demande trop volumineuse." }, 413);
      body = JSON.parse(raw);
    } catch (_) { return json({ error: "Format de demande invalide." }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => key !== "displayName")) {
      return json({ error: "Informations d'inscription invalides." }, 400);
    }
    const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
    if (displayName.length > 80) return json({ error: "Nom du commerçant invalide." }, 400);

    let principal;
    try { principal = await authenticate(request, env.FIREBASE_PROJECT_ID); }
    catch (_) { return json({ error: "Compte commerçant non autorisé." }, 403); }
    if (!principal || !safeId(principal.uid) || !principal.claims ||
        principal.claims.sub !== principal.uid || isCreator(principal)) {
      return json({ error: "Compte commerçant non autorisé." }, 403);
    }
    // A free trial is a merchant benefit: do not create the merchant directory
    // or start the 14-day clock until Firebase confirms the email address.
    if (principal.claims.email_verified !== true) {
      return json({ error: "Vérifie ton adresse e-mail avant d’activer l’essai gratuit de 14 jours." }, 403);
    }
    const uid = principal.uid;
    let transaction = null, committed = false;
    try {
      transaction = await begin(env);
      const directoryDocument = await get(env, "merchantDirectory/" + uid, transaction);
      const directory = decode(directoryDocument);
      if (directory && directory.uid !== uid) {
        return json({ error: "Identité du compte commerçant incohérente." }, 409);
      }
      const subscriptionDocument = await get(env, "merchantSubscriptions/" + uid, transaction);
      const existingSubscription = decode(subscriptionDocument);
      if (existingSubscription) {
        // Never restart, extend or replace an existing trial/subscription.
        return directory
          ? json({ ok: true, created: false, uid, status: existingSubscription.status || "existing" }, 200)
          : json({ error: "Dossier d'abonnement incohérent. Assistance COMPTIVA requise." }, 409);
      }
      // A pre-existing merchant directory without a subscription is not a new signup.
      // Refuse to grant a late trial to an old account.
      if (directory) {
        return json({ error: "Ce compte commerçant est déjà initialisé ; aucun nouvel essai ne peut être accordé." }, 409);
      }
      const start = now();
      if (!Number.isFinite(start)) return json({ error: "Horloge serveur indisponible." }, 500);
      const trialEnd = start + TRIAL_MS;
      const email = typeof principal.claims.email === "string"
        ? principal.claims.email.trim().toLowerCase().slice(0, 254) : "";
      const name = displayName ||
        (typeof principal.claims.name === "string" ? principal.claims.name.trim().slice(0, 80) : "") ||
        (email ? email.split("@")[0].slice(0, 80) : "Commerçant");
      await commit(env, transaction, [
        {
          type: "create",
          path: "merchantDirectory/" + uid,
          fields: { uid: s(uid), email: s(email), displayName: s(name) },
          transforms: [
            { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
            { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
          ]
        },
        {
          type: "create",
          path: "merchantSubscriptions/" + uid,
          fields: {
            uid: s(uid), status: s("trial"),
            trialStart: ts(start), trialEnd: ts(trialEnd)
          },
          transforms: [
            { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
            { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
          ]
        },
        {
          type: "create",
          path: "userNotifications/" + uid + "/items/trial_started_" + start,
          fields: {
            type: s("subscription"),
            event: s("trial_started"),
            title: s("Bienvenue dans COMPTIVA !"),
            message: s("Votre essai gratuit de 14 jours a commencé. Profitez de toutes les fonctionnalités de votre espace commerçant."),
            status: s("unread"),
            subscriptionExpiry: ts(trialEnd)
          },
          transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
        }
      ]);
      committed = true;
      return json({
        ok: true, created: true, uid, status: "trial",
        trialStart: new Date(start).toISOString(),
        trialEnd: new Date(trialEnd).toISOString()
      }, 201);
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
    if (!isComptivaFirebaseEnvironment(env)) {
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
