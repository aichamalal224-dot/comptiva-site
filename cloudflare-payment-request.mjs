/**
 * Merchant payment-request submission migrated from Firebase callable code.
 * This only records a request for manual verification; it never confirms
 * payment or activates a subscription.
 */
import {
  authenticateFirebaseRequest,
  beginFirestoreTransaction,
  commitFirestoreTransaction,
  firestoreDocumentRequest
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const PROVIDERS = Object.freeze({
  "Orange Money": {
    GNF: ["COMPTIVA_ORANGE_MONEY_NUMBER", "COMPTIVA_ORANGE_MONEY_NAME"],
    XOF: ["COMPTIVA_ORANGE_MONEY_XOF_NUMBER", "COMPTIVA_ORANGE_MONEY_XOF_NAME"]
  },
  "MTN MoMo": {
    GNF: ["COMPTIVA_MTN_MONEY_NUMBER", "COMPTIVA_MTN_MONEY_NAME"],
    XOF: ["COMPTIVA_MTN_MONEY_XOF_NUMBER", "COMPTIVA_MTN_MONEY_XOF_NAME"]
  }
});

function isValidPhone(value) {
  return typeof value === "string" && /^[+0-9][0-9 ()-]{5,23}$/.test(value) && value.replace(/\D/g, "").length >= 6;
}

function isProviderConfigured(method, currency, env) {
  const keys = PROVIDERS[method] && PROVIDERS[method][currency];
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
  const readDocument = dependencies.readDocument || defaultReadDocument;
  const hash = dependencies.sha256 || sha256;

  return async function handle(request, env) {
    if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
    if (!isSupportedComptivaEnvironment(env)) {
      return json({ error: "Service de paiement indisponible pour cet environnement." }, 503);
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
    if (!business || business.length > 80 || phone.length > 30 ||
        !reference || reference.length > 80 || !Object.prototype.hasOwnProperty.call(PROVIDERS, method) ||
        Object.keys(body).some(key => !["business", "phone", "reference", "method"].includes(key))) {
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

    // Subscription currency follows the merchant's saved profile, never a client-supplied country or amount.
    // GNF is 75,000 per 30 days; XOF is 5,200 FCFA per 30 days.
    // Legacy profiles without a currency remain GNF.
    let merchantData;
    try {
      merchantData = await readDocument(env, "users/" + merchant.uid + "/comptivaData/main");
    } catch (_) {
      return json({ error: "Profil du commerce indisponible. Réessaie après synchronisation." }, 503);
    }
    const merchantDb = merchantData && merchantData.db && typeof merchantData.db === "object"
      ? merchantData.db : null;
    const profile = merchantDb && merchantDb.profile && typeof merchantDb.profile === "object"
      ? merchantDb.profile : null;
    const hasCurrencyField = !!profile && Object.prototype.hasOwnProperty.call(profile, "currency");
    const hasLegacyData = !!merchantDb && [
      "sales", "debts", "payments", "purchases", "expenses", "saleReturns",
      "supplierReturns", "customerCredits", "financialOperations", "products"
    ].some(key => Array.isArray(merchantDb[key]) && merchantDb[key].length > 0);
    if (hasCurrencyField && !["GNF", "XOF"].includes(profile.currency)) {
      return json({ error: "La devise enregistrée dans le profil est invalide. Choisis GNF ou FCFA." }, 409);
    }
    const currency = hasCurrencyField ? profile.currency : hasLegacyData ? "GNF" : "";
    if (!currency) {
      return json({ error: "Choisis d'abord la devise de ton commerce dans ton profil (GNF ou FCFA)." }, 409);
    }
    const amount = currency === "XOF" ? 5200 : 75000;

    // Never direct an XOF merchant to a GNF-only beneficiary account.
    if (!isProviderConfigured(method, currency, env)) {
      return json({ error: "Moyen de paiement non configuré pour la devise " + (currency === "XOF" ? "FCFA (XOF)" : "GNF") + "." }, 409);
    }

    const normalizedReference = reference.toLocaleLowerCase("en-US");
    const referenceHash = await hash(normalizedReference);
    const requestId = await hash(merchant.uid + ":" + referenceHash);
    const dedupePath = "merchantPaymentRequestRefs/" + merchant.uid + "/references/" + referenceHash;
    const requestPath = "merchantPaymentRequests/" + requestId;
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
      status: { stringValue: "pending_manual_verification" },
      paymentConfirmed: { booleanValue: false }
    };

    try {
      const transaction = await beginTransaction(env);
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
          type: "create",
          path: "userNotifications/" + CREATOR_UID + "/items/payment_request_" + requestId,
          fields: {
            type: { stringValue: "payment" },
            event: { stringValue: "payment_request_submitted" },
            title: { stringValue: "Nouvelle demande de paiement" },
            message: { stringValue: business + " — demande reçue pour " + amount.toLocaleString("fr-FR") + " " + (currency === "XOF" ? "FCFA" : "GNF") + ", en attente de vérification manuelle. Ce n'est pas une confirmation de paiement." },
            status: { stringValue: "unread" },
            merchantUid: { stringValue: merchant.uid },
            requestId: { stringValue: requestId }
          },
          transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
        }
      ]);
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
          return json({
            ok: true, requestId: prior.requestId, duplicate: true,
            status: "pending_manual_verification", paymentConfirmed: false
          }, 200);
        }
      } catch (_) { /* Return a generic failure below; never leak Firestore details. */ }
      return json({ error: "Demande de paiement impossible pour le moment." }, 500);
    }
  };
}

export const handleComptivaPaymentRequest = createComptivaPaymentRequestHandler();
