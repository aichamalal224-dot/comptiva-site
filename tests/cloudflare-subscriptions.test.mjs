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

test("authenticated signup provisions the directory and an exact 14-day server trial atomically", async () => {
  const writes = [];
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => ({ ...merchant, claims: { ...merchant.claims, email: "merchant@example.com" } }),
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => null,
    commitTransaction: async (_env, tx, operations) => { writes.push(...operations); },
    now: () => Date.parse("2026-12-17T12:00:00.000Z")
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.status, "trial");
  assert.equal(result.trialStart, "2026-12-17T12:00:00.000Z");
  assert.equal(result.trialEnd, "2026-12-31T12:00:00.000Z");
  assert.deepEqual(writes.map(item => item.path), [
    "merchantDirectory/merchant-1",
    "merchantSubscriptions/merchant-1"
  ]);
  assert.equal(writes[1].fields.status.stringValue, "trial");
  assert.equal(writes[1].fields.trialStart.timestampValue, result.trialStart);
  assert.equal(writes[1].fields.trialEnd.timestampValue, result.trialEnd);
});

test("an existing subscription is never restarted or extended", async () => {
  let writes = [];
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant,
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => path === "merchantDirectory/merchant-1"
      ? { fields: { uid: { stringValue: "merchant-1" } } }
      : { fields: {
          uid: { stringValue: "merchant-1" },
          status: { stringValue: "expired" },
          trialEnd: { timestampValue: "2026-12-01T00:00:00.000Z" }
        } },
    commitTransaction: async (_env, tx, operations) => { writes = operations; }
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    created: false, uid: "merchant-1", status: "expired"
  });
  assert.equal(writes.length, 0);
});

test("an existing merchant directory without a subscription cannot receive a late trial", async () => {
  let commits = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant,
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => path === "merchantDirectory/merchant-1"
      ? { fields: { uid: { stringValue: "merchant-1" } } }
      : null,
    commitTransaction: async () => { commits++; }
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 409);
  assert.equal(commits, 0);
});

test("Creator identity is rejected before any trial write", async () => {
  let transactions = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => creator,
    beginTransaction: async () => { transactions++; return "tx"; }
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 403);
  assert.equal(transactions, 0);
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
