const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
let checked = 0;
for (let i = 0; i < scripts.length; i++) {
  const attrs = scripts[i][1] || '';
  if (/\bsrc\s*=/.test(attrs)) continue;
  const type = (attrs.match(/\btype\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
  if (/json|importmap|speculationrules/i.test(type)) continue;
  new vm.Script(scripts[i][2], { filename: 'index.html:inline-script-' + (i + 1) });
  checked++;
}
if (!checked) throw new Error('No inline JavaScript blocks were checked.');

const timestampStart = html.indexOf('function comptivaIsValidIsoTimestamp(value)');
if (timestampStart < 0) throw new Error('COMPTIVA cancellation timestamp validator is missing.');
const timestampEnd = html.indexOf('\n', timestampStart);
const timestampSource = html.slice(timestampStart, timestampEnd < 0 ? html.length : timestampEnd);
const timestampContext = {};
vm.runInNewContext(timestampSource + '; this.validateTimestamp = comptivaIsValidIsoTimestamp;', timestampContext);
if (timestampContext.validateTimestamp('2026-02-30T14:02:00.000Z')) {
  throw new Error('Impossible calendar date must be rejected for cancellation timestamps.');
}
if (!timestampContext.validateTimestamp('2026-02-28T14:02:00.000Z')) {
  throw new Error('Valid canonical UTC timestamp must be accepted for cancellation.');
}
if (timestampContext.validateTimestamp('2026-02-28T14:02:00+00:00')) {
  throw new Error('Non-canonical timestamp must be rejected for cancellation.');
}

const cancelStart = html.indexOf('function comptivaCancelUnpaidCreditSale(');
const cancelEnd = html.indexOf('\nfunction cancelUnpaidCreditSale(', cancelStart);
if (cancelStart < 0 || cancelEnd < 0) throw new Error('Credit-sale cancellation helper is missing.');
const cancelSource = html.slice(cancelStart, cancelEnd);
const cancelContext = {
  comptivaIsValidIsoTimestamp: timestampContext.validateTimestamp,
  comptivaValidStockQuantity: value => Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8
};
vm.runInNewContext(cancelSource + '; this.cancelCreditSale = comptivaCancelUnpaidCreditSale;', cancelContext);
const cancellationDb = {
  sales: [{ id: 'S-1', product: 'Riz', quantity: 2, total: 200, saleType: 'credit', paidAmount: 0, creditAmount: 200, stockProductId: 'PR-1' }],
  products: [{ id: 'PR-1', quantity: 3 }],
  debts: [{ id: 'D-1', saleId: 'S-1', amount: 200 }],
  payments: []
};
const invalidCancellation = cancelContext.cancelCreditSale(cancellationDb, 'S-1', '2026-02-30T14:02:00.000Z');
if (invalidCancellation.ok || invalidCancellation.reason !== 'invalid-cancellation-timestamp' || cancellationDb.products[0].quantity !== 3 || cancellationDb.sales[0].cancelledAt || cancellationDb.debts[0].cancelledAt) {
  throw new Error('Invalid cancellation timestamp must not mutate sale, debt, or stock.');
}
const validCancellation = cancelContext.cancelCreditSale(cancellationDb, 'S-1', '2026-02-28T14:02:00.000Z');
if (!validCancellation.ok || cancellationDb.products[0].quantity !== 5) {
  throw new Error('Valid cancellation must restore tracked stock exactly once.');
}
const repeatedCancellation = cancelContext.cancelCreditSale(cancellationDb, 'S-1', '2026-02-28T14:03:00.000Z');
if (repeatedCancellation.ok || cancellationDb.products[0].quantity !== 5) {
  throw new Error('Repeated cancellation must not restore stock twice.');
}

console.log('PASS: syntax checked for ' + checked + ' inline JavaScript blocks; cancellation timestamp and atomic stock-restoration regression checks passed.');
