import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaStoreCurrencyConfigHandler } from "../cloudflare-store-currency-config.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"owner-1",claims:{sub:"owner-1"}};
const request=body=>new Request("https://worker.test/api/stores/currency/configure",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
function harness({access={uid:"owner-1",orgId:"org-1",storeId:"store-1",role:"owner"},identity=principal,patchError=false}={}) {
 let written=null,patchPath=null;
 const handler=createComptivaStoreCurrencyConfigHandler({
  authenticate:async()=>identity,
  authorize:async()=>access,
  patch:async(_env,path,options)=>{if(patchError)throw Error("write failed");patchPath=path;written=options;}
 });
 return {handler,get written(){return written;},get patchPath(){return patchPath;}};
}

test("owner can set a store to GNF and XOF with an explicit primary currency",async()=>{
 const h=harness(),res=await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_AND_XOF",primaryCurrency:"XOF"}),env);
 assert.equal(res.status,200);
 assert.deepEqual(await res.json(),{ok:true,storeId:"store-1",mode:"GNF_AND_XOF",primaryCurrency:"XOF",acceptedCurrencies:["GNF","XOF"]});
 assert.equal(h.patchPath,"organizations/org-1/stores/store-1");
 assert.deepEqual(h.written.updateMask,["currencyMode","primaryCurrency","acceptedCurrencies"]);
 assert.deepEqual(h.written.body.fields.acceptedCurrencies.arrayValue.values.map(x=>x.stringValue),["GNF","XOF"]);
});

test("supports GNF-only and XOF-only store modes",async()=>{
 const a=harness(),b=harness();
 assert.equal((await a.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,200);
 assert.equal((await b.handler(request({orgId:"org-1",storeId:"store-1",mode:"XOF_ONLY",primaryCurrency:"XOF"}),env)).status,200);
});

test("rejects invalid mode, unsupported currency and primary currency outside the mode",async()=>{
 const h=harness();
 for(const body of [
  {orgId:"org-1",storeId:"store-1",mode:"EUR",primaryCurrency:"EUR"},
  {orgId:"org-1",storeId:"store-1",mode:"XOF_ONLY",primaryCurrency:"GNF"},
  {orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"XAF"}
 ]) assert.equal((await h.handler(request(body),env)).status,400);
 assert.equal(h.written,null);
});

test("only the organization owner can change currency settings",async()=>{
 const seller=harness({access:{uid:"seller-1",orgId:"org-1",storeId:"store-1",role:"seller"}});
 assert.equal((await seller.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_AND_XOF",primaryCurrency:"GNF"}),env)).status,403);
 const creator={uid:"creator-1",claims:{sub:"creator-1"}};
 const creatorHandler=harness({identity:creator});
 assert.equal((await creatorHandler.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,403);
});

test("rejects production, malformed and failed writes without reporting success",async()=>{
 const h=harness();
 assert.equal((await h.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),{...env,COMPTIVA_ENVIRONMENT:"production"})).status,503);
 assert.equal((await h.handler(new Request("https://worker.test",{method:"POST",body:"{"}),env)).status,400);
 const failing=harness({patchError:true});
 assert.equal((await failing.handler(request({orgId:"org-1",storeId:"store-1",mode:"GNF_ONLY",primaryCurrency:"GNF"}),env)).status,503);
 assert.equal(failing.written,null);
});
