/**
 * Merchant payment-request submission migrated from Firebase callable code.
 * This only records a request for manual verification; it never confirms
 * payment or activates a subscription.
 */
import {
  authenticateFirebaseRequest,
  beginFirestoreTransaction,
  getFirestoreDocumentInTransaction,
  commitFirestoreTransaction,
  rollbackFirestoreTransaction,
  firestoreDocumentRequest
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const PROVIDERS = Object.freeze({"Orange Money":["COMPTIVA_ORANGE_MONEY_NUMBER","COMPTIVA_ORANGE_MONEY_NAME"],"MTN MoMo":["COMPTIVA_MTN_MONEY_NUMBER","COMPTIVA_MTN_MONEY_NAME"]});

function isValidPhone(value) {
  return typeof value === "string" && /^[+0-9][0-9 ()-]{5,23}$/.test(value) && value.replace(/\D/g, "").length >= 6;
}

function isProviderConfigured(method, env) {
  const keys = PROVIDERS[method];
  if (!keys) return false;
  const number = typeof env[keys[0]] === "string" ? env[keys[0]].trim() : "";
  const beneficiary = typeof env[keys[1]] === "string" ? env[keys[1]].trim() : "";
  return Boolean(number && beneficiary && isValidPhone(number));
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function stringField(value, max) {
  return typeof value === "string" ? value.trim() : "";
}

async function defaultReadDocument(env, path) {
  const document = await firestoreDocumentRequest(env, path, { method: "GET" });
  return document && document.fields ? decodeFields(document.fields) : null;
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function createComptivaPaymentRequestHandler(dependencies = {}) {
  const authenticate = dependencies.authenticate || authenticateFirebaseRequest;
  const requireMerchant = dependencies.requireMerchant || (async (principal, env) =>
    createComptivaAuthorizer(env).requireMerchant(principal, { allowExpired: true }));
  const beginTransaction = dependencies.beginTransaction || beginFirestoreTransaction;
  const commitTransaction = dependencies.commitTransaction || commitFirestoreTransaction;
  const rollbackTransaction = dependencies.rollbackTransaction || rollbackFirestoreTransaction;
  const getDocument = dependencies.getDocument || getFirestoreDocumentInTransaction;
  const readDocument = dependencies.readDocument || defaultReadDocument;
  const hash = dependencies.sha256 || sha256;

  return async function handle(request, env) {
    if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
    if (!env || env.FIREBASE_PROJECT_ID !== "comptiva-test" || env.COMPTIVA_ENVIRONMENT !== "test") {
      return json({ error: "Service de paiement TEST non configuré." }, 503);
    }

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 4096) return json({ error: "Demande trop volumineuse." }, 413);
      body = JSON.parse(raw);
    } catch (_) {
      return json({ error: "Format de demande invalide." }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: "Format de demande invalide." }, 400);
    }
    const business = stringField(body.business, 80);
    const phone = stringField(body.phone, 30);
    const reference = stringField(body.reference, 80);
    const method = body.method;
    const currency = body.currency === undefined ? "GNF" : body.currency;
    if (!business || business.length > 80 || phone.length > 30 ||
        !reference || reference.length > 80 || !Object.prototype.hasOwnProperty.call(PROVIDERS, method) ||
        !["GNF", "XOF"].includes(currency) ||
        Object.keys(body).some(key => !["business", "phone", "reference", "method", "currency"].includes(key))) {
      return json({ error: "Informations de demande de paiement invalides." }, 400);
    }

    let principal;
    let merchant;
    try {
      principal = await authenticate(request, env.FIREBASE_PROJECT_ID);
      merchant = await requireMerchant(principal, env);
    } catch (_) {
      return json({ error: "Compte commerçant non autorisé." }, 403);
    }
    if (!merchant || typeof merchant.uid !== "string" || merchant.uid !== principal.uid || !/^[A-Za-z0-9_-]{1,128}$/.test(merchant.uid)) {
      return json({ error: "Compte commerçant non autorisé." }, 403);
    }

    // The server checks its own TEST secrets; browser-side checks are not trusted.
    if (!isProviderConfigured(method, env)) {
      return json({ error: "Moyen de paiement non configuré côté serveur." }, 409);
    }

    // The per-merchant lock below serializes all pending billing requests atomically.
    const normalizedReference = reference.toLocaleLowerCase("en-US");
    const referenceHash = await hash(normalizedReference);
    const requestId = await hash(merchant.uid + ":" + referenceHash);
    const dedupePath = "merchantPaymentRequestRefs/" + merchant.uid + "/references/" + referenceHash;
    const requestPath = "merchantPaymentRequests/" + requestId;
    const billingLockPath = "merchantBillingLocks/" + merchant.uid;
    const subscriptionPath = "merchantSubscriptions/" + merchant.uid;
    const amount = currency === "XOF" ? 5000 : 75000;
    const fields = {
      merchantUid: { stringValue: merchant.uid },
      merchantEmail: { stringValue: principal.claims && typeof principal.claims.email === "string" ? principal.claims.email : "" },
      business: { stringValue: business },
      phone: { stringValue: phone },
      reference: { stringValue: reference },
      referenceHash: { stringValue: referenceHash },
      method: { stringValue: method },
      amount: { integerValue: String(amount) },
      currency: { stringValue: currency },
      billingCurrency: { stringValue: currency },
      status: { stringValue: "pending_manual_verification" },
      paymentConfirmed: { booleanValue: false }
    };

    let transaction = null;
    let committed = false;
    try {
      transaction = await beginTransaction(env);
      const dedupeDocument = await getDocument(env, dedupePath, transaction);
      const dedupe = dedupeDocument && dedupeDocument.fields ? decodeFields(dedupeDocument.fields) : null;
      if (dedupe && typeof dedupe.requestId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(dedupe.requestId)) {
        const duplicateDocument = await getDocument(env, "merchantPaymentRequests/" + dedupe.requestId, transaction);
        const duplicateRequest = duplicateDocument && duplicateDocument.fields
          ? decodeFields(duplicateDocument.fields) : null;
        if (!duplicateRequest || typeof duplicateRequest.status !== "string") {
          return json({ error: "Référence déjà enregistrée, mais sa demande associée est introuvable. Vérification requise." }, 409);
        }
        return json({ ok: true, requestId: dedupe.requestId, duplicate: true,
          status: duplicateRequest.status,
          paymentConfirmed: duplicateRequest.paymentConfirmed === true }, 200);
      }
      const lockDocument = await getDocument(env, billingLockPath, transaction);
      if (lockDocument) return json({ error: "Une demande d'abonnement est déjà en attente de vérification. Le Créateur doit la traiter avant tout changement de devise." }, 409);
      const subscriptionDocument = await getDocument(env, subscriptionPath, transaction);
      const subscription = subscriptionDocument && subscriptionDocument.fields ? decodeFields(subscriptionDocument.fields) : null;
      const paidUntil = subscription && (typeof subscription.paidUntil === "number" ? subscription.paidUntil : Date.parse(subscription.paidUntil));
      if (subscription && subscription.status === "paid" && Number.isFinite(paidUntil) && paidUntil > Date.now() &&
          subscription.billingCurrency && subscription.billingCurrency !== currency) {
        return json({ error: "La devise de facturation ne peut pas changer pendant un abonnement actif." }, 409);
      }
      await commitTransaction(env, transaction, [
        {
          type: "create",
          path: requestPath,
          fields,
          transforms: [
            { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
            { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
          ]
        },
        {
          type: "create",
          path: dedupePath,
          fields: { requestId: { stringValue: requestId } },
          transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
        },
        {
          type: "create", path: billingLockPath,
          fields: { merchantUid: { stringValue: merchant.uid }, requestId: { stringValue: requestId },
            currency: { stringValue: currency }, status: { stringValue: "pending_manual_verification" } },
          transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
            { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
        },
        {
          type: "create",
          path: "userNotifications/" + CREATOR_UID + "/items/payment_request_" + requestId,
          fields: {
            type: { stringValue: "payment_request" },
            event: { stringValue: "payment_request_submitted" },
            title: { stringValue: "Nouvelle demande de paiement" },
            message: { stringValue: business + " · " + method + " · " + amount.toLocaleString("fr-FR") + " " + (currency === "XOF" ? "FCFA" : "GNF") + ". En attente de vérification manuelle ; ce message ne confirme pas la réception du paiement." },
            status: { stringValue: "unread" },
            relatedId: { stringValue: requestId },
            merchantUid: { stringValue: merchant.uid }
          },
          transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
        }
      ]);
      committed = true;
      return json({
        ok: true, requestId, duplicate: false,
        status: "pending_manual_verification", paymentConfirmed: false
      }, 201);
    } catch (_) {
      // Concurrent retries and previously recorded references resolve to the
      // existing request. Never treat a reference as proof of payment.
      try {
        const prior = await readDocument(env, dedupePath);
        if (prior && typeof prior.requestId === "string" &&
            /^[A-Za-z0-9_-]{1,128}$/.test(prior.requestId)) {
          const priorRequest = await readDocument(env, "merchantPaymentRequests/" + prior.requestId);
          if (priorRequest && typeof priorRequest.status === "string") {
            return json({
              ok: true, requestId: prior.requestId, duplicate: true,
              status: priorRequest.status,
              paymentConfirmed: priorRequest.paymentConfirmed === true
            }, 200);
          }
          return json({ error: "Référence déjà enregistrée, mais sa demande associée est introuvable. Vérification requise." }, 409);
        }
      } catch (_) { /* Return a generic failure below; never leak Firestore details. */ }
      return json({ error: "Demande de paiement impossible pour le moment." }, 500);
    } finally {
      if (transaction && !committed) {
        try { await rollbackTransaction(env, transaction); } catch (_) { /* Transaction expires server-side if rollback is unavailable. */ }
      }
    }
  };
}

export const handleComptivaPaymentRequest = createComptivaPaymentRequestHandler();
