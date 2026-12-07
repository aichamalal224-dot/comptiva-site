import test from "node:test";
import assert from "node:assert/strict";
import {
  buildComptivaSubscriptionReminderEvents,
  createComptivaSubscriptionReminderProcessor
} from "../cloudflare-subscription-reminders.mjs";

test("rappels 7, 3, 1 jour et expiration", () => {
  const now = Date.UTC(2026, 11, 7);
  for (const days of [7, 3, 1]) {
    const events = buildComptivaSubscriptionReminderEvents({ status: "trial", trialEnd: now + days * 86400000 }, now);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "expiring");
  }
  assert.equal(buildComptivaSubscriptionReminderEvents({ status: "paid", paidUntil: now - 1 }, now)[0].type, "expired");
  assert.deepEqual(buildComptivaSubscriptionReminderEvents({ status: "cancelled", paidUntil: now + 86400000 }, now), []);
});

test("rappels TEST idempotents, saute le compte Créateur et refuse la production", async () => {
  const writes = new Set();
  let rolledBack = 0;
  const processor = createComptivaSubscriptionReminderProcessor({
    now: () => 1000,
    query: async (_env, _path, options) => {
      if (options.pageToken) return Object.assign([], { nextPageToken: null });
      return Object.assign([
        { name: "projects/comptiva-test/databases/(default)/documents/merchantSubscriptions/merchant-1",
          fields: { status: { stringValue: "trial" }, trialEnd: { integerValue: String(1000 + 86400000) } } },
        { name: "projects/comptiva-test/databases/(default)/documents/merchantSubscriptions/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",
          fields: { status: { stringValue: "trial" }, trialEnd: { integerValue: String(1000 + 86400000) } } }
      ], { nextPageToken: null });
    },
    begin: async () => "tx",
    get: async (_env, path) => writes.has(path) ? { exists: true } : null,
    commit: async (_env, _tx, operations) => { writes.add(operations[0].path); },
    rollback: async () => { rolledBack++; }
  });
  const result = await processor({ COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" });
  assert.deepEqual(result, { scanned: 1, created: 1 });
  assert.equal(writes.size, 1);
  assert.equal(rolledBack, 0);
  await assert.rejects(() => processor({ COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva" }));
});
