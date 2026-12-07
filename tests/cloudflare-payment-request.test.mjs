import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaPaymentRequestHandler } from "../cloudflare-payment-request.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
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
    beginTransaction: async () => "tx-test",
    commitTransaction: async (_env, tx, operations) => { committed = { tx, operations }; },
    sha256: async value => value === "ref-123" ? "a".repeat(64) : "b".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique test", phone: "620000000", reference: "REF-123", method: "Orange Money"
  }), env);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.duplicate, false);
  assert.equal(body.paymentConfirmed, false);
  assert.equal(body.status, "pending_manual_verification");
  assert.equal(committed.tx, "tx-test");
  assert.equal(committed.operations.length, 2);
  assert.equal(committed.operations[0].fields.amount.integerValue, "75000");
  assert.equal(committed.operations[0].fields.paymentConfirmed.booleanValue, false);
  assert.equal(committed.operations[0].transforms[0].setToServerValue, "REQUEST_TIME");
  assert.equal(committed.operations[1].fields.requestId.stringValue, body.requestId);
});

test("repeated payment reference returns the existing request without a second create", async () => {
  let commits = 0;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => { commits++; throw new Error("already exists"); },
    readDocument: async () => ({ requestId: "existing-request-1" }),
    sha256: async () => "c".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique test", phone: "", reference: "REF-123", method: "MTN MoMo"
  }), env);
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
  }), env);
  assert.equal(response.status, 400);
  assert.equal(authCalls, 0);
});

test("expired subscription is not required to submit a payment request", async () => {
  let allowExpired;
  const handler = createComptivaPaymentRequestHandler({
    authenticate: async () => principal,
    requireMerchant: async (_principal, _env) => { allowExpired = true; return { uid: "merchant-1" }; },
    beginTransaction: async () => "tx-test",
    commitTransaction: async () => {},
    sha256: async () => "e".repeat(64)
  });
  const response = await handler(request({
    business: "Boutique", reference: "REF", method: "Orange Money"
  }), env);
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
