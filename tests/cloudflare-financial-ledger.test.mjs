import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaFinancialLedgerHandler } from "../cloudflare-financial-ledger.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"merchant-1",claims:{sub:"merchant-1"}};
const purchase={id:"purchase-1",item:"Riz",supplier:"Fournisseur",quantity:2.5,amount:15000,date:"2026-12-17",method:"Espèces",note:""};
const expense={id:"expense-1",category:"Transport",description:"Livraison",amount:5000,date:"2026-12-17",method:"Orange Money",note:""};
const req=(body,method="POST")=>new Request("https://worker.test/api/financial/entry",{method,headers:{"Content-Type":"application/json"},...(method==="GET"||method==="HEAD"?{}:{body:JSON.stringify(body)})});
const doc=value=>({fields:Object.fromEntries(Object.entries(value).map(([k,v])=>[k,typeof v==="string"?{stringValue:v}:typeof v==="number"?{integerValue:String(v)}:{booleanValue:v}]))});
function harness({directory=doc({uid:"merchant-1"}),subscription=doc({status:"trial",trialEnd:Date.parse("2026-12-31T00:00:00Z")}),existing=null,auth=async()=>principal,clock=()=>Date.parse("2026-12-17T12:00:00Z")}={}) {
 const reads={"merchantDirectory/merchant-1":directory,"merchantSubscriptions/merchant-1":subscription,"merchantFinancialOperations/merchant-1/entries/purchase-1":existing,"merchantFinancialOperations/merchant-1/entries/expense-1":existing};
 let writes=null,rolled=false;
 const handler=createComptivaFinancialLedgerHandler({authenticate:auth,begin:async()=>"tx",get:async(_e,path)=>reads[path]||null,commit:async(_e,_tx,ops)=>{writes=ops;},rollback:async()=>{rolled=true;},now:clock});
 return {handler,get writes(){return writes;},get rolled(){return rolled;}};
}

test("écrit un achat validé dans le journal serveur par création transactionnelle",async()=>{
 const h=harness();const response=await h.handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env);
 assert.equal(response.status,201);assert.deepEqual(await response.json(),{ok:true,operationId:"purchase-1",alreadyApplied:false});
 assert.equal(h.writes.length,1);assert.equal(h.writes[0].type,"create");
 assert.equal(h.writes[0].path,"merchantFinancialOperations/merchant-1/entries/purchase-1");
 assert.equal(h.writes[0].fields.type.stringValue,"purchase");
 assert.equal(h.writes[0].fields.record.mapValue.fields.amount.integerValue,"15000");
});

test("écrit une dépense et refuse les montants invalides ou les dates futures",async()=>{
 const h=harness();assert.equal((await h.handler(req({operationId:expense.id,type:"expense",record:expense}),env)).status,201);
 const invalid={...expense,amount:-1};assert.equal((await harness().handler(req({operationId:expense.id,type:"expense",record:invalid}),env)).status,400);
 const future={...expense,date:"2026-12-18"};assert.equal((await harness().handler(req({operationId:expense.id,type:"expense",record:future}),env)).status,400);
});

test("bloque une identité non authentifiée, Creator, un commerçant absent et un abonnement expiré",async()=>{
 assert.equal((await harness({auth:async()=>{throw Error("no auth")}}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,401);
 const creator={uid:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",claims:{sub:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2"}};
 assert.equal((await harness({auth:async()=>creator}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,403);
 assert.equal((await harness({directory:null}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,403);
 assert.equal((await harness({subscription:doc({status:"trial",trialEnd:Date.parse("2026-12-16T00:00:00Z")})}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,403);
});

test("rend les répétitions idempotentes et refuse la réutilisation conflictuelle d'un identifiant",async()=>{
 const same=doc({signature:JSON.stringify({type:"purchase",record:purchase})});
 const h=harness({existing:same});const response=await h.handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env);
 assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true,operationId:"purchase-1",alreadyApplied:true});assert.equal(h.writes,null);
 const conflict=doc({signature:"different"});
 assert.equal((await harness({existing:conflict}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,409);
});

test("refuse les champs supplémentaires, méthodes inconnues, mauvais chemin d'environnement et mauvais HTTP",async()=>{
 assert.equal((await harness().handler(req({operationId:purchase.id,type:"purchase",record:{...purchase,admin:true}}),env)).status,400);
 assert.equal((await harness().handler(req({operationId:purchase.id,type:"purchase",record:{...purchase,method:"Carte bancaire"}}),env)).status,400);
 assert.equal((await harness().handler(req({operationId:purchase.id,type:"purchase",record:purchase}),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-6c3cb"})).status,503);
 assert.equal((await harness().handler(req({}, "GET"),env)).status,405);
});
