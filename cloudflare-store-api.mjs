/**
 * Isolated store API dispatcher for COMPTIVA.
 * Mounted by cloudflare-business-worker-test.mjs only. Each business
 * operation must be explicitly registered with its permission and handler.
 * This module is not thereby enabled on the public Worker.
 */
import { authorizeComptivaStoreRequest } from "./cloudflare-request-auth.mjs";

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

export async function dispatchComptivaStoreRequest(
  request,
  env,
  { operations = {}, authenticate, readDocument } = {}
) {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/stores\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})\/([a-z][a-z0-9-]{0,63})$/);
  if (!match) return json({ error: "Route introuvable." }, 404);
  if (request.method !== "POST") {
    return json({ error: "Méthode non autorisée." }, 405);
  }

  const [, orgId, storeId, operationName] = match;
  const operation = operations[operationName];
  if (!operation || typeof operation.action !== "string" ||
      typeof operation.execute !== "function") {
    return json({ error: "Opération indisponible." }, 404);
  }

  let authorization;
  try {
    authorization = await authorizeComptivaStoreRequest(request, env, {
      orgId,
      storeId,
      action: operation.action,
      authenticate,
      readDocument
    });
  } catch (_) {
    return json({ error: "Accès refusé." }, 403);
  }

  try {
    const result = await operation.execute({
      request,
      env,
      principal: authorization.principal,
      access: authorization.access,
      orgId,
      storeId
    });
    return result instanceof Response ? result : json({ ok: true, data: result ?? null }, 200);
  } catch (error) {
    if (error && error.code === "permission-denied") {
      return json({ error: "Accès refusé." }, 403);
    }
    // Diagnostic privé côté Worker : ne jamais exposer les détails internes au commerçant.
    const diagnostic = {
      operation: operationName,
      code: typeof error?.code === "string" ? error.code.slice(0, 80) : "unknown",
      status: Number.isInteger(error?.status) ? error.status : null,
      message: String(error?.message || "Erreur inconnue").replace(/[\\r\\n]+/g, " ").slice(0, 240)
    };
    console.error("COMPTIVA_STORE_OPERATION_FAILED", JSON.stringify(diagnostic));
    // Détails temporaires réservés au Worker TEST, après authentification et autorisation du patron.
    if (env?.FIREBASE_PROJECT_ID === "comptiva-test") {
      return json({ error: "Opération impossible pour le moment.", diagnostic }, 500);
    }
    return json({ error: "Opération impossible pour le moment." }, 500);
  }
}
