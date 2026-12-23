import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaFinancialOperations } from "../cloudflare-financial-operations.mjs";

function encode(value) {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") return { integerValue: String(value) };
  if (typeof value === "boolean") return { booleanValue: value };
  if (value && typeof value === "object") return { mapValue: { fields: Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, encode(v)])) } };
  return { nullValue: null };
}
function doc(value) { return { fields: Object.fromEntries(Object.entries(value).map(([k,v])=>[k,encode(v)])) }; }
function fixture(currencyMode = "GNF_ONLY") {
  const documents = new Map([
    ["organizations/org1/stores/store1", doc({ status: "active", currencyMode })]
  ]);
  let commits = 0, rollbacks = 0;
  const ops = createComptivaFinancialOperations({
    isTestEnvironment: () => true,
    clock: () => new Date("2026-12-19T12:00:00.000Z"),
    begin: async () => "tx",
    getInTransaction: async (_env, path) => documents.get(path) || null,
    commit: async (_env, _tx, writes) => {
      commits++;
      for (const w of writes) documents.set(w.path, { fields: w.fields });
    },
    rollback: async () => { rollbacks++; }
  });
  const access = { role: "owner", uid: "owner1", orgId: "org1", storeId: "store1" };
  const body = { expenseId: "expense1", idempotencyKey: "idem1", category: "Transport",
    description: "Livraison", amount: 12000, currency: "GNF", date: "2026-12-18",
    method: "Espèces", note: "Course fournisseur" };
  const request = () => new Request("https://test.invalid", { method: "POST",
    body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  return { ops, access, body, request, get commits() { return commits; }, get rollbacks() { return rollbacks; } };
}

test("expense Worker operation atomically creates expense, ledger and idempotency records", async () => {
  const f = fixture();
  const result = await f.ops["expense-record"].execute({ request: f.request(), env: {}, orgId: "org1", storeId: "store1", access: f.access });
  assert.deepEqual(result, { ok: true, expenseId: "expense1", alreadyApplied: false });
  assert.equal(f.commits, 1);
});

test("expense Worker operation accepts exact retry without creating duplicate records", async () => {
  const f = fixture();
  await f.ops["expense-record"].execute({ request: f.request(), env: {}, orgId: "org1", storeId: "store1", access: f.access });
  const retry = await f.ops["expense-record"].execute({ request: f.request(), env: {}, orgId: "org1", storeId: "store1", access: f.access });
  assert.equal(retry.alreadyApplied, true);
  assert.equal(f.commits, 1);
});

test("expense Worker operation rejects sellers and currencies not enabled by the store", async () => {
  const f = fixture();
  await assert.rejects(f.ops["expense-record"].execute({
    request: f.request(), env: {}, orgId: "org1", storeId: "store1",
    access: { ...f.access, role: "seller" }
  }), /patron/i);
  const xof = fixture("GNF_ONLY");
  xof.body.currency = "XOF";
  const request = () => new Request("https://test.invalid", { method: "POST", body: JSON.stringify(xof.body) });
  await assert.rejects(xof.ops["expense-record"].execute({
    request: request(), env: {}, orgId: "org1", storeId: "store1", access: xof.access
  }), /devise/i);
  assert.equal(xof.commits, 0);
});


test("supplier return Worker operation reconciles history and atomically updates stock, purchase and ledger", async () => {
  const docs = new Map([
    ["organizations/org1/stores/store1/purchases/purchase1", doc({
      id:"purchase1",organizationId:"org1",storeId:"store1",productId:"product1",
      quantity:5,unitPrice:1000,amount:5000,paidAmount:5000,currency:"GNF",method:"Espèces",
      returnedQuantity:0,returnedAmount:0,supplier:"Fournisseur"
    })],
    ["organizations/org1/stores/store1/products/product1", doc({
      organizationId:"org1",storeId:"store1",productId:"product1",quantity:5
    })]
  ]);
  let writes = null, queryOptions = null, rollbacks = 0;
  const ops = createComptivaFinancialOperations({
    isTestEnvironment:()=>true,begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,
    query:async(_e,_path,options)=>{queryOptions=options;return [];},
    commit:async(_e,_tx,items)=>{writes=items;},
    rollback:async()=>{rollbacks++;}
  });
  const access={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  const request=new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    purchaseId:"purchase1",returnId:"return1",idempotencyKey:"idem1",quantity:2,
    method:"Espèces",reason:"Marchandise endommagée"
  })});
  const result=await ops["supplier-return"].execute({request,env:{},orgId:"org1",storeId:"store1",access});
  assert.deepEqual(result,{ok:true,returnId:"return1",refundAmount:2000,currency:"GNF",alreadyApplied:false});
  assert.equal(writes.length,6);
  assert.equal(queryOptions.transaction,"tx");
  assert.equal(writes.find(w=>w.path.endsWith("/products/product1")).fields.quantity.integerValue,"3");
  assert.equal(writes.find(w=>w.path.endsWith("/purchases/purchase1")).fields.returnedQuantity.integerValue,"2");
  assert.equal(rollbacks,0);
});

