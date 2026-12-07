import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaStockTransferHandler } from "../cloudflare-stock-transfer-create.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"owner-1",claims:{sub:"owner-1"}};
const body={transferId:"transfer-1",idempotencyKey:"idem-1",toStoreId:"store-2",productId:"rice-1",quantity:3};
const req=()=>new Request("https://worker.test/api/transfers/create?orgId=org-1&fromStoreId=store-1",{
 method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
const s=stringValue=>({stringValue}),d=doubleValue=>({doubleValue});
const product={fields:{organizationId:s("org-1"),storeId:s("store-1"),productId:s("rice-1"),
 name:s("Riz"),quantity:d(10),salePrice:{integerValue:"5000"}}};

test("creates pending transfer and idempotency marker without deducting source stock",async()=>{
 const reads={"organizations/org-1/transfers/transfer-1":null,
 "organizations/org-1/stores/store-2":{fields:{status:s("active")}},
 "organizations/org-1/transferIdempotency/idem-1":null,
 "organizations/org-1/stores/store-1/products/rice-1":product};
 let writes;
 const handler=createComptivaStockTransferHandler({
  authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),
  begin:async()=>"tx",getTx:async(_e,path)=>reads[path],
  commit:async(_e,_tx,ops)=>{writes=ops;},rollback:async()=>{}
 });
 const response=await handler(req(),env);
 assert.equal(response.status,201);
 assert.deepEqual(await response.json(),{ok:true,status:"pending_dispatch"});
 assert.equal(writes.length,2);
 assert.equal(writes[0].fields.status.stringValue,"pending_dispatch");
 assert.equal(writes[0].fields.quantity.integerValue,"3");
 assert.equal(writes[0].fields.productSnapshot.mapValue.fields.name.stringValue,"Riz");
 assert.equal(writes[1].fields.transferId.stringValue,"transfer-1");
});

test("rejects insufficient stock without committing",async()=>{
 const reads={"organizations/org-1/transfers/transfer-1":null,
 "organizations/org-1/stores/store-2":{fields:{status:s("active")}},
 "organizations/org-1/transferIdempotency/idem-1":null,
 "organizations/org-1/stores/store-1/products/rice-1":{fields:{...product.fields,quantity:d(2)}}};
 const handler=createComptivaStockTransferHandler({
  authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),
  begin:async()=>"tx",getTx:async(_e,path)=>reads[path],
  commit:async()=>{throw Error("must not commit");},rollback:async()=>{}
 });
 const response=await handler(req(),env);
 assert.equal(response.status,409);
});

test("rejects non-owner and production environment",async()=>{
 const denied=createComptivaStockTransferHandler({authenticate:async()=>principal,
  authorize:async()=>({uid:"owner-1",role:"seller"})});
 assert.equal((await denied(req(),env)).status,403);
 const production=createComptivaStockTransferHandler();
 assert.equal((await production(req(),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva"})).status,503);
});
