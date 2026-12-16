import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSupportHandlers } from "../cloudflare-support-payment-reads.mjs";

const environments = [
  { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" },
  { COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-6c3cb" }
];
const merchant = {
  uid: "merchant-123",
  claims: { sub: "merchant-123", email: "merchant@example.com", email_verified: true }
};
const requestSend = () => new Request("https://worker.example/api/support/messages", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ subject: "Aide à l’utilisation", category: "Aide à l’utilisation", body: "Je ne peux pas publier ma demande." })
});
const requestTickets = () => new Request("https://worker.example/api/support/tickets");

function fixture(overrides = {}) {
  const writes = [];
  let id = 0;
  const handlers = createComptivaSupportHandlers({
    authenticate: async () => merchant,
    readDocument: async (_env, path) => {
      if (overrides.readDocument) return overrides.readDocument(_env, path);
      assert.equal(path, "merchantDirectory/merchant-123");
      return { uid: "merchant-123", email: "merchant@example.com", displayName: "Boutique test" };
    },
    query: async () => [],
    uuid: () => "support-id-" + (++id),
    begin: async () => "transaction-test",
    commit: async (_env, _tx, batch) => { writes.push(...batch); },
    rollback: async () => {}
  });
  return { handlers, writes };
}

for (const env of environments) {
  test("support request is accepted by the " + env.COMPTIVA_ENVIRONMENT + " Firebase pairing", async () => {
    const { handlers, writes } = fixture();
    const response = await handlers.send(requestSend(), env);
    const body = await response.json();
    assert.equal(response.status, 201);
    assert.equal(body.ok, true);
    assert.equal(typeof body.ticketId, "string");
    assert.equal(writes.length, 3, "ticket, first message and Creator notification are committed atomically");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  });

  test("support ticket history is readable in " + env.COMPTIVA_ENVIRONMENT, async () => {
    const { handlers } = fixture();
    const response = await handlers.tickets(requestTickets(), env);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).tickets, []);
  });
}

test("support send and ticket history convert merchantDirectory read failures to JSON 503", async () => {
  const { handlers } = fixture({ readDocument: async () => { throw new Error("Firestore unavailable"); } });
  for (const response of [
    await handlers.send(requestSend(), environments[1]),
    await handlers.tickets(requestTickets(), environments[1])
  ]) {
    assert.equal(response.status, 503);
    assert.match(response.headers.get("Content-Type"), /application\/json/);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.match((await response.json()).error, /Vérification du compte commerçant/);
  }
});

test("support handlers reject crossed TEST and Production project configuration", async () => {
  const { handlers } = fixture();
  const crossed = [
    { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-6c3cb" },
    { COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-test" }
  ];
  for (const env of crossed) {
    assert.equal((await handlers.send(requestSend(), env)).status, 503);
    assert.equal((await handlers.tickets(requestTickets(), env)).status, 503);
  }
});


test("support directory failures log bounded Firestore diagnostics without changing merchant response", async () => {
  const { handlers } = fixture({
    readDocument: async () => {
      const error = new Error("Firestore denied");
      error.status = 403;
      error.code = "PERMISSION_DENIED";
      error.reason = "Missing or insufficient permissions";
      throw error;
    }
  });
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    const response = await handlers.send(requestSend(), environments[1]);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "Vérification du compte commerçant temporairement indisponible.");
  } finally {
    console.error = originalError;
  }
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], "COMPTIVA_SUPPORT_DIRECTORY_READ_FAILED");
  const details = JSON.parse(logs[0][1]);
  assert.equal(details.firestoreStatus, 403);
  assert.equal(details.firestoreCode, "PERMISSION_DENIED");
  assert.equal(details.firestoreReason, "Missing or insufficient permissions");
  assert.equal(details.environment, "production");
  assert.equal(details.projectId, "comptiva-6c3cb");
});

test("support ticket history logs bounded Firestore directory diagnostics without changing merchant response", async () => {
  const { handlers } = fixture({
    readDocument: async () => {
      const error = new Error("Firestore denied");
      error.status = 403;
      error.code = "PERMISSION_DENIED";
      error.reason = "Missing or insufficient permissions";
      throw error;
    }
  });
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    const response = await handlers.tickets(requestTickets(), environments[1]);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "Vérification du compte commerçant temporairement indisponible.");
  } finally {
    console.error = originalError;
  }
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], "COMPTIVA_SUPPORT_DIRECTORY_READ_FAILED");
  const details = JSON.parse(logs[0][1]);
  assert.equal(details.operation, "tickets");
  assert.equal(details.firestoreStatus, 403);
  assert.equal(details.firestoreCode, "PERMISSION_DENIED");
  assert.equal(details.firestoreReason, "Missing or insufficient permissions");
  assert.equal(details.environment, "production");
  assert.equal(details.projectId, "comptiva-6c3cb");
});
