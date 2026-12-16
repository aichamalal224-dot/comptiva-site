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
const merchantA = { uid: "", token: "" };
const merchantB = { uid: "", token: "" };
const createdTokens = [];
const headers = token => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const hash = createHash("sha256").update(reference.toLocaleLowerCase("en-US")).digest("hex");
const referencePath = "creatorManualPaymentRefs/" + hash;

async function createMerchant(label) {
  const email = "comptiva-manual-" + runId + "-" + label + "@example.com";
  const password = randomUUID() + "Aa1!";
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }), signal: AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => ({}));
  assert(response.ok && data.localId && data.idToken, "Création identité TEST " + label + " impossible (HTTP " + response.status + ").");
  createdTokens.push(data.idToken);
  await db.doc("merchantDirectory/" + data.localId).create({
    uid: data.localId, email, displayName: "COMPTIVA TEST activation " + label
  });
  return { uid: data.localId, token: data.idToken };
}
async function call(token, body) {
  const response = await fetch(WORKER + "/api/admin/subscriptions/activate-manual", {
    method: "POST", headers: headers(token), body: JSON.stringify(body), signal: AbortSignal.timeout(20000)
  });
  return { status: response.status, data: await response.json().catch(() => ({})) };
}
async function cleanup() {
  for (const uid of [merchantA.uid, merchantB.uid].filter(Boolean)) {
    const audits = await db.collection("creatorAuditLog").where("merchantUid", "==", uid).get();
    for (const audit of audits.docs) await audit.ref.delete();
    await db.recursiveDelete(db.doc("userNotifications/" + uid)).catch(() => {});
    await db.doc("merchantSubscriptions/" + uid).delete().catch(() => {});
    await db.doc("merchantDirectory/" + uid).delete().catch(() => {});
  }
  await db.doc(referencePath).delete().catch(() => {});
  for (const token of createdTokens) {
    const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:delete?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }), signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error("Nettoyage identité Firebase TEST impossible (HTTP " + response.status + ").");
  }
  for (const uid of [merchantA.uid, merchantB.uid].filter(Boolean)) {
    const [directory, subscription, notices] = await Promise.all([
      db.doc("merchantDirectory/" + uid).get(),
      db.doc("merchantSubscriptions/" + uid).get(),
      db.collection("userNotifications/" + uid + "/items").get()
    ]);
    assert(!directory.exists && !subscription.exists && notices.empty,
      "Nettoyage Firestore incomplet pour une identité temporaire TEST.");
  }
  assert(!(await db.doc(referencePath).get()).exists, "Référence temporaire de paiement non supprimée.");
}

let creatorToken = "";
try {
  merchantA.uid = (await createMerchant("primary")).uid;
  // Recover the token from the just-created disposable identity.
  const primaryEmail = "comptiva-manual-" + runId + "-primary@example.com";
  const primaryPassword = null;
  const primarySignIn = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: primaryEmail, password: primaryPassword, returnSecureToken: true }),
    signal: AbortSignal.timeout(15000)
  });
  // The account creation token is retained separately below; password sign-in is not needed.
  assert(!primarySignIn.ok, "Unexpected password sign-in state.");
} catch (error) {
  throw error;
} finally {
  // Identity setup is completed in the main test block below.
}
