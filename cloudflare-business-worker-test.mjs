/**
 * COMPTIVA business API — isolated Cloudflare TEST Worker.
 *
 * This entrypoint is intentionally separate from cloudflare-worker.js:
 * - no production D1 binding;
 * - refuses any environment other than comptiva-test;
 * - exposes only explicitly mounted TEST routes with server-side identity,
 *   tenant/store authorization and bounded Firestore transactions;
 * - never accepts a UID/role from request JSON as identity;
 * - runs subscription reminders only through the TEST scheduled handler.
 *
 * This Worker is not the production entrypoint and must not be published
 * or connected to the production COMPTIVA origin.
 */
import { dispatchComptivaStoreRequest } from "./cloudflare-store-api.mjs";
import { createComptivaReadOnlyStoreOperations } from "./cloudflare-store-read.mjs";
import { createComptivaStoreWriteOperations } from "./cloudflare-store-write.mjs";
import { createComptivaFinancialOperations } from "./cloudflare-financial-operations.mjs";
import { handleComptivaPaymentRequest } from "./cloudflare-payment-request.mjs";
import { handleComptivaPaymentConfig } from "./cloudflare-payment-config.mjs";
import { handleComptivaPaymentReview } from "./cloudflare-payment-review.mjs";
import { handleComptivaManualSubscriptionActivation } from "./cloudflare-manual-subscription-activation.mjs";
import { handleComptivaGetCreatorAuditLog } from "./cloudflare-creator-audit-read.mjs";
import { handleComptivaStartTrial, handleComptivaSetMultiStoreEntitlement } from "./cloudflare-subscriptions.mjs";
import { handleComptivaSendSupportMessage, handleComptivaGetSupportTickets, handleComptivaGetSupportConversation, handleComptivaGetMerchantPaymentRequests } from "./cloudflare-support-payment-reads.mjs";
import { handleComptivaGetSellerPatronTasks } from "./cloudflare-patron-task-reads.mjs";
import { handleComptivaCreatePatronTask } from "./cloudflare-patron-task-write.mjs";
import { handleComptivaCreateSupplierOrder } from "./cloudflare-supplier-order-create.mjs";
import { handleComptivaTransitionSupplierOrder } from "./cloudflare-supplier-order-transition.mjs";
import { handleComptivaReceiveSupplierOrder } from "./cloudflare-supplier-order-receive.mjs";
import { handleComptivaCreateStockTransfer } from "./cloudflare-stock-transfer-create.mjs";
import { handleComptivaDispatchStockTransfer } from "./cloudflare-stock-transfer-dispatch.mjs";
import { handleComptivaReceiveStockTransfer } from "./cloudflare-stock-transfer-receive.mjs";
import { handleComptivaRecordSale } from "./cloudflare-sale-record.mjs";
import { handleComptivaStoreCurrencyConfig } from "./cloudflare-store-currency-config.mjs";
import { handleComptivaTransitionPatronTask } from "./cloudflare-patron-task-transition.mjs";
import { handleComptivaGetPatronDashboard } from "./cloudflare-patron-dashboard.mjs";
import { handleComptivaCreateOrganizationStore } from "./cloudflare-organization-store-create.mjs";
import { handleComptivaRecordSharedDebtPayment } from "./cloudflare-shared-debt-payment.mjs";
import { processComptivaSubscriptionReminders } from "./cloudflare-subscription-reminders.mjs";
import { handleComptivaMarkNotificationRead } from "./cloudflare-notifications.mjs";
import { handleComptivaPreviewLegacyMigration, handleComptivaMigrateLegacyData } from "./cloudflare-legacy-migration.mjs";

const PRODUCTION_ORIGIN = "https://aichamalal224-dot.github.io";

// Allow the configured TEST Pages origin and Cloudflare's short-lived
// 8-hex deployment previews for that exact Pages project only.
function isAllowedTestOrigin(origin, allowedOrigin) {
  if (typeof origin !== "string" || !origin || typeof allowedOrigin !== "string" || !allowedOrigin) return false;
  if (origin === allowedOrigin) return true;
  try {
    const base = new URL(allowedOrigin);
    const candidate = new URL(origin);
    if (base.protocol !== "https:" || candidate.protocol !== "https:" ||
        base.port || candidate.port || !base.hostname.endsWith(".pages.dev") ||
        candidate.origin !== origin) return false;
    const suffix = "." + base.hostname;
    if (!candidate.hostname.endsWith(suffix)) return false;
    const previewId = candidate.hostname.slice(0, -suffix.length);
    return /^[a-f0-9]{8}$/.test(previewId);
  } catch (_) {
    return false;
  }
}

