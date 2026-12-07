import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSupplierTransitionHandler } from "../cloudflare-supplier-order-transition.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"owner-1",claims:{sub:"owner-1"}};
const request=(body)=>new Request("https://worker.test/api/orders/supplier/transition?orgId=org-1&storeId=store-1",{
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
});
const body={orderId:"order-1",transitionId:"transition-1",idempotencyKey:"idem-1",status:"supplier_accepted"};

test("supplier transition atomically updates order and writes audit/idempotency records",async()=>{
  const reads={
    "organizations/org-1/orders/order-1":{fields:{
      workflowType:{stringValue:"supplier_order"},organizationId:{stringValue:"org-1"},
      storeId:{stringValue:"store-1"},status:{stringValue:"submitted"}
    }},
    "organizations/org-1/supplierOrderTransitionIdempotency/idem-1":null,
    "organizations/org-1/orders/order-1/transitions/transition-1":null
  };
  let committed=null,rolledBack=false;
  const handler=createComptivaSupplierTransitionHandler({
    authenticate:async()=>principal,
    authorize:async()=>({uid:"owner-1",role:"owner"}),
    begin:async()=>"tx-1",
    getTx:async(_env,path)=>reads[path],
    commit:async(_env,tx,ops)=>{assert.equal(tx,"tx-1");committed=ops;},
    rollback:async()=>{rolledBack=true;}
  });
  const response=await handler(request(body),env);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true,status:"supplier_accepted"});
  assert.equal(committed.length,3);
  assert.equal(committed[0].type,"update");
  assert.equal(committed[0].fields.status.stringValue,"supplier_accepted");
  assert.equal(committed[1].type,"create");
  assert.equal(committed[1].fields.fromStatus.stringValue,"submitted");
  assert.equal(committed[2].type,"create");
  assert.equal(rolledBack,false);
});

test("supplier transition rejects a replay before committing",async()=>{
  const handler=createComptivaSupplierTransitionHandler({
    authenticate:async()=>principal,
    authorize:async()=>({uid:"owner-1",role:"owner"}),
    begin:async()=>"tx-2",
    getTx:async(_env,path)=>path.endsWith("/order-1")?{fields:{
      workflowType:{stringValue:"supplier_order"},organizationId:{stringValue:"org-1"},
      storeId:{stringValue:"store-1"},status:{stringValue:"submitted"}
    }}: {fields:{orderId:{stringValue:"order-1"}}},
    commit:async()=>{throw new Error("must not commit");},
    rollback:async()=>{}
  });
  const response=await handler(request(body),env);
  assert.equal(response.status,409);
});

test("supplier transition requires a reason for refusal",async()=>{
  const handler=createComptivaSupplierTransitionHandler();
  const response=await handler(request({...body,status:"supplier_refused",reason:"  "}),env);
  assert.equal(response.status,400);
});

test("supplier transition refuses non-TEST environments",async()=>{
  const handler=createComptivaSupplierTransitionHandler();
  const response=await handler(request(body),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva"});
  assert.equal(response.status,503);
});
