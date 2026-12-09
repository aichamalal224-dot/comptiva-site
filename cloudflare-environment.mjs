/** Explicit project/environment pairing shared by isolated COMPTIVA Workers. */
const PROJECT_BY_ENVIRONMENT = Object.freeze({
  test: "comptiva-test",
  production: "comptiva-6c3cb"
});

export function isComptivaFirebaseEnvironment(env) {
  return !!env && typeof env === "object" &&
    Object.prototype.hasOwnProperty.call(PROJECT_BY_ENVIRONMENT, env.COMPTIVA_ENVIRONMENT) &&
    env.FIREBASE_PROJECT_ID === PROJECT_BY_ENVIRONMENT[env.COMPTIVA_ENVIRONMENT];
}
