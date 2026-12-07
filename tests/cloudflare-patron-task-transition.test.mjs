import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaPatronTaskTransitionHandler } from "../cloudflare-patron-task-transition.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"},principal={uid:"seller-1"};
const body={orderId:"order-1",transitionId:"transition-1",idempotencyKey:"idem-1",status:"accepted",reason:""};
const req=(b=body)=>new Request("https://worker.test/api/orders/patron-task/transition?orgId=org-1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});
const s=stringValue=>({stringValue});
const order={fields:{id:s("order-1"),workflowType:s("patron_task"),organizationId:s("org-1"),storeId:s("store-1"),assignedSellerUid:s("seller-1"),status:s("assigned")}};
function harness({actor,member,orderDoc=order,extra={}}={}) {
 const reads={"organizations/org-1/orders/order-1":orderDoc,"organizations/org-1/orders/order-1/transitions/transition-1":null,"organizations/org-1/orderIdempotency/idem-1":null,"organizations/org-1/members/seller-1":member??{fields:{uid:s("seller-1"),organizationId:s("org-1"),role:s("seller"),status:s("active"),storeIds:{arrayValue:{values:[s("store-1")]}},permissions:{arrayValue:{values:[s("store:read")]}}}},"organizations/org-1/stores/store-1":{fields:{status:s("active")}},...extra};
 let writes,rolled=false;
 const h=createComptivaPatronTaskTransitionHandler({authenticate:async()=>principal,read:async(_e,p)=>reads[p],authorize:async()=>actor||{uid:"seller-1",ownerUid:"owner-1",role:"seller"},begin:async()=>"tx",getTx:async(_e,p)=>reads[p],commit:async(_e,_t,ops)=>{writes=ops;},rollback:async()=>{rolled=true;}});
 return {h,reads,get writes(){return writes;},get rolled(){return rolled;}};
}
test("assigned seller can accept a task and writes transition, idempotency and order update",async()=>{
 const x=harness();const res=await x.h(req(),env);assert.equal(res.status,200);assert.deepEqual(await res.json(),{ok:true,orderId:"order-1",status:"accepted"});assert.equal(x.writes.length,3);assert.equal(x.writes[0].fields.fromStatus.stringValue,"assigned");assert.equal(x.writes[2].fields.status.stringValue,"accepted");
});
test("seller cannot complete before in-progress and must be assigned",async()=>{
 const x=harness();assert.equal((await x.h(req({...body,status:"completed"}),env)).status,409);
 const y=harness({actor:{uid:"other-seller",ownerUid:"owner-1",role:"seller"}});assert.equal((await y.h(req(),env)).status,403);
});
test("owner may cancel an open task only with a reason",async()=>{
 const owner={uid:"seller-1",ownerUid:"seller-1",role:"owner"};
 const x=harness({actor:owner});const res=await x.h(req({...body,status:"cancelled",reason:"Annulation demandée"}),env);assert.equal(res.status,200);assert.equal(x.writes[2].fields.cancellationReason.stringValue,"Annulation demandée");
 assert.equal((await x.h(req({...body,status:"cancelled",reason:""}),env)).status,400);
});
test("rejects duplicate transition and production environment",async()=>{
 const x=harness({extra:{"organizations/org-1/orders/order-1/transitions/transition-1":{fields:{id:s("transition-1")}}}});
 assert.equal((await x.h(req(),env)).status,409);
 assert.equal((await createComptivaPatronTaskTransitionHandler()(req(),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva"})).status,503);
});
