import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaFinancialLedgerHandler } from "../cloudflare-financial-ledger.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"merchant-1",claims:{sub:"merchant-1"}};
const purchase={id:"purchase-1",item:"Riz",supplier:"Fournisseur",quantity:2.5,amount:15000,date:"2026-12-17",method:"Espèces",note:"",productId:"product-1"};
const expense={id:"expense-1",category:"Transport",description:"Livraison",amount:5000,date:"2026-12-17",method:"Orange Money",note:""};
const req=(body,method="POST")=>new Request("https://worker.test/api/financial/entry",{method,headers:{"Content-Type":"application/json"},...(method==="GET"||method==="HEAD"?{}:{body:JSON.stringify(body)})});
const firestoreValue=v=>v===null?{nullValue:null}:typeof v==="string"?{stringValue:v}:typeof v==="number"?(Number.isSafeInteger(v)?{integerValue:String(v)}:{doubleValue:v}):typeof v==="boolean"?{booleanValue:v}:Array.isArray(v)?{arrayValue:{values:v.map(firestoreValue)}}:{mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,firestoreValue(x)]))}};
const doc=value=>({fields:Object.fromEntries(Object.entries(value).map(([k,v])=>[k,firestoreValue(v)]))});
const stable=v=>Array.isArray(v)?"["+v.map(stable).join(",")+"]":v&&typeof v==="object"?"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+stable(v[k])).join(",")+"}":JSON.stringify(v);
const baseDb=()=>({products:[{id:"product-1",name:"Riz",quantity:3.25,purchasePrice:5000,salePrice:7000}],purchases:[],expenses:[],sales:[],saleReturns:[],supplierReturns:[],customerCredits:[],clients:[{id:"client-1",name:"Client"}],debts:[],payments:[]});
const mainSnapshot=db=>({fields:{db:firestoreValue(db)}});
function harness({directory=doc({uid:"merchant-1"}),subscription=doc({status:"trial",trialEnd:Date.parse("2026-12-31T00:00:00Z")}),existing=null,main=mainSnapshot(baseDb()),extraReads={},auth=async()=>principal,clock=()=>Date.parse("2026-12-17T12:00:00Z")}={}) {
 const reads={"merchantDirectory/merchant-1":directory,"merchantSubscriptions/merchant-1":subscription,"merchantFinancialOperations/merchant-1/entries/purchase-1":existing,"merchantFinancialOperations/merchant-1/entries/expense-1":existing,"users/merchant-1/comptivaData/main":main,...extraReads};
 let writes=null,rolled=false;
 const handler=createComptivaFinancialLedgerHandler({authenticate:auth,begin:async()=>"tx",get:async(_e,path)=>reads[path]||null,commit:async(_e,_tx,ops)=>{writes=ops;},rollback:async()=>{rolled=true;},now:clock});
 return {handler,get writes(){return writes;},get rolled(){return rolled;}};
}

test("écrit un achat validé dans le journal serveur par création transactionnelle",async()=>{
 const h=harness();const response=await h.handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env);
 assert.equal(response.status,201);assert.deepEqual(await response.json(),{ok:true,operationId:"purchase-1",alreadyApplied:false});
 assert.equal(h.writes.length,2);
 assert.equal(h.writes[0].type,"update");
 assert.equal(h.writes[0].path,"users/merchant-1/comptivaData/main");
 assert.deepEqual(h.writes[0].updateMask,["db"]);
 const updatedDb=h.writes[0].fields.db.mapValue.fields;
 assert.equal(updatedDb.products.arrayValue.values[0].mapValue.fields.quantity.doubleValue,5.75);
 assert.equal(updatedDb.purchases.arrayValue.values[0].mapValue.fields.id.stringValue,"purchase-1");
 assert.equal(h.writes[1].type,"create");
 assert.equal(h.writes[1].path,"merchantFinancialOperations/merchant-1/entries/purchase-1");
 assert.equal(h.writes[1].fields.type.stringValue,"purchase");
 assert.equal(h.writes[1].fields.record.mapValue.fields.amount.integerValue,"15000");
});

