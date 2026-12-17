import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const start = html.indexOf("function currencyCode()");
const end = html.indexOf("function dateFmt", start);
assert.ok(start >= 0 && end > start, "currency helpers must exist in the application");

function appCurrency(profile) {
  const context = vm.createContext({ db: { profile }, window: {} });
  vm.runInContext(html.slice(start, end), context);
  return {
    code: vm.runInContext("currencyCode()", context),
    label: vm.runInContext("currencyLabel()", context),
    formatted: vm.runInContext("money(125000)", context)
  };
}

test("XOF is displayed as FCFA in merchant amounts", () => {
  const result = appCurrency({ currency: "XOF" });
  assert.equal(result.code, "XOF");
  assert.equal(result.label, "FCFA");
  assert.match(result.formatted, /FCFA$/);
  assert.match(result.formatted, /125/);
});

test("existing and unknown currency settings safely default to GNF", () => {
  for (const profile of [undefined, {}, { currency: "unknown" }]) {
    const result = appCurrency(profile);
    assert.equal(result.code, "GNF");
    assert.equal(result.label, "GNF");
    assert.match(result.formatted, /GNF$/);
  }
});

test("merchant profile exposes XOF/FCFA and locks currency after financial history", () => {
  assert.match(html, /Franc CFA BCEAO \(FCFA – XOF\)/);
  assert.match(html, /hasFinancialHistory/);
  assert.match(html, /La devise est verrouillée/);
  assert.match(html, /'name','phone','address','updatedAt','currency'/);
  assert.match(html, /!\['GNF','XOF'\]\.includes\(data\.profile\.currency\)/);
});
