import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaCreatorAuditReadHandler } from "../cloudflare-creator-audit-read.mjs";

const creator = {
  uid: "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",
  claims: { sub: "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2", email: "mamadoumalald214@gmail.com", email_verified: true }
};
const merchant = {
  uid: "merchant-123",
  claims: { sub: "merchant-123", email: "merchant@example.com", email_verified: true }
};
const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const encoded = {
  name: "projects/comptiva-test/databases/(default)/documents/creatorAuditLog/audit-1",
  fields: {
    action: { stringValue: "merchant_payment_manually_confirmed_and_subscription_activated" },
    merchantUid: { stringValue: "merchant-123" },
    paymentMethod: { stringValue: "Orange Money" },
    paymentReference: { stringValue: "REF-TEST-123" },
    verificationNote: { stringValue: "Vérifié dans le compte bénéficiaire TEST" },
    actorUid: { stringValue: creator.uid },
    createdAt: { timestampValue: "2026-12-16T08:00:00.000Z" }
  }
};

test("Creator audit endpoint returns bounded audit entries from Firestore", async () => {
  let collection = "";
  let options;
  const handler = createComptivaCreatorAuditReadHandler({
    authenticate: async () => creator,
    query: async (_env, path, queryOptions) => {
      collection = path;
      options = queryOptions;
      return [encoded];
    }
  });
  const response = await handler(new Request("https://worker.test/api/admin/audit-log"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(collection, "creatorAuditLog");
  assert.equal(options.limit, 100);
  assert.equal(body.entries.length, 1);
  assert.equal(body.entries[0].merchantUid, "merchant-123");
  assert.equal(body.entries[0].paymentMethod, "Orange Money");
  assert.equal(body.entries[0].paymentReference, "REF-TEST-123");
  assert.equal(body.entries[0].createdAt, "2026-12-16T08:00:00.000Z");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("Creator audit endpoint denies merchant identity before querying Firestore", async () => {
  let queried = false;
  const handler = createComptivaCreatorAuditReadHandler({
    authenticate: async () => merchant,
    query: async () => { queried = true; return []; }
  });
  const response = await handler(new Request("https://worker.test/api/admin/audit-log"), env);
  assert.equal(response.status, 403);
  assert.equal(queried, false);
});

test("Creator audit endpoint rejects crossed Firebase environment", async () => {
  let authenticated = false;
  const handler = createComptivaCreatorAuditReadHandler({
    authenticate: async () => { authenticated = true; return creator; },
    query: async () => []
  });
  const response = await handler(new Request("https://worker.test/api/admin/audit-log"), {
    COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-6c3cb"
  });
  assert.equal(response.status, 503);
  assert.equal(authenticated, false);
});
