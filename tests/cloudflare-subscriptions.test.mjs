import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSubscriptionHandlers } from "../cloudflare-subscriptions.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const merchant = { uid: "merchant-1", claims: { sub: "merchant-1" } };
const creator = { uid: "creator-1", claims: {
  sub: "creator-1", email: "mamadoumalald214@gmail.com", email_verified: true
} };
function req(body = {}) {
  return new Request("https://worker.test", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
}

test("merchant trial is created atomically for 14 days", async () => {
  let committed;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => path === "merchantDirectory/merchant-1"
      ? { fields: { uid: { stringValue: "merchant-1" } } } : null,
    commitTransaction: async (_env, tx, writes) => { committed = { tx, writes }; },
    now: () => Date.parse("2026-12-07T10:00:00.000Z")
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { created: true, uid: "merchant-1", status: "trial", trialStart: "2026-12-07T10:00:00.000Z", trialEnd: "2026-12-21T10:00:00.000Z" });
  const write = committed.writes[0];
  assert.equal(write.path, "merchantSubscriptions/merchant-1");
  assert.equal(write.fields.status.stringValue, "trial");
  assert.equal(write.fields.trialStart.timestampValue, "2026-12-07T10:00:00.000Z");
  assert.equal(write.fields.trialEnd.timestampValue, "2026-12-21T10:00:00.000Z");
});

test("existing subscription prevents a second trial", async () => {
  let commits = 0, rollbacks = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant,
    requireMerchant: async () => ({ uid: "merchant-1" }),
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => path.endsWith("merchantDirectory/merchant-1")
      ? { fields: { uid: { stringValue: "merchant-1" } } } : { fields: { status: { stringValue: "paid" } } },
    commitTransaction: async () => { commits++; },
    rollbackTransaction: async () => { rollbacks++; }
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { created: false });
  assert.equal(commits, 0);
  assert.equal(rollbacks, 1);
});

test("Creator can change multi-store entitlement atomically with an audit record", async () => {
  let committed;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => creator,
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => path.endsWith("merchantDirectory/merchant-1")
      ? { fields: { uid: { stringValue: "merchant-1" } } }
      : { fields: { uid: { stringValue: "merchant-1" }, multiStoreEnabled: { booleanValue: false } } },
    commitTransaction: async (_env, tx, writes) => { committed = writes; },
    uuid: () => "audit-1"
  });
  const response = await handlers.setMultiStoreEntitlement(req({
    merchantUid: "merchant-1", enabled: true
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, merchantUid: "merchant-1", multiStoreEnabled: true });
  assert.equal(committed.length, 2);
  assert.equal(committed[0].fields.multiStoreEnabled.booleanValue, true);
  assert.equal(committed[1].fields.previousValue.booleanValue, false);
  assert.equal(committed[1].fields.newValue.booleanValue, true);
});

test("merchant cannot change multi-store entitlement", async () => {
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant
  });
  const response = await handlers.setMultiStoreEntitlement(req({
    merchantUid: "merchant-1", enabled: true
  }), env);
  assert.equal(response.status, 403);
});

test("subscription endpoints reject malformed and extra client-controlled fields", async () => {
  let authCalls = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => { authCalls++; return creator; }
  });
  const response = await handlers.setMultiStoreEntitlement(req({
    merchantUid: "merchant-1", enabled: true, actorUid: "spoofed"
  }), env);
  assert.equal(response.status, 400);
  assert.equal(authCalls, 0);
});


test("new signup creates its directory and 14-day trial together using server time", async () => {
  let committed;
  const newMerchant = { uid: "new-merchant", claims: {
    sub: "new-merchant", email: "new@example.com", name: "New Merchant"
  } };
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => newMerchant,
    beginTransaction: async () => "signup-tx",
    getDocument: async () => null,
    commitTransaction: async (_env, tx, writes) => { committed = { tx, writes }; },
    now: () => Date.parse("2026-12-17T09:30:00.000Z")
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.uid, "new-merchant");
  assert.equal(payload.trialStart, "2026-12-17T09:30:00.000Z");
  assert.equal(payload.trialEnd, "2026-12-31T09:30:00.000Z");
  assert.deepEqual(committed.writes.map(write => write.path), [
    "merchantDirectory/new-merchant",
    "merchantSubscriptions/new-merchant"
  ]);
  assert.equal(committed.writes[0].fields.email.stringValue, "new@example.com");
  assert.equal(committed.writes[1].fields.status.stringValue, "trial");
});

test("Creator cannot start a merchant trial", async () => {
  let transactionCalls = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => creator,
    beginTransaction: async () => { transactionCalls++; return "tx"; }
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 403);
  assert.equal(transactionCalls, 0);
});
