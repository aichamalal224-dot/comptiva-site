import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import testWorker from "../cloudflare-business-worker-test.mjs";

const PROJECT = "comptiva-test";
const WORKER = process.env.COMPTIVA_TEST_WORKER_URL || "https://comptiva-business-test.aichamalal224.workers.dev";
const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_COMPTIVA_TEST;
if (process.env.FIREBASE_PROJECT_ID !== PROJECT || !serviceAccountJson) {
  throw new Error("Les identifiants du projet Firebase TEST sont absents ou le projet est incorrect.");
}
const serviceAccount = JSON.parse(serviceAccountJson);
if (serviceAccount.project_id !== PROJECT || !String(serviceAccount.client_email || "").endsWith("@comptiva-test.iam.gserviceaccount.com")) {
  throw new Error("Le compte de service ne correspond pas à Firebase TEST.");
}
// Safe diagnostic: expose only the service-account email, never its private key.
console.log("Compte de service Firebase TEST utilisé :", serviceAccount.client_email);
const app = getApps()[0] || initializeApp({ credential: cert(serviceAccount), projectId: PROJECT });
const db = getFirestore(app);
const testWorkerEnv = {
  COMPTIVA_ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: PROJECT,
  FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
  FIREBASE_CURSOR_SECRET: process.env.FIREBASE_CURSOR_SECRET,
  COMPTIVA_ALLOWED_ORIGIN: process.env.COMPTIVA_ALLOWED_ORIGIN
};
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const apiKey = html.match(/apiKey:\s*"([^"]+)"/)?.[1];
if (!apiKey) throw new Error("Clé Web publique Firebase TEST introuvable dans index.html.");

const runId = randomUUID().replace(/-/g, "");
const orgId = "itest_" + runId.slice(0, 20);
const storeId = "store_main";
const secondStoreId = "store_second";
const productId = "product_test";
const clientId = "client_test";
const debtId = "debt_test";
const transferId = "transfer_test";
let ownerUid = "";
let sellerUid = "";
let trialUid = "";
let localTrialUid = "";
const createdAuthTokens = [];
let creatorUid = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const createdPaths = [];
const headers = token => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const report = [];
let ownerToken, sellerToken, trialToken;
let paymentRequestId = "";
let creatorNotificationPath = "";

