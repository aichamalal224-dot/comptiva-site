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
  assert.deepEqual(body.prices, [
    { currency: "GNF", amount: 75000 },
    { currency: "XOF", amount: 5200 }
  ]);
  assert.equal(body.durationDays, 30);
  assert.equal(body.manualVerificationRequired, true);
  assert.equal(body.automaticActivation, false);
  assert.deepEqual(body.providers.map(p => p.configured), [true, true]);
  assert.equal(body.providers[0].number, "+224 620 00 00 00");
  assert.equal(body.providers[0].accounts.GNF.configured, true);
  assert.equal(body.providers[0].accounts.XOF.configured, false);
  assert.equal(JSON.stringify(body).includes("must-never-be-returned"), false);
});

test("XOF beneficiary accounts are configured independently from GNF accounts", async () => {
  const response = await createComptivaPaymentConfigHandler()(request(), {
    ...env,
    COMPTIVA_ORANGE_MONEY_NUMBER: "+224 620 00 00 00",
    COMPTIVA_ORANGE_MONEY_NAME: "COMPTIVA GNF",
    COMPTIVA_ORANGE_MONEY_XOF_NUMBER: "+221 77 000 00 00",
    COMPTIVA_ORANGE_MONEY_XOF_NAME: "COMPTIVA XOF"
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.providers[0].accounts.GNF.number, "+224 620 00 00 00");
  assert.equal(body.providers[0].accounts.XOF.number, "+221 77 000 00 00");
  assert.equal(body.providers[0].accounts.XOF.beneficiaryName, "COMPTIVA XOF");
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

test("Production payment config publishes the approved Orange Money beneficiary and keeps MTN disabled", async () => {
  const productionEnv = {
    COMPTIVA_ENVIRONMENT: "production",
    FIREBASE_PROJECT_ID: "comptiva-6c3cb",
    COMPTIVA_ORANGE_MONEY_NUMBER: "+224 623 08 29 46",
    COMPTIVA_ORANGE_MONEY_NAME: "Aïssatou Thiam"
  };
  const response = await createComptivaPaymentConfigHandler()(request(), productionEnv);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.environment, "production");
  assert.deepEqual(body.prices, [
    { currency: "GNF", amount: 75000 },
    { currency: "XOF", amount: 5200 }
  ]);
  assert.equal(body.durationDays, 30);
  assert.equal(body.manualVerificationRequired, true);
  assert.equal(body.automaticActivation, false);
  assert.deepEqual(body.providers.map(p => p.configured), [true, false]);
  assert.equal(body.providers[0].number, "+224 623 08 29 46");
  assert.equal(body.providers[0].beneficiaryName, "Aïssatou Thiam");
  assert.equal(body.providers[1].number, null);
});