test("écrit une dépense et refuse les montants invalides ou les dates futures",async()=>{
 const h=harness();assert.equal((await h.handler(req({operationId:expense.id,type:"expense",record:expense}),env)).status,201);
 const expenseWrites=h.writes;assert.equal(expenseWrites.length,2);
 assert.equal(expenseWrites[0].fields.db.mapValue.fields.expenses.arrayValue.values[0].mapValue.fields.id.stringValue,"expense-1");
 const invalid={...expense,amount:-1};assert.equal((await harness().handler(req({operationId:expense.id,type:"expense",record:invalid}),env)).status,400);
 const future={...expense,date:"2026-12-18"};assert.equal((await harness().handler(req({operationId:expense.id,type:"expense",record:future}),env)).status,400);
});

test("bloque une identité non authentifiée, Creator, un commerçant absent et un abonnement expiré",async()=>{
 assert.equal((await harness({auth:async()=>{throw Error("no auth")}}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,401);
 const creator={uid:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",claims:{sub:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2"}};
 assert.equal((await harness({auth:async()=>creator}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,403);
 assert.equal((await harness({directory:null}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,403);
 assert.equal((await harness({subscription:doc({status:"trial",trialEnd:Date.parse("2026-12-16T00:00:00Z")})}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,403);
});

test("rend les répétitions idempotentes et refuse la réutilisation conflictuelle d'un identifiant",async()=>{
 const same=doc({signature:stable({type:"purchase",record:purchase})});
 const db=baseDb();db.purchases.push(purchase);db.products[0].quantity=5.75;
 const h=harness({existing:same,main:mainSnapshot(db)});const response=await h.handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env);
 assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true,operationId:"purchase-1",alreadyApplied:true});assert.equal(h.writes,null);
 const conflict=doc({signature:"different"});
 assert.equal((await harness({existing:conflict}).handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,409);
});

test("refuse un registre cloud absent ou un stock produit incohérent sans écriture",async()=>{
 const absent=harness({main:null});
 assert.equal((await absent.handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,409);
 assert.equal(absent.writes,null);
 const invalidDb=baseDb();invalidDb.products=[];
 const invalid=harness({main:mainSnapshot(invalidDb)});
 assert.equal((await invalid.handler(req({operationId:purchase.id,type:"purchase",record:purchase}),env)).status,409);
 assert.equal(invalid.writes,null);
});

test("refuse les champs supplémentaires, méthodes inconnues, mauvais chemin d'environnement et mauvais HTTP",async()=>{
 assert.equal((await harness().handler(req({operationId:purchase.id,type:"purchase",record:{...purchase,admin:true}}),env)).status,400);
 assert.equal((await harness().handler(req({operationId:purchase.id,type:"purchase",record:{...purchase,method:"Carte bancaire"}}),env)).status,400);
 assert.equal((await harness().handler(req({operationId:purchase.id,type:"purchase",record:purchase}),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-6c3cb"})).status,503);
 assert.equal((await harness().handler(req({}, "GET"),env)).status,405);
});


test("annule une vente à crédit impayée et restaure le stock dans la même transaction",async()=>{
 const db=baseDb();
 db.products[0].quantity=1.5;
 db.sales.push({id:"sale-1",product:"Riz",stockProductId:"product-1",quantity:2,unitPrice:7000,total:14000,saleType:"credit",paidAmount:0,creditAmount:14000});
 db.debts.push({id:"debt-1",saleId:"sale-1",amount:14000,clientId:"client-1"});
 const operationId="cancel_sale-1";
 const body={operationId,type:"saleCancellation",record:{id:operationId,saleId:"sale-1"}};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req(body),env);
 assert.equal(response.status,201);
 const result=await response.json();
 assert.equal(result.ok,true);assert.equal(result.stockRestored,true);
 assert.equal(result.cancelledAt,"2026-12-17T12:00:00.000Z");
 assert.equal(h.writes.length,2);
 const updated=h.writes[0].fields.db.mapValue.fields;
 assert.equal(updated.products.arrayValue.values[0].mapValue.fields.quantity.doubleValue,3.5);
 assert.equal(updated.sales.arrayValue.values[0].mapValue.fields.cancelledAt.stringValue,result.cancelledAt);
 assert.equal(updated.debts.arrayValue.values[0].mapValue.fields.cancelledAt.stringValue,result.cancelledAt);
});

test("refuse l’annulation si un remboursement existe ou si la vente est déjà réglée",async()=>{
 const db=baseDb();
 db.sales.push({id:"sale-2",product:"Riz",stockProductId:"product-1",quantity:1,unitPrice:7000,total:7000,saleType:"credit",paidAmount:0,creditAmount:7000});
 db.debts.push({id:"debt-2",saleId:"sale-2",amount:7000,clientId:"client-1"});
 db.payments.push({id:"payment-1",debtId:"debt-2",amount:1000});
 const operationId="cancel_sale-2";
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId,type:"saleCancellation",record:{id:operationId,saleId:"sale-2"}}),env);
 assert.equal(response.status,409);assert.equal(h.writes,null);
});


test("rend une annulation déjà validée idempotente sans restaurer le stock une seconde fois",async()=>{
 const db=baseDb();
 db.products[0].quantity=3.5;
 db.sales.push({id:"sale-3",product:"Riz",stockProductId:"product-1",quantity:2,unitPrice:7000,total:14000,saleType:"credit",paidAmount:0,creditAmount:14000,cancelledAt:"2026-12-17T12:00:00.000Z",stockRestoredAt:"2026-12-17T12:00:00.000Z"});
 db.debts.push({id:"debt-3",saleId:"sale-3",amount:14000,clientId:"client-1",cancelledAt:"2026-12-17T12:00:00.000Z"});
 const operationId="cancel_sale-3",record={id:operationId,saleId:"sale-3"};
 const existing=doc({signature:stable({type:"saleCancellation",record}),result:{cancelledAt:"2026-12-17T12:00:00.000Z",stockRestored:true}});
 const h=harness({main:mainSnapshot(db),extraReads:{["merchantFinancialOperations/merchant-1/entries/"+operationId]:existing}});
 const response=await h.handler(req({operationId,type:"saleCancellation",record}),env);
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,operationId,alreadyApplied:true,cancelledAt:"2026-12-17T12:00:00.000Z",stockRestored:true});
 assert.equal(h.writes,null);
});


test("retour client partiel: restaure le stock et crée un avoir client atomiquement",async()=>{
 const db=baseDb();
 db.products[0].quantity=1.25;
 db.sales.push({id:"sale-return-1",product:"Riz",stockProductId:"product-1",quantity:2,unitPrice:7000,total:14000,date:"2026-12-17",saleType:"paid",clientId:"client-1",paidAmount:14000,creditAmount:0});
 const record={id:"return-client-1",saleId:"sale-return-1",quantity:0.5,date:"2026-12-17",reason:"Produit non conforme",restock:true,settlement:"Avoir client"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"saleReturn",record}),env);
 assert.equal(response.status,201);
 const result=await response.json();assert.equal(result.amount,3500);assert.equal(result.stockRestored,true);
 assert.equal(h.writes.length,2);
 const updated=h.writes[0].fields.db.mapValue.fields;
 assert.equal(updated.products.arrayValue.values[0].mapValue.fields.quantity.doubleValue,1.75);
 assert.equal(updated.saleReturns.arrayValue.values[0].mapValue.fields.amount.integerValue,"3500");
 assert.equal(updated.customerCredits.arrayValue.values[0].mapValue.fields.amount.integerValue,"3500");
});

test("retour client refuse une quantité supérieure au solde retournable sans écriture",async()=>{
 const db=baseDb();
 db.sales.push({id:"sale-return-2",product:"Riz",stockProductId:"product-1",quantity:1,unitPrice:7000,total:7000,date:"2026-12-17",saleType:"paid",clientId:"client-1",paidAmount:7000,creditAmount:0});
 const record={id:"return-client-2",saleId:"sale-return-2",quantity:1.5,date:"2026-12-17",reason:"Test",restock:true,settlement:"Espèces"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"saleReturn",record}),env);
 assert.equal(response.status,409);assert.equal(h.writes,null);
});

