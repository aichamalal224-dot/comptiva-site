import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaPaymentConfigHandler } from "../cloudflare-payment-config.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const request = () => new Request("https://worker.test/api/payments/config");

test("payment config exposes only configured public beneficiary details in TEST", async () => {
  const handler = createComptivaPaymentConfigHandler();
  const response = await handler(request(), {
    ...env,
    COMPTIVA_ORANGE_MONEY_NUMBER: "+224 620 00 00 00",
    COMPTIVA_ORANGE_MONEY_NAME: "COMPTIVA TEST",
    COMPTIVA_MTN_MONEY_NUMBER: "664000000",
    COMPTIVA_MTN_MONEY_NAME: "COMPTIVA TEST MTN",
    ORANGE_MONEY_API_SECRET: "must-never-be-returned"
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.environment, "test");
  assert.equal(body.amount, 75000);
  assert.equal(body.durationDays, 30);
  assert.equal(body.manualVerificationRequired, true);
  assert.equal(body.automaticActivation, false);
  assert.deepEqual(body.providers.map(p => p.configured), [true, true]);
  assert.equal(body.providers[0].number, "+224 620 00 00 00");
  assert.equal(JSON.stringify(body).includes("must-never-be-returned"), false);
});

test("missing beneficiary numbers stay disabled and are never invented", async () => {
  const response = await createComptivaPaymentConfigHandler()(request(), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.providers.map(p => p.configured), [false, false]);
  assert.deepEqual(body.providers.map(p => p.number), [null, null]);
});

test("invalid or incomplete beneficiary details are not published", async () => {
  const response = await createComptivaPaymentConfigHandler()(request(), {
    ...env,
    COMPTIVA_ORANGE_MONEY_NUMBER: "not-a-phone",
    COMPTIVA_ORANGE_MONEY_NAME: "Test",
    COMPTIVA_MTN_MONEY_NUMBER: "664000000"
  });
  const body = await response.json();
  assert.equal(body.providers[0].configured, false);
  assert.equal(body.providers[0].number, null);
  assert.equal(body.providers[1].configured, false);
  assert.equal(body.providers[1].beneficiaryName, null);
});

test("payment config refuses production and non-TEST projects", async () => {
  const handler = createComptivaPaymentConfigHandler();
  assert.equal((await handler(request(), { ...env, FIREBASE_PROJECT_ID: "comptiva-6c3cb" })).status, 503);
  assert.equal((await handler(request(), { ...env, COMPTIVA_ENVIRONMENT: "production" })).status, 503);
});

test("payment config accepts GET only", async () => {
  const response = await createComptivaPaymentConfigHandler()(
    new Request("https://worker.test/api/payments/config", { method: "POST" }), env
  );
  assert.equal(response.status, 405);
});

test("Production payment config is isolated and exposes no beneficiary until configured", async () => {
  const productionEnv = { COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-6c3cb" };
  const response = await createComptivaPaymentConfigHandler()(request(), productionEnv);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.environment, "production");
  assert.equal(body.manualVerificationRequired, true);
  assert.equal(body.automaticActivation, false);
  assert.deepEqual(body.providers.map(p => p.configured), [false, false]);
  assert.deepEqual(body.providers.map(p => p.number), [null, null]);
});
