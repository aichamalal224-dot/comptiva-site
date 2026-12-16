/**
 * Daily subscription reminders for isolated COMPTIVA TEST and PRODUCTION Workers.
 * Mirrors Firebase's 7/3/1-day and expired notification rules.
 * Uses deterministic notification IDs and Firestore transactions for idempotency.
 */
import {
  firestoreCollectionQuery, beginFirestoreTransaction,
  getFirestoreDocumentInTransaction, commitFirestoreTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const DAY_MS = 86400000;
const safeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const decode = doc => doc?.fields ? decodeFields(doc.fields) : null;
const str = stringValue => ({ stringValue });
const int = integerValue => ({ integerValue: String(integerValue) });

function timestampMillis(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

export function buildComptivaSubscriptionReminderEvents(subscription, now = Date.now()) {
  if (!subscription || typeof subscription !== "object" || !Number.isFinite(now)) return [];
  const trial = subscription.status === "trial";
  const paid = subscription.status === "active" || subscription.status === "paid";
  const expired = subscription.status === "expired";
  if (!trial && !paid && !expired) return [];
  const expiryValue = trial ? subscription.trialEnd
    : paid ? subscription.paidUntil
      : (subscription.trialEnd || subscription.paidUntil);
  const expiryMillis = timestampMillis(expiryValue);
  if (!expiryMillis) return [];
  const daysRemaining = Math.ceil((expiryMillis - now) / DAY_MS);
  if (expired || expiryMillis <= now) return [{
    id: "subscription_expired_" + expiryMillis,
    type: "expired",
    expiryMillis,
    title: "Abonnement COMPTIVA expiré",
    message: "Votre abonnement a expiré. Les nouvelles opérations restent bloquées jusqu’au renouvellement."
  }];
  if (![7, 3, 1].includes(daysRemaining)) return [];
  const label = daysRemaining === 1 ? "demain" : "dans " + daysRemaining + " jours";
  return [{
    id: "subscription_expiring_" + daysRemaining + "_" + expiryMillis,
    type: "expiring",
    expiryMillis,
    title: "Renouvellement de votre abonnement",
    message: "Votre abonnement COMPTIVA expire " + label + ". Pensez à le renouveler à temps."
  }];
}

export function createComptivaSubscriptionReminderProcessor(deps = {}) {
  const query = deps.query || firestoreCollectionQuery;
  const begin = deps.begin || beginFirestoreTransaction;
  const get = deps.get || getFirestoreDocumentInTransaction;
  const commit = deps.commit || commitFirestoreTransaction;
  const rollback = deps.rollback || rollbackFirestoreTransaction;
  const now = deps.now || (() => Date.now());

  return async function process(env) {
    const validTest = env?.COMPTIVA_ENVIRONMENT === "test" && env?.FIREBASE_PROJECT_ID === "comptiva-test";
    const validProduction = env?.COMPTIVA_ENVIRONMENT === "production" && env?.FIREBASE_PROJECT_ID === "comptiva-6c3cb";
    if (!validTest && !validProduction) {
      throw new Error("Configuration de rappels COMPTIVA invalide ou environnement non pris en charge.");
    }
    let pageToken;
    let scanned = 0;
    let created = 0;
    do {
      const page = await query(env, "merchantSubscriptions", {
        limit: 100, pagination: true, ...(pageToken ? { pageToken } : {})
      });
      const scopedUids = validTest && typeof env.COMPTIVA_REMINDER_UIDS === "string"
        ? new Set(env.COMPTIVA_REMINDER_UIDS.split(",").map(value => value.trim()).filter(safeId))
        : null;
      for (const doc of page) {
        const uid = typeof doc?.name === "string" ? doc.name.split("/").pop() : "";
        if (!safeId(uid) || uid === CREATOR_UID || (scopedUids && !scopedUids.has(uid))) continue;
        const events = buildComptivaSubscriptionReminderEvents(decode(doc) || {}, now());
        for (const event of events) {
          const path = "userNotifications/" + uid + "/items/" + event.id;
          const tx = await begin(env);
          let committed = false;
          try {
            const existing = await get(env, path, tx);
            if (existing) {
              await rollback(env, tx);
              committed = true;
              continue;
            }
            await commit(env, tx, [{
              type: "create",
              path,
              fields: {
                type: str("subscription"),
                event: str(event.type),
                title: str(event.title),
                message: str(event.message),
                status: str("unread"),
                subscriptionExpiry: { timestampValue: new Date(event.expiryMillis).toISOString() }
              },
              transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
            }]);
            committed = true;
            created++;
          } finally {
            if (!committed) {
              try { await rollback(env, tx); } catch (_) {}
            }
          }
        }
        scanned++;
      }
      pageToken = page.nextPageToken || null;
    } while (pageToken);
    return { scanned, created };
  };
}

export const processComptivaSubscriptionReminders = createComptivaSubscriptionReminderProcessor();
