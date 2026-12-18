import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaStoreCurrencyConfigHandler } from "../cloudflare-store-currency-config.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"owner-1",claims:{sub:"owner-1"}};
const request=body=>new Request("https://worker.test/api/stores/currency/configure",{
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
});
function harness({access={uid:"owner-1",orgId:"org-1",storeId:"store-1",role:"owner",store:{}},
  identity=principal,commitError=false}={}) {
  const calls={writes:null,rolledBack:false};
  const handler=createComptivaStoreCurrencyConfigHandler({
    authenticate:async()=>identity,
    authorize:async()=>access,
    begin:async()=>({transaction:"tx"}),
    commit:async(_env,_tx,writes)=>{if(commitError)throw Error("commit failed");calls.writes=writes;},
    rollback:async()=>{calls.rolledBack=true;},
    makeId:()=>"audit-123"
  });
  return {handler,calls};
}

test("owner saves GNF and XOF atomically with a matching audit entry",async()=>{
  const h=harness({access:{uid:"owner-1",orgId:"org-1",storeId:"store-1",role:"owner",
    store:{currencyMode:"GNF_ONLY",primaryCurrency:"GNF",acceptedCurrencies:["GNF"]}}});
  const res=await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_AND_XOF",primaryCurrency:"XOF"}),env);
  assert.equal(res.status,200);
  assert.deepEqual((await res.json()).acceptedCurrencies,["GNF","XOF"]);
  assert.equal(h.calls.writes.length,3);
  assert.equal(h.calls.writes[0].path,"organizations/org-1/stores/store-1");
  assert.deepEqual(h.calls.writes[0].updateMask,["currencyMode","primaryCurrency","acceptedCurrencies"]);
  assert.equal(h.calls.writes[1].path,"organizations/org-1/auditLogs/audit-123");
  assert.equal(h.calls.writes[1].fields.action.stringValue,"store_currency_config_updated");
  assert.equal(h.calls.writes[1].fields.actorUid.stringValue,"owner-1");
  assert.equal(h.calls.writes[1].fields.previousCurrencyMode.stringValue,"GNF_ONLY");
  assert.equal(h.calls.writes[1].fields.currencyMode.stringValue,"GNF_AND_XOF");
  assert.deepEqual(h.calls.writes[1].fields.acceptedCurrencies.arrayValue.values.map(v=>v.stringValue),["GNF","XOF"]);
  assert.equal(h.calls.writes[2].path,"creatorAuditLog/audit-123");
  assert.equal(h.calls.writes[2].fields.action.stringValue,"store_currency_config_updated");
  assert.equal(h.calls.writes[2].fields.organizationId.stringValue,"org-1");
  assert.equal(h.calls.writes[2].fields.storeId.stringValue,"store-1");
});

test("supports GNF-only and XOF-only configurations",async()=>{
  for(const [mode,primary] of [["GNF_ONLY","GNF"],["XOF_ONLY","XOF"]]){
    const h=harness();
    const res=await h.handler(request({orgId:"org-1",storeId:"store-1",mode,primaryCurrency:primary}),env);
    assert.equal(res.status,200);
    assert.deepEqual(h.calls.writes[0].fields.acceptedCurrencies.arrayValue.values.map(v=>v.stringValue),[primary]);
  }
});

test("rejects unsupported, inconsistent, extra-field and malformed configuration",async()=>{
  const h=harness();
  for(const body of [
    {orgId:"org-1",storeId:"store-1",mode:"EUR",primaryCurrency:"EUR"},
    {orgId:"org-1",storeId:"store-1",mode:"XOF_ONLY",primaryCurrency:"GNF"},
    {orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"XAF"},
    {orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF",extra:true}
  ]) assert.equal((await h.handler(request(body),env)).status,400);
  assert.equal(h.calls.writes,null);
  assert.equal((await h.handler(new Request("https://worker.test",{method:"POST",body:"{"}),env)).status,400);
});

test("only the organization owner can change currency settings",async()=>{
  const seller=harness({access:{uid:"seller-1",orgId:"org-1",storeId:"store-1",role:"seller"}});
  assert.equal((await seller.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_AND_XOF",primaryCurrency:"GNF"}),env)).status,403);
  const creator=harness({identity:{uid:"creator-1",claims:{sub:"creator-1"}}});
  assert.equal((await creator.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,403);
});

test("accepts only explicitly supported project environments and rolls back failed writes",async()=>{
  const h=harness();
  assert.equal((await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),
    {COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-6c3cb"})).status,200);
  assert.equal((await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),
    {COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-test"})).status,503);
  const failing=harness({commitError:true});
  assert.equal((await failing.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,503);
  assert.equal(failing.calls.writes,null);
  assert.equal(failing.calls.rolledBack,true);
});
