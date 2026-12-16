import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";

const PROJECT = "comptiva-test";
const WORKER = process.env.COMPTIVA_TEST_WORKER_URL || "https://comptiva-business-test.aichamalal224.workers.dev";
const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_COMPTIVA_TEST;
if (process.env.FIREBASE_PROJECT_ID !== PROJECT || !serviceAccountJson) {
  throw new Error("Identifiants Firebase TEST absents ou projet incorrect.");
}
const serviceAccount = JSON.parse(serviceAccountJson);
if (serviceAccount.project_id !== PROJECT ||
    !String(serviceAccount.client_email || "").endsWith("@comptiva-test.iam.gserviceaccount.com")) {
  throw new Error("Le compte de service ne correspond pas à Firebase TEST.");
}
const app = getApps()[0] || initializeApp({ credential: cert(serviceAccount), projectId: PROJECT });
const db = getFirestore(app);
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const apiKey = html.match(/apiKey\s*:\s*['"]([^'"]+)['"]/)?.[1];
if (!apiKey) throw new Error("Clé Web publique Firebase TEST introuvable.");
const runId = randomUUID().replace(/-/g, "");
const reference = "TEST-CREATOR-" + runId;
const referencePath = "creatorManualPaymentRefs/" +
  createHash("sha256").update(reference.toLocaleLowerCase("en-US")).digest("hex");
const createdTokens = [];
const merchants = [];
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const headers = token => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" });

async function createMerchant(label) {
  const email = "comptiva-manual-" + runId + "-" + label + "@example.com";
  const password = randomUUID() + "Aa1!";
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }), signal: AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => ({}));
  assert(response.ok && data.localId && data.idToken,
    "Création identité TEST " + label + " impossible (HTTP " + response.status + ").");
  createdTokens.push(data.idToken);
  const merchant = { uid: data.localId, token: data.idToken };
  merchants.push(merchant);
  await db.doc("merchantDirectory/" + merchant.uid).create({
    uid: merchant.uid, email, displayName: "COMPTIVA TEST activation " + label
  });
  return merchant;
}
async function call(token, body) {
  const response = await fetch(WORKER + "/api/admin/subscriptions/activate-manual", {
    method: "POST", headers: headers(token), body: JSON.stringify(body), signal: AbortSignal.timeout(20000)
  });
  return { status: response.status, data: await response.json().catch(() => ({})) };
}
async function readAudit(token) {
  const response = await fetch(WORKER + "/api/admin/audit-log", {
    method: "GET", headers: token ? headers(token) : { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(20000)
  });
  return { status: response.status, data: await response.json().catch(() => ({})) };
}
async function cleanup() {
  for (const merchant of merchants) {
    const audits = await db.collection("creatorAuditLog").where("merchantUid", "==", merchant.uid).get();
    for (const audit of audits.docs) await audit.ref.delete();
    await db.recursiveDelete(db.doc("userNotifications/" + merchant.uid)).catch(() => {});
    await db.doc("merchantSubscriptions/" + merchant.uid).delete().catch(() => {});
    await db.doc("merchantDirectory/" + merchant.uid).delete().catch(() => {});
  }
  await db.doc(referencePath).delete().catch(() => {});
  for (const token of createdTokens) {
    const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:delete?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }), signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error("Nettoyage identité Firebase TEST impossible (HTTP " + response.status + ").");
  }
  for (const merchant of merchants) {
    const [directory, subscription, notices] = await Promise.all([
      db.doc("merchantDirectory/" + merchant.uid).get(),
      db.doc("merchantSubscriptions/" + merchant.uid).get(),
      db.collection("userNotifications/" + merchant.uid + "/items").get()
    ]);
    assert(!directory.exists && !subscription.exists && notices.empty,
      "Nettoyage Firestore incomplet pour une identité temporaire TEST.");
  }
  assert(!(await db.doc(referencePath).get()).exists, "Référence temporaire de paiement non supprimée.");
}

