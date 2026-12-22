import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../cloudflare-business-worker-production.mjs", import.meta.url), "utf8");
const healthMatch = worker.match(/enabledOperations:\s*(\[[\s\S]*?\])/);
assert.ok(healthMatch, "Production /health must publish its enabled operations");
const enabled = JSON.parse(healthMatch[1]);
const required = [
  "sale-catalog", "open-debts", "incoming-transfers", "transfer-products", "seller-presence",
  "payment-request", "payment-config", "payment-review", "manual-subscription-activation",
  "subscription-status-control", "start-trial", "multi-store-entitlement", "payment-requests-list",
  "support-send", "support-tickets", "support-conversation", "notifications-read",
  "seller-patron-tasks", "create-patron-task", "create-supplier-order", "transition-supplier-order",
  "receive-supplier-order", "create-stock-transfer", "dispatch-stock-transfer",
  "receive-stock-transfer", "record-sale", "transition-patron-task", "patron-dashboard",
  "create-organization-store", "record-shared-debt-payment", "creator-audit-log",
  "product-prices-update", "store-currency-config", "supplier-returnable-purchases",
  "customer-returnable-sales", "cancellable-credit-sales", "expense-record",
  "credit-sale-cancel", "supplier-return", "customer-return", "customer-credit-apply"
];

test("Production health advertises the complete, unique 41-operation contract", () => {
  assert.equal(enabled.length, 41);
  assert.equal(new Set(enabled).size, enabled.length, "health must not count duplicate operations");
  assert.deepEqual([...enabled].sort(), [...required].sort());
});

test("Production notification-read operation is mounted as well as advertised", () => {
  assert.match(worker, /\["\/api\/notifications\/read",\s*handleComptivaMarkNotificationRead\]/);
  assert.ok(enabled.includes("notifications-read"));
});