test("supplier return Worker operation refuses seller role and refund beyond paid purchase amount", async () => {
  const docs = new Map([
    ["organizations/org1/stores/store1/purchases/purchase1", doc({
      id:"purchase1",organizationId:"org1",storeId:"store1",productId:"product1",
      quantity:5,unitPrice:1000,amount:5000,paidAmount:1000,currency:"GNF",method:"Espèces",
      returnedQuantity:0,returnedAmount:0
    })],
    ["organizations/org1/stores/store1/products/product1", doc({
      organizationId:"org1",storeId:"store1",productId:"product1",quantity:5
    })]
  ]);
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,
    query:async()=>[],
    commit:async()=>{throw new Error("commit must not happen");},
    rollback:async()=>{}
  });
  const body={purchaseId:"purchase1",returnId:"return1",idempotencyKey:"idem1",quantity:2,
    method:"Espèces",reason:"Marchandise endommagée"};
  const request=()=>new Request("https://test.invalid",{method:"POST",body:JSON.stringify(body)});
  const owner={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  await assert.rejects(ops["supplier-return"].execute({request:request(),env:{},orgId:"org1",storeId:"store1",access:{...owner,role:"seller"}}),/patron/i);
  await assert.rejects(ops["supplier-return"].execute({request:request(),env:{},orgId:"org1",storeId:"store1",access:owner}),/montant réellement payé/i);
});


test("customer return Worker operation restores stock and writes return, movement, ledger and idempotency atomically", async () => {
  const docs=new Map([
    ["organizations/org1/stores/store1/sales/sale1",doc({
      id:"sale1",organizationId:"org1",storeId:"store1",productId:"product1",quantity:2,
      unitPrice:5000,total:10000,paidAmount:10000,creditAmount:0,currency:"GNF",
      returnedQuantity:0,refundedPaidAmount:0,returnedGrossAmount:0,debtReducedAmount:0
    })],
    ["organizations/org1/stores/store1/products/product1",doc({
      organizationId:"org1",storeId:"store1",productId:"product1",quantity:3
    })]
  ]);
  let writes=null,rollback=0;
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,
    query:async()=>[],
    commit:async(_e,_tx,items)=>{writes=items;},
    rollback:async()=>{rollback++;}
  });
  const access={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  const request=new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    saleId:"sale1",returnId:"return1",idempotencyKey:"idem1",quantity:1,method:"Espèces",reason:"Produit défectueux"
  })});
  const result=await ops["customer-return"].execute({request,env:{},orgId:"org1",storeId:"store1",access});
  assert.equal(result.refundAmount,5000);
  assert.equal(result.grossReturnAmount,5000);
  assert.equal(result.alreadyApplied,false);
  assert.equal(writes.length,6);
  assert.equal(writes.find(w=>w.path.endsWith("/products/product1")).fields.quantity.integerValue,"4");
  assert.equal(writes.find(w=>w.path.endsWith("/sales/sale1")).fields.returnedQuantity.integerValue,"1");
  assert.equal(writes.find(w=>w.path.endsWith("/financialLedger/customer_return_return1")).fields.operationType.stringValue,"customer_return_refund");
  assert.equal(rollback,0);
});

test("customer return Worker operation refuses sellers and inconsistent debt", async () => {
  const docs=new Map([
    ["organizations/org1/stores/store1/sales/sale1",doc({
      id:"sale1",organizationId:"org1",storeId:"store1",productId:"product1",clientId:"client1",quantity:1,
      unitPrice:5000,total:5000,paidAmount:1000,creditAmount:4000,currency:"GNF"
    })],
    ["organizations/org1/stores/store1/products/product1",doc({
      organizationId:"org1",storeId:"store1",productId:"product1",quantity:0
    })],
    ["organizations/org1/stores/store1/debts/debt_sale1",doc({
      organizationId:"org1",storeId:"store1",saleId:"sale1",clientId:"client1",amount:3000,paidAmount:0,remaining:3000
    })]
  ]);
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,query:async()=>[],
    commit:async()=>{throw new Error("commit must not happen");},rollback:async()=>{}
  });
  const access={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  const make=()=>new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    saleId:"sale1",returnId:"return1",idempotencyKey:"idem1",quantity:1,method:"Espèces",reason:"Produit défectueux"
  })});
  await assert.rejects(ops["customer-return"].execute({request:make(),env:{},orgId:"org1",storeId:"store1",access:{...access,role:"seller"}}),/patron/i);
  await assert.rejects(ops["customer-return"].execute({request:make(),env:{},orgId:"org1",storeId:"store1",access}),/solde de la dette ne correspond pas/i);
});

