'use strict';
(function(){
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let organization=null, stores=[], members=[], membersUnsubscribe=null, sellerHeartbeat=null, sellerPresenceTicker=null;
  function status(message,error=false){
    const node=$('multiStoreStatus');
    if(node){node.textContent=message;node.className=error?'notice':'success';}
  }
  function ready(){
    return !!(krediUser&&krediStore&&window.firebase&&firebase.firestore);
  }
  function owner(){
    return !!(organization&&krediUser&&organization.ownerUid===krediUser.uid);
  }
  function storeRows(){
    const node=$('multiStoreList'); if(!node)return;
    node.innerHTML=stores.length?'<div class="table-wrap"><table><thead><tr><th>Magasin</th><th>Identifiant</th></tr></thead><tbody>'+
      stores.map(s=>'<tr><td>'+esc(s.name||'Magasin')+'</td><td><code>'+esc(s.id)+'</code></td></tr>').join('')+
      '</tbody></table></div>':'<div class="empty">Aucun magasin enregistré pour le moment.</div>';
    const choices=$('multiStoreAssignments');
    if(choices)choices.innerHTML=stores.map(s=>'<label style="display:flex;gap:8px;align-items:center;margin:7px 0"><input type="checkbox" value="'+esc(s.id)+'"> '+esc(s.name||s.id)+'</label>').join('')||'<span class="footer">Créez un magasin avant d’inviter un vendeur.</span>';
    const patronSaleStore=$('multiStoreOwnerSalesStore');if(patronSaleStore){const old=patronSaleStore.value;patronSaleStore.innerHTML='<option value="">Choisir un magasin</option>'+stores.filter(s=>s.status==='active').map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(stores.some(s=>s.id===old&&s.status==='active'))patronSaleStore.value=old;else if(stores.filter(s=>s.status==='active').length===1)patronSaleStore.value=stores.find(s=>s.status==='active').id;}
    const currencyStore=$('multiStoreCurrencyStore');if(currencyStore){const old=currencyStore.value;currencyStore.innerHTML='<option value="">Choisir un magasin</option>'+stores.filter(s=>s.status==='active').map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(stores.some(s=>s.id===old&&s.status==='active'))currencyStore.value=old;else if(stores.filter(s=>s.status==='active').length)currencyStore.value=stores.find(s=>s.status==='active').id;window.comptivaLoadStoreCurrencySettings?.();}
    const priceStore=$('multiStoreProductPriceStore');if(priceStore){const old=priceStore.value;priceStore.innerHTML='<option value="">Choisir un magasin</option>'+stores.filter(s=>s.status==='active').map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(stores.some(s=>s.id===old&&s.status==='active'))priceStore.value=old;else if(stores.filter(s=>s.status==='active').length)priceStore.value=stores.find(s=>s.status==='active').id;window.comptivaLoadStoreProductPrices?.();}
    const taskStore=$('multiStoreTaskStore');if(taskStore)taskStore.innerHTML='<option value="">Choisir un magasin</option>'+stores.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');
    const migrationTarget=$('multiStoreMigrationTarget');if(migrationTarget){const previous=migrationTarget.value;migrationTarget.innerHTML='<option value="">Choisir le magasin cible</option>'+stores.filter(s=>s.status==='active').map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(stores.some(s=>s.id===previous&&s.status==='active'))migrationTarget.value=previous;else if(stores.filter(s=>s.status==='active').length===1)migrationTarget.value=stores.find(s=>s.status==='active').id;}
    refreshTaskSellerChoices();
    ['multiStoreTransferFrom','multiStoreTransferTo','multiStoreRepaymentStore','multiStoreRepaymentDebtStore','multiStoreSupplierStore'].forEach(id=>{const n=$(id);if(!n)return;const old=n.value;n.innerHTML='<option value="">Choisir un magasin</option>'+stores.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(stores.some(s=>s.id===old))n.value=old;});
  }
  function refreshTaskSellerChoices(){
    const node=$('multiStoreTaskSeller');if(!node)return;
    node.innerHTML='<option value="">Choisir un vendeur actif</option>'+members.filter(m=>m.status==='active').map(m=>'<option value="'+esc(m.uid)+'">'+esc([m.firstName,m.lastName].filter(Boolean).join(' ')||m.uid)+'</option>').join('');
  }
  function memberRows(){
    const node=$('multiStoreMembers');if(!node)return;
    node.innerHTML=members.length?'<div class="table-wrap"><table><thead><tr><th>Vendeur</th><th>Adhésion</th><th>Présence (3 min)</th><th>Magasins affectés</th></tr></thead><tbody>'+
      members.map(m=>{const seen=m.lastSeenAt&&typeof m.lastSeenAt.toMillis==='function'?m.lastSeenAt.toMillis():0;const online=m.status==='active'&&m.online===true&&seen>0&&seen<=Date.now()&&(Date.now()-seen)<180000;return '<tr><td>'+esc([m.firstName,m.lastName].filter(Boolean).join(' ')||'Nom non renseigné')+'<div class="footer"><code>'+esc(m.uid)+'</code></div></td><td>'+esc(m.status)+'</td><td><span class="pill '+(online?'paid':'pending')+'">'+(online?'En ligne':'Hors ligne')+'</span><div class="footer">'+(seen?'Dernière activité : '+esc(new Date(seen).toLocaleString('fr-FR')):'Aucune activité reçue')+'</div></td><td>'+esc((m.storeIds||[]).map(id=>(stores.find(s=>s.id===id)||{}).name||id).join(', '))+'</td></tr>'}).join('')+
      '</tbody></table></div>':'<div class="empty">Aucun vendeur invité pour le moment.</div>';
    const presenceSummary=$('multiStorePresenceSummary');
    if(presenceSummary){
      const activeMembers=members.filter(m=>m.status==='active');
      const onlineCount=activeMembers.filter(m=>{
        const seen=m.lastSeenAt&&typeof m.lastSeenAt.toMillis==='function'?m.lastSeenAt.toMillis():0;
        return m.online===true&&seen>0&&seen<=Date.now()&&(Date.now()-seen)<180000;
      }).length;
      presenceSummary.textContent=onlineCount+' vendeur(s) en ligne sur '+activeMembers.length+' actif(s) · actualisation automatique';
    }
    refreshTaskSellerChoices();
  }
  async function loadOwner(){
    window.comptivaSellerStoreMode=false;
    if(sellerPresenceTicker){clearInterval(sellerPresenceTicker);sellerPresenceTicker=null;}
    const orgRef=krediStore.collection('organizations').doc(krediUser.uid);
    const snap=await orgRef.get();
    organization=snap.exists?Object.assign({id:snap.id},snap.data()||{}):null;
    window.comptivaOwnerStoreMode=!!organization;
    stores=[];members=[];
    if(organization){
      const [storeSnap,memberSnap]=await Promise.all([
        orgRef.collection('stores').get(),orgRef.collection('members').get()
      ]);
      storeSnap.forEach(d=>stores.push(Object.assign({id:d.id},d.data()||{})));
      if(membersUnsubscribe){membersUnsubscribe();membersUnsubscribe=null;}
      membersUnsubscribe=orgRef.collection('members').onSnapshot(snapshot=>{members=[];snapshot.forEach(d=>{const m=d.data()||{};if(m.role==='seller')members.push(Object.assign({uid:d.id},m))});memberRows();},error=>status('Présence vendeurs indisponible : '+(error.message||error),true));
      // Recalcule l'expiration des 3 minutes même sans nouveau snapshot Firestore.
      sellerPresenceTicker=setInterval(memberRows,30000);
    }
    $('multiStoreSetup')?.classList.toggle('hidden',!!organization);
    $('multiStoreOwnerPanel')?.classList.toggle('hidden',!organization);
    $('multiStoreSellerPanel')?.classList.add('hidden');
    storeRows();memberRows();
    const transferSource=$('multiStoreTransferFrom');if(transferSource&&!transferSource.dataset.catalogBound){transferSource.addEventListener('change',window.comptivaLoadTransferProducts);transferSource.dataset.catalogBound='1';}const debtStore=$('multiStoreRepaymentDebtStore');if(debtStore&&!debtStore.dataset.debtsBound){debtStore.addEventListener('change',()=>window.comptivaLoadOpenDebts('multiStore'));debtStore.dataset.debtsBound='1';}
    const patronStore=$('multiStoreOwnerSalesStore');if(patronStore&&!patronStore.dataset.saleBound){patronStore.addEventListener('change',window.comptivaLoadPatronSaleCatalog);patronStore.dataset.saleBound='1';}
    ['multiStoreOwnerSalesProduct','multiStoreOwnerSalesQuantity'].forEach(id=>{const n=$(id);if(n&&!n.dataset.totalBound){n.addEventListener('change',window.comptivaUpdatePatronSaleTotal);n.addEventListener('input',window.comptivaUpdatePatronSaleTotal);n.dataset.totalBound='1';}});
    if(patronStore&&patronStore.value)await window.comptivaLoadPatronSaleCatalog();
    if(organization){status('Organisation chargée depuis Firebase. Les magasins et invitations affichés proviennent du serveur.');
      if(owner()&&window.comptivaLoadPatronDashboard)window.comptivaLoadPatronDashboard();
    }else status('Aucune organisation multi-magasins n’est encore créée pour ce compte.');
  }
  async function loadSeller(orgId){
    if(!orgId||orgId.length>128)throw new Error('Saisissez le code de l’organisation fourni par votre patron.');
    const memberRef=krediStore.collection('organizations').doc(orgId).collection('members').doc(krediUser.uid);
    const snap=await memberRef.get();
    if(!snap.exists)throw new Error('Aucune invitation ne correspond à ce compte et à ce code.');
    const member=snap.data()||{};
    if(member.uid!==krediUser.uid||member.role!=='seller'||!['invited','active'].includes(member.status))throw new Error('Cette invitation n’est pas valide pour votre compte.');
    const orgSnap=await krediStore.collection('organizations').doc(orgId).get();
    if(!orgSnap.exists)throw new Error('Organisation introuvable.');
    organization=Object.assign({id:orgId},orgSnap.data()||{});
    try{localStorage.setItem('comptiva_seller_org_'+krediUser.uid,orgId)}catch(e){}
    const rows=[];
    if(member.status==='active'){
      for(const storeId of (member.storeIds||[])){
        const storeSnap=await krediStore.collection('organizations').doc(orgId).collection('stores').doc(storeId).get();
        if(storeSnap.exists)rows.push(Object.assign({id:storeSnap.id},storeSnap.data()||{}));
      }
    }
    stores=rows;
    window.comptivaSellerStoreMode=member.status==='active';
    const salesStore=$('multiStoreSellerSalesStore');if(salesStore){salesStore.innerHTML='<option value="">Choisir un magasin</option>'+stores.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(!salesStore.dataset.salesBound){salesStore.addEventListener('change',window.comptivaLoadSellerSaleCatalog);salesStore.dataset.salesBound='1';}}
    ['multiStoreSellerSalesProduct','multiStoreSellerSalesQuantity'].forEach(id=>{const n=$(id);if(n&&!n.dataset.totalBound){n.addEventListener('change',window.comptivaUpdateSellerSaleTotal);n.addEventListener('input',window.comptivaUpdateSellerSaleTotal);n.dataset.totalBound='1';}});
    ['multiStoreSellerRepaymentStore','multiStoreSellerRepaymentDebtStore'].forEach(id=>{const n=$(id);if(n)n.innerHTML='<option value="">Choisir un magasin</option>'+stores.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');});const receiveStore=$('multiStoreSellerReceiveStore');if(receiveStore){receiveStore.innerHTML='<option value="">Choisir un magasin</option>'+stores.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(!receiveStore.dataset.transfersBound){receiveStore.addEventListener('change',window.comptivaLoadIncomingTransfers);receiveStore.dataset.transfersBound='1';}}const debtStore=$('multiStoreSellerRepaymentDebtStore');if(debtStore&&!debtStore.dataset.debtsBound){debtStore.addEventListener('change',()=>window.comptivaLoadOpenDebts('multiStoreSeller'));debtStore.dataset.debtsBound='1';}
    if(member.status==='active')startSellerHeartbeat(orgId);else stopSellerHeartbeat();
    $('multiStoreSetup')?.classList.add('hidden');
    $('multiStoreOwnerPanel')?.classList.add('hidden');
    $('multiStoreSellerPanel')?.classList.remove('hidden');
    $('multiStoreSellerOrg').textContent=organization.name||'Organisation COMPTIVA';
    $('multiStoreSellerStores').innerHTML=member.status==='invited'
      ?'<div class="notice">Magasins prévus : '+esc((member.storeIds||[]).length)+'. Acceptez l’invitation pour afficher les magasins autorisés.</div>'
      :(rows.length?rows.map(s=>'<div class="card" style="margin:8px 0"><b>'+esc(s.name||'Magasin')+'</b><div class="footer">Magasin autorisé · '+esc(s.id)+'</div></div>').join(''):'<div class="empty">Aucun magasin actif affecté.</div>');
    $('multiStoreAcceptButton').classList.toggle('hidden',member.status!=='invited');
    $('multiStoreSellerStatus').textContent=member.status==='invited'?'Invitation en attente de votre acceptation.':'Adhésion active. Votre présence est actualisée automatiquement pendant l’utilisation de COMPTIVA.';
    $('multiStoreSellerAccept').dataset.orgId=orgId;
    if(member.status==='active'&&window.comptivaLoadSellerPatronTasks)await window.comptivaLoadSellerPatronTasks(orgId);
    if(member.status==='active'&&stores.length){const salesStore=$('multiStoreSellerSalesStore');if(salesStore){salesStore.value=stores[0].id;await window.comptivaLoadSellerSaleCatalog();}}
    status('Accès vendeur vérifié par les règles Firestore.');
  }
  function stopSellerHeartbeat(){if(sellerHeartbeat){clearInterval(sellerHeartbeat);sellerHeartbeat=null;}}
  async function setSellerPresence(orgId,online){
    if(!ready()||!orgId)return;
    try{
      await callComptivaTaskFunction('setSellerPresence',{orgId,online:!!online});
    }catch(error){
      if(online){stopSellerHeartbeat();status('Mise à jour de présence interrompue : '+(error.message||error),true);}
    }
  }
  async function sendSellerHeartbeat(orgId){return setSellerPresence(orgId,true);}
  function startSellerHeartbeat(orgId){
    stopSellerHeartbeat();
    const pulse=()=>{if(document.visibilityState==='visible')sendSellerHeartbeat(orgId);};
    pulse();
    sellerHeartbeat=setInterval(pulse,60000);
  }
  // La présence passe hors ligne lorsque l'onglet est masqué, puis revient
  // en ligne au retour au premier plan. Le délai de 3 minutes reste le filet
  // de sécurité si le navigateur ferme brutalement la page.
  document.addEventListener('visibilitychange',()=>{
    if(!sellerHeartbeat)return;
    const activeOrgId=organization&&organization.id;
    if(!activeOrgId||!krediUser)return;
    if(document.visibilityState==='visible')sendSellerHeartbeat(activeOrgId);
    else setSellerPresence(activeOrgId,false);
  });

  async function callComptivaTaskFunction(name,data){
    const token=await krediUser.getIdToken();
    const firebaseApp=window.firebase&&firebase.apps&&firebase.apps[0];
    const projectId=firebaseApp&&firebaseApp.options&&firebaseApp.options.projectId;
    if(!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId||''))
      throw new Error('Projet Firebase non configuré pour les services patron/vendeur.');
    const functionsUrl='https://europe-west9-'+projectId+'.cloudfunctions.net/'+name;
    const response=await fetch(functionsUrl,{
      method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},
      body:JSON.stringify({data})
    });
    const payload=await response.json();
    if(!response.ok||payload.error)throw new Error(payload.error?.message||'Service de commandes indisponible.');
    return payload.result||{};
  }
  const operationId=prefix=>prefix+'_'+Date.now()+'_'+Math.random().toString(36).slice(2,10);
  function pendingOperation(buttonId,prefix,payload){const b=$(buttonId),signature=JSON.stringify(payload);if(!b)return {id:operationId(prefix),button:null};const storageKey='comptiva_pending_operation_v1_'+(organization&&organization.id||'unknown')+'_'+(krediUser&&krediUser.uid||'unknown')+'_'+buttonId;let saved=null;try{const raw=window.localStorage.getItem(storageKey);if(raw)saved=JSON.parse(raw);}catch(e){}if(saved&&saved.signature!==signature)return {error:'Une tentative précédente est encore en attente. Rétablissez exactement les mêmes valeurs avant de réessayer afin d’éviter un doublon.',button:b};if(b.dataset.operationId&&b.dataset.operationPayload!==signature)return {error:'Une tentative précédente est encore en attente. Rétablissez exactement les mêmes valeurs avant de réessayer afin d’éviter un doublon.',button:b};if(!b.dataset.operationId){b.dataset.operationId=saved&&saved.id?saved.id:operationId(prefix);b.dataset.operationPayload=signature;b.dataset.operationStorageKey=storageKey;if(!saved){try{window.localStorage.setItem(storageKey,JSON.stringify({id:b.dataset.operationId,signature}));}catch(e){}}}return {id:b.dataset.operationId,button:b};}
  function finishOperation(button,success){if(!button)return;button.disabled=false;if(success){try{if(button.dataset.operationStorageKey)window.localStorage.removeItem(button.dataset.operationStorageKey);}catch(e){}delete button.dataset.operationId;delete button.dataset.operationPayload;delete button.dataset.operationStorageKey;}}
  window.comptivaLoadTransferProducts=async function(){
    const select=$('multiStoreTransferProduct'),storeId=$('multiStoreTransferFrom')?.value;
    if(!select)return;
    select.innerHTML='<option value="">Chargement des produits…</option>';
    if(!storeId){select.innerHTML='<option value="">Choisir d’abord le magasin source</option>';return;}
    try{
      const result=await callComptivaTaskFunction('getStoreTransferProducts',{orgId:organization.id,storeId});
      const products=result.products||[];
      select.innerHTML='<option value="">Choisir un produit</option>'+products.map(p=>
        '<option value="'+esc(p.productId)+'">'+esc(p.name)+(p.sku?' · '+esc(p.sku):'')+' · Stock : '+esc(String(p.quantity))+'</option>'
      ).join('');
      if(result.truncated)status('Catalogue limité aux 200 premiers produits. Affinez le catalogue du magasin source.',true);
      else if(!products.length)status('Aucun produit transférable dans ce magasin.',true);
    }catch(error){
      select.innerHTML='<option value="">Catalogue indisponible</option>';
      status('Impossible de charger les produits : '+(error.message||error),true);
    }
  };
  window.comptivaUpdateSharedRepaymentCurrency=function(prefix){
    const p=prefix==='multiStoreSeller'?'multiStoreSeller':'multiStore';
    const select=$(p+'RepaymentDebtId'),option=select&&select.options[select.selectedIndex],code=option?.dataset?.currency||'GNF';
    const label=document.querySelector('label[for="'+p+'RepaymentAmount"]');
    if(label)label.textContent='Montant ('+currencyLabel(code)+')';
  };
  window.comptivaLoadOpenDebts=async function(prefix){
    const p=prefix==='multiStoreSeller'?'multiStoreSeller':'multiStore';
    const select=$(p+'RepaymentDebtId');
    const debtStoreId=$(p+'RepaymentDebtStore')?.value;
    if(!select)return;
    select.innerHTML='<option value="">Chargement des dettes…</option>';
    if(!debtStoreId){select.innerHTML='<option value="">Choisir d’abord le magasin de la dette</option>';return;}
    try{
      const result=await callComptivaTaskFunction('getStoreOpenDebts',{orgId:organization.id,storeId:debtStoreId});
      const debts=result.debts||[];
      select.innerHTML='<option value="">Choisir une dette</option>'+debts.map(debt=>
        '<option value="'+esc(debt.debtId)+'" data-currency="'+esc(debt.currency||'GNF')+'">'+esc(debt.clientId)+' · Reste : '+esc(formatMoney(Number(debt.remaining),debt.currency||'GNF'))+'</option>'
      ).join('');
      if(result.truncated)status('Liste limitée aux 200 premières dettes de ce magasin.',true);
      else if(!debts.length)status('Aucune dette ouverte dans ce magasin.',true);
    }catch(error){
      select.innerHTML='<option value="">Dettes indisponibles</option>';
      status('Impossible de charger les dettes : '+(error.message||error),true);
    }
  };
  window.comptivaLoadIncomingTransfers=async function(){
    const select=$('multiStoreReceiveTransferId');
    const storeId=$('multiStoreSellerReceiveStore')?.value;
    if(!select)return;
    select.innerHTML='<option value="">Chargement des transferts…</option>';
    if(!storeId){select.innerHTML='<option value="">Choisir d’abord le magasin destinataire</option>';return;}
    try{
      const result=await callComptivaTaskFunction('getStoreIncomingTransfers',{orgId:organization.id,storeId});
      const transfers=result.transfers||[];
      select.innerHTML='<option value="">Choisir un transfert</option>'+transfers.map(transfer=>{
        const remaining=Math.max(0,Number(transfer.quantity)-Number(transfer.accountedQuantity||0));
        return '<option value="'+esc(transfer.transferId)+'">'+esc(transfer.productName)+' · '+esc(String(remaining))+' à réceptionner · Réf. '+esc(transfer.transferId)+'</option>';
      }).join('');
      if(result.truncated)status('Liste limitée aux 100 premiers transferts entrants.',true);
      else if(!transfers.length)status('Aucun transfert en attente pour ce magasin.',true);
    }catch(error){
      select.innerHTML='<option value="">Transferts indisponibles</option>';
      status('Impossible de charger les transferts : '+(error.message||error),true);
    }
  };
  window.comptivaCreateAndDispatchTransfer=async function(){
    if(!ready()||!owner())return status('Seul le patron peut expédier un transfert.',true);
    const fromStoreId=$('multiStoreTransferFrom')?.value,toStoreId=$('multiStoreTransferTo')?.value,productId=$('multiStoreTransferProduct')?.value,qty=Number($('multiStoreTransferQuantity')?.value);
    if(!fromStoreId||!toStoreId||fromStoreId===toStoreId||!productId||!Number.isFinite(qty)||qty<=0)return status('Vérifiez magasins, produit et quantité.',true);
    const pending=pendingOperation('multiStoreTransferButton','transfer',{fromStoreId,toStoreId,productId,quantity:qty});if(pending.error)return status(pending.error,true);const transferId=pending.id,idempotencyKey=transferId+'_key';if(pending.button)pending.button.disabled=true;
    let success=false;
    try{try{await callComptivaTaskFunction('createStockTransfer',{orgId:organization.id,transferId,idempotencyKey,fromStoreId,toStoreId,productId,quantity:qty});}catch(createError){if(!String(createError.message||createError).includes('existe déjà'))throw createError;}await callComptivaTaskFunction('dispatchStockTransfer',{orgId:organization.id,fromStoreId,transferId,idempotencyKey});$('multiStoreTransferProduct').value='';$('multiStoreTransferQuantity').value='';$('multiStoreTransferReference').textContent=transferId;status('Transfert expédié. Référence à transmettre : '+transferId);success=true;}
    catch(e){status('Transfert non confirmé : '+(e.message||e),true);}finally{finishOperation(pending.button,success);}
  };
  window.comptivaReceiveStockTransfer=async function(){
    if(!ready()||!organization)return status('Connexion requise.',true);
    const transferId=$('multiStoreReceiveTransferId')?.value.trim(),acceptedQuantity=Number($('multiStoreAcceptedQuantity')?.value),refusedQuantity=Number($('multiStoreRefusedQuantity')?.value||0),damagedQuantity=Number($('multiStoreDamagedQuantity')?.value||0);
    if(!transferId||![acceptedQuantity,refusedQuantity,damagedQuantity].every(v=>Number.isFinite(v)&&v>=0)||acceptedQuantity+refusedQuantity+damagedQuantity<=0)return status('Référence et quantités invalides.',true);
    const pending=pendingOperation('multiStoreReceiveButton','receipt',{transferId,acceptedQuantity,refusedQuantity,damagedQuantity});if(pending.error)return status(pending.error,true);if(pending.button)pending.button.disabled=true;let success=false;
    try{await callComptivaTaskFunction('receiveStockTransfer',{orgId:organization.id,toStoreId:$('multiStoreSellerReceiveStore')?.value,transferId,idempotencyKey:pending.id,acceptedQuantity,refusedQuantity,damagedQuantity});$('multiStoreReceiveTransferId').value='';status('Réception enregistrée. Seules les unités acceptées entrent en stock.');success=true;}
    catch(e){status('Réception refusée : '+(e.message||e),true);}finally{finishOperation(pending.button,success);}
  };
  window.comptivaRecordSharedRepayment=async function(){
    if(!ready()||!organization)return status('Connexion requise.',true);
    const p=owner()?'multiStore':'multiStoreSeller',storeId=$(p+'RepaymentStore')?.value,debtStoreId=$(p+'RepaymentDebtStore')?.value,debtSelect=$(p+'RepaymentDebtId'),debtId=debtSelect?.value.trim(),currency=debtSelect?.options[debtSelect.selectedIndex]?.dataset?.currency||'GNF',amount=Number($(p+'RepaymentAmount')?.value),method=$(p+'RepaymentMethod')?.value;
    if(!storeId||!debtStoreId||!debtId||!Number.isSafeInteger(amount)||amount<=0)return status('Vérifiez les magasins, la dette et le montant entier dans la devise de cette dette.',true);
    const buttonId=owner()?'multiStoreRepaymentButton':'multiStoreSellerRepaymentButton',pending=pendingOperation(buttonId,'payment',{storeId,debtStoreId,debtId,amount,method,currency});if(pending.error)return status(pending.error,true);if(pending.button)pending.button.disabled=true;let success=false;
    try{await callComptivaTaskFunction('recordSharedDebtPayment',{orgId:organization.id,storeId,debtStoreId,debtId,paymentId:pending.id,idempotencyKey:pending.id+'_key',amount,method,currency});$(p+'RepaymentDebtId').value='';$(p+'RepaymentAmount').value='';status('Remboursement de '+formatMoney(amount,currency)+' enregistré. Dette d’origine mise à jour.');if(owner())await window.comptivaLoadPatronDashboard();success=true;}
    catch(e){status('Remboursement refusé : '+(e.message||e),true);}finally{finishOperation(pending.button,success);}
  };
  window.comptivaCreatePatronTask=async function(){
    if(!ready()||!owner())return status('Seul le patron connecté peut attribuer une commande.',true);
    const storeId=$('multiStoreTaskStore')?.value,assignedSellerUid=$('multiStoreTaskSeller')?.value;
    const title=$('multiStoreTaskTitle')?.value.trim(),description=$('multiStoreTaskDescription')?.value.trim()||'';
    if(!storeId||!assignedSellerUid||!title)return status('Choisissez un magasin, un vendeur actif et indiquez la tâche.',true);
    const orderId='task_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    const idempotencyKey='create_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    try{
      await callComptivaTaskFunction('createPatronTask',{orgId:organization.id,orderId,idempotencyKey,storeId,assignedSellerUid,title,description});
      $('multiStoreTaskTitle').value='';$('multiStoreTaskDescription').value='';
      status('Commande attribuée. Le vendeur la verra dans son espace après actualisation.');
      await window.comptivaLoadPatronDashboard();
    }catch(error){status('Commande non créée : '+(error.message||error),true);}
  };
  window.comptivaLoadSellerPatronTasks=async function(orgId){
    const node=$('multiStoreSellerTasks');if(!node)return;
    node.textContent='Chargement des commandes…';
    try{
      const result=await callComptivaTaskFunction('getSellerPatronTasks',{orgId});
      const tasks=result.orders||[];
      node.innerHTML=(result.ordersTruncated?'<div class="notice">Au moins 100 commandes correspondent à cette liste. Certaines peuvent ne pas être affichées ; actualisez ou consultez le patron.</div>':'')+(tasks.length?tasks.map(o=>{
        const actions=o.status==='assigned'
          ?'<button class="soft" type="button" onclick="comptivaTransitionSellerTask(\''+esc(o.id)+'\',\'accepted\')">Accepter</button> <button class="soft" type="button" onclick="comptivaTransitionSellerTask(\''+esc(o.id)+'\',\'refused\')">Refuser</button>'
          :o.status==='accepted'?'<button class="soft" type="button" onclick="comptivaTransitionSellerTask(\''+esc(o.id)+'\',\'in_progress\')">Commencer</button>'
          :o.status==='in_progress'?'<button class="soft" type="button" onclick="comptivaTransitionSellerTask(\''+esc(o.id)+'\',\'completed\')">Terminer</button>':'';
        return '<div class="card" style="margin:8px 0"><b>'+esc(o.title||o.id)+'</b><div>'+esc(o.description||'')+'</div><div class="footer">Statut : '+esc(o.status)+' · Magasin : '+esc((stores.find(s=>s.id===o.storeId)||{}).name||o.storeId)+'</div><div class="formactions">'+actions+'</div></div>';
      }).join(''):'<div class="empty">Aucune commande en attente du patron.</div>');
    }catch(error){node.textContent='Commandes indisponibles : '+(error.message||error);}
  };
  window.comptivaTransitionSellerTask=async function(orderId,nextStatus){
    if(!ready()||!organization||!orderId)return;
    let reason='';
    if(nextStatus==='refused'){reason=window.prompt('Motif du refus (obligatoire) :')||'';if(reason.trim().length<3)return status('Indiquez un motif de refus d’au moins trois caractères.',true);}
    try{
      await callComptivaTaskFunction('transitionPatronTask',{
        orgId:organization.id,orderId,transitionId:'evt_'+Date.now()+'_'+Math.random().toString(36).slice(2,8),
        idempotencyKey:'idem_'+Date.now()+'_'+Math.random().toString(36).slice(2,8),status:nextStatus,reason
      });
      await window.comptivaLoadSellerPatronTasks(organization.id);
      status('Commande mise à jour.');
    }catch(error){status('Transition refusée : '+(error.message||error),true);}
  };
  window.comptivaCancelPatronTask=async function(orderId){
    if(!ready()||!owner()||!orderId)return;
    const reason=window.prompt('Motif de l’annulation (3 caractères minimum) :')||'';
    if(reason.trim().length<3)return status('Indiquez un motif d’annulation d’au moins trois caractères.',true);
    if(!window.confirm('Confirmer l’annulation de cette commande ? Cette action sera conservée dans l’historique.'))return;
    try{
      await callComptivaTaskFunction('transitionPatronTask',{
        orgId:organization.id,orderId,transitionId:'evt_'+Date.now()+'_'+Math.random().toString(36).slice(2,8),
        idempotencyKey:'idem_'+Date.now()+'_'+Math.random().toString(36).slice(2,8),status:'cancelled',reason
      });
      status('Commande annulée et historique mis à jour.');
      await window.comptivaLoadPatronDashboard();
    }catch(error){status('Annulation refusée : '+(error.message||error),true);}
  };
  window.comptivaPreviewLegacyMigration=async function(){
    const node=$('multiStoreDashboardStatus');
    if(!ready()||!owner()||!organization?.id)return status('Seul le patron connecté peut vérifier les données historiques.',true);
    if(node)node.textContent='Vérification en lecture seule des données historiques…';
    try{
      const selectedId=$('multiStoreMigrationTarget')?.value;
      const target=stores.find(s=>s.id===selectedId&&s.status==='active')||stores.find(s=>s.status==='active')||stores[0];
      if(!target)throw new Error('Aucun magasin actif disponible pour préparer la migration.');
      const result=await callComptivaTaskFunction('previewLegacyDataMigration',{orgId:organization.id,storeId:target.id});
      const counts=Object.entries(result.tables||{}).map(([name,value])=>name+': '+value.count+' ligne(s), '+value.collisions+' conflit(s), '+value.invalidRows+' ligne(s) invalide(s)').join(' · ');
      const profileSummary=result.profile?.present?'Profil commerce : présent'+(result.profile.collision?' (conflit de destination)':' (sera copié)'):'Profil commerce : absent';
      const blockers=(result.blockers||[]).join(' · ');
      if(node)node.textContent=(result.status==='preview_ready'?'Prévisualisation prête — aucune donnée déplacée. ':'Vérification bloquée — aucune donnée déplacée. ')+(counts||'Aucune ancienne table détectée.')+' '+profileSummary+(blockers?' Blocages : '+blockers:'');
    }catch(error){if(node)node.textContent='Prévisualisation impossible : '+(error.message||error);}
  };
  window.comptivaRunLegacyMigration=async function(){
    if(!ready()||!owner()||!organization?.id)return status('Seul le patron connecté peut lancer la migration.',true);
    const targetId=$('multiStoreMigrationTarget')?.value;
    if(!targetId)return status('Choisissez le magasin qui recevra les données historiques.',true);
    const target=stores.find(s=>s.id===targetId&&s.status==='active');
    if(!target)return status('Le magasin cible n’est pas actif.',true);
    if(!window.confirm('Confirmez-vous la copie des données historiques vers « '+(target.name||target.id)+' » ? Les données d’origine seront conservées.'))return;
    const node=$('multiStoreDashboardStatus');
    if(node)node.textContent='Migration en cours : copie sécurisée du prochain lot…';
    try{
      const result=await callComptivaTaskFunction('migrateLegacyData',{orgId:organization.id,storeId:target.id,confirm:true});
      if(window.comptivaLoadPatronDashboard)await window.comptivaLoadPatronDashboard();
      if(node)node.textContent=result.status==='completed'
        ?'Migration terminée : '+result.migrated+' ligne(s) copiée(s). Les données historiques d’origine sont conservées.'
        :'Migration en cours : '+result.migrated+' / '+result.total+' ligne(s) copiée(s). Appuyez de nouveau sur « Démarrer / reprendre la migration » pour poursuivre.';
    }catch(error){if(node)node.textContent='Migration interrompue sans écrasement : '+(error.message||error)+'. Vous pouvez corriger le problème puis relancer la vérification.';}
  };
  window.comptivaLoadPatronDashboard=async function(){
    const statusNode=$('multiStoreDashboardStatus'), output=$('multiStoreDashboard');
    if(!ready()||!owner()){if(statusNode)statusNode.textContent='Accès réservé au patron connecté.';return;}
    if(statusNode)statusNode.textContent='Chargement des indicateurs sécurisés…';
    try{
      const token=await krediUser.getIdToken();
      const response=await fetch('https://europe-west9-comptiva-6c3cb.cloudfunctions.net/getPatronDashboard',{
        method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},
        body:JSON.stringify({data:{orgId:organization.id}})
      });
      const payload=await response.json();
      if(!response.ok||payload.error)throw new Error(payload.error?.message||'Service de tableau de bord indisponible.');
      const totals=payload.result?.totals;
      const rows=payload.result?.stores||[];
      if(!totals)throw new Error('Réponse du tableau de bord incomplète.');
      const cards=[
        ['Ventes',String(totals.salesCount),'Opérations enregistrées'],
        ['Chiffre des ventes',formatCurrencyTotals(totals.salesTotalsByCurrency||{GNF:totals.salesTotal||0}),'Tous les magasins'],
        ['Dettes restantes',formatCurrencyTotals(totals.debtRemainingByCurrency||{GNF:totals.debtRemaining||0}),String(totals.debtCount)+' dettes'],
        ['Remboursements',formatCurrencyTotals(totals.repaymentsTotalsByCurrency||{GNF:totals.repaymentsTotal||0}),'Paiements enregistrés'],
        ['Achats',formatCurrencyTotals(totals.purchasesTotalsByCurrency||{GNF:totals.purchasesTotal||0}),'Réceptions fournisseurs confirmées'],
        ['Produits',String(totals.productCount),'Tous les magasins'],
        ['Alertes stock',String(totals.lowStockCount),'Stocks faibles ou épuisés'],
        ['Vendeurs en ligne',String(payload.result?.sellerTotals?.online||0),
          String(payload.result?.sellerTotals?.active||0)+' vendeurs actifs']
      ];
      if(output)output.innerHTML=cards.map(c=>'<div class="card"><div class="stat-label">'+esc(c[0])+'</div><div class="stat-number">'+esc(c[1])+'</div><div class="footer">'+esc(c[2])+'</div></div>').join('');
      const migration=payload.result?.migration;
      if(statusNode)statusNode.textContent=(migration?.status==='legacy_data_pending'
        ? 'ATTENTION — données historiques non migrées : les totaux affichés ne couvrent que les magasins déjà raccordés. '+(migration.message||'')
        : 'Données du serveur reçues. ')+(payload.result?.metricsTruncated?' ATTENTION — indicateurs partiels : une rubrique contient au moins 1 000 enregistrements. ':'')+(payload.result?.sellersTruncated?' ATTENTION — au moins 500 vendeurs/invitations : la liste peut être incomplète. ':'')+(payload.result?.ordersTruncated?' ATTENTION — au moins 100 commandes : la liste peut être incomplète. ':'')+(payload.result?.totals?.invalidCurrencyCount?' ATTENTION — '+payload.result.totals.invalidCurrencyCount+' opération(s) portent une devise inconnue et sont exclues des totaux. ':'')+ 'Dernière actualisation : '+new Date(payload.result.generatedAt).toLocaleString('fr-FR');
      const list=$('multiStoreDashboardStores');
      if(list)list.innerHTML=rows.length?rows.map(s=>'<tr><td>'+esc(s.name)+'<div class="footer">'+esc(s.currencyMode||'GNF_ONLY')+'</div></td><td>'+esc(formatCurrencyTotals(s.salesTotalsByCurrency||{GNF:s.salesTotal||0}))+'</td><td>'+esc(formatCurrencyTotals(s.debtRemainingByCurrency||{GNF:s.debtRemaining||0}))+'</td><td>'+esc(formatCurrencyTotals(s.repaymentsTotalsByCurrency||{GNF:s.repaymentsTotal||0}))+'</td><td>'+esc(formatCurrencyTotals(s.purchasesTotalsByCurrency||{GNF:s.purchasesTotal||0}))+'</td><td>'+esc(s.lowStockCount)+'</td></tr>').join(''):'<tr><td colspan="6" class="empty">Aucune donnée de magasin migrée pour le moment.</td></tr>';
      const taskNode=$('multiStorePatronTasks');
      const tasks=payload.result?.orders||[];
      const sellerNames=new Map((payload.result?.sellers||[]).map(v=>[v.uid,[v.firstName,v.lastName].filter(Boolean).join(' ')]));
      if(taskNode)taskNode.innerHTML=tasks.length?'<table><thead><tr><th>Commande et historique</th><th>Magasin</th><th>Vendeur</th><th>Statut</th><th>Mise à jour / action</th></tr></thead><tbody>'+tasks.map(o=>{const history=Array.isArray(o.history)?o.history:[];const historyHtml=history.length?'<details><summary>Historique ('+history.length+')</summary>'+history.map(e=>'<div class="footer">'+esc(e.fromStatus||'Création')+' → '+esc(e.toStatus)+' · '+esc(e.createdAt?new Date(e.createdAt).toLocaleString('fr-FR'):'date inconnue')+(e.reason?' · Motif : '+esc(e.reason):'')+'</div>').join('')+'</details>':'<div class="footer">Aucune transition enregistrée.</div>';const canCancel=['assigned','accepted','refused','in_progress'].includes(o.status);const cancel=canCancel?'<button class="soft" type="button" onclick="comptivaCancelPatronTask(\''+esc(o.id)+'\')">Annuler</button>':'';return '<tr><td>'+esc(o.title||o.id)+'<div class="footer">'+esc(o.description||'')+'</div>'+historyHtml+'</td><td>'+esc((stores.find(v=>v.id===o.storeId)||{}).name||o.storeId)+'</td><td>'+esc(sellerNames.get(o.assignedSellerUid)||o.assignedSellerUid)+'</td><td>'+esc(o.status)+(o.cancellationReason?'<div class="footer">Motif : '+esc(o.cancellationReason)+'</div>':'')+'</td><td>'+esc(o.updatedAt?new Date(o.updatedAt).toLocaleString('fr-FR'):'—')+'<div class="formactions">'+cancel+'</div></td></tr>';}).join('')+'</tbody></table>':'<div class="empty">Aucune commande patron-vendeur enregistrée.</div>';
      const supplierOrders=payload.result?.supplierOrders||[];
      window.comptivaSupplierOrders=supplierOrders;
      const supplierNode=$('multiStoreSupplierOrders');
      if(supplierNode)supplierNode.innerHTML=supplierOrders.length?'<table><thead><tr><th>Commande / fournisseur</th><th>Magasin</th><th>Articles reçus</th><th>Statut</th><th>Actions</th></tr></thead><tbody>'+supplierOrders.map(o=>{
        const lines=Array.isArray(o.lines)?o.lines:[];
        const lineText=lines.map(line=>esc(line.productName)+' · '+esc(line.receivedQuantity)+' / '+esc(line.quantity)+' · '+esc(formatMoney(line.unitCost,o.currency||'GNF'))+' / unité').join('<br>');
        let actions='';
        if(o.status==='submitted')actions='<button class="soft" type="button" onclick="comptivaTransitionSupplierOrder(\''+esc(o.id)+'\',\''+esc(o.storeId)+'\',\'supplier_accepted\')">Acceptée</button> <button class="soft" type="button" onclick="comptivaTransitionSupplierOrder(\''+esc(o.id)+'\',\''+esc(o.storeId)+'\',\'supplier_refused\')">Refusée</button>';
        else if(o.status==='supplier_refused')actions='<button class="soft" type="button" onclick="comptivaTransitionSupplierOrder(\''+esc(o.id)+'\',\''+esc(o.storeId)+'\',\'submitted\')">Renvoyer</button>';
        else if(['supplier_accepted','partially_received'].includes(o.status))actions='<button class="soft" type="button" onclick="comptivaReceiveSupplierOrder(\''+esc(o.id)+'\',\''+esc(o.storeId)+'\')">Enregistrer une réception</button>';
        return '<tr><td><b>'+esc(o.supplierName||'Fournisseur')+'</b><div class="footer">'+esc(o.id)+'</div>'+lineText+'</td><td>'+esc((stores.find(v=>v.id===o.storeId)||{}).name||o.storeId)+'</td><td>'+lines.length+' ligne(s)</td><td>'+esc(o.status)+'</td><td>'+actions+'</td></tr>';
      }).join('')+'</tbody></table>':'<div class="empty">Aucune commande fournisseur enregistrée.</div>';
      if(payload.result?.supplierOrdersTruncated&&supplierNode)supplierNode.insertAdjacentHTML('afterbegin','<div class="notice">Au moins 100 commandes fournisseurs : la liste peut être incomplète.</div>');
    }catch(error){if(statusNode)statusNode.textContent='Tableau de bord non activé : '+(error.message||error);}
  };


  let supplierProducts=[];
  window.comptivaUpdateSupplierCurrency=function(targetRow=null){
    const code=$('multiStoreSupplierCurrency')?.value||'GNF';
    const rows=targetRow?[targetRow]:Array.from(document.querySelectorAll('#multiStoreSupplierLines [data-supplier-line]'));
    rows.forEach(row=>{
      const productId=row.querySelector('[data-product]')?.value,product=supplierProducts.find(p=>p.productId===productId);
      const label=row.querySelector('[data-cost-label]'),input=row.querySelector('[data-cost]');
      if(label)label.textContent='Coût unitaire ('+currencyLabel(code)+')';
      if(input)input.value=product&&Number.isSafeInteger(product.purchasePrices?.[code])?product.purchasePrices[code]:'';
    });
  };
  window.comptivaLoadSupplierProducts=async function(){
    const storeId=$('multiStoreSupplierStore')?.value, node=$('multiStoreSupplierLines');
    if(!node)return;
    supplierProducts=[];
    if(!storeId){node.innerHTML='<div class="empty">Choisissez un magasin pour charger ses produits.</div>';return;}
    node.textContent='Chargement des produits…';
    try{
      const result=await callComptivaTaskFunction('getStoreTransferProducts',{orgId:organization.id,storeId});
      supplierProducts=Array.isArray(result.products)?result.products:[];
      updateSaleCurrencyOptions('multiStoreSupplierCurrency',result.acceptedCurrencies,result.primaryCurrency);
      node.innerHTML='';
      window.comptivaAddSupplierLine();
      window.comptivaUpdateSupplierCurrency();
      if(!supplierProducts.length)node.innerHTML='<div class="empty">Aucun produit disponible dans ce magasin.</div>';
    }catch(error){node.textContent='Catalogue indisponible : '+(error.message||error);}
  };
  window.comptivaAddSupplierLine=function(){
    const node=$('multiStoreSupplierLines');if(!node)return;
    if(node.querySelectorAll('[data-supplier-line]').length>=50)return status('Maximum de 50 lignes par commande.',true);
    const row=document.createElement('div');row.dataset.supplierLine='1';row.className='formgrid';
    const options='<option value="">Choisir un produit</option>'+supplierProducts.map(p=>'<option value="'+esc(p.productId)+'">'+esc(p.name)+' · stock '+esc(p.quantity)+'</option>').join('');
    const code=$('multiStoreSupplierCurrency')?.value||'GNF';
    row.innerHTML='<div class="field"><label>Produit</label><select data-product>'+options+'</select></div><div class="field"><label>Quantité commandée</label><input data-quantity type="number" min="0.01" step="0.01" value="1"></div><div class="field"><label data-cost-label>Coût unitaire ('+currencyLabel(code)+')</label><input data-cost type="number" min="1" step="1"></div><div class="field"><button class="soft" type="button" data-remove>Retirer</button></div>';
    row.querySelector('[data-remove]').addEventListener('click',()=>row.remove());
    row.querySelector('[data-product]').addEventListener('change',()=>window.comptivaUpdateSupplierCurrency(row));
    node.appendChild(row);
  };
  window.comptivaCreateSupplierOrder=async function(){
    if(!ready()||!owner())return status('Seul le patron connecté peut créer une commande fournisseur.',true);
    const storeId=$('multiStoreSupplierStore')?.value,supplierName=$('multiStoreSupplierName')?.value.trim(),currency=$('multiStoreSupplierCurrency')?.value||'GNF';
    const supplierPhone=$('multiStoreSupplierPhone')?.value.trim()||'',notes=$('multiStoreSupplierNotes')?.value.trim()||'';
    const rows=Array.from($('multiStoreSupplierLines')?.querySelectorAll('[data-supplier-line]')||[]);
    const lines=rows.map(row=>({productId:row.querySelector('[data-product]')?.value,
      quantity:Number(row.querySelector('[data-quantity]')?.value),unitCost:Number(row.querySelector('[data-cost]')?.value)}));
    if(!storeId||!supplierName||!lines.length||lines.some(x=>!x.productId||!Number.isFinite(x.quantity)||x.quantity<=0||Math.round(x.quantity*100)!==x.quantity*100||!Number.isSafeInteger(x.unitCost)||x.unitCost<=0))
      return status('Renseignez le magasin, le fournisseur et chaque produit, quantité et coût unitaire dans la devise choisie.',true);
    const ids=lines.map(x=>x.productId);if(new Set(ids).size!==ids.length)return status('Chaque produit doit apparaître une seule fois dans la commande.',true);
    const orderId='supplier_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    const idempotencyKey='supplier_create_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    const button=$('multiStoreSupplierCreateButton');if(button)button.disabled=true;
    try{
      await callComptivaTaskFunction('createSupplierOrder',{orgId:organization.id,storeId,orderId,idempotencyKey,supplierName,supplierPhone,notes,lines,currency});
      $('multiStoreSupplierName').value='';$('multiStoreSupplierPhone').value='';$('multiStoreSupplierNotes').value='';
      if($('multiStoreSupplierLines'))$('multiStoreSupplierLines').innerHTML='';
      window.comptivaAddSupplierLine();
      const node=$('multiStoreSupplierStatus');if(node)node.textContent='Commande créée et enregistrée dans Firebase. Référence : '+orderId;
      await window.comptivaLoadPatronDashboard();
    }catch(error){const node=$('multiStoreSupplierStatus');if(node)node.textContent='Commande non confirmée : '+(error.message||error);}
    finally{if(button)button.disabled=false;}
  };
  window.comptivaTransitionSupplierOrder=async function(orderId,storeId,nextStatus){
    if(!ready()||!owner())return;
    let reason='';
    if(nextStatus==='supplier_refused'){reason=window.prompt('Motif du refus du fournisseur (obligatoire) :')||'';if(reason.trim().length<3)return;}
    const transitionId='supplier_evt_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    const idempotencyKey='supplier_transition_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    try{
      await callComptivaTaskFunction('transitionSupplierOrder',{orgId:organization.id,storeId,orderId,transitionId,idempotencyKey,status:nextStatus,reason});
      await window.comptivaLoadPatronDashboard();
    }catch(error){const node=$('multiStoreSupplierStatus');if(node)node.textContent='Réponse fournisseur non enregistrée : '+(error.message||error);}
  };
  window.comptivaReceiveSupplierOrder=async function(orderId,storeId){
    if(!ready()||!owner())return;
    const order=(window.comptivaSupplierOrders||[]).find(item=>item.id===orderId);
    if(!order)return;
    const receivedLines=[];
    for(const line of (order.lines||[])){
      const remaining=Number(line.quantity)-Number(line.receivedQuantity||0);
      if(remaining<=0)continue;
      const answer=window.prompt('Quantité reçue pour '+line.productName+' (reste '+remaining+') :',''+remaining);
      if(answer===null)continue;
      const qty=Number(answer);
      if(!Number.isFinite(qty)||qty<=0||Math.round(qty*100)!==qty*100||qty>remaining)
        return status('Quantité reçue invalide ou supérieure au restant.',true);
      receivedLines.push({productId:line.productId,quantity:qty});
    }
    if(!receivedLines.length)return;
    const signature=JSON.stringify({storeId,orderId,receivedLines});
    const storageKey='comptiva_supplier_receipt_v1_'+organization.id+'_'+(krediUser&&krediUser.uid||'unknown')+'_'+orderId;
    let saved=null;
    try{const raw=window.localStorage.getItem(storageKey);if(raw)saved=JSON.parse(raw);}catch(error){}
    if(saved&&saved.signature!==signature){
      const node=$('multiStoreSupplierStatus');if(node)node.textContent='Une tentative de réception précédente reste en attente. Recommencez avec exactement les mêmes quantités pour confirmer sans doublon.';
      return;
    }
    const receiptId=saved&&saved.receiptId?saved.receiptId:'supplier_receipt_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    const idempotencyKey=saved&&saved.idempotencyKey?saved.idempotencyKey:'supplier_receipt_key_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    if(!saved){try{window.localStorage.setItem(storageKey,JSON.stringify({signature,receiptId,idempotencyKey}));}catch(error){}}
    try{
      const result=await callComptivaTaskFunction('receiveSupplierOrder',{orgId:organization.id,storeId,orderId,receiptId,idempotencyKey,receivedLines});
      try{window.localStorage.removeItem(storageKey);}catch(error){}
      const node=$('multiStoreSupplierStatus');if(node)node.textContent=(result.alreadyApplied?'Réception déjà confirmée : aucune nouvelle quantité ajoutée.':'Réception enregistrée.')+' Stock actualisé par transaction Firebase · statut : '+result.status+'.';
      await window.comptivaLoadPatronDashboard();
    }catch(error){const node=$('multiStoreSupplierStatus');if(node)node.textContent='Réception non confirmée. Gardez les mêmes quantités et réessayez pour éviter un doublon : '+(error.message||error);}
  };

  window.comptivaUpdatePrimaryCurrencyChoices=function(){
    const mode=$('multiStoreCurrencyMode')?.value,select=$('multiStorePrimaryCurrency');
    if(!select)return;
    const allowed=mode==='GNF_ONLY'?['GNF']:(mode==='XOF_ONLY'?['XOF']:['GNF','XOF']);
    const previous=select.value;
    select.innerHTML=allowed.map(code=>'<option value="'+code+'">'+(code==='XOF'?'FCFA — Franc CFA d’Afrique de l’Ouest':'GNF — Franc guinéen')+'</option>').join('');
    select.value=allowed.includes(previous)?previous:allowed[0];
  };
  window.comptivaLoadStoreCurrencySettings=function(){
    const storeId=$('multiStoreCurrencyStore')?.value,store=stores.find(s=>s.id===storeId);
    if(!store)return;
    const mode=$('multiStoreCurrencyMode'),primary=$('multiStorePrimaryCurrency');
    if(mode)mode.value=['GNF_ONLY','XOF_ONLY','GNF_AND_XOF'].includes(store.currencyMode)?store.currencyMode:'GNF_ONLY';
    window.comptivaUpdatePrimaryCurrencyChoices();
    if(primary)primary.value=store.primaryCurrency||'GNF';
    window.comptivaUpdatePrimaryCurrencyChoices();
    const statusNode=$('multiStoreCurrencyStatus');
    if(statusNode)statusNode.textContent='Configuration actuelle : '+(store.currencyMode||'GNF_ONLY')+' · devise principale : '+(store.primaryCurrency||'GNF')+'.';
  };
  let storePriceProducts=[];
  window.comptivaLoadStoreProductPrices=async function(){
    const storeId=$('multiStoreProductPriceStore')?.value,productSelect=$('multiStoreProductPriceProduct'),statusNode=$('multiStoreProductPriceStatus');
    storePriceProducts=[];
    if(!storeId||!productSelect)return;
    if(statusNode)statusNode.textContent='Chargement des produits et de leurs prix…';
    productSelect.innerHTML='<option value="">Chargement…</option>';
    try{
      const result=await callComptivaTaskFunction('getStoreTransferProducts',{orgId:organization.id,storeId});
      storePriceProducts=Array.isArray(result.products)?result.products:[];
      productSelect.innerHTML='<option value="">Choisir un produit</option>'+storePriceProducts.map(p=>'<option value="'+esc(p.productId)+'">'+esc(p.name||p.productId)+'</option>').join('');
      window.comptivaLoadProductPriceFields();
      if(statusNode)statusNode.textContent=storePriceProducts.length+' produit(s) chargés. Les champs vides signifient qu’aucun prix n’est configuré dans cette devise.';
    }catch(error){productSelect.innerHTML='<option value="">Catalogue indisponible</option>';if(statusNode)statusNode.textContent='Chargement des produits impossible : '+(error.message||error);}
  };
  window.comptivaLoadProductPriceFields=function(){
    const productId=$('multiStoreProductPriceProduct')?.value,product=storePriceProducts.find(p=>p.productId===productId);
    if(!product){['multiStoreSalePriceGNF','multiStoreSalePriceXOF','multiStorePurchasePriceGNF','multiStorePurchasePriceXOF'].forEach(id=>{if($(id))$(id).value='';});return;}
    const sale=product.salePrices||{},purchase=product.purchasePrices||{};
    $('multiStoreSalePriceGNF').value=sale.GNF||'';
    $('multiStoreSalePriceXOF').value=sale.XOF||'';
    $('multiStorePurchasePriceGNF').value=purchase.GNF||'';
    $('multiStorePurchasePriceXOF').value=purchase.XOF||'';
  };
  window.comptivaSaveStoreProductPrices=async function(){
    const storeId=$('multiStoreProductPriceStore')?.value,productId=$('multiStoreProductPriceProduct')?.value;
    const button=$('multiStoreSaveProductPricesButton'),statusNode=$('multiStoreProductPriceStatus');
    if(!ready()||!owner()||!storeId||!productId||!button){if(statusNode)statusNode.textContent='Sélectionnez un magasin et un produit. Seul le patron peut modifier les prix.';return;}
    const readMap=entries=>{
      const map={};
      for(const [code,id] of entries){
        const raw=$(id)?.value?.trim()||'';
        if(!raw)continue;
        const value=Number(raw);
        if(!Number.isSafeInteger(value)||value<=0)throw new Error('Chaque prix renseigné doit être un entier positif.');
        map[code]=value;
      }
      return map;
    };
    let salePrices,purchasePrices;
    try{
      salePrices=readMap([['GNF','multiStoreSalePriceGNF'],['XOF','multiStoreSalePriceXOF']]);
      purchasePrices=readMap([['GNF','multiStorePurchasePriceGNF'],['XOF','multiStorePurchasePriceXOF']]);
      if(!Object.keys(salePrices).length)throw new Error('Renseignez au moins un prix de vente.');
    }catch(error){if(statusNode)statusNode.textContent=error.message;return;}
    button.disabled=true;if(statusNode)statusNode.textContent='Enregistrement sécurisé des prix…';
    try{
      const result=await callComptivaTaskFunction('updateStoreProductPrices',{
        orgId:organization.id,storeId,productId,
        idempotencyKey:'price_'+Date.now()+'_'+Math.random().toString(36).slice(2,8),
        salePrices,purchasePrices
      });
      const product=storePriceProducts.find(p=>p.productId===productId);
      if(product){product.salePrices=result.salePrices;product.purchasePrices=result.purchasePrices;}
      if(statusNode)statusNode.textContent='Prix enregistrés et confirmés par le serveur. Vente : '+Object.entries(result.salePrices).map(([code,value])=>formatMoney(value,code)).join(' · ')+'.';
      if($('multiStoreOwnerSalesStore')?.value===storeId)await window.comptivaLoadPatronSaleCatalog();
      if($('multiStoreSupplierStore')?.value===storeId)await window.comptivaLoadSupplierProducts();
    }catch(error){if(statusNode)statusNode.textContent='Prix non confirmés : '+(error.message||error);}
    finally{button.disabled=false;}
  };
  window.comptivaSaveStoreCurrencyConfig=async function(){
    const storeId=$('multiStoreCurrencyStore')?.value,mode=$('multiStoreCurrencyMode')?.value,primaryCurrency=$('multiStorePrimaryCurrency')?.value;
    const button=$('multiStoreSaveCurrencyButton'),statusNode=$('multiStoreCurrencyStatus');
    if(!ready()||!owner()||!storeId||!button){if(statusNode)statusNode.textContent='Seul le patron connecté peut modifier les devises d’un magasin.';return;}
    const allowed=mode==='GNF_ONLY'?['GNF']:(mode==='XOF_ONLY'?['XOF']:(mode==='GNF_AND_XOF'?['GNF','XOF']:[]));
    if(!allowed.includes(primaryCurrency)){if(statusNode)statusNode.textContent='Choisissez une devise principale autorisée.';return;}
    button.disabled=true;if(statusNode)statusNode.textContent='Enregistrement sécurisé de la configuration…';
    try{
      const result=await callComptivaTaskFunction('setStoreCurrencyConfig',{orgId:organization.id,storeId,mode,primaryCurrency});
      const store=stores.find(s=>s.id===storeId);
      if(store)Object.assign(store,{currencyMode:result.mode,primaryCurrency:result.primaryCurrency,acceptedCurrencies:result.acceptedCurrencies});
      if(statusNode)statusNode.textContent='Configuration enregistrée et confirmée par le serveur : '+result.acceptedCurrencies.join(' + ')+'.';
      if($('multiStoreOwnerSalesStore')?.value===storeId)await window.comptivaLoadPatronSaleCatalog();
    }catch(error){if(statusNode)statusNode.textContent='Configuration non confirmée : '+(error.message||error);}
    finally{button.disabled=false;}
  };
  const updateSaleCurrencyOptions=(selectId,accepted,primary)=>{
    const select=$(selectId);if(!select)return;
    const allowed=Array.isArray(accepted)?accepted.filter(code=>['GNF','XOF'].includes(code)):['GNF'];
    const safe=allowed.length?allowed:['GNF'],previous=select.value;
    select.innerHTML=safe.map(code=>'<option value="'+code+'">'+(code==='XOF'?'FCFA — Franc CFA d’Afrique de l’Ouest':'GNF — Franc guinéen')+'</option>').join('');
    select.value=safe.includes(previous)?previous:(safe.includes(primary)?primary:safe[0]);
  };
  const currencyLabel=code=>code==='XOF'?'FCFA':code==='GNF'?'GNF':'Devise inconnue';
  const formatCurrencyTotals=totals=>{
    const values=['GNF','XOF'].filter(code=>Number.isSafeInteger(totals&&totals[code])&&totals[code]>0)
      .map(code=>formatMoney(totals[code],code));
    return values.length?values.join(' · '):'0 GNF';
  };
  const productPriceFor=(product,code)=>{
    if(!product)return null;
    if(product.salePrices&&Object.prototype.hasOwnProperty.call(product.salePrices,code))return product.salePrices[code];
    const legacy=product.currency||'GNF';
    return legacy===code?product.salePrice:null;
  };
  const formatMoney=(amount,code)=>Number(amount).toLocaleString('fr-FR')+' '+currencyLabel(code);
  const productPricesSummary=product=>['GNF','XOF'].filter(code=>Number.isSafeInteger(productPriceFor(product,code))&&productPriceFor(product,code)>0)
    .map(code=>formatMoney(productPriceFor(product,code),code)).join(' / ');
  let sellerSaleProducts = [];
  window.comptivaLoadSellerSaleCatalog = async function(){
    const storeId=$('multiStoreSellerSalesStore')?.value;
    const select=$('multiStoreSellerSalesProduct');
    const statusNode=$('multiStoreSellerSalesStatus');
    if(!storeId||!select)return;
    select.innerHTML='<option value="">Chargement du catalogue…</option>';
    try{
      const result=await callComptivaTaskFunction('getStoreSaleCatalog',{orgId:organization.id,storeId});
      sellerSaleProducts=Array.isArray(result.products)?result.products:[];
      updateSaleCurrencyOptions('multiStoreSellerSalesCurrency',result.acceptedCurrencies,result.primaryCurrency);
      select.innerHTML='<option value="">Choisir un article</option>'+sellerSaleProducts.map(p=>'<option value="'+esc(p.productId)+'">'+esc(p.name)+' · '+esc(productPricesSummary(p)||'Prix non configuré')+' · stock '+esc(p.quantity)+'</option>').join('');
      if(!sellerSaleProducts.length)select.innerHTML='<option value="">Aucun article vendable dans ce magasin</option>';
      window.comptivaUpdateSellerSaleTotal();
      if(statusNode)statusNode.textContent=result.truncated?'Catalogue limité aux 200 premiers articles.':'';
    }catch(error){select.innerHTML='<option value="">Catalogue indisponible</option>';if(statusNode)statusNode.textContent='Impossible de charger le catalogue : '+(error.message||error);}
  };
  window.comptivaUpdateSellerSaleTotal = function(){
    const product=sellerSaleProducts.find(p=>p.productId===$('multiStoreSellerSalesProduct')?.value);
    const qty=Number($('multiStoreSellerSalesQuantity')?.value||0),currency=$('multiStoreSellerSalesCurrency')?.value||'GNF',unitPrice=productPriceFor(product,currency);
    const node=$('multiStoreSellerSalesTotal');
    if(!node)return;
    if(!product||!Number.isFinite(qty)||qty<=0){node.textContent='Sélectionnez un article et une quantité valide.';return;}
    if(!Number.isSafeInteger(unitPrice)||unitPrice<=0){node.textContent='Ce produit ne possède pas de prix enregistré en '+currencyLabel(currency)+'. Choisissez l’autre devise ou faites configurer son prix.';return;}
    node.textContent='Prix unitaire : '+formatMoney(unitPrice,currency)+' · Total : '+formatMoney(Math.round(qty*unitPrice),currency)+' · Stock : '+Number(product.quantity).toLocaleString('fr-FR');
  };
  window.comptivaRecordStoreSale = async function(){
    const button=$('multiStoreSellerSaleButton'),statusNode=$('multiStoreSellerSalesStatus');
    if(!ready()||!organization||!button)return;
    const storeId=$('multiStoreSellerSalesStore').value,productId=$('multiStoreSellerSalesProduct').value;
    const product=sellerSaleProducts.find(p=>p.productId===productId);
    const qty=Number($('multiStoreSellerSalesQuantity').value),method=$('multiStoreSellerSalesMethod').value,currency=$('multiStoreSellerSalesCurrency')?.value||'GNF',unitPrice=productPriceFor(product,currency);
    const cashAmount=Number($('multiStoreSellerSalesCash').value||0),mobileAmount=Number($('multiStoreSellerSalesMobile').value||0);
    const clientName=$('multiStoreSellerSalesClient').value.trim(),clientPhone=$('multiStoreSellerSalesPhone').value.trim();
    if(!storeId||!product||!Number.isFinite(qty)||qty<=0||Math.round(qty*100)!==qty*100){statusNode.textContent='Choisissez un magasin, un article et une quantité valide.';return;}
    if(qty>Number(product.quantity)){statusNode.textContent='Stock insuffisant dans ce magasin.';return;}
    if(!Number.isSafeInteger(unitPrice)||unitPrice<=0){statusNode.textContent='Aucun prix '+currencyLabel(currency)+' n’est configuré pour cet article.';return;}
    const total=Math.round(qty*Number(unitPrice));
    const paid=method==='Crédit client'?0:(method==='Mixte'?cashAmount+mobileAmount:total);
    if(!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(cashAmount)||cashAmount<0||!Number.isSafeInteger(mobileAmount)||mobileAmount<0||paid>total||(method==='Mixte'&&paid<=0)){
      statusNode.textContent='Vérifiez les montants encaissés.';return;
    }
    if(total-paid>0&&!clientName){statusNode.textContent='Le nom du client est obligatoire pour créer la dette.';return;}
    const payload={storeId,productId,qty,method,cashAmount,mobileAmount,clientName,clientPhone,currency};
    const operation=pendingOperation('multiStoreSellerSaleButton','store_sale',payload);
    if(operation.error){statusNode.textContent=operation.error;return;}
    button.disabled=true;statusNode.textContent='Enregistrement sécurisé en cours…';
    try{
      const result=await callComptivaTaskFunction('recordStoreSale',{orgId:organization.id,storeId,saleId:'sale_'+operation.id,idempotencyKey:operation.id,productId,quantity:qty,method,cashAmount,mobileAmount,clientName,clientPhone,currency});
      finishOperation(button,true);
      statusNode.textContent='Vente enregistrée dans ce magasin · '+formatMoney(result.total,result.currency||currency)+(result.debtId?' · dette client créée':'')+(result.alreadyApplied?' · confirmation récupérée':'')+'.';
      $('multiStoreSellerSalesQuantity').value='1';$('multiStoreSellerSalesClient').value='';$('multiStoreSellerSalesPhone').value='';
      await window.comptivaLoadSellerSaleCatalog();
    }catch(error){button.disabled=false;statusNode.textContent='Vente non confirmée. Réessayez avec exactement les mêmes informations pour éviter un doublon : '+(error.message||error);}
  };

  let patronSaleProducts=[];
  window.comptivaLoadPatronSaleCatalog=async function(){
    const storeId=$('multiStoreOwnerSalesStore')?.value,select=$('multiStoreOwnerSalesProduct'),statusNode=$('multiStoreOwnerSalesStatus');
    if(!storeId||!select)return;
    select.innerHTML='<option value="">Chargement du catalogue…</option>';
    try{
      const result=await callComptivaTaskFunction('getStoreSaleCatalog',{orgId:organization.id,storeId});
      patronSaleProducts=Array.isArray(result.products)?result.products:[];
      updateSaleCurrencyOptions('multiStoreOwnerSalesCurrency',result.acceptedCurrencies,result.primaryCurrency);
      select.innerHTML='<option value="">Choisir un article</option>'+patronSaleProducts.map(p=>'<option value="'+esc(p.productId)+'">'+esc(p.name)+' · '+esc(productPricesSummary(p)||'Prix non configuré')+' · stock '+esc(p.quantity)+'</option>').join('');
      if(!patronSaleProducts.length)select.innerHTML='<option value="">Aucun article vendable dans ce magasin</option>';
      window.comptivaUpdatePatronSaleTotal();
      if(statusNode)statusNode.textContent=result.truncated?'Catalogue limité aux 200 premiers articles.':'';
    }catch(error){select.innerHTML='<option value="">Catalogue indisponible</option>';if(statusNode)statusNode.textContent='Impossible de charger le catalogue : '+(error.message||error);}
  };
  window.comptivaUpdatePatronSaleTotal=function(){
    const product=patronSaleProducts.find(p=>p.productId===$('multiStoreOwnerSalesProduct')?.value);
    const qty=Number($('multiStoreOwnerSalesQuantity')?.value||0),node=$('multiStoreOwnerSalesTotal'),currency=$('multiStoreOwnerSalesCurrency')?.value||'GNF',unitPrice=productPriceFor(product,currency);
    if(!node)return;
    if(!product||!Number.isFinite(qty)||qty<=0){node.textContent='Sélectionnez un article et une quantité valide.';return;}
    if(!Number.isSafeInteger(unitPrice)||unitPrice<=0){node.textContent='Ce produit ne possède pas de prix enregistré en '+currencyLabel(currency)+'. Choisissez l’autre devise ou faites configurer son prix.';return;}
    node.textContent='Prix unitaire : '+formatMoney(unitPrice,currency)+' · Total : '+formatMoney(Math.round(qty*unitPrice),currency)+' · Stock : '+Number(product.quantity).toLocaleString('fr-FR');
  };
  window.comptivaRecordPatronSale=async function(){
    const button=$('multiStoreOwnerSaleButton'),statusNode=$('multiStoreOwnerSalesStatus');
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Accès patron indisponible.';return;}
    const storeId=$('multiStoreOwnerSalesStore').value,productId=$('multiStoreOwnerSalesProduct').value;
    const product=patronSaleProducts.find(p=>p.productId===productId),qty=Number($('multiStoreOwnerSalesQuantity').value);
    const method=$('multiStoreOwnerSalesMethod').value,cashAmount=Number($('multiStoreOwnerSalesCash').value||0),mobileAmount=Number($('multiStoreOwnerSalesMobile').value||0),currency=$('multiStoreOwnerSalesCurrency')?.value||'GNF',unitPrice=productPriceFor(product,currency);
    const clientName=$('multiStoreOwnerSalesClient').value.trim(),clientPhone=$('multiStoreOwnerSalesPhone').value.trim();
    if(!storeId||!product||!Number.isFinite(qty)||qty<=0||Math.round(qty*100)!==qty*100){statusNode.textContent='Choisissez un magasin, un article et une quantité valide.';return;}
    if(qty>Number(product.quantity)){statusNode.textContent='Stock insuffisant dans ce magasin.';return;}
    if(!Number.isSafeInteger(unitPrice)||unitPrice<=0){statusNode.textContent='Aucun prix '+currencyLabel(currency)+' n’est configuré pour cet article.';return;}
    const total=Math.round(qty*Number(unitPrice)),paid=method==='Crédit client'?0:(method==='Mixte'?cashAmount+mobileAmount:total);
    if(!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(cashAmount)||cashAmount<0||!Number.isSafeInteger(mobileAmount)||mobileAmount<0||paid>total||(method==='Mixte'&&paid<=0)){
      statusNode.textContent='Vérifiez les montants encaissés.';return;
    }
    if(total-paid>0&&!clientName){statusNode.textContent='Le nom du client est obligatoire pour créer la dette.';return;}
    const payload={storeId,productId,qty,method,cashAmount,mobileAmount,clientName,clientPhone,currency};
    const operation=pendingOperation('multiStoreOwnerSaleButton','store_sale',payload);
    if(operation.error){statusNode.textContent=operation.error;return;}
    button.disabled=true;statusNode.textContent='Enregistrement sécurisé en cours…';
    try{
      const result=await callComptivaTaskFunction('recordStoreSale',{orgId:organization.id,storeId,saleId:'sale_'+operation.id,idempotencyKey:operation.id,productId,quantity:qty,method,cashAmount,mobileAmount,clientName,clientPhone,currency});
      finishOperation(button,true);
      statusNode.textContent='Vente enregistrée dans ce magasin · '+formatMoney(result.total,result.currency||currency)+(result.debtId?' · dette client créée':'')+(result.alreadyApplied?' · confirmation récupérée':'')+'.';
      $('multiStoreOwnerSalesQuantity').value='1';$('multiStoreOwnerSalesClient').value='';$('multiStoreOwnerSalesPhone').value='';
      await window.comptivaLoadPatronSaleCatalog();
      if(window.comptivaLoadPatronDashboard)window.comptivaLoadPatronDashboard();
    }catch(error){button.disabled=false;statusNode.textContent='Vente non confirmée. Réessayez avec exactement les mêmes informations pour éviter un doublon : '+(error.message||error);}
  };

  window.comptivaMultiStoreRefresh=async function(){
    if(!ready())return;
    try{
      $('multiStoreSetup')?.classList.remove('hidden');
      $('multiStoreOwnerPanel')?.classList.add('hidden');
      $('multiStoreSellerPanel')?.classList.add('hidden');
      let savedOrg='';try{savedOrg=localStorage.getItem('comptiva_seller_org_'+krediUser.uid)||''}catch(e){}
      if(savedOrg){try{await loadSeller(savedOrg);return}catch(error){try{localStorage.removeItem('comptiva_seller_org_'+krediUser.uid)}catch(e){}}}
      await loadOwner();
    }catch(error){status('Chargement multi-magasins impossible : '+(error.message||error),true)}
  };
  window.comptivaCreateOrganization=async function(){
    if(!ready())return status('Connectez-vous à COMPTIVA et attendez la connexion Firebase.',true);
    const name=$('multiStoreBusinessName').value.trim();
    if(!name)return status('Indiquez le nom de votre entreprise.',true);
    try{
      const ref=krediStore.collection('organizations').doc(krediUser.uid);
      const storeRef=ref.collection('stores').doc();
      const batch=krediStore.batch();
      batch.set(ref,{ownerUid:krediUser.uid,name,status:'active',storeCount:1,createdAt:firebase.firestore.FieldValue.serverTimestamp()});
      batch.set(storeRef,{name:'Magasin principal',status:'active',currencyMode:'GNF_ONLY',primaryCurrency:'GNF',acceptedCurrencies:['GNF'],createdAt:firebase.firestore.FieldValue.serverTimestamp()});
      await batch.commit();
      await loadOwner();
    }catch(error){status('Création non confirmée : '+(error.message||error),true)}
  };
  window.comptivaCreateStore=async function(){
    if(!ready()||!owner())return status('Seul le patron connecté peut créer un magasin.',true);
    const name=$('multiStoreNewStoreName').value.trim();
    if(!name)return status('Saisissez le nom du magasin.',true);
    try{
      await callComptivaTaskFunction('createOrganizationStore',{orgId:organization.id,name});
      $('multiStoreNewStoreName').value='';
      await loadOwner();
      status('Magasin créé et compteur vérifié côté serveur.');
    }catch(error){status('Création du magasin refusée ou non confirmée : '+(error.message||error),true)}
  };
  window.comptivaInviteSeller=async function(){
    if(!ready()||!owner())return status('Seul le patron peut inviter un vendeur.',true);
    const uid=$('multiStoreSellerUid').value.trim();
    const firstName=$('multiStoreSellerFirstName').value.trim();
    const lastName=$('multiStoreSellerLastName').value.trim();
    const assigned=Array.from(document.querySelectorAll('#multiStoreAssignments input:checked')).map(x=>x.value);
    if(!/^[A-Za-z0-9_-]{10,128}$/.test(uid)||uid===krediUser.uid)return status('Saisissez un UID Firebase valide appartenant au compte du vendeur.',true);
    if(!firstName||!lastName)return status('Renseignez le prénom et le nom du vendeur pour son suivi patron.',true);
    if(firstName.length>60||lastName.length>60)return status('Le prénom et le nom ne doivent pas dépasser 60 caractères.',true);
    if(!assigned.length||assigned.length>5)return status('Affectez le vendeur à un à cinq magasins.',true);
    try{
      await krediStore.collection('organizations').doc(organization.id).collection('members').doc(uid).set({
        uid,role:'seller',status:'invited',storeIds:assigned,
        ...(firstName?{firstName}:{}),...(lastName?{lastName}:{}),
        permissions:['store:read','clients:read','clients:create','products:read','stock:read','sales:read','sales:create','debts:read','debts:create','payments:read','payments:create','transfers:read','transfers:receive'],
        createdAt:firebase.firestore.FieldValue.serverTimestamp()
      });
      $('multiStoreSellerUid').value='';$('multiStoreSellerFirstName').value='';$('multiStoreSellerLastName').value='';await loadOwner();
      status('Invitation enregistrée. Communiquez au vendeur le code organisation '+organization.id+' ; il devra se connecter avec son propre compte COMPTIVA pour l’accepter.');
    }catch(error){status('Invitation non enregistrée : '+(error.message||error),true)}
  };
  window.comptivaLoadSellerInvitation=async function(){
    if(!ready())return status('Connectez-vous avec votre propre compte vendeur.',true);
    try{await loadSeller($('multiStoreOrgCode').value.trim())}
    catch(error){status(error.message||String(error),true)}
  };
  window.comptivaAcceptSellerInvitation=async function(){
    if(!ready())return;
    const orgId=$('multiStoreSellerAccept').dataset.orgId;
    if(!orgId)return;
    try{
      await krediStore.collection('organizations').doc(orgId).collection('members').doc(krediUser.uid).update({
        status:'active',
        acceptedAt:firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt:firebase.firestore.FieldValue.serverTimestamp()
      });
      await loadSeller(orgId);
    }catch(error){status('Acceptation refusée : '+(error.message||error),true)}
  };
})();
