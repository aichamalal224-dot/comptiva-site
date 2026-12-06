import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaStoreWriteOperations } from "../cloudflare-store-write.mjs";

const access = {
  uid: "seller-1",
  role: "seller",
  member: { uid: "seller-1", role: "seller" }
};

test("seller presence writes only the authenticated seller and server timestamp", async () => {
  let captured;
  const operations = createComptivaStoreWriteOperations(async (...args) => { captured = args; },
    () => new Date("2026-12-07T10:00:00.000Z"));
  const result = await operations["seller-presence"].execute({
    request: new Request("https://worker.test", {
      method: "POST",
      body: JSON.stringify({ online: true }),
      headers: { "Content-Type": "application/json" }
    }),
    env: { FIREBASE_PROJECT_ID: "comptiva-test" },
    orgId: "org-1",
    access
  });
  assert.deepEqual(result, { ok: true, online: true });
  assert.equal(captured[1], "organizations/org-1/members/seller-1");
  assert.equal(captured[2].method, "PATCH");
  assert.deepEqual(captured[2].updateMask, ["online", "lastSeenAt"]);
  assert.deepEqual(captured[2].body.fields, {
    online: { booleanValue: true },
    lastSeenAt: { timestampValue: "2026-12-07T10:00:00.000Z" }
  });
});

test("seller presence rejects forged UID, role and extra client-controlled fields", async () => {
  let writes = 0;
  const operation = createComptivaStoreWriteOperations(async () => { writes++; })["seller-presence"];
  for (const body of [
    { online: true, uid: "victim" },
    { online: true, role: "owner" },
    { online: "yes" },
    { online: true, padding: "x".repeat(2000) },
    null
  ]) {
    await assert.rejects(operation.execute({
      request: new Request("https://worker.test", {
        method: "POST", body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" }
      }),
      env: {}, orgId: "org-1", access
    }), /Informations de présence invalides/);
  }
  assert.equal(writes, 0);
});

test("seller presence refuses owner and mismatched membership contexts", async () => {
  let writes = 0;
  const operation = createComptivaStoreWriteOperations(async () => { writes++; })["seller-presence"];
  await assert.rejects(operation.execute({
    request: new Request("https://worker.test", { method: "POST", body: JSON.stringify({ online: true }) }),
    env: {}, orgId: "org-1", access: { uid: "owner-1", role: "owner", member: null }
  }), { code: "permission-denied" });
  await assert.rejects(operation.execute({
    request: new Request("https://worker.test", { method: "POST", body: JSON.stringify({ online: true }) }),
    env: {}, orgId: "org-1", access: { uid: "seller-1", role: "seller", member: { uid: "other-user" } }
  }), { code: "permission-denied" });
  assert.equal(writes, 0);
});
