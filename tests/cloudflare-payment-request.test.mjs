import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaPaymentRequestHandler } from "../cloudflare-payment-request.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const configuredEnv = { ...env, COMPTIVA_ORANGE_MONEY_NUMBER: "+224620000000", COMPTIVA_ORANGE_MONEY_NAME: "COMPTIVA TEST", COMPTIVA_MTN_MONEY_NUMBER: "+224660000000", COMPTIVA_MTN_MONEY_NAME: "COMPTIVA TEST" };
const configuredXofEnv = { ...configuredEnv, COMPTIVA_ORANGE_MONEY_XOF_NUMBER: "+221770000000", COMPTIVA_ORANGE_MONEY_XOF_NAME: "COMPTIVA XOF" };
const principal = { uid: "merchant-1", claims: { sub: "merchant-1", email: "merchant@example.test" } };
function request(body) {
  return new Request("https://worker.test/api/payments/request", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
}

test("payment request creates a pending manual-verification record atomically", async () => {
  let committed;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    readDocument: async () => ({ db: { profile: { currency: "GNF" } } }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async (_env, tx, operations) => { committed = { tx, operations }; },
    sha256: async value => value === "ref-123" ? "a".repeat(64) : "b".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique test", phone: "620000000", reference: "REF-123", method: "Orange Money"
  }), configuredEnv);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.duplicate, false);
  assert.equal(body.paymentConfirmed, false);
  assert.equal(body.status, "pending_manual_verification");
  assert.equal(committed.tx, "tx-test");
  assert.equal(committed.operations.length, 3);
  assert.equal(committed.operations[0].fields.amount.integerValue, "75000");
  assert.equal(committed.operations[0].fields.paymentConfirmed.booleanValue, false);
  assert.equal(committed.operations[0].transforms[0].setToServerValue, "REQUEST_TIME");
  assert.equal(committed.operations[1].fields.requestId.stringValue, body.requestId);
  assert.equal(committed.operations[2].path, "userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/payment_request_" + body.requestId);
  assert.equal(committed.operations[2].fields.event.stringValue, "payment_request_submitted");
  assert.equal(committed.operations[2].fields.status.stringValue, "unread");
  assert.match(committed.operations[2].fields.message.stringValue, /en attente de vérification manuelle/);
  assert.match(committed.operations[2].fields.message.stringValue, /pas une confirmation de paiement/);
});

test("new merchants must select a currency before submitting an XOF/GNF subscription payment", async () => {
  let commits = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    readDocument: async () => ({ db: {} }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => { commits++; },
    sha256: async () => "g".repeat(64)
  });
  const response = await handler(request({
    business: "Nouvelle boutique", reference: "NO-CURRENCY", method: "Orange Money"
  }), configuredEnv);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Choisis d'abord la devise/);
  assert.equal(commits, 0);
});

test("subscription payment amount and currency are derived from the merchant's saved XOF profile", async () => {
  let committed;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    readDocument: async (_env, path) => {
      assert.equal(path, "users/merchant-1/comptivaData/main");
      return { db: { profile: { currency: "XOF" } } };
    },
    beginTransaction: async () => "tx-test",
    commitTransaction: async (_env, _tx, operations) => { committed = operations; },
    sha256: async () => "f".repeat(64)
  });
  const response = await handler(request({
    business: "Commerce zone FCFA", reference: "XOF-REF", method: "Orange Money"
  }), configuredXofEnv);
  assert.equal(response.status, 201);
  assert.equal(committed[0].fields.amount.integerValue, "5200");
  assert.equal(committed[0].fields.currency.stringValue, "XOF");
  assert.match(committed[2].fields.message.stringValue, /5\s?200 FCFA/);
});

test("XOF payment request is refused when only a GNF beneficiary is configured", async () => {
  let commits = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    readDocument: async () => ({ db: { profile: { currency: "XOF" } } }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => { commits++; },
    sha256: async () => "h".repeat(64)
  });
  const response = await handler(request({
    business: "Commerce FCFA", reference: "XOF-NO-ACCOUNT", method: "Orange Money"
  }), configuredEnv);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /non configuré pour la devise FCFA/);
  assert.equal(commits, 0);
});

test("repeated payment reference returns the existing request without a second create", async () => {
  let commits = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => { commits++; throw new Error("already exists"); },
    readDocument: async (_env, path) => path.endsWith("/comptivaData/main")
      ? { db: { profile: { currency: "GNF" } } }
      : { requestId: "existing-request-1" },
    sha256: async () => "c".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique test", phone: "", reference: "REF-123", method: "MTN MoMo"
  }), configuredEnv);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, requestId: "existing-request-1", duplicate: true,
    status: "pending_manual_verification", paymentConfirmed: false
  });
  assert.equal(commits, 1);
});

test("payment requests never accept client claims of payment, UID or amount", async () => {
  let authCalls = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => { authCalls++; return principal; },
    requireMerchant: async () => ({ uid: "merchant-1" }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => {},
    sha256: async () => "d".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique", reference: "REF", method: "Orange Money",
    uid: "victim", amount: 1, paymentConfirmed: true
  }), configuredEnv);
  assert.equal(response.status, 400);
  assert.equal(authCalls, 0);
});

test("expired subscription is not required to submit a payment request", async () => {
  let allowExpired;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async (_principal, _env) => { allowExpired = true; return { uid: "merchant-1" }; },
    readDocument: async () => ({ db: { profile: { currency: "GNF" } } }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => {},
    sha256: async () => "e".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique", reference: "REF", method: "Orange Money"
  }), configuredEnv);
  assert.equal(response.status, 201);
  assert.equal(allowExpired, true);
});

test("payment request rejects production project and invalid payment method", async () => {
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" })
  });
  assert.equal((await handler(request({
    business: "Boutique", reference: "REF", method: "Orange Money"
  }), { ...env, FIREBASE_PROJECT_ID: "comptiva-6c3cb" })).status, 503);
  assert.equal((await handler(request({
    business: "Boutique", reference: "REF", method: "Crypto"
  }), env)).status, 400);
});

test("direct submission is refused server-side when both providers are unconfigured", async () => {
  let writes = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    readDocument: async () => ({ db: { profile: { currency: "GNF" } } }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => { writes++; }
  });
  for (const method of ["Orange Money", "MTN MoMo"]) {
    const response = await handler(request({ business: "Boutique", reference: "REF-" + method, method }), env);
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /non configuré pour la devise GNF/);
  }
  assert.equal(writes, 0);
});

test("direct submission rejects invalid server configuration and legacy payment methods", async () => {
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    readDocument: async () => ({ db: { profile: { currency: "GNF" } } }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => {}
  });
  for (const invalidEnv of [
    { ...configuredEnv, COMPTIVA_ORANGE_MONEY_NAME: "" },
    { ...configuredEnv, COMPTIVA_ORANGE_MONEY_NUMBER: "numéro-invalide" }
  ]) {
    const response = await handler(request({ business: "Boutique", reference: "REF", method: "Orange Money" }), invalidEnv);
    assert.equal(response.status, 409);
  }
  for (const method of ["Virement", "Autre", "Crypto"]) {
    const response = await handler(request({ business: "Boutique", reference: "REF", method }), configuredEnv);
    assert.equal(response.status, 400);
  }
});
