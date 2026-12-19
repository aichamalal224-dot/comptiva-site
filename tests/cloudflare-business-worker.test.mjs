import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../cloudflare-business-worker-test.mjs";

const secret = JSON.stringify({
  type: "service_account",
  project_id: "comptiva-test",
  client_email: "test-worker@comptiva-test.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\\nZmFrZQ==\\n-----END PRIVATE KEY-----"
});
const env = {
  COMPTIVA_ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: "comptiva-test",
  FIREBASE_SERVICE_ACCOUNT_JSON: secret,
  FIREBASE_CURSOR_SECRET: "test-cursor-secret-with-at-least-32-characters",
  COMPTIVA_ALLOWED_ORIGIN: "https://comptiva-frontend-test.pages.dev"
};

test("test Worker health is explicit and never exposes production origin", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health", {
    headers: { Origin: env.COMPTIVA_ALLOWED_ORIGIN }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), env.COMPTIVA_ALLOWED_ORIGIN);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /\bGET\b/);
  const body = await response.json();
  assert.equal(body.environment, "test");
  assert.deepEqual(body.enabledOperations, [
    "sale-catalog", "open-debts", "incoming-transfers", "transfer-products", "seller-presence", "payment-request", "payment-config", "payment-review", "manual-subscription-activation", "start-trial", "multi-store-entitlement", "payment-requests-list", "support-send", "support-tickets", "support-conversation", "seller-patron-tasks", "create-patron-task", "create-supplier-order", "transition-supplier-order", "receive-supplier-order", "create-stock-transfer", "dispatch-stock-transfer", "receive-stock-transfer", "record-sale", "product-prices-update", "store-currency-config", "transition-patron-task", "patron-dashboard", "create-organization-store", "record-shared-debt-payment", "process-subscription-reminders", "notifications-mark-read", "preview-legacy-migration", "migrate-legacy-data", "creator-audit-log", "supplier-returnable-purchases", "customer-returnable-sales", "cancellable-credit-sales", "expense-record", "credit-sale-cancel", "supplier-return", "customer-return", "customer-credit-apply"
  ]);
});


test("public payment config route is available only as TEST metadata and never invents numbers", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api/payments/config", {
    headers: { Origin: env.COMPTIVA_ALLOWED_ORIGIN }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), env.COMPTIVA_ALLOWED_ORIGIN);
  const body = await response.json();
  assert.equal(body.environment, "test");
  assert.equal(body.manualVerificationRequired, true);
  assert.equal(body.automaticActivation, false);
  assert.deepEqual(body.providers.map(provider => provider.configured), [false, false]);
  assert.deepEqual(body.providers.map(provider => provider.number), [null, null]);
});

test("Cloudflare Pages TEST deployment preview origin is allowed only for this exact project", async () => {
  const previewOrigin = "https://deadbeef.comptiva-frontend-test.pages.dev";
  const response = await worker.fetch(new Request("https://worker.test/api/payments/config", {
    headers: { Origin: previewOrigin }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), previewOrigin);
  const unrelatedPreview = await worker.fetch(new Request("https://worker.test/health", {
    headers: { Origin: "https://deadbeef.another-project.pages.dev" }
  }), env);
  assert.equal(unrelatedPreview.status, 403);
  const malformedPreview = await worker.fetch(new Request("https://worker.test/health", {
    headers: { Origin: "https://preview.comptiva-frontend-test.pages.dev" }
  }), env);
  assert.equal(malformedPreview.status, 403);
});

test("production site origin is always rejected by the business TEST Worker", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health", {
    headers: { Origin: "https://aichamalal224-dot.github.io" }
  }), env);
  assert.equal(response.status, 403);
});

test("Worker refuses missing secrets, production project IDs and non-test environments", async () => {
  for (const invalid of [
    { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: "" },
    { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: "not-json" },
    { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...JSON.parse(secret), project_id: "comptiva-6c3cb" }) },
    { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...JSON.parse(secret), type: "authorized_user" }) },
    { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...JSON.parse(secret), client_email: "not-an-email" }) },
    { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...JSON.parse(secret), client_email: "prod-worker@comptiva-6c3cb.iam.gserviceaccount.com" }) },
    { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...JSON.parse(secret), private_key: "" }) },
    { ...env, FIREBASE_CURSOR_SECRET: "" },
    { ...env, COMPTIVA_ALLOWED_ORIGIN: "" },
    { ...env, COMPTIVA_ALLOWED_ORIGIN: "https://comptiva-test.example/path" },
    { ...env, COMPTIVA_ALLOWED_ORIGIN: "https://aichamalal224-dot.github.io" },
    { ...env, FIREBASE_PROJECT_ID: "comptiva-6c3cb" },
    { ...env, COMPTIVA_ENVIRONMENT: "production" }
  ]) {
    const response = await worker.fetch(new Request("https://worker.test/health"), invalid);
    assert.equal(response.status, 503);
  }
});

test("unknown business routes stay closed without attempting authentication", async () => {
  const response = await worker.fetch(new Request(
    "https://worker.test/api/stores/org-1/store-1/record-sale",
    { method: "POST" }
  ), env);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Opération indisponible." });
});

test("OPTIONS requires the configured TEST origin", async () => {
  const allowed = await worker.fetch(new Request("https://worker.test/api/stores/org-1/store-1/sale-catalog", {
    method: "OPTIONS", headers: { Origin: env.COMPTIVA_ALLOWED_ORIGIN }
  }), env);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("Access-Control-Allow-Methods"), "GET, POST, OPTIONS");
  const denied = await worker.fetch(new Request("https://worker.test/api/stores/org-1/store-1/sale-catalog", {
    method: "OPTIONS", headers: { Origin: "https://aichamalal224-dot.github.io" }
  }), env);
  assert.equal(denied.status, 403);
});


