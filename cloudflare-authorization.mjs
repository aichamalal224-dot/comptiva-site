/**
 * Cloudflare-side COMPTIVA authorization primitives.
 * Call only with the principal returned by authenticateFirebaseRequest().
 * Firestore REST uses a service account and bypasses Firestore Security Rules;
 * every business operation must enforce authorization before reading/writing.
 */
import { firestoreDocumentRequest } from "./cloudflare-firebase.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const CREATOR_EMAIL = "mamadoumalald214@gmail.com";

function valueOf(value) {
  if (!value || typeof value !== "object") return value;
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("timestampValue" in value) return Date.parse(value.timestampValue);
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(valueOf);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
  return undefined;
}

export function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, valueOf(value)]));
}

function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function activeSubscription(subscription, now) {
  if (!subscription || typeof subscription !== "object") return false;
  if (subscription.status === "trial") return Number.isFinite(subscription.trialEnd) && subscription.trialEnd > now;
  if (subscription.status === "active" || subscription.status === "paid") {
    return Number.isFinite(subscription.paidUntil) && subscription.paidUntil > now;
  }
  return false;
}

export function isComptivaCreatorPrincipal(principal) {
  if (!principal || typeof principal !== "object" || !principal.claims || typeof principal.claims !== "object") return false;
  const email = typeof principal.claims.email === "string"
    ? principal.claims.email.trim().toLowerCase() : "";
  return principal.uid === CREATOR_UID ||
    (principal.claims.email_verified === true && email === CREATOR_EMAIL);
}

function authenticatedUid(principal) {
  if (!principal || typeof principal !== "object" || !safeId(principal.uid) ||
      !principal.claims || typeof principal.claims !== "object" ||
      principal.claims.sub !== principal.uid) {
    throw new Error("Identité Firebase vérifiée requise.");
  }
  if (isComptivaCreatorPrincipal(principal)) {
    throw new Error("Le compte Créateur ne peut pas accéder à l'espace commerçant.");
  }
  return principal.uid;
}

export function createComptivaAuthorizer(env, readDocument = async path => {
  const document = await firestoreDocumentRequest(env, path, { method: "GET" });
  return document && document.fields ? decodeFields(document.fields) : null;
}) {
  async function requireMerchant(principal, options = {}) {
    const uid = authenticatedUid(principal);
    const directory = await readDocument("merchantDirectory/" + uid);
    if (!directory || directory.uid !== uid) throw new Error("Compte commerçant introuvable.");
    if (options.allowExpired !== true) {
      const subscription = await readDocument("merchantSubscriptions/" + uid);
      if (!activeSubscription(subscription, Date.now())) throw new Error("Abonnement commerçant inactif.");
    }
    return Object.freeze({ uid, role: "merchant", directory });
  }

  async function requireOrganizationStore({ principal, orgId, storeId, action }) {
    const uid = authenticatedUid(principal);
    if (!safeId(orgId) || !safeId(storeId) ||
        typeof action !== "string" || !/^[a-z]+:[a-z]+$/.test(action)) {
      throw new Error("Identité, magasin ou permission invalide.");
    }
    const orgPath = "organizations/" + orgId;
    const org = await readDocument(orgPath);
    if (!org || org.status !== "active" || !safeId(org.ownerUid)) {
      throw new Error("Organisation introuvable ou inactive.");
    }
    const subscription = await readDocument("merchantSubscriptions/" + org.ownerUid);
    if (!activeSubscription(subscription, Date.now())) throw new Error("Abonnement du patron inactif.");
    const store = await readDocument(orgPath + "/stores/" + storeId);
    if (!store || store.status !== "active") throw new Error("Magasin introuvable ou inactif.");

    if (uid === org.ownerUid) {
      return Object.freeze({ uid, orgId, storeId, ownerUid: org.ownerUid, role: "owner", org, store });
    }
    const member = await readDocument(orgPath + "/members/" + uid);
    if (!member || member.uid !== uid ||
        (member.organizationId && member.organizationId !== orgId) ||
        member.role !== "seller" || member.status !== "active" ||
        !Array.isArray(member.storeIds) || !member.storeIds.includes(storeId)) {
      throw new Error("Accès à ce magasin refusé.");
    }
    if (!Array.isArray(member.permissions) || !member.permissions.includes(action)) {
      throw new Error("Permission vendeur insuffisante.");
    }
    return Object.freeze({ uid, orgId, storeId, ownerUid: org.ownerUid, role: "seller", member, org, store });
  }

  return Object.freeze({ requireMerchant, requireOrganizationStore });
}