test("customer credit application Worker operation atomically consumes credit and updates debt without cash inflow", async () => {
  const docs=new Map([
    ["organizations/org1/stores/store1/debts/debt1",doc({
      organizationId:"org1",storeId:"store1",clientId:"client1",amount:10000,paidAmount:0,remaining:10000,currency:"GNF"
    })],
    ["organizations/org1/stores/store1/customerCredits/credit1",doc({
      organizationId:"org1",storeId:"store1",clientId:"client1",type:"issued",amount:6000,currency:"GNF"
    })]
  ]);
  const creditDoc={name:"projects/comptiva-test/databases/(default)/documents/organizations/org1/stores/store1/customerCredits/credit1",fields:docs.get("organizations/org1/stores/store1/customerCredits/credit1").fields};
  let writes=null,rollback=0;
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,
    query:async(_e,path)=>path.endsWith("/customerCredits")?[creditDoc]:[],
    commit:async(_e,_tx,items)=>{writes=items;},
    rollback:async()=>{rollback++;}
  });
  const access={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  const request=new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    debtId:"debt1",creditId:"credit1",paymentId:"payment1",idempotencyKey:"idem1",amount:4000
  })});
  const result=await ops["customer-credit-apply"].execute({request,env:{},orgId:"org1",storeId:"store1",access});
  assert.deepEqual(result,{ok:true,paymentId:"payment1",amount:4000,method:"Avoir client",alreadyApplied:false});
  assert.equal(writes.length,5);
  assert.equal(writes.find(w=>w.path.endsWith("/debts/debt1")).fields.paidAmount.integerValue,"4000");
  assert.equal(writes.find(w=>w.path.endsWith("/payments/payment1")).fields.method.stringValue,"Avoir client");
  assert.equal(writes.find(w=>w.path.endsWith("/financialLedger/customer_credit_applied_payment1")).fields.direction.stringValue,"non_cash");
  assert.equal(rollback,0);
});

test("customer credit application Worker operation refuses seller role and insufficient credit", async () => {
  const docs=new Map([
    ["organizations/org1/stores/store1/debts/debt1",doc({
      organizationId:"org1",storeId:"store1",clientId:"client1",amount:10000,paidAmount:0,remaining:10000,currency:"GNF"
    })],
    ["organizations/org1/stores/store1/customerCredits/credit1",doc({
      organizationId:"org1",storeId:"store1",clientId:"client1",type:"issued",amount:1000,currency:"GNF"
    })]
  ]);
  const creditDoc={name:"projects/comptiva-test/databases/(default)/documents/organizations/org1/stores/store1/customerCredits/credit1",fields:docs.get("organizations/org1/stores/store1/customerCredits/credit1").fields};
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,
    query:async(_e,path)=>path.endsWith("/customerCredits")?[creditDoc]:[],
    commit:async()=>{throw new Error("commit must not happen");},rollback:async()=>{}
  });
  const access={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  const make=()=>new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    debtId:"debt1",creditId:"credit1",paymentId:"payment1",idempotencyKey:"idem1",amount:2000
  })});
  await assert.rejects(ops["customer-credit-apply"].execute({request:make(),env:{},orgId:"org1",storeId:"store1",access:{...access,role:"seller"}}),/patron/i);
  await assert.rejects(ops["customer-credit-apply"].execute({request:make(),env:{},orgId:"org1",storeId:"store1",access}),/solde disponible/i);
});