test("retour fournisseur: réduit le stock et conserve le montant calculé",async()=>{
 const db=baseDb();
 db.products[0].quantity=5;
 db.purchases.push({id:"purchase-return-1",item:"Riz",supplier:"Fournisseur",productId:"product-1",quantity:4,amount:20000,date:"2026-12-17"});
 const record={id:"return-supplier-1",purchaseId:"purchase-return-1",quantity:1.5,date:"2026-12-17",reason:"Sacs endommagés",settlement:"Avoir fournisseur"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"supplierReturn",record}),env);
 assert.equal(response.status,201);
 const result=await response.json();assert.equal(result.amount,7500);assert.equal(result.stockReduced,true);
 assert.equal(h.writes.length,2);
 const updated=h.writes[0].fields.db.mapValue.fields;
 assert.equal(updated.products.arrayValue.values[0].mapValue.fields.quantity.doubleValue,3.5);
 assert.equal(updated.supplierReturns.arrayValue.values[0].mapValue.fields.amount.integerValue,"7500");
});

test("retour fournisseur refuse de dépasser le stock disponible",async()=>{
 const db=baseDb();
 db.products[0].quantity=0.5;
 db.purchases.push({id:"purchase-return-2",item:"Riz",supplier:"Fournisseur",productId:"product-1",quantity:4,amount:20000,date:"2026-12-17"});
 const record={id:"return-supplier-2",purchaseId:"purchase-return-2",quantity:1,date:"2026-12-17",reason:"Défectueux",settlement:"Remboursement fournisseur"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"supplierReturn",record}),env);
 assert.equal(response.status,409);assert.equal(h.writes,null);
});

