import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaManualSubscriptionActivationHandler } from "../cloudflare-manual-subscription-activation.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const creator = { uid: "creator-1", claims: { sub: "creator-1", email: "mamadoumalald214@gmail.com", email_verified: true } };
function encoded(data) {
  return { fields: Object.fromEntries(Object.entries(data).map(([key, value]) => {
    if (typeof value === "string") return [key, { stringValue: value }];
    if (typeof value === "number") return [key, { integerValue: String(value) }];
    if (typeof value === "boolean") return [key, { booleanValue: value }];
    return [key, { nullValue: null }];
  })) };
}
function req(body) {
  return new Request("https://worker.test/api/admin/subscriptions/activate-manual", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
}
function fixture({ subscription = null, duplicate = false, principal = creator, currency = "GNF" } = {}) {
  const docs = {
    "merchantDirectory/merchant-1": encoded({ uid: "merchant-1" }),
    "users/merchant-1/comptivaData/main": { fields: {
      db: { mapValue: { fields: {
        profile: { mapValue: { fields: currency === null ? {} : { currency: { stringValue: currency } } } }
      } } }
    } },
    ...(subscription ? { "merchantSubscriptions/merchant-1": encoded(subscription) } : {}),
    ...(duplicate ? { "creatorManualPaymentRefs/unused": encoded({ reference: "REF-1" }) } : {})
  };
  let committed;
  const handler = createComptivaManualSubscriptionActivationHandler({
    authenticate: async () => principal,
    beginTransaction: async () => "tx-test",
    getDocument: async (_env, path) => docs[path] || null,
    commitTransaction: async (_env, tx, writes) => { committed = { tx, writes }; },
    rollbackTransaction: async () => {},
    now: () => Date.parse("2026-12-10T10:00:00.000Z"),
    uuid: () => "audit-1"
  });
  return { handler, getCommitted: () => committed };
}

test("Creator cannot activate a new merchant subscription before the merchant chooses a currency", async () => {
  const { handler, getCommitted } = fixture({ currency: null });
  const response = await handler(req({
    merchantUid: "merchant-1", method: "Orange Money", reference: "REF-NO-CURRENCY",
    note: "Paiement présenté mais devise du commerce non sélectionnée."
  }), env);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /doit choisir GNF ou FCFA/);
  assert.equal(getCommitted(), undefined);
});

test("Creator manually activates merchant subscription and connection atomically with audit", async () => {
  const { handler, getCommitted } = fixture({ subscription: { uid: "merchant-1", status: "trial", trialEnd: 1 } });
  const response = await handler(req({ merchantUid: "merchant-1", method: "Orange Money", reference: "REF-1", note: "Vérifié sur le compte bénéficiaire." }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, status: "paid", subscriptionActivated: true, merchantConnectionActivated: true, durationDays: 30 });
  const writes = getCommitted().writes;
  assert.equal(writes.length, 4);
  const subscription = writes.find(x => x.path === "merchantSubscriptions/merchant-1");
  assert.equal(subscription.fields.status.stringValue, "paid");
  assert.equal(subscription.fields.paidUntil.timestampValue, "2027-01-09T10:00:00.000Z");
  assert.deepEqual(subscription.deleteFields, ["trialStart", "trialEnd"]);
  assert.equal(writes.find(x => x.path.startsWith("creatorManualPaymentRefs/")).fields.reference.stringValue, "REF-1");
  assert.equal(writes.find(x => x.path === "creatorAuditLog/audit-1").fields.verificationNote.stringValue, "Vérifié sur le compte bénéficiaire.");
  const notification = writes.find(x => x.path === "userNotifications/merchant-1/items/subscription_activated_audit-1");
  assert.equal(notification.fields.event.stringValue, "subscription_activated");
  assert.equal(notification.fields.status.stringValue, "unread");
  assert.match(notification.fields.message.stringValue, /vérifié manuellement/);
});

test("Creator manual activation records the selected FCFA tariff from the merchant profile", async () => {
  const { handler, getCommitted } = fixture({
    currency: "XOF",
    subscription: { uid: "merchant-1", status: "trial", trialEnd: 1 }
  });
  const response = await handler(req({
    merchantUid: "merchant-1", method: "Orange Money", reference: "REF-XOF",
    note: "Réception des 5 200 FCFA vérifiée sur le compte bénéficiaire."
  }), env);
  assert.equal(response.status, 200);
  const writes = getCommitted().writes;
  const subscription = writes.find(x => x.path === "merchantSubscriptions/merchant-1");
  assert.equal(subscription.fields.lastPaymentAmount.integerValue, "5200");
  assert.equal(subscription.fields.lastPaymentCurrency.stringValue, "XOF");
  const reference = writes.find(x => x.path.startsWith("creatorManualPaymentRefs/"));
  assert.equal(reference.fields.paymentAmount.integerValue, "5200");
  assert.equal(reference.fields.paymentCurrency.stringValue, "XOF");
  const audit = writes.find(x => x.path === "creatorAuditLog/audit-1");
  assert.equal(audit.fields.paymentAmount.integerValue, "5200");
  assert.equal(audit.fields.paymentCurrency.stringValue, "XOF");
  const notification = writes.find(x => x.path === "userNotifications/merchant-1/items/subscription_activated_audit-1");
  assert.match(notification.fields.message.stringValue, /5\s?200 FCFA/);
});

test("rejects non-Creator identity and incomplete verification note", async () => {
  const unauthorized = fixture({ principal: { uid: "merchant-1", claims: { sub: "merchant-1" } } });
  assert.equal((await unauthorized.handler(req({ merchantUid: "merchant-1", method: "Orange Money", reference: "REF-1", note: "OK" }), env)).status, 403);
  const { handler } = fixture();
  assert.equal((await handler(req({ merchantUid: "merchant-1", method: "Orange Money", reference: "REF-1", note: "" }), env)).status, 400);
});

test("prevents activation for missing merchants and already active paid subscriptions", async () => {
  const missing = createComptivaManualSubscriptionActivationHandler({
    authenticate: async () => creator, beginTransaction: async () => "tx",
    getDocument: async () => null, rollbackTransaction: async () => {}
  });
  assert.equal((await missing(req({ merchantUid: "merchant-1", method: "Orange Money", reference: "REF-1", note: "Vérifié." }), env)).status, 404);
  const active = fixture({ subscription: { uid: "merchant-1", status: "paid", paidUntil: Date.parse("2026-12-20T10:00:00.000Z") } });
  assert.equal((await active.handler(req({ merchantUid: "merchant-1", method: "Orange Money", reference: "REF-2", note: "Vérifié." }), env)).status, 409);
});
