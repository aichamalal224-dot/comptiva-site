import test from "node:test";import assert from "node:assert/strict";
import{createComptivaSharedDebtPaymentHandler}from"../cloudflare-shared-debt-payment.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"},principal={uid:"owner-1",claims:{sub:"owner-1"}};
const doc=(path,fields)=>({name:"projects/comptiva-test/databases/(default)/documents/"+path,fields}),sv=stringValue=>({stringValue}),iv=integerValue=>({integerValue:String(integerValue)});
const debt=doc("organizations/org-1/stores/store-debt/debts/debt-1",{organizationId:sv("org-1"),storeId:sv("store-debt"),clientId:sv("client-1"),amount:iv(1000),paidAmount:iv(200),remaining:iv(800)});
const payment=doc("organizations/org-1/stores/store-pay/payments/pay-1",{id:sv("old-pay"),idempotencyKey:sv("old-key"),debtId:sv("debt-1"),clientId:sv("client-1"),organizationId:sv("org-1"),storeId:sv("store-pay"),debtStoreId:sv("store-debt"),amount:iv(200),createdBy:sv("owner-1"),status:sv("posted")});
function harness({debtDoc=debt,paymentDoc=null,idemDoc=null,history=[payment],queryFn=null,authFail=false,roles={}}={}){const calls=[];const h=createComptivaSharedDebtPaymentHandler({
 authenticate:async()=>{if(authFail)throw Error();return principal;},
 authorize:async(_e,_p,orgId,storeId)=>{if(roles[storeId]==="deny")throw Error();return{uid:"owner-1",orgId,storeId,role:"owner"};},
 begin:async()=>"tx",get:async(_e,p)=>p.endsWith("/debt-1")?debtDoc:p.endsWith("/pay-new")?paymentDoc:p.endsWith("/paymentIdempotency/key-new")?idemDoc:null,
 query:async(_e,path,options)=>{
  if(path==="organizations/org-1/stores")return[
   doc("organizations/org-1/stores/store-pay",{status:sv("active")}),
   doc("organizations/org-1/stores/store-debt",{status:sv("active")})
  ];
  if(queryFn)return queryFn(_e,path,options);
  const storeId=path.split("/")[3];
  return history.filter(item=>item.name.includes("/stores/"+storeId+"/payments/"));
 },commit:async(_e,_tx,ops)=>calls.push(ops),rollback:async()=>{}
 });return{h,calls};}
const req=(body={})=>new Request("https://worker.test/api/debts/shared-payment",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({orgId:"org-1",storeId:"store-pay",debtStoreId:"store-debt",debtId:"debt-1",paymentId:"pay-new",idempotencyKey:"key-new",amount:300,method:"Orange Money",...body})});
test("records a cross-store repayment and updates debt atomically",async()=>{const x=harness();const r=await x.h(req(),env),b=await r.json();assert.equal(r.status,200);assert.equal(b.ok,true);assert.equal(x.calls[0].length,3);});
test("denies missing authentication and missing access to either store",async()=>{assert.equal((await harness({authFail:true}).h(req(),env)).status,401);assert.equal((await harness({roles:{"store-debt":"deny"}}).h(req(),env)).status,403);});
test("prevents overpayment, inconsistent history and duplicate history rows",async()=>{assert.equal((await harness().h(req({amount:900}),env)).status,409);assert.equal((await harness({history:Array(100).fill(payment)}).h(req(),env)).status,409);const bad=doc("organizations/org-1/stores/store-pay/payments/bad",{organizationId:sv("org-1"),debtId:sv("debt-1")});assert.equal((await harness({history:[bad]}).h(req(),env)).status,409);});
test("supports idempotent retry only when both payment and organization key match",async()=>{const prior=doc("organizations/org-1/stores/store-pay/payments/pay-new",{id:sv("pay-new"),idempotencyKey:sv("key-new"),debtId:sv("debt-1"),clientId:sv("client-1"),organizationId:sv("org-1"),storeId:sv("store-pay"),debtStoreId:sv("store-debt"),amount:iv(300),method:sv("Orange Money"),createdBy:sv("owner-1"),status:sv("posted")});const idem=doc("organizations/org-1/paymentIdempotency/key-new",{paymentId:sv("pay-new"),debtId:sv("debt-1"),debtStoreId:sv("store-debt")});const x=harness({paymentDoc:prior,idemDoc:idem});const r=await x.h(req(),env);assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,debtStoreId:"store-debt",paymentStoreId:"store-pay"});assert.equal(x.calls.length,0);});
test("paginates the complete payment history per store inside one transaction",async()=>{
 const entries=Array.from({length:101},(_,n)=>doc(
  "organizations/org-1/stores/store-pay/payments/history-"+n,
  {id:sv("history-"+n),idempotencyKey:sv("history-key-"+n),debtId:sv("debt-1"),clientId:sv("client-1"),
   organizationId:sv("org-1"),storeId:sv("store-pay"),debtStoreId:sv("store-debt"),
   amount:iv(n===0?100:1),createdBy:sv("owner-1"),status:sv("posted")}
 ));
 const seen=[];
 const x=harness({history:[],queryFn:async(_env,path,options)=>{
  if(path==="organizations/org-1/stores")return[
   doc("organizations/org-1/stores/store-pay",{status:sv("active")}),
   doc("organizations/org-1/stores/store-debt",{status:sv("active")})
  ];
  if(path.endsWith("/store-debt/payments"))return [];
  seen.push({path,options});
  return seen.length===1?Object.assign(entries.slice(0,100),{nextPageToken:"cursor-page-2"}):
   Object.assign(entries.slice(100),{nextPageToken:null});
 }});
 const r=await x.h(req(),env);
 assert.equal(r.status,200);
 assert.equal(x.calls.length,1);
 assert.equal(seen.length,2);
 assert.equal(seen[0].path,"organizations/org-1/stores/store-pay/payments");
 assert.equal(seen[0].options.pagination,true);
 assert.equal(seen[0].options.allDescendants,undefined);
 assert.equal(seen[0].options.transaction,"tx");
 assert.equal(seen[1].options.pageToken,"cursor-page-2");
});
test("rejects production and malformed payloads",async()=>{assert.equal((await harness().h(req({orgId:"../bad"}),env)).status,400);assert.equal((await harness().h(req(),{...env,COMPTIVA_ENVIRONMENT:"production"})).status,503);});
