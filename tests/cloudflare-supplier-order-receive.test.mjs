import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSupplierReceiptHandler } from "../cloudflare-supplier-order-receive.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"owner-1",claims:{sub:"owner-1"}};
const request=(body)=>new Request("https://worker.test/api/orders/supplier/receive?orgId=org-1&storeId=store-1",{
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
});
const body={orderId:"order-1",receiptId:"receipt-1",idempotencyKey:"idem-1",
  receivedLines:[{productId:"product-1",quantity:2}],method:"Crédit fournisseur"};
const sv=stringValue=>({stringValue});
const dv=doubleValue=>({doubleValue});
const iv=integerValue=>({integerValue:String(integerValue)});
const mv=fields=>({mapValue:{fields}});
const av=values=>({arrayValue:{values}});
const orderDoc=status=>({fields:{
  workflowType:sv("supplier_order"),organizationId:sv("org-1"),storeId:sv("store-1"),
  status:sv(status),supplierName:sv("Fournisseur A"),
  lines:av([mv({productId:sv("product-1"),quantity:dv(5),unitCost:iv(1000),
    productName:sv("Riz"),receivedQuantity:dv(0)})])
}});
const productDoc={fields:{organizationId:sv("org-1"),storeId:sv("store-1"),
  productId:sv("product-1"),name:sv("Riz"),quantity:dv(10)}};

test("supplier receipt atomically increases stock and creates purchase, movement, receipt and audit",async()=>{
  const reads={
    "organizations/org-1/orders/order-1":orderDoc("supplier_accepted"),
    "organizations/org-1/supplierOrderReceipts/receipt-1":null,
    "organizations/org-1/supplierOrderReceiptIdempotency/idem-1":null,
    "organizations/org-1/stores/store-1/products/product-1":productDoc
  };
  let committed=null,rolledBack=false;
  const handler=createComptivaSupplierReceiptHandler({
    authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),
    begin:async()=>"tx-1",getTx:async(_env,path)=>reads[path],
    commit:async(_env,tx,ops)=>{assert.equal(tx,"tx-1");committed=ops;},
    rollback:async()=>{rolledBack=true;}
  });
  const response=await handler(request(body),env);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true,status:"partially_received",receiptId:"receipt-1",alreadyApplied:false});
  assert.equal(committed.length,7);
  assert.equal(committed[0].type,"update");
  assert.deepEqual(committed[0].updateMask,["quantity"]);
  assert.equal(committed[0].fields.quantity.doubleValue,12);
  assert.equal(committed[1].fields.movementType.stringValue,"supplier_receipt");
  assert.equal(committed[2].fields.amount.integerValue,"2000");
  assert.deepEqual(committed[3].updateMask,["lines","status","lastReceiptId"]);
  assert.equal(committed[3].fields.status.stringValue,"partially_received");
  assert.equal(committed[4].type,"create");
  assert.equal(committed[5].type,"create");
  assert.equal(committed[6].fields.toStatus.stringValue,"partially_received");
  assert.equal(rolledBack,false);
});

test("idempotent supplier receipt replay rolls back its read-only transaction",async()=>{
  const receipt={fields:{
    organizationId:sv("org-1"),storeId:sv("store-1"),orderId:sv("order-1"),
    receivedLines:av([mv({productId:sv("product-1"),quantity:dv(2)})])
  }};
  const idem={fields:{orderId:sv("order-1"),receiptId:sv("receipt-1")}};
  const reads={
    "organizations/org-1/orders/order-1":orderDoc("partially_received"),
    "organizations/org-1/supplierOrderReceipts/receipt-1":receipt,
    "organizations/org-1/supplierOrderReceiptIdempotency/idem-1":idem,
    "organizations/org-1/stores/store-1/products/product-1":productDoc
  };
  let rolledBack=false;
  const handler=createComptivaSupplierReceiptHandler({
    authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),
    begin:async()=>"tx-replay",getTx:async(_env,path)=>reads[path],
    commit:async()=>{throw new Error("replay must not commit");},
    rollback:async()=>{rolledBack=true;}
  });
  const response=await handler(request(body),env);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true,status:"partially_received",receiptId:"receipt-1",alreadyApplied:true});
  assert.equal(rolledBack,true);
});
test("supplier receipt rejects quantities beyond the remaining ordered amount",async()=>{
  const handler=createComptivaSupplierReceiptHandler({
    authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),
    begin:async()=>"tx-2",getTx:async(_env,path)=>{
      if(path==="organizations/org-1/orders/order-1")return orderDoc("supplier_accepted");
      if(path==="organizations/org-1/stores/store-1/products/product-1")return productDoc;
      return null;
    },commit:async()=>{throw new Error("must not commit");},rollback:async()=>{}
  });
  const response=await handler(request({...body,receivedLines:[{productId:"product-1",quantity:6}]}),env);
  assert.equal(response.status,409);
});

test("supplier receipt rejects an unaccepted order",async()=>{
  const handler=createComptivaSupplierReceiptHandler({
    authenticate:async()=>principal,authorize:async()=>({uid:"owner-1",role:"owner"}),
    begin:async()=>"tx-3",getTx:async(_env,path)=>{
      if(path==="organizations/org-1/orders/order-1")return orderDoc("submitted");
      return null;
    },commit:async()=>{throw new Error("must not commit");},rollback:async()=>{}
  });
  const response=await handler(request(body),env);
  assert.equal(response.status,409);
});

test("supplier receipt refuses non-TEST environments",async()=>{
  const handler=createComptivaSupplierReceiptHandler();
  const response=await handler(request(body),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva"});
  assert.equal(response.status,503);
});
