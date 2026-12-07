import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaLegacyMigrationHandlers } from "../cloudflare-legacy-migration.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"?{stringValue:v}:typeof v==="number"?{integerValue:String(v)}:typeof v==="boolean"?{booleanValue:v}:{nullValue:null}]));
const doc=(o,updateTime="2026-12-07T08:00:00.000000000Z")=>({fields:fields(o),updateTime});
function request(body){return {json:async()=>body};}

test("prévisualisation read-only valide les tables cœur et ne copie rien",async()=>{
 const source={db:{clients:[],sales:[],debts:[]}};
 const docs={
  "organizations/org-1":doc({ownerUid:"owner-1",status:"active"}),
  "merchantSubscriptions/owner-1":doc({status:"trial",trialEnd:Date.now()+86400000}),
  "organizations/org-1/stores/store-1":doc({status:"active"}),
  "users/owner-1/comptivaData/main":{...doc({}),fields:{db:{mapValue:{fields:{
    clients:{arrayValue:{values:[]}},sales:{arrayValue:{values:[]}},debts:{arrayValue:{values:[]}}
  }}}},updateTime:"v1"}
 };
 const handler=createComptivaLegacyMigrationHandlers({
  authenticate:async()=>({uid:"owner-1",claims:{sub:"owner-1"}}),
  read:async(_e,p)=>docs[p]||null,
  now:()=>Date.now()
 }).handlePreview;
 const response=await handler(request({orgId:"org-1",storeId:"store-1"}),env);
 const result=await response.json();
 assert.equal(response.status,200);
 assert.equal(result.status,"preview_ready");
 assert.equal(result.writable,false);
 assert.equal(result.sourceVersion,"v1");
});

test("migration confirmée copie un lot et préserve la source",async()=>{
 const sourceDoc={fields:{db:{mapValue:{fields:{
  clients:{arrayValue:{values:[{mapValue:{fields:{id:{stringValue:"client-1"},name:{stringValue:"A"},createdAt:{timestampValue:"2026-12-01T10:00:00.000Z"}}}}]}},
  sales:{arrayValue:{values:[]}},debts:{arrayValue:{values:[]}}
 }}}},updateTime:"v1"};
 const docs={
  "organizations/org-1":doc({ownerUid:"owner-1",status:"active"}),
  "merchantSubscriptions/owner-1":doc({status:"trial",trialEnd:Date.now()+86400000}),
  "organizations/org-1/stores/store-1":doc({status:"active"}),
  "users/owner-1/comptivaData/main":sourceDoc
 };
 let operations=[];
 const handler=createComptivaLegacyMigrationHandlers({
  authenticate:async()=>({uid:"owner-1",claims:{sub:"owner-1"}}),
  read:async(_e,p)=>docs[p]||null,
  begin:async()=>"tx-1",
  get:async(_e,p)=>p==="users/owner-1/comptivaData/main"?sourceDoc:p==="organizations/org-1"||p==="organizations/org-1/stores/store-1"||p==="merchantSubscriptions/owner-1"?docs[p]:null,
  commit:async(_e,_tx,ops)=>{operations=ops;},
  rollback:async()=>{},
  now:()=>Date.now()
 }).handleMigrate;
 const response=await handler(request({orgId:"org-1",storeId:"store-1",confirm:true}),env);
 const result=await response.json();
 assert.equal(response.status,200);
 assert.equal(result.status,"completed");
 assert.equal(result.sourcePreserved,true);
 assert.equal(operations.length,2);
 assert.equal(operations[0].path,"organizations/org-1/stores/store-1/clients/client-1");
 assert.equal(operations[0].type,"create");
 assert.equal(operations[0].fields.createdAt.timestampValue,"2026-12-01T10:00:00.000Z");
 assert.equal(operations[1].path,"organizations/org-1/stores/store-1/migrationJobs/legacy-main-v1");
});

test("refuse la migration sans confirmation explicite",async()=>{
 const handler=createComptivaLegacyMigrationHandlers().handleMigrate;
 const response=await handler(request({orgId:"org-1",storeId:"store-1"}),env);
 assert.equal(response.status,400);
});


test("refuse la copie si la source change entre prévisualisation et transaction",async()=>{
 const sourceV1={fields:{db:{mapValue:{fields:{
  clients:{arrayValue:{values:[]}},sales:{arrayValue:{values:[]}},debts:{arrayValue:{values:[]}}
 }}}},updateTime:"v1"};
 const sourceV2={...sourceV1,updateTime:"v2"};
 const docs={
  "organizations/org-1":doc({ownerUid:"owner-1",status:"active"}),
  "merchantSubscriptions/owner-1":doc({status:"trial",trialEnd:Date.now()+86400000}),
  "organizations/org-1/stores/store-1":doc({status:"active"}),
  "users/owner-1/comptivaData/main":sourceV1
 };
 let commits=0;
 const handler=createComptivaLegacyMigrationHandlers({
  authenticate:async()=>({uid:"owner-1",claims:{sub:"owner-1"}}),
  read:async(_e,p)=>docs[p]||null,
  begin:async()=>"tx-stale",
  get:async(_e,p)=>p==="users/owner-1/comptivaData/main"?sourceV2:docs[p]||null,
  commit:async()=>{commits++;},
  rollback:async()=>{},
  now:()=>Date.now()
 }).handleMigrate;
 const response=await handler(request({orgId:"org-1",storeId:"store-1",confirm:true}),env);
 const result=await response.json();
 assert.equal(response.status,409);
 assert.match(result.error,/source a changé/);
 assert.equal(commits,0);
});
