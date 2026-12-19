import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaPaymentRequestHandler } from "../cloudflare-payment-request.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const configuredEnv = { ...env, COMPTIVA_ORANGE_MONEY_NUMBER: "+224620000000", COMPTIVA_ORANGE_MONEY_NAME: "COMPTIVA TEST", COMPTIVA_MTN_MONEY_NUMBER: "+224660000000", COMPTIVA_MTN_MONEY_NAME: "COMPTIVA TEST" };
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
    readDocument: async (_env, path) => path.startsWith('merchantSubscriptions/') ? null : null,
    queryRequests: async () => [],
    requireMerchant: async () => ({ uid: "merchant-1" }),
    getDocument: async () => null,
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
  assert.equal(committed.operations.length, 4);
  assert.equal(committed.operations[2].path, "merchantBillingLocks/merchant-1");
  assert.equal(committed.operations[0].fields.amount.integerValue, "75000");
  assert.equal(committed.operations[0].fields.currency.stringValue, "GNF");
  assert.equal(committed.operations[0].fields.billingCurrency.stringValue, "GNF");
  assert.equal(committed.operations[0].fields.paymentConfirmed.booleanValue, false);
  assert.equal(committed.operations[0].transforms[0].setToServerValue, "REQUEST_TIME");
  assert.equal(committed.operations[1].fields.requestId.stringValue, body.requestId);
  assert.equal(committed.operations[3].path, "userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/payment_request_" + body.requestId);
  assert.match(committed.operations[3].fields.message.stringValue, /ne confirme pas la réception du paiement/);
});

test("repeated payment reference returns the existing request without a second create", async () => {
  let commits = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    readDocument: async (_env, path) => path.startsWith('merchantSubscriptions/') ? null : null,
    queryRequests: async () => [],
    requireMerchant: async () => ({ uid: "merchant-1" }),
    getDocument: async (_env, path) => path.includes("merchantPaymentRequestRefs/")
      ? { fields: { requestId: { stringValue: "existing-request-1" } } }
      : path === "merchantPaymentRequests/existing-request-1"
        ? { fields: { status: { stringValue: "pending_manual_verification" }, paymentConfirmed: { booleanValue: false } } }
        : null,
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => { commits++; throw new Error("already exists"); },
    readDocument: async () => null,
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
  assert.equal(commits, 0);
});

test("payment requests never accept client claims of payment, UID or amount", async () => {
  let authCalls = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => { authCalls++; return principal; },
    readDocument: async () => null,
    queryRequests: async () => [],
    requireMerchant: async () => ({ uid: "merchant-1" }),
    getDocument: async () => null,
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
    readDocument: async (_env, path) => path.startsWith('merchantSubscriptions/') ? null : null,
    queryRequests: async () => [],
    requireMerchant: async (_principal, _env) => { allowExpired = true; return { uid: "merchant-1" }; },
    getDocument: async () => null,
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
    readDocument: async (_env, path) => path.startsWith('merchantSubscriptions/') ? null : null,
    queryRequests: async () => [],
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
    readDocument: async (_env, path) => path.startsWith('merchantSubscriptions/') ? null : null,
    queryRequests: async () => [],
    requireMerchant: async () => ({ uid: "merchant-1" }),
    getDocument: async () => null,
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => { writes++; }
  });
  for (const method of ["Orange Money", "MTN MoMo"]) {
    const response = await handler(request({ business: "Boutique", reference: "REF-" + method, method }), env);
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /non configuré côté serveur/);
  }
  assert.equal(writes, 0);
});

test("direct submission rejects invalid server configuration and legacy payment methods", async () => {
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    readDocument: async (_env, path) => path.startsWith('merchantSubscriptions/') ? null : null,
    queryRequests: async () => [],
    requireMerchant: async () => ({ uid: "merchant-1" }),
    getDocument: async () => null,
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


test("XOF subscription request stores the server-defined 5000 FCFA price", async () => {
  let committed;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    readDocument: async (_env, path) => path.startsWith('merchantSubscriptions/') ? null : null,
    queryRequests: async () => [],
    requireMerchant: async () => ({ uid: "merchant-1" }),
    getDocument: async () => null,
    beginTransaction: async () => "tx-test",
    commitTransaction: async (_env, tx, operations) => { committed = operations; },
    sha256: async value => value === "ref-xof" ? "f".repeat(64) : "e".repeat(64)
  });
  const response = await handler(request({ business: "Boutique XOF", reference: "REF-XOF", method: "Orange Money", currency: "XOF" }), configuredEnv);
  assert.equal(response.status, 201);
  assert.equal(committed[0].fields.amount.integerValue, "5000");
  assert.equal(committed[0].fields.currency.stringValue, "XOF");
  assert.ok(committed[3].fields.message.stringValue.includes("5 000 FCFA"));
});

