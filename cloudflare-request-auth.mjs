/**
 * Compose Firebase token verification with COMPTIVA store authorization.
 * This module performs no business read/write itself. The caller must invoke
 * it before any store-scoped operation and use the returned access context.
 */
import { authenticateFirebaseRequest } from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer } from "./cloudflare-authorization.mjs";

export async function authorizeComptivaStoreRequest(
  request,
  env,
  { orgId, storeId, action, readDocument, authenticate = authenticateFirebaseRequest } = {}
) {
  if (!env || typeof env.FIREBASE_PROJECT_ID !== "string") {
    throw new Error("Configuration Firebase absente.");
  }
  const principal = await authenticate(request, env.FIREBASE_PROJECT_ID);
  const authorizer = createComptivaAuthorizer(env, readDocument);
  const access = await authorizer.requireOrganizationStore({
    principal,
    orgId,
    storeId,
    action
  });
  return Object.freeze({ principal, access });
}