// /health is GET; keep GET advertised alongside POST and preflight for browser clients.
function response(data, status, origin, allowedOrigin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  };
  if (origin && isAllowedTestOrigin(origin, allowedOrigin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, X-COMPTIVA-PAGE-TOKEN";
    headers["Access-Control-Max-Age"] = "600";
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function isolatedTestConfig(env) {
  if (!env || env.COMPTIVA_ENVIRONMENT !== "test" || env.FIREBASE_PROJECT_ID !== "comptiva-test" ||
      typeof env.FIREBASE_SERVICE_ACCOUNT_JSON !== "string" || !env.FIREBASE_SERVICE_ACCOUNT_JSON) return false;
  let serviceAccount;
  try { serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON); }
  catch (_) { return false; }
  if (!serviceAccount || serviceAccount.type !== "service_account" ||
      serviceAccount.project_id !== "comptiva-test" ||
      typeof serviceAccount.client_email !== "string" ||
      !/^[^\s@]+@comptiva-test\.iam\.gserviceaccount\.com$/.test(serviceAccount.client_email) ||
      typeof serviceAccount.private_key !== "string" ||
      !serviceAccount.private_key.includes("BEGIN PRIVATE KEY")) return false;
  return typeof env.FIREBASE_CURSOR_SECRET === "string" &&
    env.FIREBASE_CURSOR_SECRET.length >= 32 &&
    typeof env.COMPTIVA_ALLOWED_ORIGIN === "string" &&
    /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/.test(env.COMPTIVA_ALLOWED_ORIGIN) &&
    env.COMPTIVA_ALLOWED_ORIGIN !== PRODUCTION_ORIGIN;
}

export default {
  async scheduled(event, env, ctx) {
    if (!isolatedTestConfig(env)) throw new Error("Worker métier TEST non configuré pour les rappels.");
    const cron = typeof event?.cron === "string" ? event.cron : "unknown";
    ctx.waitUntil(processComptivaSubscriptionReminders(env).then(result => {
      // Safe operational evidence: counts only, never merchant identifiers or notification content.
      console.log("COMPTIVA_TEST_CRON_EXECUTED", JSON.stringify({
        environment: "test",
        project: "comptiva-test",
        cron,
        scanned: result.scanned,
        created: result.created,
        completedAt: new Date().toISOString()
      }));
      return result;
    }).catch(error => {
      console.error("COMPTIVA_TEST_CRON_FAILED", JSON.stringify({
        environment: "test",
        project: "comptiva-test",
        cron,
        errorName: error?.name || "Error"
      }));
      throw error;
    }));
  },
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowedOrigin = env && env.COMPTIVA_ALLOWED_ORIGIN || "";

    if (!isolatedTestConfig(env)) {
      return response({ error: "Worker métier TEST non configuré." }, 503, origin, allowedOrigin);
    }
    if (origin && (!isAllowedTestOrigin(origin, allowedOrigin) || origin === PRODUCTION_ORIGIN)) {
      return response({ error: "Origine non autorisée pour l'environnement TEST." }, 403, origin, allowedOrigin);
    }
    if (request.method === "OPTIONS") {
      if (!origin || !isAllowedTestOrigin(origin, allowedOrigin)) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Vary": "Origin",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type, X-COMPTIVA-PAGE-TOKEN",
          "Access-Control-Max-Age": "600"
        }
      });
    }

    const url = new URL(request.url);
    const directHandlers = new Map([
      ["/api/support/messages", handleComptivaSendSupportMessage],
      ["/api/support/tickets", handleComptivaGetSupportTickets],
      ["/api/support/conversation", handleComptivaGetSupportConversation],
      ["/api/notifications/read", handleComptivaMarkNotificationRead],
      ["/api/payments/requests", handleComptivaGetMerchantPaymentRequests],
      ["/api/admin/subscriptions/activate-manual", handleComptivaManualSubscriptionActivation],
      ["/api/admin/audit-log", handleComptivaGetCreatorAuditLog],
      ["/api/payments/config", handleComptivaPaymentConfig],
      ["/api/orders/seller-tasks", handleComptivaGetSellerPatronTasks],
      ["/api/orders/patron-task", handleComptivaCreatePatronTask],
      ["/api/orders/supplier", handleComptivaCreateSupplierOrder],
      ["/api/orders/supplier/transition", handleComptivaTransitionSupplierOrder],
      ["/api/orders/supplier/receive", handleComptivaReceiveSupplierOrder],
      ["/api/transfers/create", handleComptivaCreateStockTransfer],
      ["/api/transfers/dispatch", handleComptivaDispatchStockTransfer],
      ["/api/transfers/receive", handleComptivaReceiveStockTransfer],
      ["/api/sales/record", handleComptivaRecordSale],
      ["/api/stores/currency/configure", handleComptivaStoreCurrencyConfig],
      ["/api/orders/patron-task/transition", handleComptivaTransitionPatronTask],
      ["/api/dashboard/patron", handleComptivaGetPatronDashboard],
      ["/api/organizations/store/create", handleComptivaCreateOrganizationStore],
      ["/api/debts/shared-payment", handleComptivaRecordSharedDebtPayment],
      ["/api/migration/preview", handleComptivaPreviewLegacyMigration],
      ["/api/migration/run", handleComptivaMigrateLegacyData]
    ]);
    const directHandler = directHandlers.get(url.pathname);
    if (directHandler) {
      const handled = await directHandler(request, env);
      const headers = new Headers(handled.headers);
      if (origin && isAllowedTestOrigin(origin, allowedOrigin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(handled.body, { status: handled.status, statusText: handled.statusText, headers });
    }
    if (url.pathname === "/api/subscriptions/start-trial") {
      const trialResponse = await handleComptivaStartTrial(request, env);
      const headers = new Headers(trialResponse.headers);
      if (origin && isAllowedTestOrigin(origin, allowedOrigin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(trialResponse.body, { status: trialResponse.status, statusText: trialResponse.statusText, headers });
    }
    if (url.pathname === "/api/admin/subscriptions/multi-store-entitlement") {
      const entitlementResponse = await handleComptivaSetMultiStoreEntitlement(request, env);
      const headers = new Headers(entitlementResponse.headers);
      if (origin && isAllowedTestOrigin(origin, allowedOrigin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(entitlementResponse.body, { status: entitlementResponse.status, statusText: entitlementResponse.statusText, headers });
    }
    if (url.pathname === "/api/admin/payment-requests/review") {
      const reviewResponse = await handleComptivaPaymentReview(request, env);
      const headers = new Headers(reviewResponse.headers);
      if (origin && isAllowedTestOrigin(origin, allowedOrigin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(reviewResponse.body, { status: reviewResponse.status, statusText: reviewResponse.statusText, headers });
    }
    if (url.pathname === "/api/payments/request") {
      const paymentResponse = await handleComptivaPaymentRequest(request, env);
      const headers = new Headers(paymentResponse.headers);
      if (origin && isAllowedTestOrigin(origin, allowedOrigin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(paymentResponse.body, { status: paymentResponse.status, statusText: paymentResponse.statusText, headers });
    }
    if (url.pathname === "/health" && request.method === "GET") {
      return response({
        ok: true,
        service: "COMPTIVA business API",
        environment: "test",
        enabledOperations: ["sale-catalog", "open-debts", "incoming-transfers", "transfer-products", "seller-presence", "payment-request", "payment-config", "payment-review", "manual-subscription-activation", "start-trial", "multi-store-entitlement", "payment-requests-list", "support-send", "support-tickets", "support-conversation", "seller-patron-tasks", "create-patron-task", "create-supplier-order", "transition-supplier-order", "receive-supplier-order", "create-stock-transfer", "dispatch-stock-transfer", "receive-stock-transfer", "record-sale", "product-prices-update", "store-currency-config", "transition-patron-task", "patron-dashboard", "create-organization-store", "record-shared-debt-payment", "process-subscription-reminders", "notifications-mark-read", "preview-legacy-migration", "migrate-legacy-data", "creator-audit-log", "supplier-returnable-purchases", "customer-returnable-sales", "cancellable-credit-sales", "expense-record", "credit-sale-cancel", "supplier-return", "customer-return", "customer-credit-apply"]
      }, 200, origin, allowedOrigin);
    }

    const result = await dispatchComptivaStoreRequest(
      request,
      env,
      { operations: Object.freeze({ ...createComptivaReadOnlyStoreOperations(), ...createComptivaStoreWriteOperations(), ...createComptivaFinancialOperations() }) }
    );
    const headers = new Headers(result.headers);
    if (origin && isAllowedTestOrigin(origin, allowedOrigin)) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
    }
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(result.body, { status: result.status, statusText: result.statusText, headers });
  }
};

// Operational note: keep the isolated TEST worker entrypoint versioned with the current TEST branch.
