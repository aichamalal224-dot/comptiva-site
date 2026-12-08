import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { processComptivaSubscriptionReminders } from "../cloudflare-subscription-reminders.mjs";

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
const createdAuthTokens = [];
const creatorUid = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const createdPaths = [];
const headers = token => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const report = [];
let ownerToken, sellerToken, trialToken;

async function createIdentity(label) {
  const identityEmail = "comptiva-test-" + runId + "-" + label + "@example.com";
  const password = randomUUID() + "Aa1!";
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: identityEmail, password, returnSecureToken: true }), signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.idToken !== "string" || typeof result.localId !== "string") {
    throw new Error("Création d'identité Firebase TEST impossible (HTTP " + response.status + ").");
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
async function check(name, fn) {
  const result = await fn();
  report.push({ name, result: "PASS" });
  console.log("PASS — " + name);
  return result;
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
  const owner = await createIdentity("owner");
  const seller = await createIdentity("seller");
  const trial = await createIdentity("trial");
  ownerUid = owner.uid; sellerUid = seller.uid; trialUid = trial.uid;
  ownerToken = owner.idToken; sellerToken = seller.idToken; trialToken = trial.idToken;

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
  await check("présence vendeur — écriture authentifiée", async () => {
    const r = await call("/api/stores/" + orgId + "/" + storeId + "/seller-presence", sellerToken, "POST", { online: true });
    assert(r.status === 200 && r.data.data?.online === true, "Présence vendeur non enregistrée (HTTP " + r.status + ").");
    const member = (await db.doc("organizations/" + orgId + "/members/" + sellerUid).get()).data();
    assert(member.online === true && member.lastSeenAt?.toMillis() > 0, "Présence non confirmée dans Firestore.");
  });
  await check("demande de paiement commerçant — création atomique", async () => {
    const r = await call("/api/payments/request", ownerToken, "POST", {
      business: "COMPTIVA TEST " + runId.slice(0, 8), phone: "+224600000000",
      reference: "TEST-" + runId, method: "Orange Money"
    });
    assert(r.status === 201 && r.data.ok === true && r.data.paymentConfirmed === false, "Demande paiement inattendue (HTTP " + r.status + ").");
    const snap = await db.collection("merchantPaymentRequests").where("merchantUid", "==", ownerUid).get();
    assert(snap.size === 1 && snap.docs[0].data().status === "pending_manual_verification", "Demande absente ou statut incorrect dans Firestore.");
    return r.data.requestId;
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
  await check("support — liste et conversation du propriétaire", async () => {
    const list = await call("/api/support/tickets", ownerToken);
    const conversation = await call("/api/support/conversation?ticketId=" + encodeURIComponent(ticketId), ownerToken);
    assert(list.status === 200 && list.data.tickets?.some(t => t.id === ticketId), "Ticket absent de la liste (HTTP " + list.status + "): " + JSON.stringify(list.data));
    assert(conversation.status === 200 && conversation.data.messages?.some(m => m.body.includes(runId)), "Conversation absente.");
  });
  await check("essai 14 jours — création côté serveur", async () => {
    const r = await call("/api/subscriptions/start-trial", trialToken, "POST", {});
    assert(r.status === 201 && r.data.created === true && r.data.status === "trial", "Essai non créé (HTTP " + r.status + ").");
    const sub = (await db.doc("merchantSubscriptions/" + trialUid).get()).data();
    assert(sub.status === "trial" && sub.trialEnd.toMillis() - sub.trialStart.toMillis() === 14 * 86400000, "Dates d'essai incorrectes dans Firestore.");
  });
  console.log("BILAN TEST RÉEL : " + report.length + " contrôles réussis.");
} finally {
  await cleanup();
  console.log("NETTOYAGE TEST : identités Auth, organisation, magasins, produits, dettes, transferts, demandes de paiement, tickets et abonnements temporaires supprimés.");
}
