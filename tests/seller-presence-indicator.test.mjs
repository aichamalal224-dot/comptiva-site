import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../multi-store-app.js", import.meta.url), "utf8");

test("patron UI renders an explicit green online and red offline dot", () => {
  assert.match(html, /\.presence-dot\.online\s*\{[^}]*background:\s*#16a34a/i);
  assert.match(html, /\.presence-dot\.offline\s*\{[^}]*background:\s*#dc2626/i);
  assert.match(app, /class="presence-dot '\+\(online\?'online':'offline'\)\+"/);
  assert.match(app, /aria-label="'\+\(online\?'Connecté':'Déconnecté'\)\+"/);
});

test("presence depends on active membership and a fresh server timestamp", () => {
  assert.match(app, /m\.status==='active'&&m\.online===true&&seen>0&&seen<=Date\.now\(\)&&\(Date\.now\(\)-seen\)<180000/);
  assert.match(app, /sellerPresenceTicker=setInterval\(memberRows,30000\)/);
  assert.match(app, /sellerHeartbeat=setInterval\(pulse,60000\)/);
  assert.match(app, /callComptivaTaskFunction\('setSellerPresence'/);
});
