import test from "node:test";
import assert from "node:assert/strict";
import worker from "../cloudflare-business-worker-test.mjs";

const origin = "https://comptiva-frontend-test.pages.dev";
const env = {
  COMPTIVA_ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: "comptiva-test",
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
    type: "service_account",
    project_id: "comptiva-test",
    client_email: "worker-test@comptiva-test.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\\nTEST\\n-----END PRIVATE KEY-----"
  }),
  FIREBASE_CURSOR_SECRET: "x".repeat(40),
  COMPTIVA_ALLOWED_ORIGIN: origin
};

test("TEST Worker health allows the frontend origin and advertises GET", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health", {
    method: "GET", headers: { Origin: origin }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /\\bGET\\b/);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.environment, "test");
  assert.equal(body.enabledOperations.length, 29);
});

test("TEST Worker refuses the production frontend origin", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health", {
    headers: { Origin: "https://aichamalal224-dot.github.io" }
  }), env);
  assert.equal(response.status, 403);
});

test("TEST Worker rejects a non-TEST Firebase project configuration", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health"), {
    ...env, FIREBASE_PROJECT_ID: "production-project"
  });
  assert.equal(response.status, 503);
});