test("enregistre une vente payée et déduit le stock atomiquement",async()=>{
 const db=baseDb();db.products[0].quantity=4;
 const record={id:"sale-paid-1",product:"Riz",stockProductId:"product-1",quantity:1.5,unitPrice:7000,total:10500,date:"2026-12-17",saleType:"paid",clientId:"",method:"Orange Money",paidAmount:10500,creditAmount:0,cashPart:0,mobilePart:0};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"sale",record}),env);
 assert.equal(response.status,201);assert.equal((await response.json()).stockDeducted,true);
 const updated=h.writes[0].fields.db.mapValue.fields;
 assert.equal(updated.products.arrayValue.values[0].mapValue.fields.quantity.doubleValue,2.5);
 assert.equal(updated.sales.arrayValue.values[0].mapValue.fields.id.stringValue,record.id);
});

test("enregistre une vente à crédit et sa dette liée dans la même transaction",async()=>{
 const db=baseDb();
 const record={id:"sale-credit-1",product:"Riz",stockProductId:"product-1",quantity:1,unitPrice:7000,total:7000,date:"2026-12-17",saleType:"credit",clientId:"client-1",method:"Crédit client",paidAmount:0,creditAmount:7000,cashPart:0,mobilePart:0,debtId:"debt-sale-credit-1"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"sale",record}),env);
 assert.equal(response.status,201);
 const updated=h.writes[0].fields.db.mapValue.fields;
 assert.equal(updated.debts.arrayValue.values[0].mapValue.fields.saleId.stringValue,record.id);
 assert.equal(updated.debts.arrayValue.values[0].mapValue.fields.amount.integerValue,"7000");
});

