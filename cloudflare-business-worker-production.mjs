/**
 * COMPTIVA business API — isolated Cloudflare PRODUCTION Worker.
 *
 * This entrypoint is intentionally separate from cloudflare-worker.js:
 * - no production D1 binding;
 * - refuses any environment other than comptiva-6c3cb;
 * - exposes only explicitly mounted Production routes with server-side identity,
 *   tenant/store authorization and bounded Firestore transactions;
 * - never accepts a UID/role from request JSON as identity;
 * - keeps the Production environment separate from the TEST Worker and public D1 API.
 *
 * This Worker is the dedicated Production entrypoint. Deploy only through
 * the manual Production workflow after the production secrets are configured.
 */
import { dispatchComptivaStoreRequest } from "./cloudflare-store-api.mjs";
import { createComptivaReadOnlyStoreOperations } from "./cloudflare-store-read.mjs";
import { createComptivaStoreWriteOperations } from "./cloudflare-store-write.mjs";
import { createComptivaFinancialOperations } from "./cloudflare-financial-operations.mjs";
import { handleComptivaStoreCurrencyConfig } from "./cloudflare-store-currency-config.mjs";
import { handleComptivaPaymentRequest } from "./cloudflare-payment-request.mjs";
import { handleComptivaPaymentConfig } from "./cloudflare-payment-config.mjs";
import { handleComptivaPaymentReview } from "./cloudflare-payment-review.mjs";
import { handleComptivaManualSubscriptionActivation } from "./cloudflare-manual-subscription-activation.mjs";
import { handleComptivaSubscriptionStatus } from "./cloudflare-subscription-status.mjs";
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
import { handleComptivaTransitionPatronTask } from "./cloudflare-patron-task-transition.mjs";
import { handleComptivaGetPatronDashboard } from "./cloudflare-patron-dashboard.mjs";
import { handleComptivaCreateOrganizationStore } from "./cloudflare-organization-store-create.mjs";
import { handleComptivaRecordSharedDebtPayment } from "./cloudflare-shared-debt-payment.mjs";
import { handleComptivaMarkNotificationRead } from "./cloudflare-notifications.mjs";
import { handleComptivaGetCreatorAuditLog } from "./cloudflare-creator-audit-read.mjs";
import { processComptivaSubscriptionReminders } from "./cloudflare-subscription-reminders.mjs";

const PRODUCTION_ORIGIN = "https://aichamalal224-dot.github.io";

// Production accepts exactly the published COMPTIVA origin; no TEST preview host.
function isAllowedProductionOrigin(origin, allowedOrigin) {
  return typeof origin === "string" && origin === PRODUCTION_ORIGIN &&
    typeof allowedOrigin === "string" && allowedOrigin === PRODUCTION_ORIGIN;
}