test("customer return Worker operation reduces debt before refund and validates payments from another store", async () => {
  const docs=new Map([
    ["organizations/org1/stores/store1/sales/sale1",doc({
      id:"sale1",organizationId:"org1",storeId:"store1",productId:"product1",clientId:"client1",quantity:2,
      unitPrice:5000,total:10000,paidAmount:4000,creditAmount:6000,currency:"GNF",
      returnedQuantity:0,refundedPaidAmount:0,returnedGrossAmount:0,debtReducedAmount:0
    })],
    ["organizations/org1/stores/store1/products/product1",doc({
      organizationId:"org1",storeId:"store1",productId:"product1",quantity:3
    })],
    ["organizations/org1/stores/store1/debts/debt_sale1",doc({
      organizationId:"org1",storeId:"store1",saleId:"sale1",clientId:"client1",amount:6000,paidAmount:2000,remaining:4000,status:"partially_paid"
    })]
  ]);
  const payment={name:"projects/comptiva-test/databases/(default)/documents/organizations/org1/stores/store2/payments/payment2",fields:doc({
    organizationId:"org1",storeId:"store2",debtStoreId:"store1",debtId:"debt_sale1",clientId:"client1",
    id:"payment2",idempotencyKey:"payment-idem",amount:2000,createdBy:"owner1",status:"posted"
  }).fields};
  let writes=null,querySeen=null;
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,
    query:async(_e,path,options)=>{if(path==="organizations/org1/payments"){querySeen=options;return [payment];}return [];},
    commit:async(_e,_tx,items)=>{writes=items;},rollback:async()=>{}
  });
  const access={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  const request=new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    saleId:"sale1",returnId:"return2",idempotencyKey:"idem2",quantity:1,method:"Espèces",reason:"Produit défectueux"
  })});
  const result=await ops["customer-return"].execute({request,env:{},orgId:"org1",storeId:"store1",access});
  assert.equal(result.grossReturnAmount,5000);
  assert.equal(result.debtReductionAmount,4000);
  assert.equal(result.refundAmount,1000);
  assert.equal(querySeen.allDescendants,true);
  assert.equal(querySeen.transaction,"tx");
  assert.equal(writes.find(w=>w.path.endsWith("/debts/debt_sale1")).fields.amount.integerValue,"2000");
  assert.equal(writes.find(w=>w.path.endsWith("/financialLedger/customer_return_return2")).fields.refundAmount.integerValue,"1000");
});