test("unsupported billing currency is rejected before authentication", async () => {
  let authCalls = 0;
  const handler = createComptivaPaymentRequestHandler({ authenticate: async () => { authCalls++; return principal; } });
  const response = await handler(request({ business: "Boutique", reference: "REF", method: "Orange Money", currency: "EUR" }), configuredEnv);
  assert.equal(response.status, 400);
  assert.equal(authCalls, 0);
});


test("billing currency cannot change while a payment request is pending", async () => {
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    beginTransaction: async () => "tx-pending-currency",
    getDocument: async (_env, path) => path === "merchantBillingLocks/merchant-1"
      ? { fields: { requestId: { stringValue: "pending-request" }, currency: { stringValue: "GNF" } } } : null,
    readDocument: async () => null,
    rollbackTransaction: async () => {},
  });
  const response = await handler(request({ business: "Boutique", reference: "REF-XOF", method: "Orange Money", currency: "XOF" }), configuredEnv);
  assert.equal(response.status, 409);
});

test("billing currency cannot change during an active paid subscription", async () => {
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    beginTransaction: async () => "tx-active-subscription",
    getDocument: async (_env, path) => path === "merchantSubscriptions/merchant-1"
      ? { fields: { status: { stringValue: "paid" }, paidUntil: { timestampValue: new Date(Date.now() + 86400000).toISOString() }, billingCurrency: { stringValue: "GNF" } } } : null,
    readDocument: async () => null,
    rollbackTransaction: async () => {}
  });
  const response = await handler(request({ business: "Boutique", reference: "REF-XOF", method: "Orange Money", currency: "XOF" }), configuredEnv);
  assert.equal(response.status, 409);
});

test("an existing merchant billing lock blocks a second request transactionally", async () => {
  let commits = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    readDocument: async () => null,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    getDocument: async (_env, path) => path === "merchantBillingLocks/merchant-1"
      ? { fields: { requestId: { stringValue: "another-request" }, currency: { stringValue: "GNF" } } }
      : null,
    beginTransaction: async () => "tx-lock",
    commitTransaction: async () => { commits++; },
    rollbackTransaction: async () => {},
    sha256: async () => "9".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique", reference: "REF-LOCK", method: "Orange Money", currency: "XOF"
  }), configuredEnv);
  assert.equal(response.status, 409);
  assert.equal(commits, 0);
});

test("a concurrent retry resolves from the transaction-scoped idempotency record", async () => {
  let commits = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    readDocument: async () => null,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    getDocument: async (_env, path) => path.includes("/references/")
      ? { fields: { requestId: { stringValue: "existing-request-2" } } }
      : path === "merchantPaymentRequests/existing-request-2"
        ? { fields: { status: { stringValue: "paid" }, paymentConfirmed: { booleanValue: true } } }
        : null,
    beginTransaction: async () => "tx-dedupe",
    commitTransaction: async () => { commits++; },
    rollbackTransaction: async () => {},
    sha256: async () => "8".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique", reference: "REF-RACE", method: "Orange Money"
  }), configuredEnv);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).requestId, "existing-request-2");
  assert.equal(commits, 0);
});


test("reused reference returns the actual paid status after Creator confirmation", async () => {
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    readDocument: async () => null,
    getDocument: async (_env, path) => path.includes("/references/")
      ? { fields: { requestId: { stringValue: "paid-request-1" } } }
      : path === "merchantPaymentRequests/paid-request-1"
        ? { fields: { status: { stringValue: "paid" }, paymentConfirmed: { booleanValue: true } } }
        : null,
    beginTransaction: async () => "tx-paid-duplicate",
    rollbackTransaction: async () => {},
    sha256: async () => "7".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique", reference: "REF-PAID", method: "Orange Money"
  }), configuredEnv);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, requestId: "paid-request-1", duplicate: true,
    status: "paid", paymentConfirmed: true
  });
});
