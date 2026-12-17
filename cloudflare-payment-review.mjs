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
    if (!env || env.COMPTIVA_ENVIRONMENT !== "test" || env.FIREBASE_PROJECT_ID !== "comptiva-test") {
      return json({ error: "Service de validation TEST non configuré." }, 503);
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
      const billingLockPath = "merchantBillingLocks/" + current.merchantUid;
      const billingLockDocument = await getDocument(env, billingLockPath, transaction);
      const billingLock = fields(billingLockDocument);
      if (billingLockDocument && (!billingLock || billingLock.requestId !== requestId)) {
        return json({ error: "Le verrou de facturation ne correspond pas à cette demande." }, 409);
      }
      if (!["pending_manual_verification", "awaiting_provider_confirmation"].includes(current.status)) {
        return json({ error: "Cette demande a déjà été traitée." }, 409);
      }

      let resultingStatus;
      const writes = [];
      const auditId = uuid();
      if (!safeId(auditId)) return json({ error: "Identifiant d'audit invalide." }, 500);

      if (decision === "confirm_manual") {
        const merchantUid = current.merchantUid;
        const expectedAmount = current.currency === "XOF" ? 5000 : current.currency === "GNF" ? 75000 : null;
        if (!safeId(merchantUid) || expectedAmount === null || current.amount !== expectedAmount ||
            !["Orange Money", "MTN MoMo"].includes(current.method)) {
          return json({ error: "La devise ou le montant de cette demande ne correspond pas au tarif COMPTIVA." }, 409);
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
        const existingPaidUntilValue = subscription && subscription.paidUntil;
        const existingPaidUntil = typeof existingPaidUntilValue === "number"
          ? existingPaidUntilValue
          : typeof existingPaidUntilValue === "string" ? Date.parse(existingPaidUntilValue) : 0;
        const safeExistingPaidUntil = Number.isFinite(existingPaidUntil) ? existingPaidUntil : 0;
        const paidUntil = Math.max(currentTime, safeExistingPaidUntil) + 30 * DAY_MS;
        const subscriptionFields = {
          uid: stringValue(merchantUid),
          status: stringValue("paid"),
          paidUntil: timestampValue(paidUntil),
          lastPaymentMethod: stringValue(current.method),
          lastPaymentRequestId: stringValue(requestId),
          lastPaymentReference: stringValue(current.reference || ""),
          lastPaymentAmount: integerValue(current.amount),
          lastPaymentCurrency: stringValue(current.currency),
          billingCurrency: stringValue(current.currency),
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
      if (decision === "confirm_manual" || decision === "reject") {
        if (billingLockDocument) writes.push({ type: "delete", path: billingLockPath });
      } else if (billingLockDocument) {
        writes.push({ type: "update", path: billingLockPath,
          fields: { status: stringValue("awaiting_provider_confirmation") },
          updateMask: ["status"],
          transforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }] });
      }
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
          reviewNote: stringValue(note)
        },
        transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
      });

      const merchantUidForNotice = current.merchantUid;
      if (safeId(merchantUidForNotice)) {
        const notice = decision === "confirm_manual"
          ? { event: "payment_verified", title: "Paiement vérifié", message: "Votre paiement de " + current.amount.toLocaleString("fr-FR") + " " + (current.currency === "XOF" ? "FCFA" : "GNF") + " a été vérifié manuellement. Votre abonnement COMPTIVA est activé pour 30 jours." }
          : decision === "reject"
            ? { event: "payment_rejected", title: "Demande de paiement refusée", message: "Votre demande de paiement a été refusée après vérification. Consultez le motif dans votre espace COMPTIVA." }
            : { event: "payment_review_pending", title: "Vérification complémentaire", message: "Votre demande nécessite une vérification complémentaire. Votre abonnement n’est pas activé pour le moment." };
        writes.push({
          type: "create",
          path: "userNotifications/" + merchantUidForNotice + "/items/payment_review_" + requestId,
          fields: {
            type: stringValue("payment"), event: stringValue(notice.event),
            title: stringValue(notice.title), message: stringValue(notice.message),
            status: stringValue("unread"), relatedId: stringValue(requestId)
          },
          transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
        });
      }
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