test("supplier return Worker rejects a return dated before its purchase using the server clock", async () => {
  const docs=new Map([
    ["organizations/org1/stores/store1/purchases/purchase1",doc({
      id:"purchase1",organizationId:"org1",storeId:"store1",productId:"product1",
      quantity:5,unitPrice:1000,amount:5000,paidAmount:5000,currency:"GNF",method:"Espèces",date:"2026-12-21"
    })]
  ]);
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,clock:()=>new Date("2026-12-20T12:00:00.000Z"),begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,query:async()=>[],
    commit:async()=>{throw new Error("commit must not happen");},rollback:async()=>{}
  });
  const request=new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    purchaseId:"purchase1",returnId:"return1",idempotencyKey:"idem1",quantity:1,method:"Espèces",reason:"Marchandise endommagée"
  })});
  await assert.rejects(ops["supplier-return"].execute({request,env:{},orgId:"org1",storeId:"store1",access:{role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"}}),/Pièce d’achat incohérente/i);
});

test("customer return Worker rejects a return dated before its sale using the server clock", async () => {
  const docs=new Map([
    ["organizations/org1/stores/store1/sales/sale1",doc({
      id:"sale1",organizationId:"org1",storeId:"store1",productId:"product1",quantity:2,
      unitPrice:5000,total:10000,paidAmount:10000,creditAmount:0,currency:"GNF",date:"2026-12-21"
    })]
  ]);
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,clock:()=>new Date("2026-12-20T12:00:00.000Z"),begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,query:async()=>[],
    commit:async()=>{throw new Error("commit must not happen");},rollback:async()=>{}
  });
  const request=new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    saleId:"sale1",returnId:"return1",idempotencyKey:"idem1",quantity:1,method:"Espèces",reason:"Produit défectueux"
  })});
  await assert.rejects(ops["customer-return"].execute({request,env:{},orgId:"org1",storeId:"store1",access:{role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"}}),/Vente ou ventilation/i);
});

test("customer return Worker refuses an ID already used by another financial collection", async () => {
  const docs=new Map([
    ["organizations/org1/stores/store1/sales/sale1",doc({
      id:"sale1",organizationId:"org1",storeId:"store1",productId:"product1",quantity:2,
      unitPrice:5000,total:10000,paidAmount:10000,creditAmount:0,currency:"GNF"
    })],
    ["organizations/org1/stores/store1/products/product1",doc({
      organizationId:"org1",storeId:"store1",productId:"product1",quantity:3
    })],
    ["organizations/org1/stores/store1/payments/return-used",doc({id:"return-used",amount:1000})]
  ]);
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,clock:()=>new Date("2026-12-20T12:00:00.000Z"),begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,query:async()=>[],
    commit:async()=>{throw new Error("commit must not happen");},rollback:async()=>{}
  });
  const request=new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    saleId:"sale1",returnId:"return-used",idempotencyKey:"idem1",quantity:1,method:"Espèces",reason:"Produit défectueux"
  })});
  await assert.rejects(ops["customer-return"].execute({request,env:{},orgId:"org1",storeId:"store1",access:{role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"}}),/Identifiant de retour déjà utilisé/i);
});

test("credit sale cancellation Worker operation restores stock and atomically cancels the unpaid debt", async () => {
  const docs = new Map([
    ["organizations/org1/stores/store1/sales/sale1", doc({
      id:"sale1",organizationId:"org1",storeId:"store1",saleType:"credit",debtId:"debt1",
      clientId:"client1",productId:"product1",quantity:2,total:10000,paidAmount:0,
      creditAmount:10000,currency:"GNF"
    })],
    ["organizations/org1/stores/store1/debts/debt1", doc({
      id:"debt1",organizationId:"org1",storeId:"store1",saleId:"sale1",
      clientId:"client1",amount:10000,paidAmount:0,remaining:10000,status:"unpaid"
    })],
    ["organizations/org1/stores/store1/products/product1", doc({
      id:"product1",organizationId:"org1",storeId:"store1",productId:"product1",quantity:3
    })]
  ]);
  let writes = null, rollbacks = 0, queryOptions = null;
  const ops = createComptivaFinancialOperations({
    isTestEnvironment:()=>true, begin:async()=>"tx",
    getInTransaction:async(_env,path)=>docs.get(path)||null,
    query:async(_env,_path,options)=>{queryOptions=options;return [];},
    commit:async(_env,_tx,items)=>{writes=items;},
    rollback:async()=>{rollbacks++;}
  });
  const access={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  const request=new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    saleId:"sale1",idempotencyKey:"cancel-idem1"
  })});
  const result=await ops["credit-sale-cancel"].execute({
    request,env:{},orgId:"org1",storeId:"store1",access
  });
  assert.deepEqual(result,{ok:true,saleId:"sale1",stockRestored:2,alreadyApplied:false});
  assert.equal(writes.length,6);
  assert.equal(queryOptions.transaction,"tx");
  assert.equal(writes.find(w=>w.path.endsWith("/products/product1")).fields.quantity.integerValue,"5");
  assert.equal(writes.find(w=>w.path.endsWith("/debts/debt1")).fields.status.stringValue,"cancelled");
  assert.equal(writes.find(w=>w.path.endsWith("/sales/sale1")).fields.cancellationId.stringValue,"sale_cancel_sale1");
  assert.equal(writes.find(w=>w.path.endsWith("/financialLedger/sale_cancellation_sale1")).fields.direction.stringValue,"reversal");
  assert.equal(rollbacks,0);
});

test("credit sale cancellation Worker operation rejects sellers and any sale with a payment", async () => {
  const docs = new Map([
    ["organizations/org1/stores/store1/sales/sale1", doc({
      id:"sale1",organizationId:"org1",storeId:"store1",saleType:"credit",debtId:"debt1",
      clientId:"client1",productId:"product1",quantity:2,total:10000,paidAmount:0,
      creditAmount:10000,currency:"GNF"
    })],
    ["organizations/org1/stores/store1/debts/debt1", doc({
      id:"debt1",organizationId:"org1",storeId:"store1",saleId:"sale1",
      clientId:"client1",amount:10000,paidAmount:0,remaining:10000,status:"unpaid"
    })],
    ["organizations/org1/stores/store1/products/product1", doc({
      id:"product1",organizationId:"org1",storeId:"store1",productId:"product1",quantity:3
    })]
  ]);
  let commits=0;
  const ops=createComptivaFinancialOperations({
    isTestEnvironment:()=>true,begin:async()=>"tx",
    getInTransaction:async(_env,path)=>docs.get(path)||null,
    query:async()=>[{id:"payment1"}],
    commit:async()=>{commits++;},rollback:async()=>{}
  });
  const request=()=>new Request("https://test.invalid",{method:"POST",body:JSON.stringify({
    saleId:"sale1",idempotencyKey:"cancel-idem1"
  })});
  const owner={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  await assert.rejects(ops["credit-sale-cancel"].execute({
    request:request(),env:{},orgId:"org1",storeId:"store1",access:{...owner,role:"seller"}
  }),/patron/i);
  await assert.rejects(ops["credit-sale-cancel"].execute({
    request:request(),env:{},orgId:"org1",storeId:"store1",access:owner
  }),/remboursements existent/i);
  assert.equal(commits,0);
});