test("refuse une vente qui dépasse le stock ou présente un total incohérent",async()=>{
 const db=baseDb();db.products[0].quantity=0.5;
 const record={id:"sale-invalid-1",product:"Riz",stockProductId:"product-1",quantity:1,unitPrice:7000,total:7000,date:"2026-12-17",saleType:"paid",clientId:"",method:"Espèces",paidAmount:7000,creditAmount:0,cashPart:0,mobilePart:0};
 const h=harness({main:mainSnapshot(db)});
 assert.equal((await h.handler(req({operationId:record.id,type:"sale",record}),env)).status,409);
 assert.equal(h.writes,null);
 const invalid={...record,id:"sale-invalid-2",total:6999};
 assert.equal((await harness().handler(req({operationId:invalid.id,type:"sale",record:invalid}),env)).status,400);
});


test("enregistre un paiement partiel de dette atomiquement et calcule le solde restant",async()=>{
 const db=baseDb();
 db.debts.push({id:"debt-1",clientId:"client-1",amount:3000,date:"2026-12-17"});
 const record={id:"payment-1",debtId:"debt-1",amount:1000,date:"2026-12-17",method:"Espèces"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"debtPayment",record}),env);
 assert.equal(response.status,201);
 assert.deepEqual(await response.json(),{ok:true,operationId:"payment-1",alreadyApplied:false,appliedAmount:1000,surplus:0,remainingAfter:2000});
 assert.equal(h.writes.length,2);
 assert.equal(h.writes[1].path,"merchantFinancialOperations/merchant-1/entries/payment-1");
});

test("convertit uniquement le trop-perçu en avoir client sans surpayer la dette",async()=>{
 const db=baseDb();
 db.debts.push({id:"debt-1",clientId:"client-1",amount:3000,date:"2026-12-17"});
 const record={id:"payment-2",debtId:"debt-1",amount:3500,date:"2026-12-17",method:"Orange Money"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"debtPayment",record}),env);
 assert.equal(response.status,201);
 assert.deepEqual(await response.json(),{ok:true,operationId:"payment-2",alreadyApplied:false,appliedAmount:3000,surplus:500,remainingAfter:0});
 assert.equal(h.writes.length,2);
});

test("applique un avoir uniquement au même client et dans la limite du crédit et de la dette",async()=>{
 const db=baseDb();db.clients.push({id:"client-2",name:"Autre"});
 db.debts.push({id:"debt-1",clientId:"client-1",amount:3000,date:"2026-12-17"});
 db.customerCredits=[{id:"credit-1",clientId:"client-1",type:"issued",amount:1500,date:"2026-12-17"}];
 const record={id:"credit-apply-1",debtId:"debt-1",creditId:"credit-1",amount:1000,date:"2026-12-17"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"creditApply",record}),env);
 assert.equal(response.status,201);
 assert.deepEqual(await response.json(),{ok:true,operationId:"credit-apply-1",alreadyApplied:false,appliedAmount:1000,remainingAfter:2000,creditRemaining:500});
 const wrong={...record,id:"credit-apply-2",creditId:"other-client-credit"};
 assert.equal((await harness({main:mainSnapshot(db)}).handler(req({operationId:wrong.id,type:"creditApply",record:wrong}),env)).status,409);
 const excessive={...record,id:"credit-apply-3",amount:2000};
 assert.equal((await harness({main:mainSnapshot(db)}).handler(req({operationId:excessive.id,type:"creditApply",record:excessive}),env)).status,409);
});


test("refuse les identifiants de paiement déjà présents dans l'historique",async()=>{
 const db=baseDb();
 db.debts.push({id:"debt-1",clientId:"client-1",amount:3000,date:"2026-12-17"});
 db.debts.push({id:"debt-2",clientId:"client-1",amount:2000,date:"2026-12-17"});
 db.payments.push({id:"payment-duplicate",debtId:"debt-2",amount:500,date:"2026-12-17",method:"Espèces"});
 const record={id:"payment-duplicate",debtId:"debt-1",amount:1000,date:"2026-12-17",method:"Espèces"};
 const h=harness({main:mainSnapshot(db)});
 const response=await h.handler(req({operationId:record.id,type:"debtPayment",record}),env);
 assert.equal(response.status,409);
 assert.equal(h.writes,null);
});

