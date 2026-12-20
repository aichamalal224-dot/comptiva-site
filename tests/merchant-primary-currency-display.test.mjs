import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const index = fs.readFileSync('index.html', 'utf8');

test('dashboard totals use the merchant primary currency formatter', () => {
  assert.match(index, /formatCurrencyTotals\(totals,classicCurrencyConfig\(\)\.primaryCurrency\)/);
  assert.match(index, /formatCurrencyTotals\(totals,classicCurrencyConfig\(\)\.primaryCurrency,true\)/);
});

test('initial financial placeholders do not falsely label every merchant as GNF', () => {
  for (const id of ['kpiDebtTotal', 'dashDayRevenue', 'dashWeekRevenue', 'dashMonthRevenue', 'statBalance', 'dayRevenue', 'weekRevenue', 'monthRevenue', 'reportDebt', 'purchaseDayTotal', 'purchaseMonthTotal', 'expenseDayTotal', 'expenseMonthTotal']) {
    assert.match(index, new RegExp('id="' + id + '">—'));
  }
  assert.match(index, /Montants dans la devise choisie/);
});

test('client debt status checks each currency independently without adding currencies', () => {
  assert.match(index, /hasBalance=!invalid&&\(clientTotals\.totals\.GNF>0\|\|clientTotals\.totals\.XOF>0\)/);
});


test('currency formatting fails closed instead of showing both currencies when the model is unavailable', () => {
  assert.match(index, /if\(!model\|\|typeof model\.formatCurrencyTotals!==\'function\'\)return \'À vérifier\'/);
  assert.doesNotMatch(index, /return parts\.length\?parts\.join\(' · '\):'0 GNF · 0 FCFA'/);
});
