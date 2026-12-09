import test from "node:test";
import assert from "node:assert/strict";
import { isComptivaFirebaseEnvironment } from "../cloudflare-environment.mjs";

test("COMPTIVA TEST environment accepts only the TEST Firebase project", () => {
  assert.equal(isComptivaFirebaseEnvironment({COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"}),true);
  assert.equal(isComptivaFirebaseEnvironment({COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-6c3cb"}),false);
});
test("COMPTIVA Production environment accepts only the Production Firebase project", () => {
  assert.equal(isComptivaFirebaseEnvironment({COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-6c3cb"}),true);
  assert.equal(isComptivaFirebaseEnvironment({COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-test"}),false);
});
test("unknown, missing and malformed environments fail closed", () => {
  for (const env of [null,undefined,{}, {COMPTIVA_ENVIRONMENT:"staging",FIREBASE_PROJECT_ID:"comptiva-test"}, {COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"other-project"}]) {
    assert.equal(isComptivaFirebaseEnvironment(env),false);
  }
});
