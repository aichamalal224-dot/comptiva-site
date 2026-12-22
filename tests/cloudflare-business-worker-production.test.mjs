import test from "node:test";
import assert from "node:assert/strict";
import worker from "../cloudflare-business-worker-production.mjs";

const origin = "https://aichamalal224-dot.github.io";
const serviceAccount = JSON.stringify({
  type: "service_account",
  project_id: "comptiva-6c3cb",
  client_email: "comptiva-production@comptiva-6c3cb.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\\nfake-test-only\\n-----END PRIVATE KEY-----"
});
const env = {
  COMPTIVA_ENVIRONMENT: "production",
  FIREBASE_PROJECT_ID: "comptiva-6c3cb",
  FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccount,
  FIREBASE_CURSOR_SECRET: "production-cursor-secret-".padEnd(40, "x"),
  COMPTIVA_ALLOWED_ORIGIN: origin
};

test("Production Worker health exposes only the Production environment and 41 HTTP operations", async () => {
  const response = await worker.fetch(new Request("https://worker.example/health", {
    headers: { Origin: origin }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.environment, "production");
  assert.equal(body.enabledOperations.length, 41);
  assert.equal(body.enabledOperations.includes("process-subscription-reminders"), false);
  assert.equal(body.enabledOperations.includes("migrate-legacy-data"), false);
  assert.equal(body.enabledOperations.includes("preview-legacy-migration"), false);
});

test("Production Worker rejects TEST project credentials and TEST preview origins", async () => {
  const wrongProject = await worker.fetch(new Request("https://worker.example/health"), {
    ...env, FIREBASE_PROJECT_ID: "comptiva-test", COMPTIVA_ENVIRONMENT: "test"
  });
  assert.equal(wrongProject.status, 503);
  const wrongOrigin = await worker.fetch(new Request("https://worker.example/health", {
    headers: { Origin: "https://c768d507.comptiva-frontend-test.pages.dev" }
  }), env);
  assert.equal(wrongOrigin.status, 403);
});

test("Production Worker fails closed when service account or cursor secret is missing", async () => {
  const missingService = await worker.fetch(new Request("https://worker.example/health"), {
    ...env, FIREBASE_SERVICE_ACCOUNT_JSON: ""
  });
  assert.equal(missingService.status, 503);
  const shortCursor = await worker.fetch(new Request("https://worker.example/health"), {
    ...env, FIREBASE_CURSOR_SECRET: "short"
  });
  assert.equal(shortCursor.status, 503);
});

test("Production Worker answers the published site's CORS preflight for Assistance", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/support/messages", {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization,content-type"
    }
  }), env);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /POST/);
  assert.match(response.headers.get("Access-Control-Allow-Headers") || "", /Authorization/i);
});

test("Production Worker rejects Assistance preflight from a TEST preview origin", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/support/messages", {
    method: "OPTIONS",
    headers: {
      Origin: "https://preview.comptiva-frontend-test.pages.dev",
      "Access-Control-Request-Method": "POST"
    }
  }), env);
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("Production Worker keeps CORS readable on a controlled Assistance authentication error", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/support/tickets", {
    method: "GET",
    headers: { Origin: origin }
  }), env);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.ok((response.headers.get("Content-Type") || "").includes("application/json"));
  assert.match((await response.json()).error, /Authentification requise/);
});

test("Production Worker déclenche les rappels quotidiens uniquement avec les secrets du projet Production", async () => {
  assert.equal(typeof worker.scheduled, "function");
  await assert.rejects(
    () => worker.scheduled({}, { ...env, FIREBASE_PROJECT_ID: "comptiva-test", COMPTIVA_ENVIRONMENT: "test" }, { waitUntil() {} }),
    /Worker métier Production non configuré/
  );
  const config = await (await import("node:fs/promises")).readFile(
    new URL("../wrangler.business-production.toml", import.meta.url), "utf8"
  );
  assert.match(config, /\[triggers\][\s\S]*?crons\s*=\s*\["0 9 \* \* \*"\]/,
    "Le Worker Production doit programmer les rappels quotidiens à 09:00 UTC.");
  assert.match(config, /COMPTIVA_ENVIRONMENT\s*=\s*"production"/);
  assert.match(config, /FIREBASE_PROJECT_ID\s*=\s*"comptiva-6c3cb"/);
});


test("Production Worker mounts currency configuration and all server-side financial operations behind authentication", async () => {
  const paths = [
    "/api/stores/currency/configure",
    "/api/stores/org-1/store-1/product-prices-update",
    "/api/stores/org-1/store-1/supplier-returnable-purchases",
    "/api/stores/org-1/store-1/customer-returnable-sales",
    "/api/stores/org-1/store-1/cancellable-credit-sales",
    "/api/stores/org-1/store-1/expense-record",
    "/api/stores/org-1/store-1/credit-sale-cancel",
    "/api/stores/org-1/store-1/supplier-return",
    "/api/stores/org-1/store-1/customer-return",
    "/api/stores/org-1/store-1/customer-credit-apply"
  ];
  for (const path of paths) {
    const response = await worker.fetch(new Request("https://worker.example" + path, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({})
    }), env);
    assert.ok([400, 401, 403].includes(response.status), path + " must reject an unauthenticated or malformed request");
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin, path + " must retain Production CORS");
  }
});
