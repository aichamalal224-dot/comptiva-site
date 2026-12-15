import test from "node:test";
import assert from "node:assert/strict";
import { isSupportedComptivaEnvironment } from "../cloudflare-environment.mjs";

test("accepts only the exact TEST and Production Firebase project pairings", () => {
  assert.equal(isSupportedComptivaEnvironment({ COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" }), true);
  assert.equal(isSupportedComptivaEnvironment({ COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-6c3cb" }), true);
});

test("rejects crossed, unknown, missing and malformed environment configurations", () => {
  const invalid = [
    null, undefined, {},
    { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-6c3cb" },
    { COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-test" },
    { COMPTIVA_ENVIRONMENT: "staging", FIREBASE_PROJECT_ID: "comptiva-test" },
    { COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva" }
  ];
  for (const env of invalid) assert.equal(isSupportedComptivaEnvironment(env), false);
});