async function createIdentity(label) {
  const identityEmail = "comptiva-test-" + runId + "-" + label + "@example.com";
  const password = randomUUID() + "Aa1!";
  let response, result = {};
  for (let attempt = 0; attempt < 3; attempt++) {
    response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: identityEmail, password, returnSecureToken: true }), signal: AbortSignal.timeout(20000)
    });
    result = await response.json().catch(() => ({}));
    if (response.ok || ![429, 503].includes(response.status)) break;
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1500 * (2 ** attempt)));
  }
  if (!response.ok || typeof result.idToken !== "string" || typeof result.localId !== "string") {
    const errorCode = typeof result.error?.message === "string" ? result.error.message.slice(0, 100) : "UNKNOWN_AUTH_ERROR";
    throw new Error("Création d'identité Firebase TEST impossible (HTTP " + response.status + ", " + errorCode + ").");
  }
  createdAuthTokens.push(result.idToken);
  return { uid: result.localId, email: identityEmail, idToken: result.idToken };
}
async function call(path, token, method = "GET", body) {
  const response = await fetch(WORKER + path, {
    method, headers: headers(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

// Invoke the exact TEST Worker module locally with Firebase TEST credentials.
// Synthetic recipient numbers are private test configuration only; no Mobile Money
// provider is contacted and no real payment is initiated.
async function callLocalTestWorker(path, token, method = "GET", body, extraEnv = {}) {
  const request = new Request("https://comptiva-worker-test.local" + path, {
    method,
    headers: { ...headers(token), Origin: testWorkerEnv.COMPTIVA_ALLOWED_ORIGIN },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const response = await testWorker.fetch(request, {
    ...testWorkerEnv,
    COMPTIVA_ORANGE_MONEY_NUMBER: "+224620000000",
    COMPTIVA_ORANGE_MONEY_NAME: "COMPTIVA TEST",
    COMPTIVA_MTN_MONEY_NUMBER: "+224660000000",
    COMPTIVA_MTN_MONEY_NAME: "COMPTIVA TEST",
    ...extraEnv
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}
async function check(name, fn) {
  const result = await fn();
  assert(!(result && result.skip === true), "Un contrôle obligatoire a été ignoré : " + name);
  report.push({ name, result: "PASS" });
  console.log("PASS — " + name);
  return result;
}

async function callFirebaseCallable(name, token, data) {
  const response = await fetch("https://europe-west9-comptiva-test.cloudfunctions.net/" + name, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ data }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  return { status: response.status, data: result };
}

async function recursiveDelete(path) {
  await db.recursiveDelete(db.doc(path));
}
async function cleanup() {
  if (creatorNotificationPath) await db.doc(creatorNotificationPath).delete().catch(() => {});
  const support = await db.collection("supportTickets").where("merchantUid", "==", ownerUid).get().catch(() => null);
  if (support) for (const doc of support.docs) await db.recursiveDelete(doc.ref);
  const paymentRequests = await db.collection("merchantPaymentRequests").where("merchantUid", "==", ownerUid).get().catch(() => null);
  if (paymentRequests) for (const doc of paymentRequests.docs) await doc.ref.delete();
  await recursiveDelete("merchantPaymentRequestRefs/" + ownerUid).catch(() => {});
  const audits = await db.collection("creatorAuditLog").where("merchantUid", "==", ownerUid).get().catch(() => null);
  if (audits) for (const doc of audits.docs) await doc.ref.delete();
  await recursiveDelete("organizations/" + orgId).catch(() => {});
  for (const uid of [ownerUid, sellerUid, trialUid, localTrialUid].filter(Boolean)) {
    await db.doc("merchantDirectory/" + uid).delete();
    await db.doc("merchantSubscriptions/" + uid).delete();
    await recursiveDelete("users/" + uid);
    await recursiveDelete("userNotifications/" + uid).catch(() => {});
  }
  for (const token of createdAuthTokens) {
    const deleted = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:delete?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }), signal: AbortSignal.timeout(10000)
    });
    if (!deleted.ok) throw new Error("Suppression d'une identité Firebase TEST impossible (HTTP " + deleted.status + ").");
  }
  if (ownerUid) {
    const [directory, subscription, organization, remainingRequests, remainingTickets, remainingNotifications] = await Promise.all([
      db.doc("merchantDirectory/" + ownerUid).get(),
      db.doc("merchantSubscriptions/" + ownerUid).get(),
      db.doc("organizations/" + orgId).get(),
      db.collection("merchantPaymentRequests").where("merchantUid", "==", ownerUid).get(),
      db.collection("supportTickets").where("merchantUid", "==", ownerUid).get(),
      db.collection("userNotifications").doc(ownerUid).collection("items").get()
    ]);
    if (directory.exists || subscription.exists || organization.exists || remainingRequests.size || remainingTickets.size || remainingNotifications.size) {
      throw new Error("Vérification du nettoyage Firestore TEST échouée.");
    }
  }
}
try {
  await check("configuration publique des moyens Orange Money et MTN MoMo — TEST sans numéro réel", async () => {
    const allowedOrigin = process.env.COMPTIVA_ALLOWED_ORIGIN;
    assert(typeof allowedOrigin === "string" && allowedOrigin.startsWith("https://"),
      "L'origine HTTPS de l'interface COMPTIVA TEST n'est pas configurée.");
    const response = await fetch(WORKER + "/api/payments/config", {
      headers: { Origin: allowedOrigin, Accept: "application/json" },
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    assert(response.status === 200 && data.ok === true && data.environment === "test",
      "La configuration Mobile Money publique TEST est indisponible.");
    assert(response.headers.get("access-control-allow-origin") === allowedOrigin,
      "Le Worker TEST n'autorise pas exactement l'origine de l'interface COMPTIVA TEST.");
    const previewOrigin = "https://deadbeef." + new URL(allowedOrigin).hostname;
    const previewResponse = await fetch(WORKER + "/api/payments/config", {
      headers: { Origin: previewOrigin, Accept: "application/json" },
      signal: AbortSignal.timeout(15000)
    });
    assert(previewResponse.status === 200 &&
      previewResponse.headers.get("access-control-allow-origin") === previewOrigin,
      "Le Worker TEST doit autoriser le domaine de prévisualisation Cloudflare Pages du projet.");
    console.log("Diagnostic configuration paiement TEST (valeurs publiques uniquement) :", JSON.stringify({
      amount: data.amount ?? null,
      durationDays: data.durationDays ?? null,
      manualVerificationRequired: data.manualVerificationRequired ?? null,
      automaticActivation: data.automaticActivation ?? null,
      currency: data.currency ?? null,
      prices: data.prices ?? null,
      supportedCurrencies: data.supportedCurrencies ?? null
    }));
    assert(data.amount === 75000 && data.durationDays === 30 &&
      data.manualVerificationRequired === true && data.automaticActivation === false,
      "Les règles de paiement manuel ne sont pas correctement déclarées.");
    assert(Array.isArray(data.providers) && data.providers.length === 2 &&
      data.providers.every(provider => provider.configured === false && provider.number === null),
      "Un numéro réel ou fictif ne doit pas être publié sans configuration.");
    return { configuredProviders: 0 };
  });
  const owner = await createIdentity("owner");
  const seller = await createIdentity("seller");
  const trial = await createIdentity("trial");
  const localTrial = await createIdentity("trial-local-worker");
  ownerUid = owner.uid; sellerUid = seller.uid; trialUid = trial.uid; localTrialUid = localTrial.uid;
  ownerToken = owner.idToken; sellerToken = seller.idToken; trialToken = trial.idToken;

  // Keep the disposable trial identity unverified: the new requirement is to
  // start its 14-day clock immediately after Firebase account creation.
  const unverifiedTrialUser = await getAuth(app).getUser(localTrialUid);
  assert(unverifiedTrialUser.emailVerified === false,
    "L'identité temporaire d'essai doit rester non vérifiée pour ce contrôle.");
  const trialStartResponse = await callLocalTestWorker("/api/subscriptions/start-trial", localTrial.idToken, "POST", {
    displayName: "COMPTIVA TEST essai " + runId
  });
  assert(trialStartResponse.status === 201 && trialStartResponse.data.ok === true &&
    trialStartResponse.data.created === true && trialStartResponse.data.uid === localTrialUid &&
    trialStartResponse.data.status === "trial",
    "Le Worker TEST n'a pas démarré l'essai pour le compte Firebase non vérifié (HTTP " + trialStartResponse.status + ").");
  const trialStartMillis = Date.parse(trialStartResponse.data.trialStart);
  const trialEndMillis = Date.parse(trialStartResponse.data.trialEnd);
  assert(Number.isFinite(trialStartMillis) && Number.isFinite(trialEndMillis) &&
    trialEndMillis - trialStartMillis === 14 * 86400000 &&
    Math.abs(trialStartMillis - Date.now()) < 120000,
    "Les dates serveur de l'essai ne correspondent pas à 14 jours à partir de maintenant.");
  const [trialDirectory, trialSubscription, welcomeNotification] = await Promise.all([
    db.doc("merchantDirectory/" + localTrialUid).get(),
    db.doc("merchantSubscriptions/" + localTrialUid).get(),
    db.doc("userNotifications/" + localTrialUid + "/items/trial_started_" + trialStartMillis).get()
  ]);
  assert(trialDirectory.exists && trialSubscription.exists && welcomeNotification.exists,
    "La fiche commerçant, l'abonnement ou la notification de bienvenue manque dans Firestore.");
  assert(trialSubscription.data().status === "trial" &&
    trialSubscription.data().trialStart.toMillis() === trialStartMillis &&
    trialSubscription.data().trialEnd.toMillis() === trialEndMillis,
    "Les dates Firestore de l'essai ne correspondent pas à la réponse serveur.");
  assert(welcomeNotification.data().event === "trial_started" &&
    welcomeNotification.data().status === "unread",
    "La notification de bienvenue n'est pas enregistrée comme non lue.");
  const duplicateTrialResponse = await callLocalTestWorker("/api/subscriptions/start-trial", localTrial.idToken, "POST", {
    displayName: "COMPTIVA TEST essai " + runId
  });
  assert(duplicateTrialResponse.status === 200 && duplicateTrialResponse.data.ok === true &&
    duplicateTrialResponse.data.created === false &&
    duplicateTrialResponse.data.trialEnd === undefined,
    "Une seconde demande a recréé ou prolongé l'essai.");
  const trialAfterDuplicate = await db.doc("merchantSubscriptions/" + localTrialUid).get();
  assert(trialAfterDuplicate.exists &&
    trialAfterDuplicate.data().trialStart.toMillis() === trialStartMillis &&
    trialAfterDuplicate.data().trialEnd.toMillis() === trialEndMillis,
    "Les dates de l'essai ont changé après la seconde demande.");
  // The deployed TEST Worker may still enforce the previous verified-email gate
  // until this PR is deployed. Keep its regression check on a separate verified
  // disposable identity; the unverified-account requirement is tested above
  // against the PR's local Worker code.
  await getAuth(app).updateUser(trialUid, { emailVerified: true });
  const verifiedTrialCustomToken = await getAuth(app).createCustomToken(trialUid);
  const verifiedTrialSignIn = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: verifiedTrialCustomToken, returnSecureToken: true }),
    signal: AbortSignal.timeout(20000)
  });
  const verifiedTrialAuth = await verifiedTrialSignIn.json().catch(() => ({}));
  assert(verifiedTrialSignIn.ok && typeof verifiedTrialAuth.idToken === "string",
    "Impossible d'obtenir un jeton pour l'identité TEST vérifiée (HTTP " + verifiedTrialSignIn.status + ").");
  const verifiedTrialClaims = JSON.parse(Buffer.from(verifiedTrialAuth.idToken.split(".")[1], "base64url").toString("utf8"));
  assert(verifiedTrialClaims.email_verified === true && verifiedTrialClaims.sub === trialUid,
    "Le jeton de l'identité d'essai distante ne confirme pas email_verified=true.");
  trialToken = verifiedTrialAuth.idToken;
  console.log("PASS — compte Firebase TEST non vérifié : essai 14 jours et bienvenue créés côté Worker local ; seconde demande sans prolongation.");
  console.log("PASS — identité temporaire distincte vérifiée pour les tests de régression du Worker TEST déjà déployé.");

  // Use the explicitly configured Creator UID in Firebase TEST.
  // The ID token is independently checked with Admin SDK verification and Identity Toolkit
  // accounts:lookup; this does not depend on service-account user-list permissions.
  // Never handcraft a Firebase custom-token JWT.
  assert(typeof creatorUid === "string" && creatorUid.length >= 20,
    "UID du compte Créateur TEST absent ou invalide.");
  const creatorCustomToken = await getAuth(app).createCustomToken(creatorUid);
  let customClaims = {};
  try { customClaims = JSON.parse(Buffer.from(creatorCustomToken.split(".")[1], "base64url").toString("utf8")); }
  catch (_) { customClaims = {}; }
  const creatorSignIn = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: creatorCustomToken, returnSecureToken: true }), signal: AbortSignal.timeout(20000)
  });
  const creatorAuth = await creatorSignIn.json().catch(() => ({}));
  if (!creatorSignIn.ok) {
    const firebaseError = typeof creatorAuth.error?.message === "string"
      ? creatorAuth.error.message.slice(0, 120) : "UNKNOWN_AUTH_ERROR";
    console.error("Firebase TEST Creator custom-token exchange rejected:", creatorSignIn.status, firebaseError);
  }
  let creatorClaims = {};
  if (creatorSignIn.ok && typeof creatorAuth.idToken === "string") {
    try {
      creatorClaims = JSON.parse(Buffer.from(creatorAuth.idToken.split(".")[1], "base64url").toString("utf8"));
    } catch (_) { creatorClaims = {}; }
  }
  let verifiedCreatorToken = null;
  let creatorTokenVerificationError = null;
  if (creatorSignIn.ok && typeof creatorAuth.idToken === "string") {
    try {
      verifiedCreatorToken = await getAuth(app).verifyIdToken(creatorAuth.idToken);
    } catch (error) {
      creatorTokenVerificationError = typeof error?.code === "string" ? error.code : "TOKEN_VERIFICATION_FAILED";
    }
  }
  // Confirm the exchanged token's account identity through Firebase Identity Toolkit
  // as an independent lookup; never log the returned UID itself.
  let creatorLookup = {};
  let creatorLookupStatus = 0;
  if (creatorSignIn.ok && typeof creatorAuth.idToken === "string") {
    const lookupResponse = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: creatorAuth.idToken }), signal: AbortSignal.timeout(20000)
    });
    creatorLookupStatus = lookupResponse.status;
    creatorLookup = await lookupResponse.json().catch(() => ({}));
  }
  const lookupUsers = Array.isArray(creatorLookup.users) ? creatorLookup.users : [];
  const lookupUidMatches = lookupUsers.length === 1 && lookupUsers[0]?.localId === creatorUid;
  const creatorResponseLocalIdMatches = creatorAuth.localId === creatorUid;
  const creatorIdentityValid = creatorSignIn.ok &&
    typeof creatorAuth.idToken === "string" &&
    verifiedCreatorToken?.uid === creatorUid &&
    creatorClaims.sub === creatorUid &&
    creatorClaims.user_id === creatorUid &&
    creatorClaims.aud === PROJECT &&
    creatorClaims.iss === "https://securetoken.google.com/" + PROJECT &&
    creatorLookupStatus === 200 && lookupUidMatches;
  console.log("Diagnostic identité Créateur TEST :", JSON.stringify({
    httpStatus: creatorSignIn.status,
    hasIdToken: typeof creatorAuth.idToken === "string",
    customTokenUidMatches: customClaims.uid === creatorUid,
    customTokenAudienceValid: customClaims.aud === "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    returnedLocalIdPresent: typeof creatorAuth.localId === "string" && creatorAuth.localId.length > 0,
    returnedLocalIdMatches: creatorResponseLocalIdMatches,
    returnedLocalIdMatchesSubject: typeof creatorAuth.localId === "string" && creatorAuth.localId === creatorClaims.sub,
    returnedLocalIdIsAdvisory: true,
    creatorResponseKeys: Object.keys(creatorAuth).sort(),
    verifiedTrialResponseLocalIdPresent: typeof verifiedTrialAuth.localId === "string" && verifiedTrialAuth.localId.length > 0,
    verifiedTrialResponseLocalIdMatches: verifiedTrialAuth.localId === trialUid,
    verifiedTrialResponseKeys: Object.keys(verifiedTrialAuth).sort(),
    verifiedUidMatches: verifiedCreatorToken?.uid === creatorUid,
    returnedSubjectMatches: creatorClaims.sub === creatorUid,
    returnedUserIdMatches: creatorClaims.user_id === creatorUid,
    returnedAudienceIsTest: creatorClaims.aud === PROJECT,
    returnedIssuerIsTest: creatorClaims.iss === "https://securetoken.google.com/" + PROJECT,
    lookupHttpStatus: creatorLookupStatus,
    lookupReturnsOneUser: lookupUsers.length === 1,
    lookupUidMatches: lookupUidMatches,
    verificationError: creatorTokenVerificationError
  }));
  if (typeof creatorAuth.localId === "string" && !creatorResponseLocalIdMatches) {
    console.warn("AVERTISSEMENT — localId Identity Toolkit présent mais différent ; UID du jeton vérifié et accounts:lookup restent les preuves d'identité faisant autorité.");
  } else if (typeof creatorAuth.localId !== "string" && typeof verifiedTrialAuth.localId !== "string") {
    console.log("INFO — localId absent des deux réponses signInWithCustomToken ; clés de réponse consignées pour diagnostic de schéma, sans échec d'identité.");
  }
  assert(creatorIdentityValid,
    "Le jeton Firebase retourné n'a pas pu être vérifié cryptographiquement pour l'UID Créateur TEST.");
  const creatorToken = creatorAuth.idToken;
  // This is a genuine Firebase ID token exchanged from a TEST service-account-signed
  // custom token for the existing Creator UID. It exercises Worker JWT verification;
  // it does not simulate an interactive password sign-in by the human account owner.
  assert(typeof creatorToken === "string" && creatorToken.split(".").length === 3,
    "Jeton ID Firebase Créateur invalide.");
  console.log("PASS — jeton ID Firebase signé pour le compte Créateur TEST (UID vérifié ; connexion interactive non simulée).");

  const future = Timestamp.fromMillis(Date.now() + 30 * 86400000);
  await db.doc("merchantDirectory/" + ownerUid).set({ uid: ownerUid, email: owner.email, displayName: "COMPTIVA TEST " + runId });
  await db.doc("merchantSubscriptions/" + ownerUid).set({ uid: ownerUid, status: "paid", paidUntil: future, multiStoreEnabled: true });
  await db.doc("organizations/" + orgId).set({ ownerUid, status: "active", storeCount: 2, testRunId: runId });
  for (const [id, name] of [[storeId, "Magasin TEST principal"], [secondStoreId, "Magasin TEST secondaire"]]) {
    await db.doc("organizations/" + orgId + "/stores/" + id).set({ name, status: "active", createdForTestRun: runId });
  }
  await db.doc("organizations/" + orgId + "/members/" + sellerUid).set({
    uid: sellerUid, role: "seller", status: "active", storeIds: [storeId],
    permissions: ["store:read", "products:read", "debts:read", "transfers:receive"]
  });
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId).set({
    organizationId: orgId, storeId, productId, name: "Produit temporaire TEST",
    sku: "TEST-" + runId.slice(0, 8), quantity: 10, salePrice: 1000, alertAt: 2
  });
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/clients/" + clientId).set({
    organizationId: orgId, storeId, name: "Client temporaire TEST"
  });
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + debtId).set({
    organizationId: orgId, storeId, clientId, amount: 3000, paidAmount: 0, remaining: 3000, status: "unpaid"
  });
  await db.doc("organizations/" + orgId + "/transfers/" + transferId).set({
    organizationId: orgId, fromStoreId: secondStoreId, toStoreId: storeId, productId,
    productSnapshot: { name: "Produit temporaire TEST" }, quantity: 2, accountedQuantity: 0,
    status: "in_transit", createdForTestRun: runId
  });
  createdPaths.push("organizations/" + orgId);

  await check("identités Firebase TEST réelles (patron, vendeur, commerçant essai)", async () => {
    assert(ownerToken && sellerToken && trialToken, "Jeton ID Firebase absent.");
    return true;
  });
  await check("catalogue de vente — lecture Firestore réelle", async () => {
    const r = await call("/api/stores/" + orgId + "/" + storeId + "/sale-catalog", ownerToken, "POST", {});
    assert(r.status === 200 && r.data.data?.products?.some(p => p.productId === productId), "Catalogue non lu correctement (HTTP " + r.status + ").");
  });
  await check("dettes ouvertes — lecture Firestore réelle", async () => {
    const r = await call("/api/stores/" + orgId + "/" + storeId + "/open-debts", ownerToken, "POST", {});
    assert(r.status === 200 && r.data.data?.debts?.some(d => d.debtId === debtId), "Dette de test absente (HTTP " + r.status + ").");
  });
  await check("produits de transfert — lecture patron", async () => {
    const r = await call("/api/stores/" + orgId + "/" + storeId + "/transfer-products", ownerToken, "POST", {});
    assert(r.status === 200 && r.data.data?.products?.some(p => p.productId === productId), "Produits de transfert absents (HTTP " + r.status + ").");
  });
  await check("transferts entrants — lecture vendeur autorisé", async () => {
    const r = await call("/api/stores/" + orgId + "/" + storeId + "/incoming-transfers", sellerToken, "POST", {});
    assert(r.status === 200 && r.data.data?.transfers?.some(t => t.transferId === transferId), "Transfert entrant absent (HTTP " + r.status + ").");
  });

  await check("sécurité — vendeur interdit de préparer un transfert réservé au patron", async () => {
    const r = await call("/api/stores/" + orgId + "/" + storeId + "/transfer-products", sellerToken, "POST", {});
    assert(r.status === 403, "Un vendeur a obtenu l'accès à la préparation de transfert réservée au patron (HTTP " + r.status + ").");
  });
  await check("sécurité — vendeur interdit d'accéder à un magasin non attribué", async () => {
    const r = await call("/api/stores/" + orgId + "/" + secondStoreId + "/incoming-transfers", sellerToken, "POST", {});
    assert(r.status === 403, "Un vendeur a accédé à un magasin qui ne lui est pas attribué (HTTP " + r.status + ").");
  });
  await check("présence vendeur — écriture authentifiée", async () => {
    const r = await call("/api/stores/" + orgId + "/" + storeId + "/seller-presence", sellerToken, "POST", { online: true });
    assert(r.status === 200 && r.data.data?.online === true, "Présence vendeur non enregistrée (HTTP " + r.status + ").");
    const member = (await db.doc("organizations/" + orgId + "/members/" + sellerUid).get()).data();
    assert(member.online === true && member.lastSeenAt?.toMillis() > 0, "Présence non confirmée dans Firestore.");
  });

  await check("sécurité Firebase callable — ancienne route de soumission indisponible sur TEST", async () => {
    const result = await callFirebaseCallable("submitMerchantPaymentRequest", ownerToken, {
      business: "COMPTIVA TEST " + runId.slice(0, 8),
      phone: "+224600000000",
      reference: "CALLABLE-DIRECT-" + runId,
      method: "Orange Money"
    });
    assert(result.status === 404,
      "L'ancienne callable de paiement reste accessible sur Firebase TEST (HTTP " + result.status + ").");
    const requests = await db.collection("merchantPaymentRequests").where("merchantUid", "==", ownerUid).get();
    assert(requests.size === 0, "L'ancienne callable a écrit une demande de paiement.");
    return { status: result.status, firestoreWrites: 0 };
  });
  await check("sécurité paiement — refus serveur des moyens non configurés même par appel HTTP direct", async () => {
    for (const method of ["Orange Money", "MTN MoMo"]) {
      const r = await call("/api/payments/request", ownerToken, "POST", {
        business: "COMPTIVA TEST " + runId.slice(0, 8), phone: "+224600000000",
        reference: "DIRECT-" + method.replace(/\\s/g, "") + "-" + runId, method
      });
      assert(r.status === 409, "Le serveur a accepté un moyen non configuré (" + method + ", HTTP " + r.status + ").");
    }
    const snap = await db.collection("merchantPaymentRequests").where("merchantUid", "==", ownerUid).get();
    assert(snap.size === 0, "Une demande non configurée a été écrite dans Firestore.");
    paymentRequestId = "payment_test_" + runId.slice(0, 20);
    await db.doc("merchantPaymentRequests/" + paymentRequestId).set({
      merchantUid: ownerUid, merchantEmail: owner.email, business: "Fixture contrôle TEST",
      phone: "", reference: "FIXTURE-" + runId, method: "Orange Money",
      amount: 75000, currency: "GNF", status: "pending_manual_verification",
      paymentConfirmed: false, createdAt: Timestamp.now()
    });
    const fixture = await db.doc("merchantPaymentRequests/" + paymentRequestId).get();
    assert(fixture.exists && fixture.data().status === "pending_manual_verification",
      "Fixture temporaire de contrôle Créateur non créée.");
    return { rejectedMethods: 2, firestoreRequestsCreatedByEndpoint: 0 };
  });
  await check("création positive d'une demande de paiement — Worker TEST local et Firestore TEST réels, sans transfert Mobile Money", async () => {
    const body = {
      business: "COMPTIVA TEST " + runId.slice(0, 8),
      phone: "620000000",
      reference: "LOCAL-POSITIVE-" + runId,
      method: "Orange Money"
    };
    const first = await callLocalTestWorker("/api/payments/request", ownerToken, "POST", body);
    assert(first.status === 201 && first.data.ok === true &&
      first.data.status === "pending_manual_verification" &&
      first.data.paymentConfirmed === false,
      "Création positive de demande impossible (HTTP " + first.status + "): " + JSON.stringify(first.data));
    paymentRequestId = first.data.requestId;
    assert(typeof paymentRequestId === "string" && paymentRequestId.length > 0,
      "Identifiant de demande de paiement absent.");
    const stored = await db.doc("merchantPaymentRequests/" + paymentRequestId).get();
    assert(stored.exists && stored.data().merchantUid === ownerUid &&
      stored.data().amount === 75000 && stored.data().paymentConfirmed === false &&
      stored.data().status === "pending_manual_verification",
      "La demande positive n'est pas persistée correctement dans Firebase TEST.");
    const duplicate = await callLocalTestWorker("/api/payments/request", ownerToken, "POST", body);
    assert(duplicate.status === 200 && duplicate.data.duplicate === true &&
      duplicate.data.requestId === paymentRequestId,
      "La seconde soumission n'a pas été reconnue comme doublon.");
    return { status: "pending_manual_verification", duplicatePrevented: true, realPaymentInitiated: false };
  });
  await check("liste des demandes de paiement — lecture propriétaire", async () => {
    const r = await call("/api/payments/requests", ownerToken);
    assert(r.status === 200 && r.data.requests?.some(x => x.merchantUid === ownerUid), "Liste de demandes incorrecte (HTTP " + r.status + ").");
  });
  let ticketId = "";
  let merchantNotificationId = "";
  await check("support — création du ticket et notification réelle au Créateur", async () => {
    const r = await call("/api/support/messages", ownerToken, "POST", {
      subject: "Vérification intégration TEST", category: "integration-test",
      body: "Message temporaire automatisé " + runId
    });
    assert(r.status === 201 && r.data.ticketId, "Ticket support non créé (HTTP " + r.status + ").");
    ticketId = r.data.ticketId;
    const [ticket, messages] = await Promise.all([
      db.doc("supportTickets/" + ticketId).get(),
      db.collection("supportTickets/" + ticketId + "/messages").get()
    ]);
    assert(ticket.exists && ticket.data().merchantUid === ownerUid && messages.size === 1, "Ticket/message non confirmé dans Firestore.");
    const firstMessageId = messages.docs[0].id;
    creatorNotificationPath = "userNotifications/" + creatorUid + "/items/support_" + firstMessageId;
    const notice = await db.doc(creatorNotificationPath).get();
    assert(notice.exists && notice.data().event === "support_message_received" &&
      notice.data().relatedId === ticketId && notice.data().merchantUid === ownerUid &&
      notice.data().status === "unread",
      "La notification du nouveau ticket n'est pas persistée pour le Créateur.");
  });
  await check("support — réponse du Créateur et notification réelle au commerçant", async () => {
    const reply = await call("/api/support/messages", creatorToken, "POST", {
      ticketId, body: "Réponse temporaire du Créateur " + runId
    });
    assert(reply.status === 200 && reply.data.ok === true, "Réponse du Créateur refusée (HTTP " + reply.status + ").");
    const messages = await db.collection("supportTickets/" + ticketId + "/messages")
      .where("authorRole", "==", "creator").get();
    assert(messages.size === 1, "Message de réponse du Créateur absent ou dupliqué.");
    merchantNotificationId = "support_" + messages.docs[0].id;
    const notice = await db.doc("userNotifications/" + ownerUid + "/items/" + merchantNotificationId).get();
    assert(notice.exists && notice.data().event === "support_reply_received" &&
      notice.data().relatedId === ticketId && notice.data().merchantUid === ownerUid &&
      notice.data().status === "unread",
      "La notification de réponse n'est pas persistée pour le commerçant destinataire.");
  });
  await check("notifications — lecture sécurisée, refus inter-compte et marquage comme lu", async () => {
    const forgedRead = await call("/api/notifications/read", ownerToken, "POST", {
      notificationId: creatorNotificationPath.split("/").pop()
    });
    assert(forgedRead.status === 404, "Un commerçant a pu cibler la notification privée du Créateur.");
    const creatorRead = await call("/api/notifications/read", creatorToken, "POST", {
      notificationId: creatorNotificationPath.split("/").pop()
    });
    assert(creatorRead.status === 200 && creatorRead.data.ok === true, "Le Créateur ne peut pas marquer sa notification comme lue.");
    const merchantRead = await call("/api/notifications/read", ownerToken, "POST", {
      notificationId: merchantNotificationId
    });
    assert(merchantRead.status === 200 && merchantRead.data.ok === true, "Le commerçant ne peut pas marquer sa notification comme lue.");
    const [creatorNotice, merchantNotice] = await Promise.all([
      db.doc(creatorNotificationPath).get(),
      db.doc("userNotifications/" + ownerUid + "/items/" + merchantNotificationId).get()
    ]);
    assert(creatorNotice.data().status === "read" && merchantNotice.data().status === "read",
      "Le statut lu des notifications n'est pas confirmé dans Firestore.");
  });
  await check("support — liste des tickets du propriétaire", async () => {
    const list = await call("/api/support/tickets", ownerToken);
    assert(list.status === 200 && list.data.tickets?.some(t => t.id === ticketId), "Ticket absent de la liste (HTTP " + list.status + "): " + JSON.stringify(list.data));
  });
  await check("support — lecture de la conversation du propriétaire", async () => {
    const conversation = await call("/api/support/conversation?ticketId=" + encodeURIComponent(ticketId), ownerToken);
    assert(conversation.status === 200 && conversation.data.messages?.some(m => m.body.includes(runId)), "Conversation absente.");
  });

  await check("essai 14 jours — création automatique et idempotence côté serveur", async () => {
    const [directoryBefore, subscriptionBefore] = await Promise.all([
      db.doc("merchantDirectory/" + trialUid).get(),
      db.doc("merchantSubscriptions/" + trialUid).get()
    ]);
    console.log("Diagnostic préalable essai TEST :", JSON.stringify({
      directoryAlreadyExists: directoryBefore.exists,
      subscriptionAlreadyExists: subscriptionBefore.exists
    }));
    assert(!directoryBefore.exists && !subscriptionBefore.exists,
      "Identité TEST d'essai déjà initialisée avant le test : directory=" +
      directoryBefore.exists + ", subscription=" + subscriptionBefore.exists + ".");
    const first = await call("/api/subscriptions/start-trial", trialToken, "POST", {});
    assert((first.status === 201 && first.data.created === true) ||
      (first.status === 200 && first.data.created === false),
      "Essai non créé ou compte déjà initialisé (HTTP " + first.status +
      ", réponse=" + JSON.stringify(first.data).slice(0, 300) + ").");
    const subscriptionRef = db.doc("merchantSubscriptions/" + trialUid);
    const directoryRef = db.doc("merchantDirectory/" + trialUid);
    const [directory, initialSnapshot] = await Promise.all([directoryRef.get(), subscriptionRef.get()]);
    const initial = initialSnapshot.data();
    assert(directory.exists && initial?.status === "trial" &&
      initial.trialEnd.toMillis() - initial.trialStart.toMillis() === 14 * 86400000,
      "Dossier commerçant ou dates d'essai de 14 jours incorrects dans Firestore.");
    const second = await call("/api/subscriptions/start-trial", trialToken, "POST", {});
    assert(second.status === 200 && second.data.created === false,
      "La seconde demande n'est pas reconnue comme déjà initialisée (HTTP " + second.status + ").");
    const finalSnapshot = await subscriptionRef.get();
    const final = finalSnapshot.data();
    assert(final.trialStart.toMillis() === initial.trialStart.toMillis() &&
      final.trialEnd.toMillis() === initial.trialEnd.toMillis(),
      "La seconde demande a redémarré ou prolongé l'essai.");
  });
  let patronTaskId = "";
  await check("tâche patron-vendeur — création atomique par le patron", async () => {
    const r = await call("/api/orders/patron-task?orgId=" + orgId + "&storeId=" + storeId, ownerToken, "POST", {
      orderId: "task_" + runId.slice(0, 16), idempotencyKey: "taskidem_" + runId.slice(0, 12),
      assignedSellerUid: sellerUid, title: "Tâche temporaire TEST", description: "Vérifier le parcours patron-vendeur"
    });
    assert(r.status === 201 && r.data.status === "assigned", "Création tâche refusée (HTTP " + r.status + ").");
    patronTaskId = "task_" + runId.slice(0, 16);
    const doc = await db.doc("organizations/" + orgId + "/orders/" + patronTaskId).get();
    assert(doc.exists && doc.data().workflowType === "patron_task" && doc.data().assignedSellerUid === sellerUid, "Tâche absente de Firestore.");
  });
  await check("tâches vendeur — lecture de la liste personnelle", async () => {
    const list = await call("/api/orders/seller-tasks?orgId=" + orgId, sellerToken);
    assert(list.status === 200 && list.data.orders?.some(x => x.id === patronTaskId), "Tâche absente du compte vendeur (HTTP " + list.status + ").");
  });
  await check("tâches patron-vendeur — transition acceptée, en cours puis terminée", async () => {
    for (const [status, suffix] of [["accepted","accept"],["in_progress","start"],["completed","complete"]]) {
      const r = await call("/api/orders/patron-task/transition?orgId=" + orgId, sellerToken, "POST", {
        orderId: patronTaskId, transitionId: "tr_" + suffix + "_" + runId.slice(0, 8),
        idempotencyKey: "idem_" + suffix + "_" + runId.slice(0, 8), status
      });
      assert(r.status === 200 && r.data.status === status, "Transition " + status + " refusée (HTTP " + r.status + ").");
    }
    const order = (await db.doc("organizations/" + orgId + "/orders/" + patronTaskId).get()).data();
    assert(order.status === "completed", "Statut final de tâche incorrect dans Firestore.");
  });

  const supplierOrderId = "sup_" + runId.slice(0, 16);
  await check("commande fournisseur — création patron et écriture idempotente", async () => {
    const r = await call("/api/orders/supplier?orgId=" + orgId + "&storeId=" + storeId, ownerToken, "POST", {
      orderId: supplierOrderId, idempotencyKey: "supidem_" + runId.slice(0, 12),
      supplierName: "Fournisseur TEST", supplierPhone: "+224600000001", notes: "Commande temporaire",
      lines: [{ productId, quantity: 2, unitCost: 500 }]
    });
    assert(r.status === 201 && r.data.status === "submitted", "Commande fournisseur non créée (HTTP " + r.status + ").");
    const doc = await db.doc("organizations/" + orgId + "/orders/" + supplierOrderId).get();
    assert(doc.exists && doc.data().workflowType === "supplier_order" && doc.data().status === "submitted", "Commande absente de Firestore.");
  });
  await check("commande fournisseur — acceptation par le patron", async () => {
    const transition = await call("/api/orders/supplier/transition?orgId=" + orgId + "&storeId=" + storeId, ownerToken, "POST", {
      orderId: supplierOrderId, transitionId: "supplier_accept_" + runId.slice(0, 8),
      idempotencyKey: "supplier_accept_idem_" + runId.slice(0, 8), status: "supplier_accepted"
    });
    assert(transition.status === 200 && transition.data.status === "supplier_accepted", "Acceptation fournisseur refusée (HTTP " + transition.status + ").");
    const order = (await db.doc("organizations/" + orgId + "/orders/" + supplierOrderId).get()).data();
    assert(order.status === "supplier_accepted", "Acceptation non persistée dans Firestore.");
  });
  const supplierReceiptId = "receipt_" + runId.slice(0, 16);
  await check("commande fournisseur — réception partielle et mise à jour atomique du stock", async () => {
    const receive = await call("/api/orders/supplier/receive?orgId=" + orgId + "&storeId=" + storeId, ownerToken, "POST", {
      orderId: supplierOrderId, receiptId: supplierReceiptId, idempotencyKey: "receiptidem_" + runId.slice(0, 12),
      receivedLines: [{ productId, quantity: 1 }], method: "Crédit fournisseur"
    });
    assert(receive.status === 200 && receive.data.status === "partially_received", "Réception fournisseur incorrecte (HTTP " + receive.status + ").");
    const [order, product] = await Promise.all([
      db.doc("organizations/" + orgId + "/orders/" + supplierOrderId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId).get()
    ]);
    assert(order.data().status === "partially_received" && order.data().lines[0].receivedQuantity === 1, "État de réception non persisté.");
    assert(product.data().quantity === 11, "Le stock n'a pas augmenté exactement d'une unité.");
  });

  const stockTransferId = "stock_" + runId.slice(0, 16);
  const stockTransferKey = "stockidem_" + runId.slice(0, 12);
  await check("transfert de stock — création", async () => {
    const create = await call("/api/transfers/create?orgId=" + orgId + "&fromStoreId=" + storeId, ownerToken, "POST", {
      transferId: stockTransferId, idempotencyKey: stockTransferKey,
      toStoreId: secondStoreId, productId, quantity: 2
    });
    assert(create.status === 201 && create.data.status === "pending_dispatch", "Création transfert refusée (HTTP " + create.status + ").");
    const doc = (await db.doc("organizations/" + orgId + "/transfers/" + stockTransferId).get()).data();
    assert(doc.status === "pending_dispatch", "Création du transfert non persistée.");
  });
  await check("transfert de stock — expédition", async () => {
    const dispatch = await call("/api/transfers/dispatch?orgId=" + orgId + "&fromStoreId=" + storeId, ownerToken, "POST", {
      transferId: stockTransferId, idempotencyKey: stockTransferKey
    });
    assert(dispatch.status === 200 && dispatch.data.status === "in_transit", "Expédition transfert refusée (HTTP " + dispatch.status + ").");
    const doc = (await db.doc("organizations/" + orgId + "/transfers/" + stockTransferId).get()).data();
    assert(doc.status === "in_transit", "Expédition non persistée.");
  });
  await check("transfert de stock — réception dans le magasin destinataire", async () => {
    const receive = await call("/api/transfers/receive?orgId=" + orgId + "&toStoreId=" + secondStoreId, ownerToken, "POST", {
      transferId: stockTransferId, idempotencyKey: "receipt_stock_" + runId.slice(0, 10),
      acceptedQuantity: 2, refusedQuantity: 0, damagedQuantity: 0
    });
    assert(receive.status === 200 && receive.data.ok === true, "Réception transfert refusée (HTTP " + receive.status + ").");
    const [source, destination, transfer] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId).get(),
      db.doc("organizations/" + orgId + "/stores/" + secondStoreId + "/products/" + productId).get(),
      db.doc("organizations/" + orgId + "/transfers/" + stockTransferId).get()
    ]);
    assert(source.data().quantity === 9, "Le stock source doit être passé de 11 à 9.");
    assert(destination.exists && destination.data().quantity === 2, "Le stock destinataire n'a pas reçu deux unités.");
    assert(transfer.data().status === "received", "Le transfert n'est pas marqué reçu.");
  });

  const saleId = "sale_" + runId.slice(0, 16);
  await check("vente — débit atomique du stock, registre et idempotence", async () => {
    const r = await call("/api/sales/record?orgId=" + orgId + "&storeId=" + storeId, ownerToken, "POST", {
      saleId, idempotencyKey: "saleidem_" + runId.slice(0, 12),
      productId, quantity: 1, method: "Espèces"
    });
    assert(r.status === 200 && r.data.ok === true && r.data.saleId === saleId, "Vente refusée (HTTP " + r.status + ").");
    const [sale, product, movement] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + saleId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId).get(),
      db.doc("organizations/" + orgId + "/stockMovements/sale_" + saleId).get()
    ]);
    assert(sale.exists && sale.data().total === 1000 && sale.data().currency === "GNF" && movement.exists && product.data().quantity === 8, "Vente historique sans devise explicite : GNF par défaut, mouvement ou stock incorrect.");
  });

  await check("configuration réelle du magasin en GNF et XOF — refus sans prix XOF, puis transaction et double audit", async () => {
    const productRef = db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId);
    const rejected = await call("/api/stores/currency/configure", ownerToken, "POST", {
      orgId, storeId, mode: "GNF_AND_XOF", primaryCurrency: "GNF"
    });
    assert(rejected.status === 409 && rejected.data.reason === "product_price_missing",
      "La configuration doit refuser le XOF tant que le produit n'a pas de prix explicite (HTTP " + rejected.status + ").");
    const unchanged = await db.doc("organizations/" + orgId + "/stores/" + storeId).get();
    assert((unchanged.data().currencyMode || "GNF_ONLY") === "GNF_ONLY",
      "Le refus XOF ne doit modifier aucune devise du magasin.");
    await productRef.update({ salePrices: { GNF: 1000, XOF: 700 } });
    const configured = await call("/api/stores/currency/configure", ownerToken, "POST", {
      orgId, storeId, mode: "GNF_AND_XOF", primaryCurrency: "GNF"
    });
    assert(configured.status === 200 && configured.data.ok === true &&
      configured.data.acceptedCurrencies?.join(",") === "GNF,XOF",
      "Configuration GNF/XOF refusée après ajout des deux prix (HTTP " + configured.status + ").");
    const [store, orgAudit, creatorAudit] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId).get(),
      db.doc("organizations/" + orgId + "/auditLogs/" + configured.data.auditId).get(),
      db.doc("creatorAuditLog/" + configured.data.auditId).get()
    ]);
    assert(store.data().currencyMode === "GNF_AND_XOF" &&
      store.data().primaryCurrency === "GNF" &&
      store.data().acceptedCurrencies?.join(",") === "GNF,XOF",
      "Configuration de devises non persistée dans Firestore.");
    assert(orgAudit.exists && orgAudit.data().action === "store_currency_config_updated" &&
      creatorAudit.exists && creatorAudit.data().action === "store_currency_config_updated",
      "Les deux registres d'audit n'ont pas été écrits.");
    return true;
  });

  await check("vente réelle en XOF — montant, devise, stock et idempotence vérifiés dans Firestore", async () => {
    const xofSaleId = "salexof_" + runId.slice(0, 14);
    const r = await call("/api/sales/record?orgId=" + orgId + "&storeId=" + storeId, ownerToken, "POST", {
      saleId: xofSaleId, idempotencyKey: "idemxof_" + runId.slice(0, 12),
      productId, quantity: 1, method: "Espèces", currency: "XOF"
    });
    assert(r.status === 200 && r.data.ok === true && r.data.currency === "XOF" && r.data.total === 700,
      "Vente XOF refusée ou total incorrect (HTTP " + r.status + ").");
    const [sale, product, movement] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + xofSaleId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId).get(),
      db.doc("organizations/" + orgId + "/stockMovements/sale_" + xofSaleId).get()
    ]);
    assert(sale.exists && sale.data().currency === "XOF" && sale.data().total === 700 &&
      sale.data().unitPrice === 700 && product.data().quantity === 7 && movement.exists,
      "La vente XOF, son prix, son stock ou son mouvement n'est pas cohérent dans Firestore.");
    const repeated = await call("/api/sales/record?orgId=" + orgId + "&storeId=" + storeId, ownerToken, "POST", {
      saleId: xofSaleId, idempotencyKey: "idemxof_" + runId.slice(0, 12),
      productId, quantity: 1, method: "Espèces", currency: "XOF"
    });
    assert(repeated.status === 200 && repeated.data.alreadyApplied === true,
      "La répétition de la même vente XOF n'est pas idempotente.");
  });

  await check("refus réel d'une vente XOF après passage du magasin en GNF uniquement", async () => {
    const configured = await call("/api/stores/currency/configure", ownerToken, "POST", {
      orgId, storeId, mode: "GNF_ONLY", primaryCurrency: "GNF"
    });
    assert(configured.status === 200 && configured.data.ok === true,
      "Impossible de restreindre le magasin au GNF (HTTP " + configured.status + ").");
    const rejectedSaleId = "salexofdeny_" + runId.slice(0, 10);
    const rejected = await call("/api/sales/record?orgId=" + orgId + "&storeId=" + storeId, ownerToken, "POST", {
      saleId: rejectedSaleId, idempotencyKey: "idemdeny_" + runId.slice(0, 10),
      productId, quantity: 1, method: "Espèces", currency: "XOF"
    });
    const [sale, product] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + rejectedSaleId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId).get()
    ]);
    assert(rejected.status === 409 && sale.exists === false && product.data().quantity === 7,
      "Une vente XOF interdite a modifié les registres ou le stock.");
  });

  await check("remboursement partagé — paiement dans un autre magasin et solde recalculé", async () => {
    const paymentId = "pay_" + runId.slice(0, 16);
    const r = await call("/api/debts/shared-payment", ownerToken, "POST", {
      orgId, storeId: secondStoreId, debtStoreId: storeId, debtId, paymentId,
      idempotencyKey: "payidem_" + runId.slice(0, 12), amount: 1000, method: "Espèces"
    });
    assert(r.status === 200 && r.data.ok === true, "Remboursement partagé refusé (HTTP " + r.status + "): " + JSON.stringify(r.data));
    const [debt, payment] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + debtId).get(),
      db.doc("organizations/" + orgId + "/stores/" + secondStoreId + "/payments/" + paymentId).get()
    ]);
    assert(debt.data().paidAmount === 1000 && debt.data().remaining === 2000 && payment.exists, "Remboursement et solde Firestore incohérents.");
  });

  let createdStoreId = "";
  await check("multi-magasins — création contrôlée du troisième magasin", async () => {
    const r = await call("/api/organizations/store/create", ownerToken, "POST", { orgId, name: "Magasin TEST supplémentaire" });
    assert(r.status === 201 && r.data.storeCount === 3 && r.data.storeId, "Création du magasin supplémentaire refusée (HTTP " + r.status + ").");
    createdStoreId = r.data.storeId;
    const [org, store] = await Promise.all([
      db.doc("organizations/" + orgId).get(),
      db.doc("organizations/" + orgId + "/stores/" + createdStoreId).get()
    ]);
    assert(org.data().storeCount === 3 && store.exists && store.data().status === "active", "Magasin ou compteur non confirmé dans Firestore.");
  });
  await check("tableau de bord patron — agrégation réelle des magasins et commandes", async () => {
    const r = await call("/api/dashboard/patron?orgId=" + orgId, ownerToken);
    assert(r.status === 200 && r.data.organizationId === orgId && r.data.stores?.length === 3, "Tableau de bord patron incorrect (HTTP " + r.status + "): " + JSON.stringify(r.data));
    assert(r.data.totals.salesCount >= 1 && r.data.supplierOrders?.some(x => x.id === supplierOrderId), "Ventes ou commandes fournisseur absentes du tableau de bord.");
  });

  await check("migration historique — prévisualisation sans écriture", async () => {
    const legacyRef = db.doc("users/" + ownerUid + "/comptivaData/main");
    await legacyRef.set({
      db: { clients: [{ id: "legacy_client", name: "Client historique TEST" }], sales: [], debts: [] }
    });
    const [legacyDoc, orgDoc, subscriptionDoc, storeDoc] = await Promise.all([
      legacyRef.get(), db.doc("organizations/" + orgId).get(),
      db.doc("merchantSubscriptions/" + ownerUid).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId).get()
    ]);
    assert(legacyDoc.exists && orgDoc.exists && subscriptionDoc.exists && storeDoc.exists,
      "Fixture migration TEST incomplète avant l'appel Worker.");
    const r = await call("/api/migration/preview", ownerToken, "POST", { orgId, storeId });
    assert(r.status === 200 && r.data.status === "preview_ready" && r.data.writable === false, "Prévisualisation migration incorrecte (HTTP " + r.status + "): " + JSON.stringify(r.data));
    const destination = await db.doc("organizations/" + orgId + "/stores/" + storeId + "/clients/legacy_client").get();
    assert(!destination.exists, "La prévisualisation ne doit rien écrire.");
  });
  await check("migration historique — copie contrôlée et source conservée", async () => {
    const r = await call("/api/migration/run", ownerToken, "POST", { orgId, storeId, confirm: true });
    assert(r.status === 200 && r.data.status === "completed" && r.data.migrated === 1, "Migration contrôlée incorrecte (HTTP " + r.status + "): " + JSON.stringify(r.data));
    const [source, destination, job] = await Promise.all([
      db.doc("users/" + ownerUid + "/comptivaData/main").get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/clients/legacy_client").get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/migrationJobs/legacy-main-v1").get()
    ]);
    assert(source.exists && destination.exists && destination.data().legacyMigrationId === "legacy-main-v1" && job.data().status === "completed", "Source, copie ou journal de migration incorrect.");
  });

  await check("route paiement Créateur — refus d'un commerçant sans modification Firestore", async () => {
    const payment = await call("/api/admin/payment-requests/review", ownerToken, "POST", {
      requestId: paymentRequestId, decision: "confirm_manual", note: "Tentative non autorisée depuis identité commerçant TEST"
    });
    const requestDoc = await db.doc("merchantPaymentRequests/" + paymentRequestId).get();
    assert(payment.status === 403, "La route paiement Créateur a autorisé un commerçant.");
    assert(requestDoc.data().status === "pending_manual_verification", "La tentative refusée a modifié la demande.");
  });
  await check("route multi-magasins Créateur — refus d'un commerçant sans modification Firestore", async () => {
    const entitlement = await call("/api/admin/subscriptions/multi-store-entitlement", ownerToken, "POST", {
      merchantUid: ownerUid, enabled: false
    });
    const subscription = await db.doc("merchantSubscriptions/" + ownerUid).get();
    assert(entitlement.status === 403, "La route multi-magasins Créateur a autorisé un commerçant.");
    assert(subscription.data().multiStoreEnabled === true, "La tentative refusée a modifié l'abonnement.");
  });

  await check("route paiement Créateur — JWT Firebase réel vérifié par Worker et transaction Firestore", async () => {
    const result = await call("/api/admin/payment-requests/review", creatorToken, "POST", {
      requestId: paymentRequestId,
      decision: "confirm_manual",
      note: "Paiement de test simulé ; contrôle de la transaction dans Firebase TEST."
    });
    assert(result.status === 200 && result.data.ok === true &&
      result.data.status === "paid" && result.data.paymentConfirmed === true &&
      result.data.subscriptionActivated === true,
      "Confirmation paiement Créateur impossible (HTTP " + result.status + "): " + JSON.stringify(result.data));
    const [requestDoc, subscription, audits] = await Promise.all([
      db.doc("merchantPaymentRequests/" + paymentRequestId).get(),
      db.doc("merchantSubscriptions/" + ownerUid).get(),
      db.collection("creatorAuditLog").where("merchantUid", "==", ownerUid).get()
    ]);
    assert(requestDoc.exists && requestDoc.data().status === "paid" &&
      requestDoc.data().paymentConfirmed === true &&
      requestDoc.data().reviewedBy === creatorUid,
      "La demande de paiement n'est pas confirmée dans Firestore.");
    assert(subscription.exists && subscription.data().status === "paid" &&
      subscription.data().lastPaymentRequestId === paymentRequestId &&
      subscription.data().lastPaymentConfirmedBy === creatorUid &&
      subscription.data().paidUntil.toMillis() >= Date.now() + 29 * 86400000,
      "L'abonnement payé pour 30 jours n'est pas confirmé dans Firestore.");
    assert(audits.docs.some(doc => doc.data().action === "merchant_payment_manually_confirmed_and_subscription_activated"),
      "Journal d'audit de confirmation absent.");
  });
  await check("route multi-magasins Créateur — JWT Firebase réel vérifié par Worker, attribution et retrait Firestore", async () => {
    const revoke = await call("/api/admin/subscriptions/multi-store-entitlement", creatorToken, "POST", {
      merchantUid: ownerUid, enabled: false
    });
    assert(revoke.status === 200 && revoke.data.multiStoreEnabled === false,
      "Retrait du droit multi-magasins refusé (HTTP " + revoke.status + ").");
    let subscription = (await db.doc("merchantSubscriptions/" + ownerUid).get()).data();
    assert(subscription.multiStoreEnabled === false &&
      subscription.multiStoreEntitlementUpdatedBy === creatorUid,
      "Retrait non confirmé dans Firestore.");
    const grant = await call("/api/admin/subscriptions/multi-store-entitlement", creatorToken, "POST", {
      merchantUid: ownerUid, enabled: true
    });
    assert(grant.status === 200 && grant.data.multiStoreEnabled === true,
      "Attribution du droit multi-magasins refusée (HTTP " + grant.status + ").");
    subscription = (await db.doc("merchantSubscriptions/" + ownerUid).get()).data();
    const audits = await db.collection("creatorAuditLog").where("merchantUid", "==", ownerUid).get();
    assert(subscription.multiStoreEnabled === true &&
      subscription.multiStoreEntitlementUpdatedBy === creatorUid,
      "Attribution non confirmée dans Firestore.");
    assert(audits.docs.filter(doc => doc.data().action === "merchant_multi_store_entitlement_changed").length >= 2,
      "Journal d'audit attribution/retrait incomplet.");
  });
  await check("rappels d'abonnement — J-7, J-3, J-2, J-1 et expiration dans Firestore TEST", async () => {
    const env = {
      COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: PROJECT,
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
      FIREBASE_CURSOR_SECRET: process.env.FIREBASE_CURSOR_SECRET,
      COMPTIVA_ALLOWED_ORIGIN: process.env.COMPTIVA_ALLOWED_ORIGIN,
      COMPTIVA_REMINDER_UIDS: trialUid
    };
    assert(typeof env.FIREBASE_CURSOR_SECRET === "string" && env.FIREBASE_CURSOR_SECRET.length >= 32, "Secret de curseur TEST absent.");
    const scenarios = [
      ...[7, 3, 2, 1].map(days => ({ days, event: "expiring", id: expiry => "subscription_expiring_" + days + "_" + expiry })),
      { days: 0, event: "expired", id: expiry => "subscription_expired_" + expiry }
    ];
    for (const scenario of scenarios) {
      const expiry = scenario.days === 0
        ? Date.now() - 1000
        : Date.now() + scenario.days * 86400000;
      await db.doc("merchantSubscriptions/" + trialUid).update({ trialEnd: Timestamp.fromMillis(expiry) });
      let scheduledRun;
      await testWorker.scheduled({}, env, { waitUntil(promise) { scheduledRun = promise; } });
      assert(scheduledRun && typeof scheduledRun.then === "function", "Le déclencheur planifié n'a pas démarré le traitement.");
      const result = await scheduledRun;
      const notificationId = scenario.id(expiry);
      const notificationPath = "userNotifications/" + trialUid + "/items/" + notificationId;
      const notification = await db.doc(notificationPath).get();
      assert(result.created >= 1 && notification.exists && notification.data().event === scenario.event,
        "Rappel " + (scenario.days === 0 ? "expiration" : "J-" + scenario.days) + " non créé dans Firestore.");
      let replayRun;
      await testWorker.scheduled({}, env, { waitUntil(promise) { replayRun = promise; } });
      assert(replayRun && typeof replayRun.then === "function", "Le contrôle d'idempotence des rappels n'a pas démarré.");
      const replay = await replayRun;
      assert(replay.created === 0, "Le rappel " + notificationId + " a été créé une seconde fois.");
    }
  });
  const passed = report.filter(x => x.result === "PASS").length;
  assert(passed === report.length, "Tous les contrôles d’intégration doivent réussir sans omission.");
  console.log("BILAN TEST RÉEL : " + passed + " contrôles réussis ; 0 ignoré.");
} finally {
  await cleanup();
  console.log("NETTOYAGE TEST : identités Auth, organisation, magasins, produits, dettes, transferts, demandes de paiement, tickets, abonnements et notifications temporaires supprimés.");
}
