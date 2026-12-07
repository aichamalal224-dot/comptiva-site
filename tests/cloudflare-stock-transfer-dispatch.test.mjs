import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaStockTransferDispatchHandler } from "../cloudflare-stock-transfer-dispatch.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"owner-1"};
const body={transferId:"transfer-1",idempotencyKey:"idem-1"};
const req=()=>new Request("https://worker.test/api/transfers/dispatch?orgId=org-1&fromStoreId=store-1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
const s=stringValue=>({stringValue}),d=doubleValue=>({doubleValue});
const transfer={fields:{id:s("transfer-1"),idempotencyKey:s("idem-1"),organizationId:s("org-1"),fromStoreId:s("store-1"),toStoreId:s("store-2"),productId:s("rice-1"),quantity:d(3),status:s("pending_dispatch")}};
const product={fields:{organizationId:s("org-1"),storeId:s("store-1"),productId:s("rice-1"),quantity:d(10)}};
test("dispatch atomically deducts stock, writes movement and advances transfer",async()=>{
 const reads={"organizations/org-1/transfers/transfer-1":transfer,"organizations/org-1/stores/store-1/products/rice-1":product,"organizations/org-1/stockMovements/dispatch_transfer-1":null};
 let writes,rolled=false;
 const h=createComptivaStockTransferDispatchHandler({authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),begin:async()=>"tx",getTx:async(_e,p)=>reads[p],commit:async(_e,_t,ops)=>{writes=ops;},rollback:async()=>{rolled=true;}});
 const res=await h(req(),env);assert.equal(res.status,200);assert.deepEqual(await res.json(),{ok:true,status:"in_transit"});assert.equal(writes.length,3);assert.equal(writes[0].fields.quantity.integerValue,"7");assert.equal(writes[1].fields.movementType.stringValue,"transfer_dispatch");assert.equal(writes[2].fields.status.stringValue,"in_transit");
});
test("rejects insufficient stock without committing",async()=>{
 const reads={"organizations/org-1/transfers/transfer-1":transfer,"organizations/org-1/stores/store-1/products/rice-1":{fields:{...product.fields,quantity:d(2)}},"organizations/org-1/stockMovements/dispatch_transfer-1":null};
 const h=createComptivaStockTransferDispatchHandler({authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),begin:async()=>"tx",getTx:async(_e,p)=>reads[p],commit:async()=>{throw Error("must not commit");},rollback:async()=>{}});
 assert.equal((await h(req(),env)).status,409);
});
test("idempotent replay rolls back its read-only Firestore transaction",async()=>{
 const inTransit={fields:{...transfer.fields,status:s("in_transit")}};
 const movement={fields:{organizationId:s("org-1"),storeId:s("store-1"),productId:s("rice-1"),movementType:s("transfer_dispatch"),operationId:s("transfer-1"),quantityDelta:d(-3),idempotencyKey:s("dispatch_idem-1")}};
 const reads={"organizations/org-1/transfers/transfer-1":inTransit,"organizations/org-1/stores/store-1/products/rice-1":product,"organizations/org-1/stockMovements/dispatch_transfer-1":movement};
 let rolled=false;
 const h=createComptivaStockTransferDispatchHandler({authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),begin:async()=>"tx",getTx:async(_e,p)=>reads[p],commit:async()=>{throw Error("replay must not commit");},rollback:async()=>{rolled=true;}});
 const res=await h(req(),env);assert.equal(res.status,200);assert.deepEqual(await res.json(),{ok:true,status:"in_transit",alreadyApplied:true});assert.equal(rolled,true);
});
test("rejects non-owner and production environment",async()=>{
 const denied=createComptivaStockTransferDispatchHandler({authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"seller"})});
 assert.equal((await denied(req(),env)).status,403);
 assert.equal((await createComptivaStockTransferDispatchHandler()(req(),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva"})).status,503);
});
