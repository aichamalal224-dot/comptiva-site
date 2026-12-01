const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');
const scripts = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)];
let checked = 0;
for (let i = 0; i < scripts.length; i++) {
  const attrs = scripts[i][1] || '';
  if (/\\bsrc\\s*=/.test(attrs)) continue;
  const type = (attrs.match(/\\btype\\s*=\\s*["']([^"']+)["']/i) || [])[1] || '';
  if (/json|importmap|speculationrules/i.test(type)) continue;
  new vm.Script(scripts[i][2], { filename: 'index.html:inline-script-' + (i + 1) });
  checked++;
}
if (!checked) throw new Error('No inline JavaScript blocks were checked.');
console.log('PASS: syntax checked for ' + checked + ' inline JavaScript blocks.');
