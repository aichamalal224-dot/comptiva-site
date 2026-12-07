import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaStockTransferReceiveHandler } from "../cloudflare-stock-transfer-receive.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"},principal={uid:"seller-1"};
const body={transferId:"tr-1",idempotencyKey:"receipt-1",acceptedQuantity:2,refusedQuantity:1,damagedQuantity:0};
const req=(b=body)=>new Request("https://worker.test/api/transfers/receive?orgId=org-1&toStoreId=store-2",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});
const s=stringValue=>({stringValue}),d=doubleValue=>({doubleValue}),i=integerValue=>({integerValue:String(integerValue)}),n=v=>v?.doubleValue??Number(v?.integerValue);
const transfer={fields:{id:s("tr-1"),organizationId:s("org-1"),fromStoreId:s("store-1"),toStoreId:s("store-2"),productId:s("rice-1"),quantity:d(5),accountedQuantity:d(0),acceptedQuantity:d(0),refusedQuantity:d(0),damagedQuantity:d(0),status:s("in_transit"),productSnapshot:{mapValue:{fields:{organizationId:s("org-1"),storeId:s("store-1"),productId:s("rice-1"),name:s("Riz"),salePrice:i(5000)}}}}};
const product={fields:{organizationId:s("org-1"),storeId:s("store-2"),productId:s("rice-1"),quantity:d(4)}};
function harness(overrides={}) {
 const reads={"organizations/org-1/transfers/tr-1":transfer,"organizations/org-1/stores/store-2/products/rice-1":product,
 "organizations/org-1/transferReceipts/receipt-1":null,"organizations/org-1/stockMovements/receipt_receipt-1":null,
 "organizations/org-1/stores/store-1/products/rice-1":null,...overrides};
 let writes,rolled=false;
 const handler=createComptivaStockTransferReceiveHandler({authenticate:async()=>principal,authorize:async()=>({uid:"seller-1",role:"seller"}),begin:async()=>"tx",getTx:async(_e,p)=>reads[p],commit:async(_e,_t,ops)=>{writes=ops;},rollback:async()=>{rolled=true;}});
 return {handler,reads,get writes(){return writes;},get rolled(){return rolled;}};
}
test("records accepted/refused quantities, adds accepted stock and updates transfer atomically",async()=>{
 const h=harness();const res=await h.handler(req(),env);assert.equal(res.status,200);assert.deepEqual(await res.json(),{ok:true,status:"partially_received"});
 assert.equal(h.writes.length,4);assert.equal(n(h.writes[0].fields.acceptedQuantity),2);assert.equal(n(h.writes[1].fields.quantity),6);assert.equal(h.writes[2].fields.movementType.stringValue,"transfer_receipt");assert.equal(n(h.writes[3].fields.accountedQuantity),3);
});
test("rejects over-receipt without committing",async()=>{
 const h=harness();const res=await h.handler(req({...body,acceptedQuantity:6,refusedQuantity:0}),env);assert.equal(res.status,409);assert.equal(h.writes,undefined);
});
test("replay is accepted only with matching receipt and stock movement",async()=>{
 const receipt={fields:{organizationId:s("org-1"),transferId:s("tr-1"),toStoreId:s("store-2"),acceptedQuantity:d(2),refusedQuantity:d(1),damagedQuantity:d(0)}};
 const movement={fields:{organizationId:s("org-1"),storeId:s("store-2"),productId:s("rice-1"),movementType:s("transfer_receipt"),operationId:s("receipt-1"),quantityDelta:d(2),idempotencyKey:s("receipt_receipt-1")}};
 const h=harness({"organizations/org-1/transferReceipts/receipt-1":receipt,"organizations/org-1/stockMovements/receipt_receipt-1":movement});
 const res=await h.handler(req(),env);assert.equal(res.status,200);assert.deepEqual(await res.json(),{ok:true,alreadyApplied:true});assert.equal(h.writes,undefined);
});
test("rejects unauthorized users and production environment",async()=>{
 const denied=createComptivaStockTransferReceiveHandler({authenticate:async()=>principal,authorize:async()=>{throw Error("denied");}});
 assert.equal((await denied(req(),env)).status,403);
 assert.equal((await createComptivaStockTransferReceiveHandler()(req(),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva"})).status,503);
});
