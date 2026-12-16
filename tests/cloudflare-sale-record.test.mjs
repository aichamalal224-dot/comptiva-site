import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaRecordSaleHandler } from "../cloudflare-sale-record.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"},principal={uid:"seller-1"};
const body={saleId:"sale-1",idempotencyKey:"idem-1",productId:"rice-1",quantity:2,method:"Espèces"};
const req=(b=body)=>new Request("https://worker.test/api/sales/record?orgId=org-1&storeId=store-1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});
const s=stringValue=>({stringValue}),d=doubleValue=>({doubleValue}),i=integerValue=>({integerValue:String(integerValue)});
const product={fields:{organizationId:s("org-1"),storeId:s("store-1"),productId:s("rice-1"),name:s("Riz"),quantity:d(10),salePrice:i(5000)}};
function harness(overrides={},access={uid:"seller-1",role:"seller",permissions:["debts:create"]}) {
 const reads={"organizations/org-1/stores/store-1/products/rice-1":product,
 "organizations/org-1/stores/store-1/sales/sale-1":null,"organizations/org-1/stores/store-1/debts/debt_sale-1":null,
 "organizations/org-1/saleIdempotency/idem-1":null,"organizations/org-1/stockMovements/sale_sale-1":null,...overrides};
 let writes,rolled=false;
 const handler=createComptivaRecordSaleHandler({authenticate:async()=>principal,authorize:async()=>access,makeId:()=>"client-1",begin:async()=>"tx",getTx:async(_e,p)=>reads[p],commit:async(_e,_t,ops)=>{writes=ops;},rollback:async()=>{rolled=true;}});
 return {handler,reads,get writes(){return writes;},get rolled(){return rolled;}};
}
test("records paid sale, stock decrement, movement and idempotency atomically",async()=>{
 const h=harness();const res=await h.handler(req(),env);assert.equal(res.status,200);assert.deepEqual(await res.json(),{ok:true,saleId:"sale-1",total:10000,currency:"GNF",debtId:null,alreadyApplied:false});
 assert.equal(h.writes.length,4);assert.equal(h.writes[0].fields.quantity.integerValue,"8");assert.equal(h.writes[1].fields.saleType.stringValue,"paid");assert.equal(h.writes[2].fields.movementType.stringValue,"sale");assert.equal(h.writes[3].fields.signature.stringValue.includes('"qtyUnits":200'),true);
});
test("creates client and debt for partial payment",async()=>{
 const h=harness();const res=await h.handler(req({...body,method:"Mixte",cashAmount:3000,mobileAmount:2000,clientName:"Client"}),env);assert.equal(res.status,200);const out=await res.json();assert.equal(out.debtId,"debt_sale-1");assert.equal(h.writes.length,6);assert.equal(h.writes[1].fields.name.stringValue,"Client");assert.equal(h.writes[2].fields.remaining.integerValue,"5000");assert.equal(h.writes[3].fields.saleType.stringValue,"credit");
});
test("rejects insufficient stock and overpayment",async()=>{
 const low={fields:{...product.fields,quantity:d(1)}},h=harness({"organizations/org-1/stores/store-1/products/rice-1":low});
 assert.equal((await h.handler(req(),env)).status,409);
 const h2=harness();assert.equal((await h2.handler(req({...body,method:"Mixte",cashAmount:9000,mobileAmount:2000}),env)).status,400);
});
test("replay requires matching signature and both sale and movement",async()=>{
 const signature=JSON.stringify({orgId:"org-1",storeId:"store-1",saleId:"sale-1",productId:"rice-1",qtyUnits:200,method:"Espèces",cashAmount:0,mobileAmount:0,clientName:"",clientPhone:"",currency:"GNF"});
 const idem={fields:{signature:s(signature),total:i(10000),debtId:{nullValue:null}}};
 const sale={fields:{id:s("sale-1")}},movement={fields:{id:s("sale_sale-1")}};
 const h=harness({"organizations/org-1/saleIdempotency/idem-1":idem,"organizations/org-1/stores/store-1/sales/sale-1":sale,"organizations/org-1/stockMovements/sale_sale-1":movement});
 const res=await h.handler(req(),env);assert.deepEqual(await res.json(),{ok:true,saleId:"sale-1",total:10000,currency:"GNF",debtId:null,alreadyApplied:true});assert.equal(h.writes,undefined);assert.equal(h.rolled,true);
});
test("rejects production environment and missing debt permission",async()=>{
 assert.equal((await createComptivaRecordSaleHandler()(req(),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva"})).status,503);
 const h=harness({}, {uid:"seller-1",role:"seller",permissions:[]});
 assert.equal((await h.handler(req({...body,method:"Crédit client",clientName:"Client"}),env)).status,403);
});

test("records an XOF sale using the product's explicit XOF price and labels its debt",async()=>{
 const xofProduct={fields:{...product.fields,salePrices:{mapValue:{fields:{XOF:i(8000)}}}}};
 const h=harness({"organizations/org-1/stores/store-1/products/rice-1":xofProduct},{uid:"seller-1",role:"seller",permissions:["debts:create"],store:{currencyMode:"GNF_AND_XOF",acceptedCurrencies:["GNF","XOF"]}});
 const res=await h.handler(req({...body,currency:"XOF",method:"Crédit client",clientName:"Client"}),env);
 assert.equal(res.status,200);const out=await res.json();assert.equal(out.total,16000);assert.equal(out.currency,"XOF");
 assert.equal(h.writes[2].fields.currency.stringValue,"XOF");assert.equal(h.writes[3].fields.currency.stringValue,"XOF");
 assert.equal(h.writes[3].fields.unitPrice.integerValue,"8000");
});
test("rejects unsupported currencies and XOF when no XOF product price exists",async()=>{
 const h=harness();assert.equal((await h.handler(req({...body,currency:"XAF"}),env)).status,400);
 const h2=harness();assert.equal((await h2.handler(req({...body,currency:"XOF"}),env)).status,409);
});
test("accepts a legacy product only in GNF unless it declares another currency",async()=>{
 const xofLegacy={fields:{...product.fields,currency:s("XOF"),salePrice:i(6500)}};
 const h=harness({"organizations/org-1/stores/store-1/products/rice-1":xofLegacy},{uid:"seller-1",role:"seller",permissions:["debts:create"],store:{currencyMode:"XOF_ONLY",acceptedCurrencies:["XOF"]}});
 const res=await h.handler(req({...body,currency:"XOF"}),env);assert.equal(res.status,200);assert.equal((await res.json()).currency,"XOF");
});

test("store currency mode is enforced even when a product has an XOF price",async()=>{
 const xofProduct={fields:{...product.fields,salePrices:{mapValue:{fields:{XOF:i(8000)}}}}};
 const h=harness({"organizations/org-1/stores/store-1/products/rice-1":xofProduct});
 assert.equal((await h.handler(req({...body,currency:"XOF"}),env)).status,409);
 const h2=harness({"organizations/org-1/stores/store-1/products/rice-1":xofProduct},{uid:"seller-1",role:"seller",permissions:["debts:create"],store:{currencyMode:"GNF_AND_XOF",acceptedCurrencies:["GNF"]}});
 assert.equal((await h2.handler(req({...body,currency:"XOF"}),env)).status,409);
});
