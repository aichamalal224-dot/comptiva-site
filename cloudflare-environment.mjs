/**
 * Strict environment/project pairing for COMPTIVA business handlers.
 * Unknown environments and cross-pairings fail closed.
 */
export function isSupportedComptivaEnvironment(env) {
  if (!env || typeof env !== "object") return false;
  return (
    (env.COMPTIVA_ENVIRONMENT === "test" && env.FIREBASE_PROJECT_ID === "comptiva-test") ||
    (env.COMPTIVA_ENVIRONMENT === "production" && env.FIREBASE_PROJECT_ID === "comptiva-6c3cb")
  );
}
