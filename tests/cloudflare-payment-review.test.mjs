import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaPaymentReviewHandler } from "../cloudflare-payment-review.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const creator = {
  uid: "creator-1",
  claims: { sub: "creator-1", email: "MAMADOUMALALD214@GMAIL.COM", email_verified: true }
};
function req(body) {
  return new Request("https://worker.test/api/admin/payment-requests/review", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
}
function fixture({ request = {}, subscription = null } = {}) {
  const docs = {
    "merchantPaymentRequests/request-1": {
      merchantUid: "merchant-1", amount: 75000, currency: "GNF",
      method: "Orange Money", reference: "REF-1",
      status: "pending_manual_verification", ...request
    },
    "merchantDirectory/merchant-1": { uid: "merchant-1" },
    "merchantBillingLocks/merchant-1": { merchantUid: "merchant-1", requestId: "request-1", currency: "GNF", status: "pending_manual_verification" },
    ...(subscription ? { "merchantSubscriptions/merchant-1": subscription } : {})
  };
  let committed;
  const handler = createComptivaPaymentReviewHandler({
    authenticate: async () => creator,
    beginTransaction: async () => "tx-test",
    getDocument: async (_env, path) => docs[path] ? {
      fields: Object.fromEntries(Object.entries(docs[path]).map(([key, value]) => {
        if (typeof value === "string") return [key, { stringValue: value }];
        if (typeof value === "number") return [key, { integerValue: String(value) }];
        return [key, { booleanValue: value }];
      }))
    } : null,
    commitTransaction: async (_env, tx, writes) => { committed = { tx, writes }; },
    rollbackTransaction: async () => {},
    now: () => Date.parse("2026-12-07T10:00:00.000Z"),
    uuid: () => "audit-1"
  });
  return { handler, getCommitted: () => committed };
}

test("Creator manual confirmation atomically activates subscription and audits payment", async () => {
  const { handler, getCommitted } = fixture({
    subscription: { uid: "merchant-1", status: "trial", trialEnd: 1 }
  });
  const response = await handler(req({
    requestId: "request-1", decision: "confirm_manual", note: "Paiement vérifié sur le compte bénéficiaire."
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, status: "paid", paymentConfirmed: true, subscriptionActivated: true
  });
  const writes = getCommitted().writes;
  assert.equal(writes.length, 5);
  assert.equal(writes.some(write => write.type === "delete" && write.path === "merchantBillingLocks/merchant-1"), true);
  const subscription = writes.find(write => write.path === "merchantSubscriptions/merchant-1");
  assert.deepEqual(subscription.deleteFields, ["trialStart", "trialEnd"]);
  assert.equal(subscription.fields.paidUntil.timestampValue, "2027-01-06T10:00:00.000Z");
  assert.equal(subscription.fields.lastPaymentConfirmedBy.stringValue, "creator-1");
  assert.ok(subscription.transforms.some(transform => transform.fieldPath === "lastPaymentConfirmedAt" && transform.setToServerValue === "REQUEST_TIME"));
  const paymentRequest = writes.find(write => write.path === "merchantPaymentRequests/request-1");
  assert.equal(paymentRequest.fields.paymentConfirmed.booleanValue, true);
  assert.equal(paymentRequest.fields.confirmationMode.stringValue, "manual_creator");
  assert.equal(writes.find(write => write.path === "creatorAuditLog/audit-1").fields.resultingStatus.stringValue, "paid");
  const notice = writes.find(write => write.path === "userNotifications/merchant-1/items/payment_review_request-1");
  assert.equal(notice.fields.event.stringValue, "payment_verified");
});

test("Creator rejection does not activate a subscription", async () => {
  const { handler, getCommitted } = fixture();
  const response = await handler(req({ requestId: "request-1", decision: "reject", note: "Référence invalide." }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, status: "rejected", paymentConfirmed: false, subscriptionActivated: false
  });
  assert.equal(getCommitted().writes.length, 4);
  assert.equal(getCommitted().writes.some(write => write.type === "delete" && write.path === "merchantBillingLocks/merchant-1"), true);
  assert.equal(getCommitted().writes.some(write => write.path === "userNotifications/merchant-1/items/payment_review_request-1" && write.fields.event.stringValue === "payment_rejected"), true);
  assert.equal(getCommitted().writes.some(write => write.path.startsWith("merchantSubscriptions/")), false);
});

test("non-Creator identity cannot review payment requests", async () => {
  const unauthorized = createComptivaPaymentReviewHandler({
    authenticate: async () => ({ uid: "merchant-1", claims: { sub: "merchant-1" } })
  });
  const response = await unauthorized(req({
    requestId: "request-1", decision: "confirm_manual", note: "Paiement vérifié."
  }), env);
  assert.equal(response.status, 403);
});

test("manual confirmation refuses non-Mobile-Money payments and missing note", async () => {
  const invalidMethod = fixture({ request: { method: "Virement" } });
  assert.equal((await invalidMethod.handler(req({
    requestId: "request-1", decision: "confirm_manual", note: "Paiement vérifié."
  }), env)).status, 409);
  const { handler } = fixture();
  assert.equal((await handler(req({
    requestId: "request-1", decision: "confirm_manual", note: ""
  }), env)).status, 400);
});

test("already processed payment request cannot be reviewed twice", async () => {
  const { handler, getCommitted } = fixture({ request: { status: "paid" } });
  const response = await handler(req({
    requestId: "request-1", decision: "reject", note: "Trop tard."
  }), env);
  assert.equal(response.status, 409);
  assert.equal(getCommitted(), undefined);
});


test("Creator confirmation accepts the exact server-defined XOF price and records billing currency", async () => {
  const { handler, getCommitted } = fixture({ request: { amount: 5000, currency: "XOF" } });
  const response = await handler(req({ requestId: "request-1", decision: "confirm_manual", note: "5 000 FCFA reçus et vérifiés." }), env);
  assert.equal(response.status, 200);
  const subscription = getCommitted().writes.find(write => write.path === "merchantSubscriptions/merchant-1");
  assert.equal(subscription.fields.lastPaymentAmount.integerValue, "5000");
  assert.equal(subscription.fields.lastPaymentCurrency.stringValue, "XOF");
  assert.equal(subscription.fields.billingCurrency.stringValue, "XOF");
});

test("Creator confirmation refuses an XOF request with a GNF price", async () => {
  const { handler, getCommitted } = fixture({ request: { amount: 75000, currency: "XOF" } });
  const response = await handler(req({ requestId: "request-1", decision: "confirm_manual", note: "Vérification." }), env);
  assert.equal(response.status, 409);
  assert.equal(getCommitted(), undefined);
});

test("Creator secondary verification keeps the billing lock until a final decision", async () => {
  const { handler, getCommitted } = fixture();
  const response = await handler(req({
    requestId: "request-1", decision: "verify_with_provider", note: "Vérification complémentaire."
  }), env);
  assert.equal(response.status, 200);
  const lockUpdate = getCommitted().writes.find(write => write.path === "merchantBillingLocks/merchant-1");
  assert.equal(lockUpdate.type, "update");
  assert.equal(lockUpdate.fields.status.stringValue, "awaiting_provider_confirmation");
  assert.equal(getCommitted().writes.some(write => write.type === "delete" && write.path === "merchantBillingLocks/merchant-1"), false);
});


test("early renewal extends the existing ISO paidUntil instead of resetting from today", async () => {
  const { handler, getCommitted } = fixture({
    subscription: {
      uid: "merchant-1",
      status: "paid",
      paidUntil: "2027-01-06T10:00:00.000Z",
      billingCurrency: "GNF"
    }
  });
  const response = await handler(req({
    requestId: "request-1",
    decision: "confirm_manual",
    note: "Renouvellement reçu et vérifié."
  }), env);
  assert.equal(response.status, 200);
  const subscription = getCommitted().writes.find(write => write.path === "merchantSubscriptions/merchant-1");
  assert.equal(subscription.fields.paidUntil.timestampValue, "2027-02-05T10:00:00.000Z");
});
