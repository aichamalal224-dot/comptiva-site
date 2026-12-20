import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const index = fs.readFileSync('index.html', 'utf8');

test('dashboard totals use the merchant primary currency formatter', () => {
  assert.ok(index.includes('formatCurrencyTotals(totals,config.primaryCurrency)'));
  assert.ok(index.includes('formatCurrencyTotals(totals,config.primaryCurrency,true)'));
});

test('initial financial placeholders do not falsely label every merchant as GNF', () => {
  for (const id of ['kpiDebtTotal', 'dashDayRevenue', 'dashWeekRevenue', 'dashMonthRevenue', 'statBalance', 'dayRevenue', 'weekRevenue', 'monthRevenue', 'reportDebt', 'purchaseDayTotal', 'purchaseMonthTotal', 'expenseDayTotal', 'expenseMonthTotal']) {
    assert.ok(index.includes('id="' + id + '">—'), id + ' should start without a false GNF label');
  }
  assert.ok(index.includes('Montants dans la devise choisie'));
});

test('client debt status checks each currency independently without adding currencies', () => {
  assert.ok(index.includes('hasBalance=!invalid&&(clientTotals.totals.GNF>0||clientTotals.totals.XOF>0)'));
});

test('currency formatting fails closed instead of showing both currencies when the model is unavailable', () => {
  assert.ok(index.includes("if(!model||typeof model.formatCurrencyTotals!=='function')return 'À vérifier'"));
  assert.ok(!index.includes("return parts.length?parts.join(' · '):'0 GNF · 0 FCFA'"));
});
test('merchant currency profile fields pass structural validation only with valid values', () => {
  const validatorStart = index.indexOf('function krediRemoteDBIsStructurallyValid(data)');
  const validatorEnd = index.indexOf('function krediSaleClientReferenceValid', validatorStart);
  assert.ok(validatorStart >= 0 && validatorEnd > validatorStart, 'structural validator should be present');
  const validator = index.slice(validatorStart, validatorEnd);
  assert.ok(validator.includes("'currencyMode','primaryCurrency'"), 'currency settings must be in the allowed profile schema');
  assert.ok(validator.includes("['GNF_ONLY','XOF_ONLY','GNF_AND_XOF']"), 'currency mode must be constrained');
  assert.ok(validator.includes("['GNF','XOF']"), 'primary currency must be constrained');
  assert.ok(validator.includes('normalizeStoreCurrencyConfig'), 'mode and primary currency must be validated together');
});
