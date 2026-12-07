import test from "node:test";import assert from "node:assert/strict";import{createComptivaPatronDashboardHandler}from"../cloudflare-patron-dashboard.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"},principal={uid:"owner-1",claims:{sub:"owner-1"}};
const doc=(p,fields)=>({name:"projects/comptiva-test/databases/(default)/documents/"+p,fields}),sv=stringValue=>({stringValue}),iv=integerValue=>({integerValue:String(integerValue)});
function harness({org,sub,queries={},legacy=null,queryFn=null,identity=principal}={}){const h=createComptivaPatronDashboardHandler({authenticate:async()=>identity,read:async(_e,p)=>p==="organizations/org-1"?org:p==="merchantSubscriptions/owner-1"?sub:p==="users/owner-1/comptivaData/main"?legacy:null,query:async(...args)=>queryFn?queryFn(...args):queries[args[1]]||[]});return h;}
const req=()=>new Request("https://worker.test/api/dashboard/patron?orgId=org-1");
test("dashboard is owner-only and requires active subscription",async()=>{assert.equal((await harness({org:{ownerUid:"other",status:"active"},sub:{status:"paid",paidUntil:Date.now()+60000}})(req(),env)).status,403);assert.equal((await harness({org:{ownerUid:"owner-1",status:"active"},sub:{status:"expired"}})(req(),env)).status,403);});
test("dashboard returns metrics and detects legacy data",async()=>{const root="organizations/org-1",h=harness({org:{ownerUid:"owner-1",status:"active"},sub:{status:"trial",trialEnd:Date.now()+60000},legacy:{db:{clients:[{id:"c1"}]}},queries:{[root+"/stores"]:[doc(root+"/stores/store-1",{name:sv("Boutique"),status:sv("active")})],[root+"/members"]:[],[root+"/orders"]:[],[root+"/stores/store-1/sales"]:[doc(root+"/stores/store-1/sales/s1",{total:iv(500)})]}});const r=await h(req(),env),b=await r.json();assert.equal(r.status,200);assert.equal(b.stores[0].salesTotal,500);assert.equal(b.migration.status,"legacy_data_pending");});
test("dashboard paginates all transition events instead of truncating at 100",async()=>{
 const root="organizations/org-1",storePath=root+"/stores/store-1",orderPath=root+"/orders";
 const store=doc(storePath,{name:sv("Boutique"),status:sv("active")});
 const order=doc(orderPath+"/order-1",{workflowType:sv("patron_task"),storeId:sv("store-1"),status:sv("accepted")});
 const events=Array.from({length:101},(_,n)=>doc(orderPath+"/order-1/transitions/event-"+n,{
  fromStatus:sv("assigned"),toStatus:sv("accepted"),reason:sv(""),updatedBy:sv("owner-1")
 }));
 const seen=[];
 const h=harness({org:{ownerUid:"owner-1",status:"active"},sub:{status:"paid",paidUntil:Date.now()+60000},
  queryFn:async(_env,path,options)=>{
   if(path===root+"/stores")return[store];
   if(path===root+"/members")return[];
   if(path===root+"/orders"&&options.where?.value?.stringValue==="patron_task")return[order];
   if(path===root+"/orders"&&options.where?.value?.stringValue==="supplier_order")return[];
   if(path===orderPath+"/order-1/transitions"){
    seen.push(options);
    return seen.length===1?Object.assign(events.slice(0,100),{nextPageToken:"transition-page-2"}):
     Object.assign(events.slice(100),{nextPageToken:null});
   }
   return[];
  }});
 const response=await h(req(),env),body=await response.json();
 assert.equal(response.status,200);
 assert.equal(body.orders[0].history.length,101);
 assert.equal(seen.length,2);
 assert.equal(seen[1].pageToken,"transition-page-2");
});
test("dashboard rejects invalid requests and production environment",async()=>{const h=harness();assert.equal((await h(new Request("https://worker.test/api/dashboard/patron"),env)).status,400);assert.equal((await h(req(),{...env,COMPTIVA_ENVIRONMENT:"production"})).status,503);});

test("patron dashboard blocks the Creator identity before reading merchant data",async()=>{
 let reads=0;
 const h=createComptivaPatronDashboardHandler({authenticate:async()=>({uid:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",claims:{sub:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2"}}),read:async()=>{reads++;return null;}});
 const response=await h(req(),env);
 assert.equal(response.status,403);
 assert.equal(reads,0);
});