test("support and payment-list routes are mounted but require verified Firebase identity", async () => {
  const cases = [
    ["https://worker.test/api/support/tickets", "GET"],
    ["https://worker.test/api/notifications/read", "POST"],
    ["https://worker.test/api/support/conversation?ticketId=ticket-1", "GET"],
    ["https://worker.test/api/payments/requests", "GET"],
    ["https://worker.test/api/orders/seller-tasks?orgId=org-1", "GET"],
    ["https://worker.test/api/orders/patron-task?orgId=org-1&storeId=store-1", "POST"],
    ["https://worker.test/api/orders/supplier?orgId=org-1&storeId=store-1", "POST"],
    ["https://worker.test/api/orders/supplier/transition?orgId=org-1&storeId=store-1", "POST"],
    ["https://worker.test/api/support/messages", "POST"],
    ["https://worker.test/api/organizations/store/create", "POST"],
    ["https://worker.test/api/dashboard/patron?orgId=org-1", "GET"],
    ["https://worker.test/api/debts/shared-payment", "POST"],
    ["https://worker.test/api/migration/preview", "POST"],
    ["https://worker.test/api/migration/run", "POST"]
  ];
  for (const [url, method] of cases) {
    const response = await worker.fetch(new Request(url, {
      method,
      headers: { ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
      ...(method === "POST" ? { body: JSON.stringify(url.includes("/api/notifications/read") ? { notificationId:"notification-1" } : url.includes("patron-task") ? { orderId:"order-1", idempotencyKey:"idem-1", assignedSellerUid:"seller-1", title:"Préparer la commande" } : url.includes("/api/orders/supplier/transition") ? { orderId:"order-2", transitionId:"transition-1", idempotencyKey:"idem-3", status:"supplier_accepted" } : url.includes("/api/orders/supplier") ? { orderId:"order-2", idempotencyKey:"idem-2", supplierName:"Fournisseur", lines:[{productId:"product-1",quantity:2,unitCost:1000}] } : url.includes("/api/organizations/store/create") ? { orgId:"org-1", name:"Deuxième magasin" } : url.includes("/api/migration/") ? { orgId:"org-1",storeId:"store-1",confirm:true } : url.includes("/api/debts/shared-payment") ? { orgId:"org-1",storeId:"store-1",debtId:"debt-1",paymentId:"pay-1",idempotencyKey:"idem-1",amount:100,method:"Espèces" } : { body: "Test", subject: "Aide", category: "Compte" }) } : {})
    }), env);
    assert.equal(response.status, 401, url);
  }
});

test("le déclencheur quotidien existe et refuse toute configuration hors TEST", async () => {
  assert.equal(typeof worker.scheduled, "function");
  await assert.rejects(
    () => worker.scheduled({}, { ...env, FIREBASE_PROJECT_ID: "comptiva-production" }, { waitUntil() {} }),
    /Worker métier TEST non configuré/
  );
});


test("all remaining mounted business routes are wired and fail closed on malformed or unauthenticated requests", async () => {
  const cases = [
    ["https://worker.test/api/orders/supplier/receive?orgId=org-1&storeId=store-1", "POST"],
    ["https://worker.test/api/transfers/create", "POST"],
    ["https://worker.test/api/transfers/dispatch", "POST"],
    ["https://worker.test/api/transfers/receive", "POST"],
    ["https://worker.test/api/sales/record", "POST"],
    ["https://worker.test/api/stores/currency/configure", "POST"],
    ["https://worker.test/api/orders/patron-task/transition", "POST"],
    ["https://worker.test/api/payments/request", "POST"],
    ["https://worker.test/api/admin/payment-requests/review", "POST"],
    ["https://worker.test/api/subscriptions/start-trial", "POST"],
    ["https://worker.test/api/admin/subscriptions/multi-store-entitlement", "POST"],
    ["https://worker.test/api/stores/org-1/store-1/sale-catalog", "POST"],
    ["https://worker.test/api/stores/org-1/store-1/open-debts", "POST"],
    ["https://worker.test/api/stores/org-1/store-1/incoming-transfers", "POST"],
    ["https://worker.test/api/stores/org-1/store-1/transfer-products", "POST"],
    ["https://worker.test/api/stores/org-1/store-1/seller-presence", "POST"],
    ["https://worker.test/api/stores/org-1/store-1/product-prices-update", "POST"]
  ];
  for (const [url, method] of cases) {
    const response = await worker.fetch(new Request(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(url.includes("/api/orders/supplier/receive") ? { orderId: "order-1", receiptId: "receipt-1", idempotencyKey: "idem-receipt-1", receivedLines: [{ productId: "product-1", quantity: 1 }] } : { online: true })
    }), env);
    assert.ok([400, 401, 403].includes(response.status), `${url} must fail closed, got ${response.status}`);
  }
});

test("la configuration déployée programme bien le rappel quotidien UTC", () => {
  const config = readFileSync(new URL("../wrangler.business-test.toml", import.meta.url), "utf8");
  assert.match(config, /\[triggers\][\s\S]*?crons\s*=\s*\["0 9 \* \* \*"\]/,
    "Le Worker TEST doit conserver le déclencheur quotidien à 09:00 UTC.");
  assert.match(config, /COMPTIVA_ENVIRONMENT\s*=\s*"test"/);
  assert.match(config, /FIREBASE_PROJECT_ID\s*=\s*"comptiva-test"/);
});
