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
  assert.ok(validator.includes('(data.profile.currencyMode===undefined)!==(data.profile.primaryCurrency===undefined)'), 'mode and primary currency must be present together');
});

test('currency profile survives local hydration and backup restoration validation', () => {
  const localStart = index.indexOf('const profileMalformed=db.profile!==undefined');
  const localEnd = index.indexOf(';const malformed=', localStart);
  assert.ok(localStart >= 0 && localEnd > localStart, 'local hydration profile validator should be present');
  const localValidator = index.slice(localStart, localEnd);
  assert.ok(localValidator.includes("'currencyMode','primaryCurrency'"));
  assert.ok(localValidator.includes("['GNF_ONLY','XOF_ONLY','GNF_AND_XOF']"));
  assert.ok(localValidator.includes('(db.profile.currencyMode===undefined)!==(db.profile.primaryCurrency===undefined)'), 'local profile must reject a partial currency pair');
  const restoreStart = index.indexOf("if(restored.profile!==undefined");
  const restoreEnd = index.indexOf("throw new Error('invalid-profile');", restoreStart);
  assert.ok(restoreStart >= 0 && restoreEnd > restoreStart, 'backup restore profile validator should be present');
  const restoreValidator = index.slice(restoreStart, restoreEnd);
  assert.ok(restoreValidator.includes("'currencyMode','primaryCurrency'"));
  assert.ok(restoreValidator.includes("['GNF','XOF']"));
  assert.ok(restoreValidator.includes('normalizeStoreCurrencyConfig'));
  assert.ok(restoreValidator.includes('(restored.profile.currencyMode===undefined)!==(restored.profile.primaryCurrency===undefined)'), 'backup must reject a partial currency pair');
});