test("refuse un avoir utilisé avant son émission ou avec une date invalide",async()=>{
 const db=baseDb();
 db.debts.push({id:"debt-1",clientId:"client-1",amount:3000,date:"2026-12-17"});
 db.customerCredits=[{id:"credit-future",clientId:"client-1",type:"issued",amount:1500,date:"2026-12-18"}];
 const record={id:"credit-apply-future",debtId:"debt-1",creditId:"credit-future",amount:500,date:"2026-12-17"};
 const early=harness({main:mainSnapshot(db)});
 assert.equal((await early.handler(req({operationId:record.id,type:"creditApply",record}),env)).status,409);
 assert.equal(early.writes,null);
 db.customerCredits[0].date="date-invalide";
 const invalid=harness({main:mainSnapshot(db)});
 assert.equal((await invalid.handler(req({operationId:record.id,type:"creditApply",record}),env)).status,409);
 assert.equal(invalid.writes,null);
});

test("refuse une collision avec l'identifiant de l'avoir généré par un trop-perçu",async()=>{
 const db=baseDb();
 db.debts.push({id:"debt-1",clientId:"client-1",amount:1000,date:"2026-12-17"});
 db.customerCredits=[{id:"payment-surplus_credit",clientId:"client-1",type:"issued",amount:200,date:"2026-12-17"}];
 const record={id:"payment-surplus",debtId:"debt-1",amount:1200,date:"2026-12-17",method:"Espèces"};
 const h=harness({main:mainSnapshot(db)});
 assert.equal((await h.handler(req({operationId:record.id,type:"debtPayment",record}),env)).status,409);
 assert.equal(h.writes,null);
});


test("refuse un paiement si la date de dette est invalide ou si son client est absent",async()=>{
 const base=baseDb();
 base.debts.push({id:"debt-invalid-date",clientId:"client-1",amount:3000,date:"date-invalide"});
 const payment={id:"payment-invalid-debt-date",debtId:"debt-invalid-date",amount:500,date:"2026-12-17",method:"Espèces"};
 const invalidDate=harness({main:mainSnapshot(base)});
 assert.equal((await invalidDate.handler(req({operationId:payment.id,type:"debtPayment",record:payment}),env)).status,409);
 assert.equal(invalidDate.writes,null);

 const orphan=baseDb();
 orphan.debts.push({id:"debt-orphan",clientId:"client-absent",amount:3000,date:"2026-12-17"});
 const orphanPayment={...payment,id:"payment-orphan-debt",debtId:"debt-orphan"};
 const missingClient=harness({main:mainSnapshot(orphan)});
 assert.equal((await missingClient.handler(req({operationId:orphanPayment.id,type:"debtPayment",record:orphanPayment}),env)).status,409);
 assert.equal(missingClient.writes,null);
});


test("refuse un paiement antidaté par rapport à une dette créée dans le futur",async()=>{
 const db=baseDb();
 db.debts.push({id:"debt-future",clientId:"client-1",amount:3000,date:"2026-12-18"});
 const record={id:"payment-before-debt",debtId:"debt-future",amount:500,date:"2026-12-17",method:"Espèces"};
 const h=harness({main:mainSnapshot(db)});
 assert.equal((await h.handler(req({operationId:record.id,type:"debtPayment",record}),env)).status,409);
 assert.equal(h.writes,null);
});



