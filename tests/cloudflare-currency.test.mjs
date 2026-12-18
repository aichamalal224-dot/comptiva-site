import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const start = html.indexOf("function comptivaHasLegacyCurrencyData()");
const end = html.indexOf("function dateFmt", start);
assert.ok(start >= 0 && end > start, "currency helpers must exist in the application");

function appCurrency(profile, hasLegacyData = false) {
  const context = vm.createContext({ db: { profile, ...(hasLegacyData ? { sales: [{}] } : {}) }, window: {} });
  vm.runInContext(html.slice(start, end), context);
  return {
    code: vm.runInContext("currencyCode()", context),
    label: vm.runInContext("currencyLabel()", context),
    selected: vm.runInContext("comptivaHasCurrencySelection()", context),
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

test("legacy merchants without a currency keep GNF, while new merchants must choose", () => {
  const legacy = appCurrency(undefined, true);
  assert.equal(legacy.code, "GNF");
  assert.equal(legacy.label, "GNF");
  assert.equal(legacy.selected, true);
  assert.match(legacy.formatted, /GNF$/);

  for (const profile of [undefined, {}, { currency: "unknown" }]) {
    const fresh = appCurrency(profile);
    assert.equal(fresh.code, "GNF");
    assert.equal(fresh.label, "Devise à choisir");
    assert.equal(fresh.selected, false);
    assert.equal(fresh.formatted, 'Choisir GNF ou FCFA');
  }
});

test("merchant profile exposes XOF/FCFA and locks currency after financial history", () => {
  assert.match(html, /Franc CFA BCEAO \(FCFA – XOF\)/);
  assert.match(html, /hasFinancialHistory/);
  assert.match(html, /La devise est verrouillée/);
  assert.match(html, /Choisir la devise du commerce/);
  assert.match(html, /Avant la première opération, choisis la devise/);
  assert.match(html, /'name','phone','address','updatedAt','currency'/);
  assert.match(html, /!\['GNF','XOF'\]\.includes\(data\.profile\.currency\)/);
});
