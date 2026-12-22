import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaStoreCurrencyConfigHandler } from "../cloudflare-store-currency-config.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"owner-1",claims:{sub:"owner-1"}};
const request=body=>new Request("https://worker.test/api/stores/currency/configure",{
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
});
const productDoc=({gnf=1000,xof=500,legacy=false}={})=>{
  const fields={
    organizationId:{stringValue:"org-1"},storeId:{stringValue:"store-1"},
    productId:{stringValue:"product-1"},name:{stringValue:"Produit test"}
  };
  if(legacy)fields.salePrice={integerValue:String(gnf)};
  else fields.salePrices={mapValue:{fields:{
    ...(gnf===null?{}:{GNF:{integerValue:String(gnf)}}),
    ...(xof===null?{}:{XOF:{integerValue:String(xof)}})
  }}};
  return {name:"projects/comptiva-test/databases/(default)/documents/organizations/org-1/stores/store-1/products/product-1",fields};
};
function harness({access={uid:"owner-1",orgId:"org-1",storeId:"store-1",role:"owner",store:{}},
  identity=principal,commitError=false,docs=[productDoc()],queryError=false,queryOverride=null}={}) {
  const calls={writes:null,rolledBack:false,queries:0};
  const handler=createComptivaStoreCurrencyConfigHandler({
    authenticate:async()=>identity,
    authorize:async()=>access,
    query:async(...args)=>{calls.queries++;if(queryError)throw Error("query failed");return queryOverride?queryOverride(...args):docs;},
    begin:async()=>({transaction:"tx"}),
    getInTransaction:async()=>({fields:{status:{stringValue:"active"},currencyMode:{stringValue:access.store?.currencyMode||"GNF_ONLY"},primaryCurrency:{stringValue:access.store?.primaryCurrency||"GNF"},acceptedCurrencies:{arrayValue:{values:(access.store?.acceptedCurrencies||["GNF"]).map(stringValue=>({stringValue}))}}}}),
    commit:async(_env,_tx,writes)=>{if(commitError)throw Error("commit failed");calls.writes=writes;},
    rollback:async()=>{calls.rolledBack=true;},
    makeId:()=>"audit-123"
  });
  return {handler,calls};
}

test("owner saves GNF and XOF atomically only after all product prices are verified",async()=>{
  const h=harness({access:{uid:"owner-1",orgId:"org-1",storeId:"store-1",role:"owner",
    store:{currencyMode:"GNF_ONLY",primaryCurrency:"GNF",acceptedCurrencies:["GNF"]}}});
  const res=await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_AND_XOF",primaryCurrency:"XOF"}),env);
  assert.equal(res.status,200);
  const body=await res.json();
  assert.deepEqual(body.acceptedCurrencies,["GNF","XOF"]);
  assert.equal(body.productsChecked,1);
  assert.equal(body.operation,"store-currency-config");
  assert.equal(h.calls.queries,1);
  assert.equal(h.calls.writes.length,3);
  assert.equal(h.calls.writes.length,3);
  assert.equal(h.calls.writes[0].path,"organizations/org-1/stores/store-1");
  assert.deepEqual(h.calls.writes[0].updateMask,["currencyMode","primaryCurrency","acceptedCurrencies"]);
  assert.equal(h.calls.writes[1].path,"organizations/org-1/auditLogs/audit-123");
  assert.equal(h.calls.writes[1].fields.action.stringValue,"store_currency_config_updated");
  assert.equal(h.calls.writes[1].fields.actorUid.stringValue,"owner-1");
  assert.equal(h.calls.writes[1].fields.previousCurrencyMode.stringValue,"GNF_ONLY");
  assert.equal(h.calls.writes[1].fields.currencyMode.stringValue,"GNF_AND_XOF");
  assert.equal(h.calls.writes[1].fields.productsChecked.integerValue,"1");
  assert.deepEqual(h.calls.writes[1].fields.acceptedCurrencies.arrayValue.values.map(v=>v.stringValue),["GNF","XOF"]);
  assert.equal(h.calls.writes[2].path,"creatorAuditLog/audit-123");
  assert.equal(h.calls.writes[2].fields.action.stringValue,"store_currency_config_updated");
  assert.equal(h.calls.writes[2].fields.organizationId.stringValue,"org-1");
  assert.equal(h.calls.writes[2].fields.storeId.stringValue,"store-1");
});

test("supports GNF-only and XOF-only configurations with matching product prices",async()=>{
  for(const [mode,primary] of [["GNF_ONLY","GNF"],["XOF_ONLY","XOF"]]){
    const h=harness();
    const res=await h.handler(request({orgId:"org-1",storeId:"store-1",mode,primaryCurrency:primary}),env);
    assert.equal(res.status,200);
    assert.deepEqual(h.calls.writes[0].fields.acceptedCurrencies.arrayValue.values.map(v=>v.stringValue),[primary]);
  }
});

test("blocks XOF activation when a product has no explicit XOF price and performs no writes",async()=>{
  const h=harness({docs:[productDoc({xof:null})]});
  const res=await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_AND_XOF",primaryCurrency:"GNF"}),env);
  assert.equal(res.status,409);
  assert.match((await res.json()).error,/prix valide en XOF/);
  assert.equal(h.calls.writes,null);
});

test("checks every page of the product catalog before enabling currencies",async()=>{
  const second=productDoc();
  second.name=second.name.replace("/product-1","/product-2");
  second.fields.productId={stringValue:"product-2"};
  let page=0;
  const h=harness({queryOverride:async(_env,_path,options)=>{
    assert.ok(options.transaction, "catalogue verification must run inside the Firestore transaction");
    page++;
    if(page===1){const first=[productDoc()];first.nextPageToken="signed-cursor";return first;}
    assert.equal(options.pageToken,"signed-cursor");
    const last=[second];last.nextPageToken=null;return last;
  }});
  const res=await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_AND_XOF",primaryCurrency:"GNF"}),env);
  assert.equal(res.status,200);
  assert.equal((await res.json()).productsChecked,2);
  assert.equal(h.calls.queries,2);
});

test("blocks invalid product prices and fails closed when the catalog cannot be read",async()=>{
  const invalid=harness({docs:[productDoc({gnf:0})]});
  assert.equal((await invalid.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,409);
  assert.equal(invalid.calls.writes,null);
  const unavailable=harness({queryError:true});
  assert.equal((await unavailable.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,503);
  assert.equal(unavailable.calls.writes,null);
});

test("legacy products without a currency map can only satisfy GNF from their legacy salePrice",async()=>{
  const legacy=harness({docs:[productDoc({legacy:true})]});
  assert.equal((await legacy.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,200);
  const xof=harness({docs:[productDoc({legacy:true})]});
  assert.equal((await xof.handler(request({orgId:"org-1",storeId:"store-1",mode:"XOF_ONLY",primaryCurrency:"XOF"}),env)).status,409);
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

test("allows the exact Production project pairing and rejects crossed environment credentials",async()=>{
  const h=harness();
  const production={COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-6c3cb"};
  assert.equal((await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),production)).status,200);
  assert.equal((await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),
    {...production,FIREBASE_PROJECT_ID:"comptiva-test"})).status,503);
  const failing=harness({commitError:true});
  assert.equal((await failing.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,503);
  assert.equal(failing.calls.writes,null);
  assert.equal(failing.calls.rolledBack,true);
});
