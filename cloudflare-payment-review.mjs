/**
 * Creator-only manual payment review migrated to Cloudflare TEST.
 * Confirmation and subscription activation are one Firestore transaction.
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
function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
function creator(principal) {
  if (!principal || !safeId(principal.uid) || !principal.claims ||
      principal.claims.sub !== principal.uid) return false;
  const email = typeof principal.claims.email === "string"
    ? principal.claims.email.trim().toLowerCase() : "";
  return principal.uid === CREATOR_UID ||
    (principal.claims.email_verified === true && email === CREATOR_EMAIL);
}
function fields(document) {
  return document && document.fields ? decodeFields(document.fields) : null;
}
function stringValue(value) { return { stringValue: String(value) }; }
function integerValue(value) { return { integerValue: String(value) }; }
function booleanValue(value) { return { booleanValue: !!value }; }
function timestampValue(value) { return { timestampValue: new Date(value).toISOString() }; }

export function createComptivaPaymentReviewHandler(dependencies = {}) {
  const authenticate = dependencies.authenticate || authenticateFirebaseRequest;
  const beginTransaction = dependencies.beginTransaction || beginFirestoreTransaction;
  const getDocument = dependencies.getDocument || getFirestoreDocumentInTransaction;
  const commitTransaction = dependencies.commitTransaction || commitFirestoreTransaction;
  const rollbackTransaction = dependencies.rollbackTransaction || rollbackFirestoreTransaction;
  const now = dependencies.now || (() => Date.now());
  const uuid = dependencies.uuid || (() => crypto.randomUUID());

  return async function handle(request, env) {
    if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
    if (!isSupportedComptivaEnvironment(env)) {
      return json({ error: "Service de validation indisponible pour cet environnement." }, 503);
    }
    let body;
    try {
      const raw = await request.text();
      if (raw.length > 4096) return json({ error: "Demande trop volumineuse." }, 413);
      body = JSON.parse(raw);
    } catch (_) {
      return json({ error: "Format de demande invalide." }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["requestId", "decision", "note"].includes(key))) {
      return json({ error: "Informations de validation invalides." }, 400);
    }
    const requestId = body.requestId;
    const decision = body.decision;
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (!safeId(requestId) ||
        !["reject", "verify_with_provider", "confirm_manual"].includes(decision) ||
        note.length > 500 || (decision === "confirm_manual" && !note)) {
      return json({ error: "Décision ou référence de demande invalide." }, 400);
    }

    let principal;
    try { principal = await authenticate(request, env.FIREBASE_PROJECT_ID); }
    catch (_) { return json({ error: "Authentification requise." }, 401); }
    if (!creator(principal)) return json({ error: "Réservé au compte Créateur COMPTIVA." }, 403);

    const requestPath = "merchantPaymentRequests/" + requestId;
    let transaction = null;
    let committed = false;
    try {
      transaction = await beginTransaction(env);
      const requestDocument = await getDocument(env, requestPath, transaction);
      const current = fields(requestDocument);
      if (!current) return json({ error: "Demande de paiement introuvable." }, 404);
      if (!safeId(current.merchantUid)) return json({ error: "Compte commerçant associé invalide." }, 409);
      if (!["pending_manual_verification", "awaiting_provider_confirmation"].includes(current.status)) {
        return json({ error: "Cette demande a déjà été traitée." }, 409);
      }

      let resultingStatus;
      const writes = [];
      const auditId = uuid();
      if (!safeId(auditId)) return json({ error: "Identifiant d'audit invalide." }, 500);

      if (decision === "confirm_manual") {
        const merchantUid = current.merchantUid;
        const validSubscriptionPrice =
          (current.currency === "GNF" && current.amount === 75000) ||
          (current.currency === "XOF" && current.amount === 5200);
        if (!safeId(merchantUid) || !validSubscriptionPrice ||
            !["Orange Money", "MTN MoMo"].includes(current.method)) {
          return json({ error: "Le montant ou la devise de cette demande d'abonnement est invalide." }, 409);
        }
        const directoryDocument = await getDocument(env, "merchantDirectory/" + merchantUid, transaction);
        const directory = fields(directoryDocument);
        if (!directory || directory.uid !== merchantUid) {
          return json({ error: "Compte commerçant associé introuvable." }, 409);
        }
        const subscriptionDocument = await getDocument(env, "merchantSubscriptions/" + merchantUid, transaction);
        const subscription = fields(subscriptionDocument);
        if (subscriptionDocument && (!subscription || subscription.uid !== merchantUid)) {
          return json({ error: "Fiche d'abonnement incohérente." }, 409);
        }
        const currentTime = now();
        if (!Number.isFinite(currentTime)) return json({ error: "Horloge serveur indisponible." }, 500);
        const existingPaidUntil = subscription && Number.isFinite(subscription.paidUntil) ? subscription.paidUntil : 0;
        const paidUntil = Math.max(currentTime, existingPaidUntil) + 30 * DAY_MS;
        const subscriptionFields = {
          uid: stringValue(merchantUid),
          status: stringValue("paid"),
          paidUntil: timestampValue(paidUntil),
          lastPaymentMethod: stringValue(current.method),
          lastPaymentRequestId: stringValue(requestId),
          lastPaymentReference: stringValue(current.reference || ""),
          lastPaymentAmount: integerValue(current.amount),
          lastPaymentCurrency: stringValue(current.currency),
          lastPaymentConfirmedBy: stringValue(principal.uid)
        };
        if (subscriptionDocument) {
          writes.push({
            type: "update",
            path: "merchantSubscriptions/" + merchantUid,
            fields: subscriptionFields,
            updateMask: Object.keys(subscriptionFields),
            deleteFields: ["trialStart", "trialEnd"],
            transforms: [
              { fieldPath: "lastPaymentConfirmedAt", setToServerValue: "REQUEST_TIME" },
              { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
            ]
          });
        } else {
          writes.push({
            type: "create",
            path: "merchantSubscriptions/" + merchantUid,
            fields: subscriptionFields,
            transforms: [
              { fieldPath: "lastPaymentConfirmedAt", setToServerValue: "REQUEST_TIME" },
              { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
              { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
            ]
          });
        }
        resultingStatus = "paid";
      } else {
        resultingStatus = decision === "reject" ? "rejected" : "awaiting_provider_confirmation";
      }

      const requestFields = {
        status: stringValue(resultingStatus),
        reviewNote: stringValue(note),
        reviewedBy: stringValue(principal.uid),
        paymentConfirmed: booleanValue(decision === "confirm_manual")
      };
      const requestMask = ["status", "reviewNote", "reviewedBy", "paymentConfirmed"];
      const requestTransforms = [
        { fieldPath: "reviewedAt", setToServerValue: "REQUEST_TIME" },
        { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
      ];
      if (decision === "confirm_manual") {
        requestFields.confirmationMode = stringValue("manual_creator");
        requestMask.push("confirmationMode");
        requestTransforms.push({ fieldPath: "confirmedAt", setToServerValue: "REQUEST_TIME" });
      }
      writes.push({
        type: "update",
        path: requestPath,
        fields: requestFields,
        updateMask: requestMask,
        transforms: requestTransforms
      });
      // Keep the exact verified amount and currency in the immutable Creator audit entry.
      writes.push({
        type: "create",
        path: "creatorAuditLog/" + auditId,
        fields: {
          action: stringValue(decision === "confirm_manual"
            ? "merchant_payment_manually_confirmed_and_subscription_activated"
            : "merchant_payment_request_reviewed"),
          requestId: stringValue(requestId),
          merchantUid: stringValue(current.merchantUid || ""),
          decision: stringValue(decision),
          resultingStatus: stringValue(resultingStatus),
          actorUid: stringValue(principal.uid),
          paymentAmount: integerValue(current.amount),
          paymentCurrency: stringValue(current.currency),
          reviewNote: stringValue(note)
        },
        transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
      });
      const notificationEvent = decision === "confirm_manual"
        ? "payment_verified_subscription_activated"
        : decision === "reject" ? "payment_request_rejected" : "payment_under_review";
      const notificationTitle = decision === "confirm_manual"
        ? "Paiement confirmé — abonnement activé"
        : decision === "reject" ? "Demande de paiement refusée" : "Vérification complémentaire en cours";
      const notificationMessage = decision === "confirm_manual"
        ? "Votre paiement de " + Number(current.amount).toLocaleString("fr-FR") + " " +
          (current.currency === "XOF" ? "FCFA" : "GNF") +
          " a été vérifié manuellement. Votre abonnement COMPTIVA est activé pour 30 jours."
        : decision === "reject"
          ? ("Votre demande de paiement a été refusée." + (note ? " Motif : " + note : ""))
          : "Votre demande a été transmise pour vérification complémentaire. Aucun paiement n'est encore confirmé.";
      writes.push({
        type: "create",
        path: "userNotifications/" + current.merchantUid + "/items/payment_review_" + requestId,
        fields: {
          type: stringValue("payment"), event: stringValue(notificationEvent),
          title: stringValue(notificationTitle), message: stringValue(notificationMessage.slice(0, 180)),
          status: stringValue("unread"), requestId: stringValue(requestId)
        },
        transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
      });

      await commitTransaction(env, transaction, writes);
      committed = true;
      return json({
        ok: true, status: resultingStatus,
        paymentConfirmed: decision === "confirm_manual",
        subscriptionActivated: decision === "confirm_manual"
      }, 200);
    } catch (_) {
      return json({ error: "Validation du paiement impossible pour le moment." }, 500);
    } finally {
      if (transaction && !committed) {
        try { await rollbackTransaction(env, transaction); } catch (_) { /* Transaction expires server-side if rollback is unavailable. */ }
      }
    }
  };
}

export const handleComptivaPaymentReview = createComptivaPaymentReviewHandler();
