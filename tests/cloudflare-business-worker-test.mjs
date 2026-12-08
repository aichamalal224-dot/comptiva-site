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
    private_key: "-----BEGIN PRIVATE KEY-----\\nTEST-ONLY-NOT-A-REAL-KEY\\n-----END PRIVATE KEY-----"
  }),
  FIREBASE_CURSOR_SECRET: "test-only-cursor-secret-at-least-32-characters",
  COMPTIVA_ALLOWED_ORIGIN: origin
};

test("TEST Worker health reports exactly 29 declared operations and allows the TEST origin", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health", {
    method: "GET",
    headers: { Origin: origin }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /GET/);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.environment, "test");
  assert.equal(body.enabledOperations.length, 29);
  assert.equal(new Set(body.enabledOperations).size, 29);
});

test("TEST Worker rejects the production frontend origin", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health", {
    headers: { Origin: "https://aichamalal224-dot.github.io" }
  }), env);
  assert.equal(response.status, 403);
});

test("TEST Worker rejects a non-TEST Firebase project configuration", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health"), {
    ...env,
    FIREBASE_PROJECT_ID: "production-project"
  });
  assert.equal(response.status, 503);
});

test("TEST Worker preflight advertises the supported browser methods", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api/sales/record", {
    method: "OPTIONS",
    headers: { Origin: origin }
  }), env);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /GET/);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /POST/);
});

test("TEST Worker refuses preflight from an unknown origin", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api/sales/record", {
    method: "OPTIONS",
    headers: { Origin: "https://untrusted.example" }
  }), env);
  assert.equal(response.status, 403);
});

// Keep this test file in the TEST workflow path filter for reproducible CI runs.

// CI trigger: complete Cloudflare operation suite is enabled in package.json.
