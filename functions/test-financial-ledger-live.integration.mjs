import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

const PROJECT = "comptiva-test";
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
const apiKey = html.match(/apiKey:\s*"([^"]+)"/)?.[1];
if (!apiKey) throw new Error("Clé Web publique Firebase TEST introuvable.");
const runId = randomUUID().replace(/-/g, "");
const orgId = "finlive_" + runId.slice(0, 16);
const storeId = "store_main";
const headers = token => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
let uid = "", idToken = "";
const report = [];
async function check(name, fn) {
  await fn();
  report.push(name);
  console.log("PASS — " + name);
}
async function callable(name, data) {
  const response = await fetch("https://europe-west9-comptiva-test.cloudfunctions.net/" + name, {
    method: "POST", headers: headers(idToken), body: JSON.stringify({ data }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  return { status: response.status, payload: result.result ?? result.data ?? result };
}
async function cleanup() {
  if (orgId) await db.recursiveDelete(db.doc("organizations/" + orgId)).catch(() => {});
  if (uid) {
    await db.doc("merchantDirectory/" + uid).delete().catch(() => {});
    await db.doc("merchantSubscriptions/" + uid).delete().catch(() => {});
  }
  if (idToken) {
    const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:delete?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken }), signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error("Nettoyage de l'identité TEST impossible (HTTP " + response.status + ").");
  }
}
try {
  const email = "comptiva-financial-" + runId + "@example.com";
  const password = randomUUID() + "Aa1!";
  const signup = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
    signal: AbortSignal.timeout(20000)
  });
  const identity = await signup.json().catch(() => ({}));
  assert(signup.ok && identity.localId && identity.idToken, "Création d'identité temporaire Firebase TEST impossible.");
  uid = identity.localId;
  idToken = identity.idToken;
  const future = Timestamp.fromMillis(Date.now() + 30 * 86400000);
  await db.doc("merchantDirectory/" + uid).set({ uid, email, displayName: "COMPTIVA financial TEST " + runId });
  await db.doc("merchantSubscriptions/" + uid).set({ uid, status: "paid", paidUntil: future });
  await db.doc("organizations/" + orgId).set({ ownerUid: uid, status: "active", storeCount: 1, testRunId: runId });
  await db.doc("organizations/" + orgId + "/stores/" + storeId).set({ name: "Magasin financier TEST", status: "active" });
  const productId = "product_" + runId.slice(0, 12);
  const productRef = db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId);
  await productRef.set({ organizationId: orgId, storeId, productId, name: "Produit financier TEST",
    quantity: 10, salePrice: 1000, sku: "FIN-" + runId.slice(0, 8) });

  let saleId = "sale_" + runId.slice(0, 16);
  await check("vente mixte à crédit créée par callable serveur", async () => {
    const r = await callable("recordStoreSale", { orgId, storeId, saleId,
      idempotencyKey: "sale_key_" + runId.slice(0, 16), productId, quantity: 2,
      method: "Mixte", cashAmount: 500, mobileAmount: 0,
      clientName: "Client financier TEST", clientPhone: "" });
    assert(r.status === 200 && r.payload?.ok === true, "Création de vente refusée : " + JSON.stringify(r.payload));
    const sale = (await db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + saleId).get()).data();
    assert(sale.total === 2000 && sale.paidAmount === 500 && sale.creditAmount === 1500 && sale.debtId === "debt_" + saleId,
      "Ventilation vente encaissé/crédit incorrecte.");
  });

  const debtId = "debt_" + saleId;
  await check("paiement de dette postérieur à la vente rapproché", async () => {
    const r = await callable("recordSharedDebtPayment", { orgId, storeId, debtId,
      paymentId: "payment_" + runId.slice(0, 16), idempotencyKey: "payment_key_" + runId.slice(0, 16),
      amount: 200, method: "Espèces" });
    assert(r.status === 200 && r.payload?.ok === true, "Paiement de dette refusé : " + JSON.stringify(r.payload));
  });

  const firstReturn = "return_a_" + runId.slice(0, 12);
  await check("deux retours clients concurrents respectent atomiquement dette, remboursement, stock et journal", async () => {
    const [first, second] = await Promise.all([
      callable("recordStoreCustomerReturn", { orgId, storeId, saleId,
        returnId: firstReturn, idempotencyKey: "return_key_a_" + runId.slice(0, 12),
        quantity: 1, method: "Espèces", reason: "Retour TEST — réduction de dette" }),
      callable("recordStoreCustomerReturn", { orgId, storeId, saleId,
        returnId: secondReturn, idempotencyKey: "return_key_b_" + runId.slice(0, 12),
        quantity: 1, method: "Mobile Money", reason: "Retour TEST — remboursement net" })
    ]);
    assert(first.status === 200 && first.payload?.ok === true &&
      second.status === 200 && second.payload?.ok === true,
      "Un retour concurrent a échoué : " + JSON.stringify({ first: first.payload, second: second.payload }));
    const outcomes = [first.payload, second.payload];
    assert(outcomes.every(x => x.grossReturnAmount === 1000) &&
      outcomes.reduce((sum, x) => sum + x.debtReductionAmount, 0) === 1300 &&
      outcomes.reduce((sum, x) => sum + x.refundAmount, 0) === 700 &&
      outcomes.map(x => x.debtReductionAmount).sort((a, b) => a - b).join(",") === "300,1000" &&
      outcomes.map(x => x.refundAmount).sort((a, b) => a - b).join(",") === "0,700",
      "Ventilation concurrente brute/dette/remboursement incorrecte : " + JSON.stringify(outcomes));
    const debt = (await db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + debtId).get()).data();
    const sale = (await db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + saleId).get()).data();
    const stock = (await productRef.get()).data().quantity;
    assert(debt.amount === 200 && debt.paidAmount === 200 && debt.remaining === 0 &&
      sale.returnedQuantity === 2 && sale.refundedPaidAmount === 700 && stock === 10,
      "Rapprochement dette/vente/stock après retours concurrents incorrect.");
    for (const returnId of [firstReturn, secondReturn]) {
      const ledger = await db.doc("organizations/" + orgId + "/financialLedger/customer_return_" + returnId).get();
      assert(ledger.exists && ledger.data().grossReturnAmount === 1000 &&
        Number.isSafeInteger(ledger.data().debtReductionAmount) &&
        Number.isSafeInteger(ledger.data().refundAmount) &&
        ledger.data().debtReductionAmount + ledger.data().refundAmount === 1000,
        "Écriture du registre financier incomplète pour " + returnId);
    }
  });

  await check("rejeu idempotent du retour sans double mouvement de stock", async () => {
    const before = (await productRef.get()).data().quantity;
    const r = await callable("recordStoreCustomerReturn", { orgId, storeId, saleId,
      returnId: firstReturn, idempotencyKey: "return_key_a_" + runId.slice(0, 12),
      quantity: 1, method: "Espèces", reason: "Retour TEST — réduction de dette" });
    assert(r.status === 200 && r.payload?.alreadyApplied === true,
      "Le rejeu du retour n'a pas été reconnu : " + JSON.stringify(r.payload));
    assert((await productRef.get()).data().quantity === before, "Le rejeu a modifié le stock une seconde fois.");
  });

  const purchaseId = "purchase_" + runId.slice(0, 16);
  await check("retour fournisseur en espèces contrôlé par le serveur", async () => {
    await productRef.update({ quantity: 12 });
    await db.doc("organizations/" + orgId + "/stores/" + storeId + "/purchases/" + purchaseId).set({
      id: purchaseId, organizationId: orgId, storeId, productId, item: "Produit financier TEST",
      supplier: "Fournisseur TEST", quantity: 2, unitPrice: 500, amount: 1000,
      paidAmount: 1000, currency: "GNF", method: "Espèces"
    });
    const returnId = "supplier_return_" + runId.slice(0, 12);
    const r = await callable("recordSupplierReturn", { orgId, storeId, purchaseId,
      returnId, idempotencyKey: "supplier_return_key_" + runId.slice(0, 12),
      quantity: 1, method: "Espèces", reason: "Retour fournisseur TEST" });
    assert(r.status === 200 && r.payload?.refundAmount === 500,
      "Retour fournisseur refusé ou montant incorrect : " + JSON.stringify(r.payload));
    const purchase = (await db.doc("organizations/" + orgId + "/stores/" + storeId + "/purchases/" + purchaseId).get()).data();
    assert((await productRef.get()).data().quantity === 11 && purchase.returnedQuantity === 1,
      "Stock ou pièce d'achat non mis à jour atomiquement.");
  });

  await check("retour fournisseur interdit sur un avoir ou une dette fournisseur", async () => {
    const r = await callable("recordSupplierReturn", { orgId, storeId, purchaseId,
      returnId: "supplier_return_bad_" + runId.slice(0, 8),
      idempotencyKey: "supplier_return_bad_key_" + runId.slice(0, 8),
      quantity: 0.5, method: "Avoir fournisseur", reason: "Doit être refusé" });
    assert(r.status === 400, "Le serveur a accepté un mode de retour fournisseur interdit (HTTP " + r.status + ").");
  });

  console.log("BILAN FINANCIER FIREBASE TEST RÉEL : " + report.length + " contrôles réussis ; 0 ignoré.");
} finally {
  await cleanup();
  console.log("NETTOYAGE FINANCIER TEST : identité temporaire, organisation, magasins, ventes, dettes, paiements, achats, retours, mouvements et journal supprimés.");
}