// /health is GET; keep GET advertised alongside POST and preflight for browser clients.
function response(data, status, origin, allowedOrigin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  };
  if (origin && isAllowedProductionOrigin(origin, allowedOrigin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, X-COMPTIVA-PAGE-TOKEN";
    headers["Access-Control-Max-Age"] = "600";
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function isolatedProductionConfig(env) {
  if (!env || env.COMPTIVA_ENVIRONMENT !== "production" || env.FIREBASE_PROJECT_ID !== "comptiva-6c3cb" ||
      typeof env.FIREBASE_SERVICE_ACCOUNT_JSON !== "string" || !env.FIREBASE_SERVICE_ACCOUNT_JSON) return false;
  let serviceAccount;
  try { serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON); }
  catch (_) { return false; }
  if (!serviceAccount || serviceAccount.type !== "service_account" ||
      serviceAccount.project_id !== "comptiva-6c3cb" ||
      typeof serviceAccount.client_email !== "string" ||
      !/^[^\s@]+@comptiva-6c3cb\.iam\.gserviceaccount\.com$/.test(serviceAccount.client_email) ||
      typeof serviceAccount.private_key !== "string" ||
      !serviceAccount.private_key.includes("BEGIN PRIVATE KEY")) return false;
  return typeof env.FIREBASE_CURSOR_SECRET === "string" &&
    env.FIREBASE_CURSOR_SECRET.length >= 32 &&
    env.COMPTIVA_ALLOWED_ORIGIN === PRODUCTION_ORIGIN;
}

export default {
  async scheduled(event, env, ctx) {
    if (!isolatedProductionConfig(env)) {
      throw new Error("Worker métier Production non configuré pour les rappels.");
    }
    const cron = typeof event?.cron === "string" ? event.cron : "unknown";
    ctx.waitUntil(processComptivaSubscriptionReminders(env).then(result => {
      // Operational evidence contains counts only, never merchant identifiers or notification text.
      console.log("COMPTIVA_PRODUCTION_CRON_EXECUTED", JSON.stringify({
        environment: "production",
        project: "comptiva-6c3cb",
        cron,
        scanned: result.scanned,
        created: result.created,
        completedAt: new Date().toISOString()
      }));
      return result;
    }).catch(error => {
      console.error("COMPTIVA_PRODUCTION_CRON_FAILED", JSON.stringify({
        environment: "production",
        project: "comptiva-6c3cb",
        cron,
        errorName: error?.name || "Error"
      }));
      throw error;
    }));
  },
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowedOrigin = env && env.COMPTIVA_ALLOWED_ORIGIN || "";

    if (!isolatedProductionConfig(env)) {
      return response({ error: "Worker métier Production non configuré." }, 503, origin, allowedOrigin);
    }
    if (origin && !isAllowedProductionOrigin(origin, allowedOrigin)) {
      return response({ error: "Origine non autorisée pour l'environnement Production." }, 403, origin, allowedOrigin);
    }
    if (request.method === "OPTIONS") {
      if (!origin || !isAllowedProductionOrigin(origin, allowedOrigin)) return new Response(null, { status: 403 });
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
      ["/api/admin/subscriptions/status", handleComptivaSubscriptionStatus],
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
    ]);
    const directHandler = directHandlers.get(url.pathname);
    if (directHandler) {
      try {
        const handled = await directHandler(request, env);
        const headers = new Headers(handled.headers);
        if (origin && isAllowedProductionOrigin(origin, allowedOrigin)) {
          headers.set("Access-Control-Allow-Origin", origin);
          headers.set("Vary", "Origin");
        }
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Cache-Control", "no-store");
        return new Response(handled.body, { status: handled.status, statusText: handled.statusText, headers });
      } catch (error) {
        // Keep browser-readable CORS headers when Firestore or auth throws.
        console.error("[COMPTIVA Worker] Direct API handler failed.", {
          path: url.pathname,
          name: error && error.name ? error.name : "Error"
        });
        return response({ error: "Service COMPTIVA temporairement indisponible." }, 500, origin, allowedOrigin);
      }
    }
    if (url.pathname === "/api/subscriptions/start-trial") {
      const trialResponse = await handleComptivaStartTrial(request, env);
      const headers = new Headers(trialResponse.headers);
      if (origin && isAllowedProductionOrigin(origin, allowedOrigin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(trialResponse.body, { status: trialResponse.status, statusText: trialResponse.statusText, headers });
    }
    if (url.pathname === "/api/admin/subscriptions/multi-store-entitlement") {
      const entitlementResponse = await handleComptivaSetMultiStoreEntitlement(request, env);
      const headers = new Headers(entitlementResponse.headers);
      if (origin && isAllowedProductionOrigin(origin, allowedOrigin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(entitlementResponse.body, { status: entitlementResponse.status, statusText: entitlementResponse.statusText, headers });
    }
    if (url.pathname === "/api/admin/payment-requests/review") {
      const reviewResponse = await handleComptivaPaymentReview(request, env);
      const headers = new Headers(reviewResponse.headers);
      if (origin && isAllowedProductionOrigin(origin, allowedOrigin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(reviewResponse.body, { status: reviewResponse.status, statusText: reviewResponse.statusText, headers });
    }
    if (url.pathname === "/api/payments/request") {
      const paymentResponse = await handleComptivaPaymentRequest(request, env);
      const headers = new Headers(paymentResponse.headers);
      if (origin && isAllowedProductionOrigin(origin, allowedOrigin)) {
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
        environment: "production",
        enabledOperations: ["sale-catalog", "open-debts", "incoming-transfers", "transfer-products", "seller-presence", "payment-request", "payment-config", "payment-review", "manual-subscription-activation", "subscription-status-control", "start-trial", "multi-store-entitlement", "payment-requests-list", "creator-audit-log", "support-send", "support-tickets", "support-conversation", "notifications-read", "seller-patron-tasks", "create-patron-task", "create-supplier-order", "transition-supplier-order", "receive-supplier-order", "create-stock-transfer", "dispatch-stock-transfer", "receive-stock-transfer", "record-sale", "transition-patron-task", "patron-dashboard", "create-organization-store", "record-shared-debt-payment", "product-prices-update", "store-currency-config", "supplier-returnable-purchases", "customer-returnable-sales", "cancellable-credit-sales", "expense-record", "credit-sale-cancel", "supplier-return", "customer-return", "customer-credit-apply"]
      }, 200, origin, allowedOrigin);
    }

    const result = await dispatchComptivaStoreRequest(
      request,
      env,
      { operations: Object.freeze({ ...createComptivaReadOnlyStoreOperations(), ...createComptivaStoreWriteOperations(), ...createComptivaFinancialOperations() }) }
    );
    const headers = new Headers(result.headers);
    if (origin && isAllowedProductionOrigin(origin, allowedOrigin)) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
    }
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(result.body, { status: result.status, statusText: result.statusText, headers });
  }
};
