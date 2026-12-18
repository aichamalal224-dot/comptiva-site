/**
 * Creator-only independent manual merchant subscription activation.
 * The Creator attests to an actually received payment; this endpoint never initiates a transfer.
 */
import {
  authenticateFirebaseRequest,
  beginFirestoreTransaction,
  getFirestoreDocumentInTransaction,
  commitFirestoreTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const CREATOR_EMAIL = "mamadoumalald214@gmail.com";
const DAY_MS = 24 * 60 * 60 * 1000;

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
function safeId(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value); }
function fields(document) { return document && document.fields ? decodeFields(document.fields) : null; }
function s(value) { return { stringValue: String(value) }; }
function i(value) { return { integerValue: String(value) }; }
function ts(value) { return { timestampValue: new Date(value).toISOString() }; }
function creator(principal) {
  if (!principal || !safeId(principal.uid) || !principal.claims || principal.claims.sub !== principal.uid) return false;
  const email = typeof principal.claims.email === "string" ? principal.claims.email.trim().toLowerCase() : "";
  return principal.uid === CREATOR_UID ||
    (principal.claims.email_verified === true && email === CREATOR_EMAIL);
}
async function hashReference(reference) {
  const bytes = new TextEncoder().encode(reference.toLocaleLowerCase("en-US"));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function createComptivaManualSubscriptionActivationHandler(dependencies = {}) {
  const authenticate = dependencies.authenticate || authenticateFirebaseRequest;
  const begin = dependencies.beginTransaction || beginFirestoreTransaction;
  const get = dependencies.getDocument || getFirestoreDocumentInTransaction;
  const commit = dependencies.commitTransaction || commitFirestoreTransaction;
  const rollback = dependencies.rollbackTransaction || rollbackFirestoreTransaction;
  const now = dependencies.now || (() => Date.now());
  const uuid = dependencies.uuid || (() => crypto.randomUUID());

  return async function handle(request, env) {
    if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
    if (!isSupportedComptivaEnvironment(env)) return json({ error: "Service d'activation indisponible pour cet environnement." }, 503);
    let body;
    try {
      const raw = await request.text();
      if (raw.length > 4096) return json({ error: "Demande trop volumineuse." }, 413);
      body = JSON.parse(raw);
    } catch (_) { return json({ error: "Format de demande invalide." }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["merchantUid", "method", "reference", "note"].includes(key))) {
      return json({ error: "Informations d'activation invalides." }, 400);
    }
    const merchantUid = body.merchantUid;
    const method = typeof body.method === "string" ? body.method.trim() : "";
    const reference = typeof body.reference === "string" ? body.reference.trim() : "";
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (!safeId(merchantUid) || !["Orange Money", "MTN MoMo"].includes(method) ||
        !reference || reference.length > 80 || !note || note.length > 500) {
      return json({ error: "Commerçant, moyen, référence et note de vérification obligatoires." }, 400);
    }
    let principal;
    try { principal = await authenticate(request, env.FIREBASE_PROJECT_ID); }
    catch (_) { return json({ error: "Authentification requise." }, 401); }
    if (!creator(principal)) return json({ error: "Réservé au compte Créateur COMPTIVA." }, 403);

    let transaction = null, committed = false;
    try {
      const referenceHash = await hashReference(reference);
      transaction = await begin(env);
      const [directoryDocument, subscriptionDocument, referenceDocument, merchantDataDocument] = await Promise.all([
        get(env, "merchantDirectory/" + merchantUid, transaction),
        get(env, "merchantSubscriptions/" + merchantUid, transaction),
        get(env, "creatorManualPaymentRefs/" + referenceHash, transaction),
        get(env, "users/" + merchantUid + "/comptivaData/main", transaction)
      ]);
      const directory = fields(directoryDocument);
      if (!directory || directory.uid !== merchantUid) return json({ error: "Commerçant absent du répertoire sécurisé." }, 404);
      if (referenceDocument) return json({ error: "Cette référence de paiement a déjà été utilisée. Vérifiez l'historique." }, 409);
      const current = fields(subscriptionDocument) || {};
      if (subscriptionDocument && current.uid !== merchantUid) return json({ error: "Fiche d'abonnement incohérente." }, 409);
      const merchantData = fields(merchantDataDocument);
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
        return json({ error: "La devise du profil commerçant est invalide." }, 409);
      }
      const paymentCurrency = hasCurrencyField ? profile.currency : hasLegacyData ? "GNF" : "";
      if (!paymentCurrency) {
        return json({ error: "Le commerçant doit choisir GNF ou FCFA dans son profil avant l'activation." }, 409);
      }
      const paymentAmount = paymentCurrency === "XOF" ? 5200 : 75000;
      const currentTime = now();
      if (!Number.isFinite(currentTime)) return json({ error: "Horloge serveur indisponible." }, 500);
      const currentPaidUntil = Number.isFinite(current.paidUntil) ? current.paidUntil : 0;
      if (["active", "paid"].includes(String(current.status || "").toLowerCase()) && currentPaidUntil > currentTime) {
        return json({ error: "Un abonnement payé est déjà actif. Aucun renouvellement supplémentaire n'a été appliqué." }, 409);
      }
      const auditId = uuid();
      if (!safeId(auditId)) return json({ error: "Identifiant d'audit invalide." }, 500);
      const paidUntil = Math.max(currentTime, currentPaidUntil) + 30 * DAY_MS;
      const subscriptionFields = {
        uid: s(merchantUid), status: s("paid"), paidUntil: ts(paidUntil),
        lastPaymentMethod: s(method), lastPaymentReference: s(reference),
        lastPaymentAmount: i(paymentAmount), lastPaymentCurrency: s(paymentCurrency),
        lastPaymentConfirmedBy: s(principal.uid), activationMode: s("manual_creator")
      };
      const writes = [{
        type: subscriptionDocument ? "update" : "create",
        path: "merchantSubscriptions/" + merchantUid,
        fields: subscriptionFields,
        ...(subscriptionDocument ? { updateMask: Object.keys(subscriptionFields), deleteFields: ["trialStart", "trialEnd"] } : {}),
        transforms: [
          { fieldPath: "lastPaymentConfirmedAt", setToServerValue: "REQUEST_TIME" },
          { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
          ...(!subscriptionDocument ? [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] : [])
        ]
      }, {
        type: "create", path: "creatorManualPaymentRefs/" + referenceHash,
        fields: { merchantUid: s(merchantUid), reference: s(reference), paymentMethod: s(method),
          paymentAmount: i(paymentAmount), paymentCurrency: s(paymentCurrency), actorUid: s(principal.uid) },
        transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
      }, {
        type: "create", path: "creatorAuditLog/" + auditId,
        fields: { action: s("merchant_subscription_manually_activated"), merchantUid: s(merchantUid),
          actorUid: s(principal.uid), paymentMethod: s(method), paymentReference: s(reference),
          paymentAmount: i(paymentAmount), paymentCurrency: s(paymentCurrency), durationDays: i(30),
          verificationNote: s(note), previousStatus: s(current.status || "none"), resultingStatus: s("paid") },
        transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
      }, {
        type: "create", path: "userNotifications/" + merchantUid + "/items/subscription_activated_" + auditId,
        fields: {
          type: s("subscription"), event: s("subscription_activated"),
          title: s("Abonnement COMPTIVA activé"),
          message: s("Votre paiement de " + paymentAmount.toLocaleString("fr-FR") + " " +
            (paymentCurrency === "XOF" ? "FCFA" : "GNF") +
            " a été vérifié manuellement. Votre abonnement est activé pour 30 jours."),
          status: s("unread"), merchantUid: s(merchantUid), durationDays: i(30)
        },
        transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
      }];
      await commit(env, transaction, writes);
      committed = true;
      return json({ ok: true, status: "paid", subscriptionActivated: true, merchantConnectionActivated: true, durationDays: 30 }, 200);
    } catch (_) {
      return json({ error: "Activation manuelle impossible pour le moment." }, 500);
    } finally {
      if (transaction && !committed) {
        try { await rollback(env, transaction); } catch (_) { /* Transaction expires server-side if rollback is unavailable. */ }
      }
    }
  };
}
export const handleComptivaManualSubscriptionActivation = createComptivaManualSubscriptionActivationHandler();
