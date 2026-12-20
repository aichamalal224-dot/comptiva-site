import test from "node:test";import assert from "node:assert/strict";
import{createComptivaOrganizationStoreHandler}from"../cloudflare-organization-store-create.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"},principal={uid:"owner-1",claims:{sub:"owner-1"}};
const doc=(path,fields)=>({name:"projects/comptiva-test/databases/(default)/documents/"+path,fields});
const sv=stringValue=>({stringValue}),iv=integerValue=>({integerValue:String(integerValue)});
function harness({org,sub,stores=[],queryError=false,identity=principal}={}){const calls=[],h=createComptivaOrganizationStoreHandler({
 authenticate:async()=>identity,begin:async()=> "tx-1",
 get:async(_e,p)=>p==="organizations/org-1"?org:p==="merchantSubscriptions/owner-1"?sub:null,
 query:async(_e,p,o)=>{calls.push({p,o});if(queryError)throw Error("query failed");return stores;},
 commit:async(_e,tx,ops)=>{calls.push({tx,ops});},rollback:async()=>{},uuid:()=>"store-new",now:()=>1000
 });return{h,calls};}
const req=body=>new Request("https://worker.test/api/organizations/store/create",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
const org=(ownerUid="owner-1",storeCount=1)=>doc("organizations/org-1",{ownerUid:sv(ownerUid),status:sv("active"),storeCount:iv(storeCount)});
const sub=(multi=true)=>doc("merchantSubscriptions/owner-1",{status:sv("paid"),paidUntil:{timestampValue:new Date(2000).toISOString()},multiStoreEnabled:{booleanValue:multi}});
const store=(id)=>doc("organizations/org-1/stores/"+id,{status:sv("active")});
test("creates a store atomically for eligible owner and returns the new count",async()=>{const x=harness({org:org(),sub:sub(),stores:[store("s1")]});const r=await x.h(req({orgId:"org-1",name:"Deuxième magasin"}),env),b=await r.json();assert.equal(r.status,201);assert.equal(b.storeId,"store-new");assert.equal(b.storeCount,2);assert.equal(x.calls[1].ops.length,2);const created=x.calls[1].ops[0].fields;assert.equal(created.currencyMode.stringValue,"GNF_ONLY");assert.equal(created.primaryCurrency.stringValue,"GNF");assert.deepEqual(created.acceptedCurrencies.arrayValue.values.map(v=>v.stringValue),["GNF"]);});
test("denies non-owner, inactive subscription, and missing multi-store entitlement",async()=>{assert.equal((await harness({org:org("other"),sub:sub(),stores:[store("s1")]}).h(req({orgId:"org-1",name:"Shop"}),env)).status,403);assert.equal((await harness({org:org(),sub:doc("merchantSubscriptions/owner-1",{status:sv("expired")}),stores:[store("s1")]}).h(req({orgId:"org-1",name:"Shop"}),env)).status,403);assert.equal((await harness({org:org(),sub:sub(false),stores:[store("s1")]}).h(req({orgId:"org-1",name:"Shop"}),env)).status,403);});
test("rejects inconsistent counters and the five-store cap",async()=>{assert.equal((await harness({org:org("owner-1",2),sub:sub(),stores:[store("s1")]}).h(req({orgId:"org-1",name:"Shop"}),env)).status,409);const stores=Array.from({length:5},(_,i)=>store("s"+i));assert.equal((await harness({org:org("owner-1",5),sub:sub(),stores}).h(req({orgId:"org-1",name:"Shop"}),env)).status,409);});
test("validates request and refuses production",async()=>{const x=harness();assert.equal((await x.h(req({orgId:"../bad",name:"Shop"}),env)).status,400);assert.equal((await x.h(req({orgId:"org-1",name:"Shop"}),{...env,COMPTIVA_ENVIRONMENT:"production"})).status,503);});

test("organization store creation blocks the Creator identity before Firestore transactions",async()=>{
 const creator={uid:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",claims:{sub:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2"}};
 const x=harness({identity:creator,org:org(),sub:sub(),stores:[store("s1")]});
 assert.equal((await x.h(req({orgId:"org-1",name:"Shop"}),env)).status,403);
 assert.equal(x.calls.length,0);
});
