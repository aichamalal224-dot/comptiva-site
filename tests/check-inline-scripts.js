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

console.log('PASS: syntax checked for ' + checked + ' inline JavaScript blocks; cancellation timestamp regression checks passed.');