test("refuse un identifiant de retour client déjà utilisé et une date antérieure à la vente",async()=>{
 const db=baseDb();
 db.sales.push({id:"sale-date-1",product:"Riz",stockProductId:"product-1",quantity:2,unitPrice:7000,total:14000,date:"2026-12-17",saleType:"paid",clientId:"client-1"});
 db.saleReturns.push({id:"return-used",saleId:"another-sale",quantity:0.5,amount:3500,date:"2026-12-17"});
 const duplicate={id:"return-used",saleId:"sale-date-1",quantity:0.5,date:"2026-12-17",reason:"Test",restock:false,settlement:"Espèces"};
 const duplicateRun=harness({main:mainSnapshot(db)});
 assert.equal((await duplicateRun.handler(req({operationId:duplicate.id,type:"saleReturn",record:duplicate}),env)).status,409);
 assert.equal(duplicateRun.writes,null);
 const early={...duplicate,id:"return-early",date:"2026-12-16"};
 const earlyDb=baseDb();earlyDb.sales.push({id:"sale-date-1",product:"Riz",quantity:2,unitPrice:7000,total:14000,date:"2026-12-17",saleType:"paid",clientId:"client-1"});
 const earlyRun=harness({main:mainSnapshot(earlyDb)});
 assert.equal((await earlyRun.handler(req({operationId:early.id,type:"saleReturn",record:early}),env)).status,409);
 assert.equal(earlyRun.writes,null);
});

test("refuse un identifiant de retour fournisseur déjà utilisé et une date antérieure à l'achat",async()=>{
 const db=baseDb();
 db.purchases.push({id:"purchase-date-1",item:"Riz",supplier:"Fournisseur",productId:"product-1",quantity:4,amount:20000,date:"2026-12-17"});
 db.supplierReturns.push({id:"return-used-supplier",purchaseId:"other-purchase",quantity:1,amount:5000,date:"2026-12-17"});
 const duplicate={id:"return-used-supplier",purchaseId:"purchase-date-1",quantity:1,date:"2026-12-17",reason:"Test",settlement:"Avoir fournisseur"};
 const duplicateRun=harness({main:mainSnapshot(db)});
 assert.equal((await duplicateRun.handler(req({operationId:duplicate.id,type:"supplierReturn",record:duplicate}),env)).status,409);
 assert.equal(duplicateRun.writes,null);
 const early={...duplicate,id:"return-supplier-early",date:"2026-12-16"};
 const earlyDb=baseDb();earlyDb.purchases.push({id:"purchase-date-1",item:"Riz",supplier:"Fournisseur",productId:"product-1",quantity:4,amount:20000,date:"2026-12-17"});
 const earlyRun=harness({main:mainSnapshot(earlyDb)});
 assert.equal((await earlyRun.handler(req({operationId:early.id,type:"supplierReturn",record:early}),env)).status,409);
 assert.equal(earlyRun.writes,null);
});



test("refuse un retour client ou fournisseur antidaté par rapport à un retour déjà enregistré",async()=>{
 const saleDb=baseDb();
 saleDb.sales.push({id:"sale-order-1",product:"Riz",stockProductId:"product-1",quantity:2,unitPrice:7000,total:14000,date:"2026-12-14",saleType:"paid",clientId:"client-1"});
 saleDb.saleReturns.push({id:"return-first",saleId:"sale-order-1",quantity:0.5,amount:3500,date:"2026-12-16"});
 const saleReturn={id:"return-second",saleId:"sale-order-1",quantity:0.5,date:"2026-12-15",reason:"Test",restock:false,settlement:"Espèces"};
 const saleRun=harness({main:mainSnapshot(saleDb)});
 assert.equal((await saleRun.handler(req({operationId:saleReturn.id,type:"saleReturn",record:saleReturn}),env)).status,409);
 assert.equal(saleRun.writes,null);

 const supplierDb=baseDb();
 supplierDb.purchases.push({id:"purchase-order-1",item:"Riz",supplier:"Fournisseur",productId:"product-1",quantity:4,amount:20000,date:"2026-12-14"});
 supplierDb.supplierReturns.push({id:"supplier-return-first",purchaseId:"purchase-order-1",quantity:1,amount:5000,date:"2026-12-16"});
 const supplierReturn={id:"supplier-return-second",purchaseId:"purchase-order-1",quantity:1,date:"2026-12-15",reason:"Test",settlement:"Avoir fournisseur"};
 const supplierRun=harness({main:mainSnapshot(supplierDb)});
 assert.equal((await supplierRun.handler(req({operationId:supplierReturn.id,type:"supplierReturn",record:supplierReturn}),env)).status,409);
 assert.equal(supplierRun.writes,null);
});
