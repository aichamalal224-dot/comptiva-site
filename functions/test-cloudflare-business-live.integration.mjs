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
const app = getApps()[0] || initializeApp({ credential: cert(serviceAccount), projectId: PROJECT });
const db = getFirestore(app);
const testWorkerEnv = {
  COMPTIVA_ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: PROJECT,
  FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
  FIREBASE_CURSOR_SECRET: process.env.FIREBASE_CURSOR_SECRET
};
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const apiKey = html.match(/apiKey\s*:\s*[\'"]([^\'"]+)[\'"]/)?.[1];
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
const createdAuthTokens = [];
let creatorUid = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const createdPaths = [];
const headers = token => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const report = [];
let ownerToken, sellerToken, trialToken;
let paymentRequestId = "";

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
  return { uid: result.localId, email: identityEmail, password, idToken: result.idToken };
}
async function call(path, token, method = "GET", body) {
  const response = await fetch(WORKER + path, {
    method, headers: headers(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000)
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
  const support = await db.collection("supportTickets").where("merchantUid", "==", ownerUid).get().catch(() => null);
  if (support) for (const doc of support.docs) await db.recursiveDelete(doc.ref);
  const paymentRequests = await db.collection("merchantPaymentRequests").where("merchantUid", "==", ownerUid).get().catch(() => null);
  if (paymentRequests) for (const doc of paymentRequests.docs) await doc.ref.delete();
  await recursiveDelete("merchantPaymentRequestRefs/" + ownerUid).catch(() => {});
  const audits = await db.collection("creatorAuditLog").where("merchantUid", "==", ownerUid).get().catch(() => null);
  if (audits) for (const doc of audits.docs) await doc.ref.delete();
  await recursiveDelete("organizations/" + orgId).catch(() => {});
  for (const uid of [ownerUid, sellerUid, trialUid].filter(Boolean)) {
    await recursiveDelete("merchantFinancialOperations/" + uid).catch(() => {});
    await db.doc("merchantDirectory/" + uid).delete();
    await db.doc("merchantSubscriptions/" + uid).delete();
    await recursiveDelete("users/" + uid);
  }
  for (const token of createdAuthTokens) {
    const deleted = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:delete?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }), signal: AbortSignal.timeout(10000)
    });
    if (!deleted.ok) throw new Error("Suppression d'une identité Firebase TEST impossible (HTTP " + deleted.status + ").");
  }
  if (ownerUid) {
    const [directory, subscription, organization, remainingRequests, remainingTickets] = await Promise.all([
      db.doc("merchantDirectory/" + ownerUid).get(),
      db.doc("merchantSubscriptions/" + ownerUid).get(),
      db.doc("organizations/" + orgId).get(),
      db.collection("merchantPaymentRequests").where("merchantUid", "==", ownerUid).get(),
      db.collection("supportTickets").where("merchantUid", "==", ownerUid).get()
    ]);
    if (directory.exists || subscription.exists || organization.exists || remainingRequests.size || remainingTickets.size) {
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
  ownerUid = owner.uid; sellerUid = seller.uid; trialUid = trial.uid;
  ownerToken = owner.idToken; sellerToken = seller.idToken; trialToken = trial.idToken;
  // Use the explicitly configured Creator UID in Firebase TEST. Avoid accounts:lookup:
  // the deploy service account may mint custom tokens without Firebase Auth user-read access.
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
      // Verify the exchanged Firebase ID token cryptographically with Firebase Admin.
      // The response's optional localId field is diagnostic only; the signed token's
      // verified UID and project claims are the authoritative identity.
      verifiedCreatorToken = await getAuth(app).verifyIdToken(creatorAuth.idToken);
    } catch (error) {
      creatorTokenVerificationError = typeof error?.code === "string" ? error.code : "TOKEN_VERIFICATION_FAILED";
    }
  }
  const creatorIdentityValid = creatorSignIn.ok &&
    typeof creatorAuth.idToken === "string" &&
    verifiedCreatorToken?.uid === creatorUid &&
    creatorClaims.sub === creatorUid &&
    creatorClaims.user_id === creatorUid &&
    creatorClaims.aud === PROJECT &&
    creatorClaims.iss === "https://securetoken.google.com/" + PROJECT;
  console.log("Diagnostic identité Créateur TEST :", JSON.stringify({
    httpStatus: creatorSignIn.status,
    hasIdToken: typeof creatorAuth.idToken === "string",
    customTokenUidMatches: customClaims.uid === creatorUid,
    customTokenAudienceValid: customClaims.aud === "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    returnedLocalIdMatches: creatorAuth.localId === creatorUid,
    verifiedUidMatches: verifiedCreatorToken?.uid === creatorUid,
    returnedSubjectMatches: creatorClaims.sub === creatorUid,
    returnedUserIdMatches: creatorClaims.user_id === creatorUid,
    returnedAudienceIsTest: creatorClaims.aud === PROJECT,
    returnedIssuerIsTest: creatorClaims.iss === "https://securetoken.google.com/" + PROJECT,
    verificationError: creatorTokenVerificationError
  }));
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
  await db.doc("merchantDirectory/" + trialUid).set({ uid: trialUid, email: trial.email, displayName: "COMPTIVA TRIAL TEST " + runId });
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

  // Seed disposable legacy snapshot data for the TEST-only financial ledger.
  const financialMainRef = db.doc("users/" + ownerUid + "/comptivaData/main");
  const financialDate = new Date().toISOString().slice(0, 10);
  const customerSaleId = "sale_" + runId.slice(0, 12);
  const supplierPurchaseId = "purchase_" + runId.slice(0, 12);
  const customerReturnId = "returnc_" + runId.slice(0, 12);
  const supplierReturnId = "returns_" + runId.slice(0, 12);
  const paidSaleId = "sale_paid_" + runId.slice(0, 10);
  const creditSaleId = "sale_credit_" + runId.slice(0, 10);
  const creditDebtId = "debt_sale_" + runId.slice(0, 10);
  const partialDebtId = "debt_partial_" + runId.slice(0, 10);
  const overpayDebtId = "debt_overpay_" + runId.slice(0, 10);
  const creditApplyDebtId = "debt_apply_" + runId.slice(0, 10);
  await financialMainRef.set({ db: {
    products: [
      { id: "product_customer_" + runId.slice(0, 8), name: "Riz TEST", quantity: 2, purchasePrice: 5000, salePrice: 7000, alertAt: 0 },
      { id: "product_supplier_" + runId.slice(0, 8), name: "Farine TEST", quantity: 5, purchasePrice: 5000, salePrice: 7000, alertAt: 0 }
    ],
    sales: [{
      id: customerSaleId, product: "Riz TEST", stockProductId: "product_customer_" + runId.slice(0, 8),
      quantity: 2, unitPrice: 7000, total: 14000, date: financialDate,
      saleType: "paid", clientId: "client_" + runId.slice(0, 8),
      paidAmount: 14000, creditAmount: 0, method: "Espèces"
    }],
    purchases: [{
      id: supplierPurchaseId, item: "Farine TEST", supplier: "Fournisseur TEST",
      productId: "product_supplier_" + runId.slice(0, 8), quantity: 4, amount: 20000,
      date: financialDate, method: "Espèces", note: "Achat jetable d'intégration"
    }],
    expenses: [],
    debts: [
      { id: partialDebtId, clientId: "client_" + runId.slice(0, 8), amount: 3500, date: financialDate, description: "Dette partielle TEST" },
      { id: overpayDebtId, clientId: "client_" + runId.slice(0, 8), amount: 2000, date: financialDate, description: "Dette trop-perçu TEST" },
      { id: creditApplyDebtId, clientId: "client_" + runId.slice(0, 8), amount: 1000, date: financialDate, description: "Dette réglée par avoir TEST" }
    ],
    payments: [], clients: [{ id: "client_" + runId.slice(0, 8), name: "Client TEST" }], customerCredits: []
  }});
  createdPaths.push("users/" + ownerUid + "/comptivaData/main");


  await check("registre financier TEST — retour client partiel, avoir et restauration atomique du stock", async () => {
    const record = {
      id: customerReturnId, saleId: customerSaleId, quantity: 0.5,
      date: financialDate, reason: "Retour client de test automatisé",
      restock: true, settlement: "Avoir client"
    };
    const response = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: customerReturnId, type: "saleReturn", record
    });
    assert(response.status === 201 && response.data.ok === true &&
      response.data.amount === 3500 && response.data.stockRestored === true &&
      typeof response.data.stockRestoredAt === "string",
      "Retour client TEST refusé ou confirmation serveur incomplète (HTTP " + response.status + ").");
    const snapshot = (await financialMainRef.get()).data().db;
    const product = snapshot.products.find(item => item.id === "product_customer_" + runId.slice(0, 8));
    assert(product?.quantity === 2.5 &&
      snapshot.saleReturns?.some(item => item.id === customerReturnId && item.amount === 3500) &&
      snapshot.customerCredits?.some(item => item.sourceSaleReturnId === customerReturnId && item.amount === 3500),
      "Le retour client, l'avoir ou la restauration du stock n'est pas atomique dans Firestore.");
    const audit = await db.doc("merchantFinancialOperations/" + ownerUid + "/entries/" + customerReturnId).get();
    assert(audit.exists && audit.data().type === "saleReturn" && audit.data().result?.amount === 3500,
      "L'écriture d'audit immuable du retour client est absente.");
    return { amount: response.data.amount, stockAfterReturn: product.quantity };
  });

  await check("registre financier TEST — idempotence du retour client et refus du dépassement", async () => {
    const record = {
      id: customerReturnId, saleId: customerSaleId, quantity: 0.5,
      date: financialDate, reason: "Retour client de test automatisé",
      restock: true, settlement: "Avoir client"
    };
    const replay = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: customerReturnId, type: "saleReturn", record
    });
    assert(replay.status === 200 && replay.data.alreadyApplied === true && replay.data.amount === 3500,
      "La répétition du retour client n'est pas idempotente.");
    const excessiveId = customerReturnId + "_extra";
    const excessive = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: excessiveId, type: "saleReturn",
      record: { ...record, id: excessiveId, quantity: 2 }
    });
    assert(excessive.status === 409 &&
      !(await db.doc("merchantFinancialOperations/" + ownerUid + "/entries/" + excessiveId).get()).exists,
      "Le serveur a accepté un retour client supérieur à la quantité encore retournable.");
    const snapshot = (await financialMainRef.get()).data().db;
    assert(snapshot.products.find(item => item.id === "product_customer_" + runId.slice(0, 8)).quantity === 2.5,
      "Le rejeu ou le dépassement a modifié le stock.");
    return { replay: "idempotent", excessiveReturn: "blocked" };
  });

  await check("registre financier TEST — retour fournisseur partiel et décrémentation atomique du stock", async () => {
    const record = {
      id: supplierReturnId, purchaseId: supplierPurchaseId, quantity: 1.5,
      date: financialDate, reason: "Retour fournisseur de test automatisé",
      settlement: "Avoir fournisseur"
    };
    const response = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: supplierReturnId, type: "supplierReturn", record
    });
    assert(response.status === 201 && response.data.ok === true &&
      response.data.amount === 7500 && response.data.stockReduced === true,
      "Retour fournisseur TEST refusé ou montant serveur incorrect (HTTP " + response.status + ").");
    const snapshot = (await financialMainRef.get()).data().db;
    const product = snapshot.products.find(item => item.id === "product_supplier_" + runId.slice(0, 8));
    assert(product?.quantity === 3.5 &&
      snapshot.supplierReturns?.some(item => item.id === supplierReturnId && item.amount === 7500),
      "Le retour fournisseur ou la décrémentation du stock n'est pas atomique dans Firestore.");
    const audit = await db.doc("merchantFinancialOperations/" + ownerUid + "/entries/" + supplierReturnId).get();
    assert(audit.exists && audit.data().type === "supplierReturn" && audit.data().result?.amount === 7500,
      "L'écriture d'audit immuable du retour fournisseur est absente.");
    return { amount: response.data.amount, stockAfterReturn: product.quantity };
  });

  await check("registre financier TEST — idempotence du retour fournisseur et refus du dépassement", async () => {
    const record = {
      id: supplierReturnId, purchaseId: supplierPurchaseId, quantity: 1.5,
      date: financialDate, reason: "Retour fournisseur de test automatisé",
      settlement: "Avoir fournisseur"
    };
    const replay = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: supplierReturnId, type: "supplierReturn", record
    });
    assert(replay.status === 200 && replay.data.alreadyApplied === true && replay.data.amount === 7500,
      "La répétition du retour fournisseur n'est pas idempotente.");
    const excessiveId = supplierReturnId + "_extra";
    const excessive = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: excessiveId, type: "supplierReturn",
      record: { ...record, id: excessiveId, quantity: 3 }
    });
    assert(excessive.status === 409 &&
      !(await db.doc("merchantFinancialOperations/" + ownerUid + "/entries/" + excessiveId).get()).exists,
      "Le serveur a accepté un retour fournisseur supérieur à la quantité achetée encore retournable.");
    const snapshot = (await financialMainRef.get()).data().db;
    assert(snapshot.products.find(item => item.id === "product_supplier_" + runId.slice(0, 8)).quantity === 3.5,
      "Le rejeu ou le dépassement a modifié le stock.");
    return { replay: "idempotent", excessiveReturn: "blocked" };
  });


  await check("registre financier TEST — vente payée, débit de stock et audit atomiques", async () => {
    const record = {
      id: paidSaleId, product: "Riz TEST", stockProductId: "product_customer_" + runId.slice(0, 8),
      quantity: 0.5, unitPrice: 7000, total: 3500, date: financialDate,
      saleType: "paid", clientId: "", method: "Orange Money",
      paidAmount: 3500, creditAmount: 0, cashPart: 0, mobilePart: 0
    };
    const response = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: paidSaleId, type: "sale", record
    });
    assert(response.status === 201 && response.data.ok === true && response.data.stockDeducted === true,
      "Vente payée refusée ou débit de stock non confirmé (HTTP " + response.status + " : " + (response.data?.error || "sans détail") + ").");
    const snapshot = (await financialMainRef.get()).data().db;
    const product = snapshot.products.find(item => item.id === "product_customer_" + runId.slice(0, 8));
    assert(product.quantity === 2.0 && snapshot.sales.some(item => item.id === paidSaleId),
      "Vente et débit de stock non atomiques (stock attendu 2 après retour client puis vente de 0,5 ; obtenu " + product.quantity + ").");
    const audit = await db.doc("merchantFinancialOperations/" + ownerUid + "/entries/" + paidSaleId).get();
    assert(audit.exists && audit.data().type === "sale", "Audit de vente absent.");
    const replay = await call("/api/financial/entry", ownerToken, "POST", { operationId: paidSaleId, type: "sale", record });
    assert(replay.status === 200 && replay.data.alreadyApplied === true,
      "La répétition de vente n'est pas idempotente.");
    const excessiveId = paidSaleId + "_extra";
    const excessive = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: excessiveId, type: "sale",
      record: { ...record, id: excessiveId, quantity: 2.5, total: 17500, paidAmount: 17500 }
    });
    assert(excessive.status === 409 &&
      !(await db.doc("merchantFinancialOperations/" + ownerUid + "/entries/" + excessiveId).get()).exists,
      "Contrôle survente incorrect : HTTP " + excessive.status + ", réponse " + JSON.stringify(excessive.data) + ", écriture audit " + (await db.doc("merchantFinancialOperations/" + ownerUid + "/entries/" + excessiveId).get()).exists + ", stock " + (await financialMainRef.get()).data().db.products.find(item => item.id === "product_customer_" + runId.slice(0, 8)).quantity + ".");
    return { stockAfterSale: product.quantity, replay: "idempotent", oversell: "blocked" };
  });

  await check("registre financier TEST — vente à crédit et dette client créées atomiquement", async () => {
    const record = {
      id: creditSaleId, product: "Riz TEST", stockProductId: "product_customer_" + runId.slice(0, 8),
      quantity: 0.5, unitPrice: 7000, total: 3500, date: financialDate,
      saleType: "credit", clientId: "client_" + runId.slice(0, 8),
      method: "Crédit client", paidAmount: 0, creditAmount: 3500,
      cashPart: 0, mobilePart: 0, debtId: creditDebtId
    };
    const response = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: creditSaleId, type: "sale", record
    });
    assert(response.status === 201 && response.data.ok === true && response.data.stockDeducted === true,
      "Vente à crédit refusée (HTTP " + response.status + ").");
    const snapshot = (await financialMainRef.get()).data().db;
    const debt = snapshot.debts.find(item => item.id === creditDebtId);
    const product = snapshot.products.find(item => item.id === "product_customer_" + runId.slice(0, 8));
    assert(debt && debt.saleId === creditSaleId && debt.amount === 3500 && product.quantity === 1.5,
      "Dette liée ou débit de stock non atomique (stock attendu 1,5 après seconde vente ; obtenu " + product.quantity + ").");
    return { debtId: debt.id, stockAfterSale: product.quantity };
  });


  await check("registre financier TEST — paiement partiel, paiement total et idempotence", async () => {
    const paymentId = "pay_partial_" + runId.slice(0, 10);
    const record = { id: paymentId, debtId: partialDebtId, amount: 1000, date: financialDate, method: "Espèces" };
    const first = await call("/api/financial/entry", ownerToken, "POST", { operationId: paymentId, type: "debtPayment", record });
    assert(first.status === 201 && first.data.appliedAmount === 1000 && first.data.remainingAfter === 2500,
      "Paiement partiel incorrect : " + JSON.stringify(first.data));
    const replay = await call("/api/financial/entry", ownerToken, "POST", { operationId: paymentId, type: "debtPayment", record });
    assert(replay.status === 200 && replay.data.alreadyApplied === true, "Le rejeu du paiement n'est pas idempotent.");
    const finalId = paymentId + "_final";
    const finalRecord = { id: finalId, debtId: partialDebtId, amount: 2500, date: financialDate, method: "Orange Money" };
    const finalPayment = await call("/api/financial/entry", ownerToken, "POST", { operationId: finalId, type: "debtPayment", record: finalRecord });
    const snapshot = (await financialMainRef.get()).data().db;
    const debtPayments = snapshot.payments.filter(item => item.debtId === partialDebtId);
    assert(finalPayment.status === 201 && finalPayment.data.remainingAfter === 0 &&
      debtPayments.reduce((sum,item) => sum + item.amount,0) === 3500,
      "Règlement total incohérent : HTTP " + finalPayment.status + " ; réponse=" + JSON.stringify(finalPayment.data) + " ; paiements=" + JSON.stringify(debtPayments));
    return { partial: 1000, final: 2500, remaining: 0, replay: "idempotent" };
  });

  await check("registre financier TEST — trop-perçu converti en avoir puis utilisé sans dépassement", async () => {
    const paymentId = "pay_overpay_" + runId.slice(0, 10);
    const record = { id: paymentId, debtId: overpayDebtId, amount: 2500, date: financialDate, method: "Mobile Money" };
    const paid = await call("/api/financial/entry", ownerToken, "POST", { operationId: paymentId, type: "debtPayment", record });
    assert(paid.status === 201 && paid.data.appliedAmount === 2000 && paid.data.surplus === 500,
      "Le trop-perçu n'a pas été isolé en avoir : " + JSON.stringify(paid.data));
    const creditId = paymentId + "_credit";
    const applyId = "apply_credit_" + runId.slice(0, 10);
    const applyRecord = { id: applyId, debtId: creditApplyDebtId, creditId, amount: 400, date: financialDate };
    const applied = await call("/api/financial/entry", ownerToken, "POST", { operationId: applyId, type: "creditApply", record: applyRecord });
    assert(applied.status === 201 && applied.data.appliedAmount === 400 &&
      applied.data.remainingAfter === 600 && applied.data.creditRemaining === 100,
      "L'avoir n'a pas été appliqué correctement : " + JSON.stringify(applied.data));
    const excessiveId = applyId + "_extra";
    const excessive = await call("/api/financial/entry", ownerToken, "POST", {
      operationId: excessiveId, type: "creditApply",
      record: { ...applyRecord, id: excessiveId, amount: 200 }
    });
    const snapshot = (await financialMainRef.get()).data().db;
    const issued = snapshot.customerCredits.find(item => item.id === creditId);
    const used = snapshot.customerCredits.filter(item => item.type === "applied" && item.sourceCreditId === creditId)
      .reduce((sum,item) => sum + item.amount,0);
    assert(excessive.status === 409 && issued.amount - used === 100,
      "Le serveur a autorisé une utilisation d'avoir supérieure au solde disponible.");
    return { overpaymentCredit: 500, applied: 400, creditRemaining: 100, excessiveUse: "blocked" };
  });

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
  await check("liste des demandes de paiement — lecture propriétaire", async () => {
    const r = await call("/api/payments/requests", ownerToken);
    assert(r.status === 200 && r.data.requests?.some(x => x.merchantUid === ownerUid), "Liste de demandes incorrecte (HTTP " + r.status + ").");
  });
  let ticketId = "";
  await check("support — création du ticket et premier message", async () => {
    const r = await call("/api/support/messages", ownerToken, "POST", {
      subject: "Vérification intégration TEST", category: "integration-test",
      body: "Message temporaire automatisé " + runId
    });
    assert(r.status === 201 && r.data.ticketId, "Ticket support non créé (HTTP " + r.status + ").");
    ticketId = r.data.ticketId;
    const ticket = await db.doc("supportTickets/" + ticketId).get();
    const messages = await db.collection("supportTickets/" + ticketId + "/messages").get();
    assert(ticket.exists && ticket.data().merchantUid === ownerUid && messages.size === 1, "Ticket/message non confirmé dans Firestore.");
  });
  await check("support — liste des tickets du propriétaire", async () => {
    const list = await call("/api/support/tickets", ownerToken);
    assert(list.status === 200 && list.data.tickets?.some(t => t.id === ticketId), "Ticket absent de la liste (HTTP " + list.status + "): " + JSON.stringify(list.data));
  });
  await check("support — lecture de la conversation du propriétaire", async () => {
    const conversation = await call("/api/support/conversation?ticketId=" + encodeURIComponent(ticketId), ownerToken);
    assert(conversation.status === 200 && conversation.data.messages?.some(m => m.body.includes(runId)), "Conversation absente.");
  });

  await check("essai 14 jours — création côté serveur", async () => {
    const r = await call("/api/subscriptions/start-trial", trialToken, "POST", {});
    assert(r.status === 201 && r.data.created === true && r.data.status === "trial", "Essai non créé (HTTP " + r.status + ").");
    const sub = (await db.doc("merchantSubscriptions/" + trialUid).get()).data();
    assert(sub.status === "trial" && sub.trialEnd.toMillis() - sub.trialStart.toMillis() === 14 * 86400000, "Dates d'essai incorrectes dans Firestore.");
  });

  await check("synchronisation Firestore réelle — écriture, relecture sur une seconde session et isolation", async () => {
    const secondLoginResponse = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: owner.email, password: owner.password, returnSecureToken: true }),
      signal: AbortSignal.timeout(20000)
    });
    const secondLogin = await secondLoginResponse.json().catch(() => ({}));
    assert(secondLoginResponse.ok && secondLogin.localId === ownerUid && typeof secondLogin.idToken === "string",
      "Deuxième session Firebase du même commerçant impossible.");
    const documentUrl = "https://firestore.googleapis.com/v1/projects/" + PROJECT +
      "/databases/(default)/documents/users/" + ownerUid + "/comptivaData/main";
    const marker = "sync-" + runId;
    const write = await fetch(documentUrl + "?updateMask.fieldPaths=syncAuditMarker", {
      method: "PATCH", headers: headers(ownerToken),
      body: JSON.stringify({ fields: { syncAuditMarker: { stringValue: marker } } }),
      signal: AbortSignal.timeout(20000)
    });
    assert(write.ok, "Écriture du document métier Firebase refusée (HTTP " + write.status + ").");
    const secondRead = await fetch(documentUrl, {
      headers: headers(secondLogin.idToken), signal: AbortSignal.timeout(20000)
    });
    const secondDocument = await secondRead.json().catch(() => ({}));
    assert(secondRead.ok && secondDocument.fields?.syncAuditMarker?.stringValue === marker,
      "La deuxième session n'a pas relu la donnée confirmée par le serveur.");
    const isolatedRead = await fetch(documentUrl, {
      headers: headers(trialToken), signal: AbortSignal.timeout(20000)
    });
    assert(isolatedRead.status === 403, "Un autre compte a pu lire les données du commerçant (HTTP " + isolatedRead.status + ").");
  });

  await check("blocage serveur après expiration — ventes, achats, remboursements, transferts et vendeurs", async () => {
    const subscriptionRef = db.doc("merchantSubscriptions/" + ownerUid);
    const original = (await subscriptionRef.get()).data();
    assert(original && original.status === "paid", "Abonnement de référence TEST absent.");
    await subscriptionRef.update({ paidUntil: Timestamp.fromMillis(Date.now() - 1000) });
    try {
      const checks = [
        ["vente", "/api/sales/record?orgId=" + orgId + "&storeId=" + storeId, ownerToken, {
          saleId: "expired_sale_" + runId.slice(0, 10), idempotencyKey: "expired_sale_key_" + runId.slice(0, 8),
          productId, quantity: 1, method: "Espèces"
        }],
        ["achat fournisseur", "/api/orders/supplier?orgId=" + orgId + "&storeId=" + storeId, ownerToken, {
          orderId: "expired_order_" + runId.slice(0, 10), idempotencyKey: "expired_order_key_" + runId.slice(0, 8),
          supplierName: "Fournisseur TEST", lines: [{ productId, quantity: 1, unitCost: 1000 }]
        }],
        ["transfert de stock", "/api/transfers/create?orgId=" + orgId + "&fromStoreId=" + storeId, ownerToken, {
          transferId: "expired_transfer_" + runId.slice(0, 10), idempotencyKey: "expired_transfer_key_" + runId.slice(0, 8),
          toStoreId: secondStoreId, productId, quantity: 1
        }],
        ["remboursement de dette", "/api/debts/shared-payment", ownerToken, {
          orgId, storeId, debtStoreId: storeId, debtId,
          paymentId: "expired_payment_" + runId.slice(0, 10),
          idempotencyKey: "expired_payment_key_" + runId.slice(0, 8),
          amount: 100, method: "Espèces"
        }],
        ["écriture vendeur", "/api/stores/" + orgId + "/" + storeId + "/seller-presence", sellerToken, { online: false }]
      ];
      for (const [label, path, token, body] of checks) {
        const response = await call(path, token, "POST", body);
        assert(response.status === 403, label + " non bloqué côté Worker après expiration (HTTP " + response.status + ").");
      }
      const [sale, order, transfer, payment] = await Promise.all([
        db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/expired_sale_" + runId.slice(0, 10)).get(),
        db.doc("organizations/" + orgId + "/orders/expired_order_" + runId.slice(0, 10)).get(),
        db.doc("organizations/" + orgId + "/transfers/expired_transfer_" + runId.slice(0, 10)).get(),
        db.doc("organizations/" + orgId + "/stores/" + storeId + "/payments/expired_payment_" + runId.slice(0, 10)).get()
      ]);
      assert(!sale.exists && !order.exists && !transfer.exists && !payment.exists,
        "Une opération a modifié Firestore malgré l'abonnement expiré.");
    } finally {
      await subscriptionRef.update({ paidUntil: original.paidUntil });
    }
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
    assert(sale.exists && sale.data().total === 1000 && movement.exists && product.data().quantity === 8, "Vente, mouvement ou stock incorrect après vente.");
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
  await check("rappels d'abonnement — traitement réel limité aux données temporaires du test", async () => {
    const expiry = Date.now() + 7 * 86400000;
    await db.doc("merchantSubscriptions/" + trialUid).update({ trialEnd: Timestamp.fromMillis(expiry) });
    const env = {
      COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: PROJECT,
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
      FIREBASE_CURSOR_SECRET: process.env.FIREBASE_CURSOR_SECRET,
      COMPTIVA_ALLOWED_ORIGIN: process.env.COMPTIVA_ALLOWED_ORIGIN,
      COMPTIVA_REMINDER_UIDS: trialUid
    };
    assert(typeof env.FIREBASE_CURSOR_SECRET === "string" && env.FIREBASE_CURSOR_SECRET.length >= 32, "Secret de curseur TEST absent.");
    let scheduledRun;
    await testWorker.scheduled({}, env, { waitUntil(promise) { scheduledRun = promise; } });
    assert(scheduledRun && typeof scheduledRun.then === "function", "Le déclencheur planifié n'a pas démarré le traitement.");
    const result = await scheduledRun;
    const notificationId = "subscription_expiring_7_" + expiry;
    const notification = await db.doc("userNotifications/" + trialUid + "/items/" + notificationId).get();
    assert(result.created >= 1 && notification.exists && notification.data().event === "expiring" &&
      notification.data().type === "subscription" && notification.data().status === "unread",
      "Rappel 7 jours absent ou champs de notification incorrects.");
    const read = await call("/api/notifications/read", trialToken, "POST", { notificationId });
    const readBack = await db.doc("userNotifications/" + trialUid + "/items/" + notificationId).get();
    assert(read.status === 200 && read.data.ok === true && readBack.data().status === "read",
      "Marquage comme lu non confirmé par Firestore.");
    const expiredAt = Date.now() - 1000;
    await db.doc("merchantSubscriptions/" + trialUid).update({
      status: "expired", trialEnd: Timestamp.fromMillis(expiredAt)
    });
    let expiredRun;
    await testWorker.scheduled({}, env, { waitUntil(promise) { expiredRun = promise; } });
    const expiredResult = await expiredRun;
    const expiredId = "subscription_expired_" + expiredAt;
    const expiredNotice = await db.doc("userNotifications/" + trialUid + "/items/" + expiredId).get();
    assert(expiredResult.created >= 1 && expiredNotice.exists &&
      expiredNotice.data().type === "subscription" && expiredNotice.data().event === "expired" &&
      expiredNotice.data().status === "unread",
      "Notification d'expiration absente pour une fiche déjà marquée expired.");
  });
  const passed = report.filter(x => x.result === "PASS").length;
  assert(passed === report.length, "Tous les contrôles d’intégration doivent réussir sans omission.");
  console.log("BILAN TEST RÉEL : " + passed + " contrôles réussis ; 0 ignoré.");
} finally {
  await cleanup();
  console.log("NETTOYAGE TEST : identités Auth, organisation, magasins, produits, dettes, transferts, demandes de paiement, tickets et abonnements temporaires supprimés.");
}