let passed = 0;
try {
  // Match the established live TEST flow: mint a custom token for the configured Creator UID
  // without requiring Firebase Auth user-read permission on the deployment service account.
  const creatorCustomToken = await getAuth(app).createCustomToken(CREATOR_UID);
  const signIn = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: creatorCustomToken, returnSecureToken: true }), signal: AbortSignal.timeout(20000)
  });
  const creatorAuth = await signIn.json().catch(() => ({}));
  assert(signIn.ok && typeof creatorAuth.idToken === "string", "Jeton ID Firebase Créateur TEST impossible.");
  const verified = await getAuth(app).verifyIdToken(creatorAuth.idToken);
  assert(verified.uid === CREATOR_UID, "UID Créateur TEST non vérifié cryptographiquement.");
  const creatorToken = creatorAuth.idToken;
  console.log("PASS — identité Créateur TEST vérifiée par Firebase Admin.");

  const primary = await createMerchant("primary");
  const duplicateTarget = await createMerchant("duplicate");
  await db.doc("merchantSubscriptions/" + primary.uid).create({
    uid: primary.uid, status: "trial",
    trialStart: Timestamp.now(),
    trialEnd: Timestamp.fromMillis(Date.now() + 14 * 86400000)
  });

  const payload = {
    merchantUid: primary.uid, method: "Orange Money", reference,
    note: "Référence synthétique réservée au test automatisé TEST ; aucun paiement réel."
  };
  const denied = await call(primary.token, payload);
  assert(denied.status === 403, "Un compte commerçant a pu appeler l'activation manuelle (HTTP " + denied.status + ").");
  assert(!(await db.doc(referencePath).get()).exists &&
    (await db.doc("merchantSubscriptions/" + primary.uid).get()).data().status === "trial",
    "La tentative commerçant refusée a modifié Firestore.");
  passed++;
  console.log("PASS — compte commerçant refusé sans écriture Firestore.");

  const activated = await call(creatorToken, payload);
  assert(activated.status === 200 && activated.data.ok === true &&
    activated.data.status === "paid" && activated.data.subscriptionActivated === true &&
    activated.data.merchantConnectionActivated === true && activated.data.durationDays === 30,
    "Activation directe Créateur refusée (HTTP " + activated.status + "): " + JSON.stringify(activated.data));
  const [subscription, refDoc, audits, notification] = await Promise.all([
    db.doc("merchantSubscriptions/" + primary.uid).get(),
    db.doc(referencePath).get(),
    db.collection("creatorAuditLog").where("merchantUid", "==", primary.uid).get()
  ]);
  assert(subscription.exists && subscription.data().status === "paid" &&
    subscription.data().activationMode === "manual_creator" &&
    subscription.data().lastPaymentReference === reference &&
    subscription.data().lastPaymentAmount === 75000 &&
    subscription.data().lastPaymentCurrency === "GNF" &&
    subscription.data().lastPaymentConfirmedBy === CREATOR_UID &&
    subscription.data().paidUntil.toMillis() >= Date.now() + 29 * 86400000,
    "Abonnement activé incorrect ou non confirmé dans Firestore.");
  assert(refDoc.exists && refDoc.data().merchantUid === primary.uid &&
    refDoc.data().reference === reference && refDoc.data().actorUid === CREATOR_UID,
    "Registre anti-doublon de référence absent ou incohérent.");
  assert(audits.docs.some(doc => doc.data().action === "merchant_subscription_manually_activated" &&
    doc.data().actorUid === CREATOR_UID && doc.data().paymentReference === reference &&
    doc.data().verificationNote === payload.note),
    "Journal d'audit Créateur absent ou incomplet.");
  const notices = await db.collection("userNotifications/" + primary.uid + "/items").get();
  assert(notices.docs.some(doc => doc.data().event === "subscription_activated" &&
    doc.data().status === "unread" && doc.data().merchantUid === primary.uid),
    "Notification d'activation absente.");
  passed++;
  console.log("PASS — activation directe, abonnement 30 jours, référence, audit et notification vérifiés dans Firestore.");

  const unauthAudit = await readAudit(null);
  assert(unauthAudit.status === 401, "Audit without authentication was not denied (HTTP " + unauthAudit.status + ").");
  const merchantAudit = await readAudit(primary.token);
  assert(merchantAudit.status === 403, "Merchant was able to read Creator audit (HTTP " + merchantAudit.status + ").");
  const creatorAudit = await readAudit(creatorToken);
  assert(creatorAudit.status === 200 && creatorAudit.data.ok === true &&
    creatorAudit.data.entries.some(entry => entry.merchantUid === primary.uid && entry.paymentReference === reference),
    "Creator cannot read the audit entry written in Firestore: " + JSON.stringify(creatorAudit.data));
  passed++;
  console.log("PASS — live audit route: unauthenticated 401, merchant 403, Creator 200 with Firestore entry.");

  const duplicate = await call(creatorToken, {
    ...payload, merchantUid: duplicateTarget.uid,
    note: "Test anti-doublon : même référence réutilisée sur un autre commerçant."
  });
  assert(duplicate.status === 409, "Une référence déjà utilisée a été acceptée (HTTP " + duplicate.status + ").");
  const duplicateSubscription = await db.doc("merchantSubscriptions/" + duplicateTarget.uid).get();
  assert(!duplicateSubscription.exists, "La tentative avec référence dupliquée a créé un abonnement.");
  passed++;
  console.log("PASS — référence de paiement réutilisée refusée, sans création d'abonnement.");

  console.log("BILAN ACTIVATION + AUDIT TEST : " + passed + "/4 contrôles d'intégration réussis.");
} finally {
  await cleanup();
  console.log("NETTOYAGE TEST : comptes Auth, répertoire, abonnements, notifications, audits et référence temporaires supprimés.");
}
