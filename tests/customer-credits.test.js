'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { describe, it } = require('node:test');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function section(start, end) {
  const from = html.indexOf(start);
  assert.notEqual(from, -1, 'Missing source declaration: ' + start);
  const to = html.indexOf(end, from);
  assert.notEqual(to, -1, 'Missing end declaration: ' + end);
  return html.slice(from, to);
}
const helpers = section('function customerCreditBalance(', 'function openCreditApplicationFor(');
describe('COMPTIVA customer credit ledger', function () {
  it('calculates remaining credit after partial and multiple uses', function () {
    const context = vm.createContext({ db: { customerCredits: [
      { id: 'credit-1', clientId: 'client-1', type: 'issued', amount: 100000 },
      { id: 'use-1', clientId: 'client-1', type: 'applied', sourceCreditId: 'credit-1', amount: 25000 },
      { id: 'use-2', clientId: 'client-1', type: 'applied', sourceCreditId: 'credit-1', amount: 15000 },
      { id: 'credit-2', clientId: 'client-1', type: 'issued', amount: 20000 },
      { id: 'other', clientId: 'client-2', type: 'issued', amount: 50000 }
    ] } });
    vm.runInContext(helpers + ';globalThis.result={one:customerCreditBalance("credit-1"),total:clientCreditBalance("client-1"),other:clientCreditBalance("client-2")}', context);
    assert.deepEqual(JSON.parse(JSON.stringify(context.result)), { one: 60000, total: 80000, other: 50000 });
    const currencyContext = vm.createContext({ db: { customerCredits: [
      { id: 'gnf-credit', clientId: 'client-3', type: 'issued', amount: 100000 },
      { id: 'gnf-used', clientId: 'client-3', type: 'applied', sourceCreditId: 'gnf-credit', amount: 20000 },
      { id: 'xof-cross-use', clientId: 'client-3', type: 'applied', sourceCreditId: 'gnf-credit', amount: 30000, currency: 'XOF' },
      { id: 'xof-credit', clientId: 'client-3', type: 'issued', amount: 12000, currency: 'XOF' },
      { id: 'xof-used', clientId: 'client-3', type: 'applied', sourceCreditId: 'xof-credit', amount: 2500, currency: 'XOF' }
    ] } });
    vm.runInContext(helpers + ';globalThis.result={gnf:customerCreditBalance("gnf-credit"),xof:customerCreditBalance("xof-credit"),clientGnf:clientCreditBalance("client-3","GNF"),clientXof:clientCreditBalance("client-3","XOF")}', currencyContext);
    assert.deepEqual(JSON.parse(JSON.stringify(currencyContext.result)), { gnf: 80000, xof: 9500, clientGnf: 80000, clientXof: 9500 });
  });

  it('records only the debt balance as paid and issues the exact surplus as a client credit', function () {
    const save = section("if(currentForm==='payment'){", "if(!saveDB()){");
    assert.match(save, /appliedAmount=Math\.min\(amount,remaining\)/);
    assert.match(save, /surplus=amount-appliedAmount/);
    assert.match(save, /receivedAmount:amount,creditAmount:surplus/);
    assert.match(save, /type:'issued',amount:surplus/);
  });

  it('allows credit application only to a debt belonging to the same client', function () {
    const apply = section("if(currentForm==='creditApply'){", "if(currentForm==='payment'){");
    assert.match(apply, /credit\.clientId!==debt\.clientId/);
    assert.match(apply, /amount>available\|\|amount>ledger\.remaining/);
    assert.match(apply, /type:'applied'/);
    assert.match(apply, /method:'Avoir client'/);
  });

  it('validates issued and applied credit events and prevents overuse or cross-client use', function () {
    const validator = section('function krediRemoteDBIsFinanciallyValid(data)', 'function krediStableStringify(');
    assert.match(validator, /sourcePaymentId/);
    assert.match(validator, /source\.clientId!==credit\.clientId/);
    assert.match(validator, /d\.clientId!==credit\.clientId/);
    assert.match(validator, /used>issuedCredits\.get\(id\)\.amount/);
    assert.match(validator, /p\.method==='Avoir client'/);
  });

  it('shows available credit and an itemized history to the merchant', function () {
    assert.match(html, /Avoir disponible/);
    assert.match(html, /viewClientCreditHistory/);
    assert.match(html, /Avoir créé/);
    assert.match(html, /Avoir utilisé/);
  });

  it('includes customer credits in backup, restore and cloud validation', function () {
    assert.match(html, /customerCredits:\[\]/);
    assert.match(html, /const tables=\['clients','sales','debts','payments','customerCredits'/);
    assert.match(html, /customerCredits:restored\.customerCredits\|\|\[\]/);
    assert.match(html, /rows\('customerCredits'\)/);
  });
});
