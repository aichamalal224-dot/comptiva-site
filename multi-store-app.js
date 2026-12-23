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
    const taskStore=$('multiStoreTaskStore');if(taskStore)taskStore.innerHTML='<option value="">Choisir un magasin</option>'+stores.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');
    const migrationTarget=$('multiStoreMigrationTarget');if(migrationTarget){const previous=migrationTarget.value;migrationTarget.innerHTML='<option value="">Choisir le magasin cible</option>'+stores.filter(s=>s.status==='active').map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(stores.some(s=>s.id===previous&&s.status==='active'))migrationTarget.value=previous;else if(stores.filter(s=>s.status==='active').length===1)migrationTarget.value=stores.find(s=>s.status==='active').id;}
    refreshTaskSellerChoices();
    ['multiStoreTransferFrom','multiStoreTransferTo','multiStoreRepaymentStore','multiStoreRepaymentDebtStore','multiStoreSupplierStore','multiStoreSupplierReturnStore','multiStoreCustomerReturnStore','multiStoreCustomerCreditStore'].forEach(id=>{const n=$(id);if(!n)return;const old=n.value;n.innerHTML='<option value="">Choisir un magasin</option>'+stores.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name||s.id)+'</option>').join('');if(stores.some(s=>s.id===old))n.value=old;});
  }
  function refreshTaskSellerChoices(){
    const node=$('multiStoreTaskSeller');if(!node)return;
    node.innerHTML='<option value="">Choisir un vendeur actif</option>'+members.filter(m=>m.status==='active').map(m=>'<option value="'+esc(m.uid)+'">'+esc([m.firstName,m.lastName].filter(Boolean).join(' ')||m.uid)+'</option>').join('');
  }
  function memberRows(){
    const node=$('multiStoreMembers');if(!node)return;
    node.innerHTML=members.length?'<div class="table-wrap"><table><thead><tr><th>Vendeur</th><th>Adhésion</th><th>Présence (3 min)</th><th>Magasins affectés</th></tr></thead><tbody>'+
      members.map(m=>{const seen=m.lastSeenAt&&typeof m.lastSeenAt.toMillis==='function'?m.lastSeenAt.toMillis():0;const online=m.status==='active'&&m.online===true&&seen>0&&seen<=Date.now()&&(Date.now()-seen)<180000;return '<tr><td>'+esc([m.firstName,m.lastName].filter(Boolean).join(' ')||'Nom non renseigné')+'<div class="footer"><code>'+esc(m.uid)+'</code></div></td><td>'+esc(m.status)+'</td><td><span class="presence-dot '+(online?'online':'offline')+'" role="img" aria-label="'+(online?'Connecté':'Déconnecté')+'"></span><span class="pill '+(online?'paid':'pending')+'">'+(online?'En ligne':'Hors ligne')+'</span><div class="footer">'+(seen?'Dernière activité : '+esc(new Date(seen).toLocaleString('fr-FR')):'Aucune activité reçue')+'</div></td><td>'+esc((m.storeIds||[]).map(id=>(stores.find(s=>s.id===id)||{}).name||id).join(', '))+'</td></tr>'}).join('')+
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
    const patronStore=$('multiStoreOwnerSalesStore');if(patronStore&&!patronStore.dataset.saleBound){patronStore.addEventListener('change',window.comptivaLoadPatronSaleCatalog);patronStore.addEventListener('change',window.comptivaLoadCancellableCreditSales);patronStore.dataset.saleBound='1';}
    ['multiStoreOwnerSalesProduct','multiStoreOwnerSalesQuantity','multiStoreOwnerSalesCurrency'].forEach(id=>{const n=$(id);if(n&&!n.dataset.totalBound){n.addEventListener('change',window.comptivaUpdatePatronSaleTotal);n.addEventListener('input',window.comptivaUpdatePatronSaleTotal);n.dataset.totalBound='1';}});
    ['multiStoreOwnerPriceProduct','multiStoreOwnerPriceCurrency'].forEach(id=>{const n=$(id);if(n&&!n.dataset.priceBound){n.addEventListener('change',window.comptivaUpdateProductPriceEditor);n.dataset.priceBound='1';}});
    if(patronStore&&!patronStore.dataset.currencyBound){patronStore.addEventListener('change',window.comptivaLoadStoreCurrencyConfig);patronStore.dataset.currencyBound='1';}
    const currencyMode=$('multiStoreOwnerCurrencyMode');if(currencyMode&&!currencyMode.dataset.primaryBound){currencyMode.addEventListener('change',window.comptivaSyncPrimaryCurrencyChoices);currencyMode.dataset.primaryBound='1';}
    if(patronStore&&patronStore.value){window.comptivaLoadStoreCurrencyConfig();await window.comptivaLoadPatronSaleCatalog();await window.comptivaLoadCancellableCreditSales();}const expenseDate=$('multiStoreOwnerExpenseDate');if(expenseDate&&!expenseDate.value)expenseDate.value=new Date().toISOString().slice(0,10);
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
    ['multiStoreSellerSalesProduct','multiStoreSellerSalesQuantity','multiStoreSellerSalesCurrency'].forEach(id=>{const n=$(id);if(n&&!n.dataset.totalBound){n.addEventListener('change',window.comptivaUpdateSellerSaleTotal);n.addEventListener('input',window.comptivaUpdateSellerSaleTotal);n.dataset.totalBound='1';}});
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

  async function callComptivaBusinessEndpoint(path,data,query={}){
    if(!ready()||!krediUser||typeof krediUser.getIdToken!=='function')throw new Error('Connexion commerçant indisponible.');
    const api=window.COMPTIVA_ENV_CONFIG&&typeof window.COMPTIVA_ENV_CONFIG.businessApiUrl==='string'
      ?window.COMPTIVA_ENV_CONFIG.businessApiUrl.replace(/\/+$/,''):'';
    const allowedPaths=['/api/migration/preview','/api/migration/run','/api/sales/record','/api/stores/currency/configure'];
    if(!/^https:\/\//.test(api)||!allowedPaths.includes(path))
      throw new Error('Service métier sécurisé TEST indisponible.');
    const queryString=Object.entries(query).map(([key,value])=>encodeURIComponent(key)+'='+encodeURIComponent(String(value))).join('&');
    const token=await krediUser.getIdToken();
    const response=await fetch(api+path+(queryString?'?'+queryString:''),{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(data)});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||('Opération refusée (HTTP '+response.status+').'));
    return result;
  }
  async function callComptivaStoreWriteOperation(orgId,storeId,operation,data){
    if(!ready()||!krediUser||typeof krediUser.getIdToken!=='function')throw new Error('Connexion commerçant indisponible.');
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(orgId||'')||!/^[A-Za-z0-9_-]{1,128}$/.test(storeId||'')||
       !['expense-record','credit-sale-cancel','supplier-return','customer-return','customer-credit-apply'].includes(operation))throw new Error('Opération financière invalide.');
    const api=window.COMPTIVA_ENV_CONFIG&&typeof window.COMPTIVA_ENV_CONFIG.businessApiUrl==='string'
      ?window.COMPTIVA_ENV_CONFIG.businessApiUrl.replace(/\/+$/,''):'';
    if(!/^https:\/\//.test(api))throw new Error('Service métier sécurisé TEST indisponible.');
    const token=await krediUser.getIdToken();
    const response=await fetch(api+'/api/stores/'+encodeURIComponent(orgId)+'/'+encodeURIComponent(storeId)+'/'+operation,{
      method:'POST',mode:'cors',credentials:'omit',cache:'no-store',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(data)
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||('Opération refusée (HTTP '+response.status+').'));
    if(!result||!result.data||typeof result.data!=='object'||Array.isArray(result.data)||result.data.ok!==true)
      throw new Error('Réponse financière du serveur invalide.');
    return result.data;
  }
  async function callComptivaStoreReadOperation(orgId,storeId,operation){
    if(!ready()||!krediUser||typeof krediUser.getIdToken!=='function')throw new Error('Connexion commerçant indisponible.');
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(orgId||'')||!/^[A-Za-z0-9_-]{1,128}$/.test(storeId||'')||operation!=='sale-catalog')
      throw new Error('Lecture du magasin invalide.');
    const api=window.COMPTIVA_ENV_CONFIG&&typeof window.COMPTIVA_ENV_CONFIG.businessApiUrl==='string'
      ?window.COMPTIVA_ENV_CONFIG.businessApiUrl.replace(/\/+$/,''):'';
    if(!/^https:\/\//.test(api))throw new Error('Service métier sécurisé TEST indisponible.');
    const token=await krediUser.getIdToken(),products=[];
    let pageToken='',pages=0,storeCurrencyPolicy=null;
    do{
      const headers={'Content-Type':'application/json',Authorization:'Bearer '+token};
      if(pageToken)headers['X-COMPTIVA-PAGE-TOKEN']=pageToken;
      const response=await fetch(api+'/api/stores/'+encodeURIComponent(orgId)+'/'+encodeURIComponent(storeId)+'/'+operation,{
        method:'POST',mode:'cors',credentials:'omit',cache:'no-store',headers,body:'{}'
      });
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(payload.error||('Lecture refusée (HTTP '+response.status+').'));
      const data=payload.data||{};
      if(!Array.isArray(data.products)||!Array.isArray(data.acceptedCurrencies)||!data.acceptedCurrencies.length)
        throw new Error('Réponse catalogue ou configuration des devises invalide.');
      const currentPolicy={currencyMode:data.currencyMode,primaryCurrency:data.primaryCurrency,acceptedCurrencies:data.acceptedCurrencies};
      if(!storeCurrencyPolicy)storeCurrencyPolicy=currentPolicy;
      else if(JSON.stringify(storeCurrencyPolicy)!==JSON.stringify(currentPolicy))
        throw new Error('La configuration du magasin a changé pendant la lecture du catalogue. Rechargez avant de vendre.');
      products.push(...data.products);
      pageToken=typeof data.nextPageToken==='string'?data.nextPageToken:'';
      pages++;
      if(pageToken&&pages>=100)throw new Error('Catalogue trop volumineux : lecture interrompue sans masquer les produits restants.');
    }while(pageToken);
    return {...storeCurrencyPolicy,products,truncated:false};
  }
  async function callComptivaStoreQueryOperation(orgId,storeId,operation){
    const allowedOperations=['supplier-returnable-purchases','customer-returnable-sales','cancellable-credit-sales'];
    if(!ready()||!krediUser||typeof krediUser.getIdToken!=='function')
      throw new Error('Connexion commerçant indisponible.');
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(orgId||'')||
      !/^[A-Za-z0-9_-]{1,128}$/.test(storeId||'')||!allowedOperations.includes(operation))
      throw new Error('Consultation sécurisée invalide.');
    const api=window.COMPTIVA_ENV_CONFIG&&typeof window.COMPTIVA_ENV_CONFIG.businessApiUrl==='string'
      ?window.COMPTIVA_ENV_CONFIG.businessApiUrl.replace(/\/+$/,''):'';
    if(!/^https:\/\//.test(api))throw new Error('Service métier sécurisé TEST indisponible.');
    const token=await krediUser.getIdToken();
    const response=await fetch(api+'/api/stores/'+encodeURIComponent(orgId)+'/'+encodeURIComponent(storeId)+'/'+operation,{
      method:'POST',mode:'cors',credentials:'omit',cache:'no-store',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}'
    });
    const payload=await response.json().catch(()=>({}));
    if(!response.ok||!payload.data||typeof payload.data!=='object')
      throw new Error(payload.error||('Consultation refusée (HTTP '+response.status+').'));
    return payload.data;
  }
  async function callComptivaStorePriceWriteOperation(orgId,storeId,operation,data){
    if(!ready()||!krediUser||typeof krediUser.getIdToken!=='function')throw new Error('Connexion commerçant indisponible.');
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(orgId||'')||!/^[A-Za-z0-9_-]{1,128}$/.test(storeId||'')||operation!=='product-prices-update')
      throw new Error('Modification du magasin invalide.');
    const api=window.COMPTIVA_ENV_CONFIG&&typeof window.COMPTIVA_ENV_CONFIG.businessApiUrl==='string'
      ?window.COMPTIVA_ENV_CONFIG.businessApiUrl.replace(/\/+$/,''):'';
    if(!/^https:\/\//.test(api))throw new Error('Service métier sécurisé TEST indisponible.');
    const token=await krediUser.getIdToken();
    const response=await fetch(api+'/api/stores/'+encodeURIComponent(orgId)+'/'+encodeURIComponent(storeId)+'/'+operation,{
      method:'POST',mode:'cors',credentials:'omit',cache:'no-store',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(data)
    });
    const payload=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(payload.error||('Modification refusée (HTTP '+response.status+').'));
    if(!payload.data||payload.data.ok!==true)throw new Error('Confirmation de modification invalide.');
    return payload.data;
  }
  window.comptivaSyncPrimaryCurrencyChoices=function(){
    const mode=$('multiStoreOwnerCurrencyMode')?.value,select=$('multiStoreOwnerPrimaryCurrency');
    if(!select)return;
    const accepted=mode==='GNF_ONLY'?['GNF']:mode==='XOF_ONLY'?['XOF']:mode==='GNF_AND_XOF'?['GNF','XOF']:[];
    const previous=select.value;
    select.innerHTML=accepted.map(code=>'<option value="'+code+'">'+(code==='XOF'?'FCFA (XOF)':'GNF')+'</option>').join('');
    select.value=accepted.includes(previous)?previous:(mode==='XOF_ONLY'?'XOF':'GNF');
  };
  window.comptivaLoadStoreCurrencyConfig=function(){
    const storeId=$('multiStoreOwnerSalesStore')?.value;
    const store=stores.find(item=>item.id===storeId);
    const modeSelect=$('multiStoreOwnerCurrencyMode'),primarySelect=$('multiStoreOwnerPrimaryCurrency');
    const statusNode=$('multiStoreOwnerCurrencyStatus');
    if(!modeSelect||!primarySelect)return;
    modeSelect.value=store&&['GNF_ONLY','XOF_ONLY','GNF_AND_XOF'].includes(store.currencyMode)?store.currencyMode:'GNF_ONLY';
    window.comptivaSyncPrimaryCurrencyChoices();
    primarySelect.value=store&&store.primaryCurrency|| (modeSelect.value==='XOF_ONLY'?'XOF':'GNF');
    window.comptivaSyncPrimaryCurrencyChoices();
    if(statusNode)statusNode.textContent=storeId
      ?'Configuration actuelle : '+modeSelect.value+' · devise principale '+primarySelect.value+'.'
      :'Choisissez un magasin pour afficher sa configuration.';
  };
  window.comptivaUpdateStoreCurrencyConfig=async function(){
    const statusNode=$('multiStoreOwnerCurrencyStatus'),button=$('multiStoreOwnerCurrencySaveButton');
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Seul le patron connecté peut configurer les devises.';return;}
    const storeId=$('multiStoreOwnerSalesStore')?.value;
    const mode=$('multiStoreOwnerCurrencyMode')?.value;
    const primaryCurrency=$('multiStoreOwnerPrimaryCurrency')?.value;
    if(!storeId||!['GNF_ONLY','XOF_ONLY','GNF_AND_XOF'].includes(mode)||
      !(mode==='GNF_ONLY'?['GNF']:mode==='XOF_ONLY'?['XOF']:['GNF','XOF']).includes(primaryCurrency)){
      if(statusNode)statusNode.textContent='Choisissez un magasin, un mode et une devise principale cohérents.';
      return;
    }
    button.disabled=true;
    if(statusNode)statusNode.textContent='Vérification de tous les prix produits et enregistrement sécurisé…';
    try{
      const result=await callComptivaBusinessEndpoint('/api/stores/currency/configure',{orgId:organization.id,storeId,mode,primaryCurrency});
      const store=stores.find(item=>item.id===storeId);
      if(store)Object.assign(store,{currencyMode:mode,primaryCurrency,acceptedCurrencies:result.acceptedCurrencies});
      if(statusNode)statusNode.textContent='Configuration enregistrée : '+mode+' · principale '+primaryCurrency+' · '+Number(result.productsChecked||0)+' produit(s) vérifié(s) · audit '+result.auditId+'.';
      await window.comptivaLoadPatronSaleCatalog();
    }catch(error){
      if(statusNode)statusNode.textContent='Configuration refusée ou non confirmée : '+(error.message||error);
    }finally{button.disabled=false;}
  };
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
        '<option value="'+esc(debt.debtId)+'">'+esc(debt.clientId)+' · Reste : '+esc(Number(debt.remaining).toLocaleString('fr-FR'))+' GNF</option>'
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
    const p=owner()?'multiStore':'multiStoreSeller',storeId=$(p+'RepaymentStore')?.value,debtStoreId=$(p+'RepaymentDebtStore')?.value,debtId=$(p+'RepaymentDebtId')?.value.trim(),amount=Number($(p+'RepaymentAmount')?.value),method=$(p+'RepaymentMethod')?.value;
    if(!storeId||!debtStoreId||!debtId||!Number.isSafeInteger(amount)||amount<=0)return status('Vérifiez les magasins, la dette et le montant entier en GNF.',true);
    const buttonId=owner()?'multiStoreRepaymentButton':'multiStoreSellerRepaymentButton',pending=pendingOperation(buttonId,'payment',{storeId,debtStoreId,debtId,amount,method});if(pending.error)return status(pending.error,true);if(pending.button)pending.button.disabled=true;let success=false;
    try{await callComptivaTaskFunction('recordSharedDebtPayment',{orgId:organization.id,storeId,debtStoreId,debtId,paymentId:pending.id,idempotencyKey:pending.id+'_key',amount,method});$(p+'RepaymentDebtId').value='';$(p+'RepaymentAmount').value='';status('Remboursement enregistré et dette d’origine mise à jour.');if(owner())await window.comptivaLoadPatronDashboard();success=true;}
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
      const result=await callComptivaBusinessEndpoint('/api/migration/preview',{orgId:organization.id,storeId:target.id});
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
      const result=await callComptivaBusinessEndpoint('/api/migration/run',{orgId:organization.id,storeId:target.id,confirm:true});
      if(result.status==='completed'&&typeof window.krediLoadMerchantSubscription==='function'){
        await window.krediLoadMerchantSubscription();
      }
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
        ['Chiffre des ventes',Number(totals.salesTotal||0).toLocaleString('fr-FR')+' GNF','Tous les magasins'],
        ['Dettes restantes',Number(totals.debtRemaining||0).toLocaleString('fr-FR')+' GNF',String(totals.debtCount)+' dettes'],
        ['Remboursements',Number(totals.repaymentsTotal||0).toLocaleString('fr-FR')+' GNF','Paiements enregistrés'],
        ['Produits',String(totals.productCount),'Tous les magasins'],
        ['Alertes stock',String(totals.lowStockCount),'Stocks faibles ou épuisés'],
        ['Vendeurs en ligne',String(payload.result?.sellerTotals?.online||0),
          String(payload.result?.sellerTotals?.active||0)+' vendeurs actifs']
      ];
      if(output)output.innerHTML=cards.map(c=>'<div class="card"><div class="stat-label">'+esc(c[0])+'</div><div class="stat-number">'+esc(c[1])+'</div><div class="footer">'+esc(c[2])+'</div></div>').join('');
      const migration=payload.result?.migration;
      if(statusNode)statusNode.textContent=(migration?.status==='legacy_data_pending'
        ? 'ATTENTION — données historiques non migrées : les totaux affichés ne couvrent que les magasins déjà raccordés. '+(migration.message||'')
        : 'Données du serveur reçues. ')+(payload.result?.metricsTruncated?' ATTENTION — indicateurs partiels : une rubrique contient au moins 1 000 enregistrements. ':'')+(payload.result?.sellersTruncated?' ATTENTION — au moins 500 vendeurs/invitations : la liste peut être incomplète. ':'')+(payload.result?.ordersTruncated?' ATTENTION — au moins 100 commandes : la liste peut être incomplète. ':'')+ 'Dernière actualisation : '+new Date(payload.result.generatedAt).toLocaleString('fr-FR');
      const list=$('multiStoreDashboardStores');
      if(list)list.innerHTML=rows.length?rows.map(s=>'<tr><td>'+esc(s.name)+'</td><td>'+Number(s.salesTotal||0).toLocaleString('fr-FR')+' GNF</td><td>'+Number(s.debtRemaining||0).toLocaleString('fr-FR')+' GNF</td><td>'+Number(s.repaymentsTotal||0).toLocaleString('fr-FR')+' GNF</td><td>'+esc(s.lowStockCount)+'</td></tr>').join(''):'<tr><td colspan="5" class="empty">Aucune donnée de magasin migrée pour le moment.</td></tr>';
      const taskNode=$('multiStorePatronTasks');
      const tasks=payload.result?.orders||[];
      const sellerNames=new Map((payload.result?.sellers||[]).map(v=>[v.uid,[v.firstName,v.lastName].filter(Boolean).join(' ')]));
      if(taskNode)taskNode.innerHTML=tasks.length?'<table><thead><tr><th>Commande et historique</th><th>Magasin</th><th>Vendeur</th><th>Statut</th><th>Mise à jour / action</th></tr></thead><tbody>'+tasks.map(o=>{const history=Array.isArray(o.history)?o.history:[];const historyHtml=history.length?'<details><summary>Historique ('+history.length+')</summary>'+history.map(e=>'<div class="footer">'+esc(e.fromStatus||'Création')+' → '+esc(e.toStatus)+' · '+esc(e.createdAt?new Date(e.createdAt).toLocaleString('fr-FR'):'date inconnue')+(e.reason?' · Motif : '+esc(e.reason):'')+'</div>').join('')+'</details>':'<div class="footer">Aucune transition enregistrée.</div>';const canCancel=['assigned','accepted','refused','in_progress'].includes(o.status);const cancel=canCancel?'<button class="soft" type="button" onclick="comptivaCancelPatronTask(\''+esc(o.id)+'\')">Annuler</button>':'';return '<tr><td>'+esc(o.title||o.id)+'<div class="footer">'+esc(o.description||'')+'</div>'+historyHtml+'</td><td>'+esc((stores.find(v=>v.id===o.storeId)||{}).name||o.storeId)+'</td><td>'+esc(sellerNames.get(o.assignedSellerUid)||o.assignedSellerUid)+'</td><td>'+esc(o.status)+(o.cancellationReason?'<div class="footer">Motif : '+esc(o.cancellationReason)+'</div>':'')+'</td><td>'+esc(o.updatedAt?new Date(o.updatedAt).toLocaleString('fr-FR'):'—')+'<div class="formactions">'+cancel+'</div></td></tr>';}).join('')+'</tbody></table>':'<div class="empty">Aucune commande patron-vendeur enregistrée.</div>';
      const supplierOrders=payload.result?.supplierOrders||[];
      window.comptivaSupplierOrders=supplierOrders;
      const supplierNode=$('multiStoreSupplierOrders');
      if(supplierNode)supplierNode.innerHTML=supplierOrders.length?'<table><thead><tr><th>Commande / fournisseur</th><th>Magasin</th><th>Articles reçus</th><th>Statut</th><th>Actions</th></tr></thead><tbody>'+supplierOrders.map(o=>{
        const lines=Array.isArray(o.lines)?o.lines:[];
        const lineText=lines.map(line=>esc(line.productName)+' · '+esc(line.receivedQuantity)+' / '+esc(line.quantity)).join('<br>');
        let actions='';
        if(o.status==='submitted')actions='<button class="soft" type="button" onclick="comptivaTransitionSupplierOrder(\''+esc(o.id)+'\',\''+esc(o.storeId)+'\',\'supplier_accepted\')">Acceptée</button> <button class="soft" type="button" onclick="comptivaTransitionSupplierOrder(\''+esc(o.id)+'\',\''+esc(o.storeId)+'\',\'supplier_refused\')">Refusée</button>';
        else if(o.status==='supplier_refused')actions='<button class="soft" type="button" onclick="comptivaTransitionSupplierOrder(\''+esc(o.id)+'\',\''+esc(o.storeId)+'\',\'submitted\')">Renvoyer</button>';
        else if(['supplier_accepted','partially_received'].includes(o.status))actions='<button class="soft" type="button" onclick="comptivaReceiveSupplierOrder(\''+esc(o.id)+'\',\''+esc(o.storeId)+'\')">Enregistrer une réception</button>';
        return '<tr><td><b>'+esc(o.supplierName||'Fournisseur')+'</b><div class="footer">'+esc(o.id)+'</div>'+lineText+'</td><td>'+esc((stores.find(v=>v.id===o.storeId)||{}).name||o.storeId)+'</td><td>'+lines.length+' ligne(s)</td><td>'+esc(o.status)+'</td><td>'+actions+'</td></tr>';
      }).join('')+'</tbody></table>':'<div class="empty">Aucune commande fournisseur enregistrée.</div>';
      if(payload.result?.supplierOrdersTruncated&&supplierNode)supplierNode.insertAdjacentHTML('afterbegin','<div class="notice">Au moins 100 commandes fournisseurs : la liste peut être incomplète.</div>');
    }catch(error){if(statusNode)statusNode.textContent='Tableau de bord non activé : '+(error.message||error);}
  };


  window.comptivaLoadSupplierReturnPurchases=async function(){
    const storeId=$('multiStoreSupplierReturnStore')?.value;
    const select=$('multiStoreSupplierReturnPurchase');
    const statusNode=$('multiStoreSupplierReturnStatus');
    if(!select)return;
    select.innerHTML='<option value="">Chargement des achats retournables…</option>';
    if(!ready()||!owner()||!storeId){select.innerHTML='<option value="">Choisir un magasin actif</option>';return;}
    try{
      const result=await callComptivaStoreQueryOperation(organization.id,storeId,'supplier-returnable-purchases');
      const purchases=Array.isArray(result.purchases)?result.purchases:[];
      select.innerHTML='<option value="">Choisir un achat reçu</option>'+purchases.map(p=>
        '<option value="'+esc(p.purchaseId)+'" data-remaining="'+esc(String(p.remainingQuantity))+'">'+
        esc(p.item)+' · '+esc(p.supplier||'Fournisseur')+' · restant '+esc(String(p.remainingQuantity))+
        ' · '+esc(p.currency)+' · '+esc(p.purchaseId)+'</option>').join('');
      if(result.truncated&&statusNode)statusNode.textContent='Liste limitée aux 200 premières pièces d’achat.';
      else if(statusNode)statusNode.textContent=purchases.length?'Achats retournables chargés depuis Firebase.':'Aucun achat reçu ne peut être retourné.';
    }catch(error){
      select.innerHTML='<option value="">Chargement impossible</option>';
      if(statusNode)statusNode.textContent='Achats retournables indisponibles : '+(error.message||error);
    }
  };

  window.comptivaRecordSupplierReturn=async function(){
    const button=$('multiStoreSupplierReturnButton'),statusNode=$('multiStoreSupplierReturnStatus');
    const storeId=$('multiStoreSupplierReturnStore')?.value;
    const purchaseId=$('multiStoreSupplierReturnPurchase')?.value;
    const quantity=Number($('multiStoreSupplierReturnQuantity')?.value);
    const method=$('multiStoreSupplierReturnMethod')?.value;
    const reason=$('multiStoreSupplierReturnReason')?.value.trim()||'';
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Accès patron indisponible.';return;}
    const selected=$('multiStoreSupplierReturnPurchase')?.selectedOptions?.[0];
    const remaining=Number(selected?.dataset.remaining);
    if(!storeId||!purchaseId||!Number.isFinite(quantity)||quantity<=0||
       Math.round(quantity*100)!==quantity*100||!Number.isFinite(remaining)||quantity>remaining||
       !['Espèces','Orange Money','Mobile Money'].includes(method)||reason.length<3||reason.length>500){
      if(statusNode)statusNode.textContent='Vérifiez l’achat, la quantité restante, le mode de remboursement et le motif.';
      return;
    }
    const payload={storeId,purchaseId,quantity,method,reason};
    const pending=pendingOperation('multiStoreSupplierReturnButton','supplier_return',payload);
    if(pending.error){statusNode.textContent=pending.error;return;}
    button.disabled=true;
    statusNode.textContent='Vérification de la pièce d’achat, du stock et du remboursement côté serveur…';
    let success=false;
    try{
      const result=await callComptivaStoreWriteOperation(organization.id,storeId,'supplier-return',{
        purchaseId,returnId:'supplier_return_'+pending.id,idempotencyKey:pending.id,quantity,method,reason
      });
      statusNode.textContent=result.alreadyApplied?'Retour fournisseur déjà confirmé ; aucun second mouvement créé.':
        'Retour fournisseur enregistré côté serveur : '+result.refundAmount+' '+result.currency+' · '+method+'.';
      $('multiStoreSupplierReturnQuantity').value='1';
      $('multiStoreSupplierReturnReason').value='';
      await window.comptivaLoadSupplierReturnPurchases();
      if(window.comptivaLoadPatronDashboard)await window.comptivaLoadPatronDashboard();
      success=true;
    }catch(error){
      statusNode.textContent='Retour non confirmé : '+(error.message||error)+'. Réessayez avec les mêmes valeurs pour éviter un doublon.';
    }finally{finishOperation(button,success);}
  };



  window.comptivaApplyCustomerCredit=async function(){
    const button=$('multiStoreCustomerCreditApplyButton'),statusNode=$('multiStoreCustomerCreditApplyStatus');
    const storeId=$('multiStoreCustomerCreditStore')?.value;
    const debtId=$('multiStoreCustomerCreditDebt')?.value.trim();
    const creditId=$('multiStoreCustomerCreditId')?.value.trim();
    const amount=Number($('multiStoreCustomerCreditAmount')?.value);
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Accès patron indisponible.';return;}
    if(!storeId||!debtId||!creditId||!Number.isSafeInteger(amount)||amount<=0){
      statusNode.textContent='Indiquez le magasin, la dette, l’avoir et un montant entier positif.';return;
    }
    const payload={storeId,debtId,creditId,amount};
    const pending=pendingOperation('multiStoreCustomerCreditApplyButton','customer_credit_apply',payload);
    if(pending.error){statusNode.textContent=pending.error;return;}
    button.disabled=true;statusNode.textContent='Vérification du solde de l’avoir et de la dette côté serveur…';
    let success=false;
    try{
      const result=await callComptivaStoreWriteOperation(organization.id,storeId,'customer-credit-apply',{
        debtId,creditId,paymentId:pending.id,
        idempotencyKey:pending.id+'_key',amount
      });
      statusNode.textContent='Avoir appliqué au registre : '+result.amount+' · aucune entrée de caisse créée.';
      $('multiStoreCustomerCreditAmount').value='';
      if(window.comptivaLoadPatronDashboard)await window.comptivaLoadPatronDashboard();
      success=true;
    }catch(error){statusNode.textContent='Utilisation refusée : '+(error.message||error)+'.';}
    finally{finishOperation(button,success);}
  };

  let customerReturnSales=[];
  window.comptivaLoadCustomerReturnSales=async function(){
    const storeId=$('multiStoreCustomerReturnStore')?.value;
    const select=$('multiStoreCustomerReturnSale'),statusNode=$('multiStoreCustomerReturnStatus');
    if(!select)return;
    select.innerHTML='<option value="">Chargement…</option>';
    if(!ready()||!owner()||!storeId){select.innerHTML='<option value="">Choisir un magasin</option>';return;}
    try{
      const result=await callComptivaStoreQueryOperation(organization.id,storeId,'customer-returnable-sales');
      customerReturnSales=Array.isArray(result.sales)?result.sales:[];
      select.innerHTML='<option value="">Choisir une vente</option>'+customerReturnSales.map(s=>
        '<option value="'+esc(s.saleId)+'" data-remaining="'+esc(String(s.maxReturnQuantity))+'" data-paid="'+esc(String(s.paidAmount))+'">'+
        esc(s.productName)+' · max retournable '+esc(String(s.maxReturnQuantity))+' · encaissé '+esc(String(s.paidAmount))+' '+esc(s.currency)+' · '+esc(s.saleId)+'</option>').join('');
      if(statusNode)statusNode.textContent=result.truncated?'Liste limitée aux 200 premières ventes.':
        (customerReturnSales.length?'Ventes retournables chargées depuis Firebase.':'Aucune vente retournable.');
    }catch(error){
      select.innerHTML='<option value="">Chargement impossible</option>';
      if(statusNode)statusNode.textContent='Ventes retournables indisponibles : '+(error.message||error);
    }
  };

  window.comptivaRecordCustomerReturn=async function(){
    const button=$('multiStoreCustomerReturnButton'),statusNode=$('multiStoreCustomerReturnStatus');
    const storeId=$('multiStoreCustomerReturnStore')?.value;
    const saleId=$('multiStoreCustomerReturnSale')?.value;
    const quantity=Number($('multiStoreCustomerReturnQuantity')?.value);
    const method=$('multiStoreCustomerReturnMethod')?.value;
    const reason=$('multiStoreCustomerReturnReason')?.value.trim()||'';
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Accès patron indisponible.';return;}
    const selected=$('multiStoreCustomerReturnSale')?.selectedOptions?.[0];
    const remaining=Number(selected?.dataset.remaining);
    if(!storeId||!saleId||!Number.isFinite(quantity)||quantity<=0||
       Math.round(quantity*100)!==quantity*100||!Number.isFinite(remaining)||quantity>remaining||
       !['Espèces','Orange Money','Mobile Money','Avoir client'].includes(method)||reason.length<3||reason.length>500){
      if(statusNode)statusNode.textContent='Vérifiez la vente, la quantité restante, le mode de remboursement et le motif.';
      return;
    }
    const payload={storeId,saleId,quantity,method,reason};
    const pending=pendingOperation('multiStoreCustomerReturnButton','customer_return',payload);
    if(pending.error){statusNode.textContent=pending.error;return;}
    button.disabled=true;
    statusNode.textContent='Vérification de la vente, des remboursements déjà effectués et du stock côté serveur…';
    let success=false;
    try{
      const result=await callComptivaStoreWriteOperation(organization.id,storeId,'customer-return',{
        saleId,returnId:'customer_return_'+pending.id,
        idempotencyKey:pending.id,quantity,method,reason
      });
      statusNode.textContent=result.alreadyApplied?'Retour client déjà confirmé ; aucun second mouvement créé.':
        'Retour client enregistré côté serveur : '+result.refundAmount+' '+result.currency+' · '+method+'.';
      $('multiStoreCustomerReturnQuantity').value='1';
      $('multiStoreCustomerReturnReason').value='';
      await window.comptivaLoadCustomerReturnSales();
      if(window.comptivaLoadPatronDashboard)await window.comptivaLoadPatronDashboard();
      success=true;
    }catch(error){
      statusNode.textContent='Retour non confirmé : '+(error.message||error)+'. Réessayez avec les mêmes valeurs pour éviter un doublon.';
    }finally{finishOperation(button,success);}
  };

  let supplierProducts=[];
  window.comptivaLoadSupplierProducts=async function(){
    const storeId=$('multiStoreSupplierStore')?.value, node=$('multiStoreSupplierLines');
    if(!node)return;
    const currencySelect=$('multiStoreSupplierCurrency'),selectedStore=stores.find(item=>item.id===storeId);
    if(currencySelect){const allowed=selectedStore?.currencyMode==='XOF_ONLY'?['XOF']:selectedStore?.currencyMode==='GNF_AND_XOF'?['GNF','XOF']:['GNF'];const previous=currencySelect.value;currencySelect.innerHTML=allowed.map(code=>'<option value="'+code+'">'+(code==='XOF'?'FCFA (XOF)':'GNF')+'</option>').join('');currencySelect.value=allowed.includes(previous)?previous:allowed[0];}
    supplierProducts=[];
    if(!storeId){node.innerHTML='<div class="empty">Choisissez un magasin pour charger ses produits.</div>';return;}
    node.textContent='Chargement des produits…';
    try{
      const result=await callComptivaTaskFunction('getStoreTransferProducts',{orgId:organization.id,storeId});
      supplierProducts=Array.isArray(result.products)?result.products:[];
      node.innerHTML='';
      window.comptivaAddSupplierLine();
      if(!supplierProducts.length)node.innerHTML='<div class="empty">Aucun produit disponible dans ce magasin.</div>';
    }catch(error){node.textContent='Catalogue indisponible : '+(error.message||error);}
  };
  window.comptivaAddSupplierLine=function(){
    const node=$('multiStoreSupplierLines');if(!node)return;
    if(node.querySelectorAll('[data-supplier-line]').length>=50)return status('Maximum de 50 lignes par commande.',true);
    const row=document.createElement('div');row.dataset.supplierLine='1';row.className='formgrid';
    const options='<option value="">Choisir un produit</option>'+supplierProducts.map(p=>'<option value="'+esc(p.productId)+'">'+esc(p.name)+' · stock '+esc(p.quantity)+'</option>').join('');
    const currency=$('multiStoreSupplierCurrency')?.value||'GNF';
    row.innerHTML='<div class="field"><label>Produit</label><select data-product>'+options+'</select></div><div class="field"><label>Quantité commandée</label><input data-quantity type="number" min="0.01" step="0.01" value="1"></div><div class="field"><label>Coût unitaire ('+esc(currency)+')</label><input data-cost type="number" min="1" step="1"></div><div class="field"><button class="soft" type="button" data-remove>Retirer</button></div>';
    row.querySelector('[data-remove]').addEventListener('click',()=>row.remove());
    node.appendChild(row);
  };
  window.comptivaCreateSupplierOrder=async function(){
    if(!ready()||!owner())return status('Seul le patron connecté peut créer une commande fournisseur.',true);
    const storeId=$('multiStoreSupplierStore')?.value,supplierName=$('multiStoreSupplierName')?.value.trim();
    const currency=$('multiStoreSupplierCurrency')?.value||'GNF';
    const store=stores.find(item=>item.id===storeId&&item.status==='active');
    const acceptedCurrencies=store?.currencyMode==='XOF_ONLY'?['XOF']:store?.currencyMode==='GNF_AND_XOF'?['GNF','XOF']:['GNF'];
    const supplierPhone=$('multiStoreSupplierPhone')?.value.trim()||'',notes=$('multiStoreSupplierNotes')?.value.trim()||'';
    const rows=Array.from($('multiStoreSupplierLines')?.querySelectorAll('[data-supplier-line]')||[]);
    const lines=rows.map(row=>({productId:row.querySelector('[data-product]')?.value,
      quantity:Number(row.querySelector('[data-quantity]')?.value),unitCost:Number(row.querySelector('[data-cost]')?.value)}));
    if(!storeId||!store||!acceptedCurrencies.includes(currency)||!supplierName||!lines.length||lines.some(x=>!x.productId||!Number.isFinite(x.quantity)||x.quantity<=0||Math.round(x.quantity*100)!==x.quantity*100||!Number.isSafeInteger(x.unitCost)||x.unitCost<=0))
      return status('Renseignez le magasin, le fournisseur et chaque produit, quantité et coût unitaire.',true);
    const ids=lines.map(x=>x.productId);if(new Set(ids).size!==ids.length)return status('Chaque produit doit apparaître une seule fois dans la commande.',true);
    const orderId='supplier_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    const idempotencyKey='supplier_create_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    const button=$('multiStoreSupplierCreateButton');if(button)button.disabled=true;
    try{
      await callComptivaTaskFunction('createSupplierOrder',{orgId:organization.id,storeId,orderId,idempotencyKey,supplierName,supplierPhone,notes,currency,lines});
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

  function configureSaleCurrencySelect(id,result){
    const select=$(id),accepted=result.acceptedCurrencies;
    if(!select||!Array.isArray(accepted)||!accepted.length||
      accepted.some(code=>!['GNF','XOF'].includes(code))||
      new Set(accepted).size!==accepted.length||!accepted.includes(result.primaryCurrency))
      throw new Error('Configuration des devises du magasin invalide.');
    select.innerHTML=accepted.map(code=>'<option value="'+code+'">'+(code==='XOF'?'FCFA (XOF)':'GNF')+'</option>').join('');
    select.value=result.primaryCurrency;
    select.disabled=accepted.length===1;
  }
  function saleCurrencyLabel(currency){return currency==='XOF'?'FCFA (XOF)':'GNF';}
  function saleUnitPrice(product,currency){
    const value=product&&product.salePrices&&product.salePrices[currency];
    return Number.isSafeInteger(value)&&value>0?value:null;
  }
  function validateSaleCatalogPrices(products,acceptedCurrencies){
    for(const product of products){
      for(const currency of acceptedCurrencies){
        if(saleUnitPrice(product,currency)===null)
          throw new Error('Prix '+saleCurrencyLabel(currency)+' manquant pour '+String(product.name||product.productId)+'. Aucune vente ne peut être enregistrée.');
      }
    }
  }

  let sellerSaleProducts = [];
  window.comptivaLoadSellerSaleCatalog = async function(){
    const storeId=$('multiStoreSellerSalesStore')?.value;
    const select=$('multiStoreSellerSalesProduct');
    const statusNode=$('multiStoreSellerSalesStatus');
    if(!storeId||!select)return;
    select.innerHTML='<option value="">Chargement du catalogue…</option>';
    try{
      const result=await callComptivaStoreReadOperation(organization.id,storeId,'sale-catalog');
      sellerSaleProducts=Array.isArray(result.products)?result.products:[];
      configureSaleCurrencySelect('multiStoreSellerSalesCurrency',result);
      validateSaleCatalogPrices(sellerSaleProducts,result.acceptedCurrencies);
      const currency=result.primaryCurrency;
      select.innerHTML='<option value="">Choisir un article</option>'+sellerSaleProducts.map(p=>'<option value="'+esc(p.productId)+'">'+esc(p.name)+' · '+Number(saleUnitPrice(p,currency)).toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency)+' · stock '+esc(p.quantity)+'</option>').join('');
      if(!sellerSaleProducts.length)select.innerHTML='<option value="">Aucun article vendable dans ce magasin</option>';
      window.comptivaUpdateSellerSaleTotal();
      if(statusNode)statusNode.textContent=result.truncated?'Catalogue limité aux 200 premiers articles.':'';
    }catch(error){select.innerHTML='<option value="">Catalogue indisponible</option>';if(statusNode)statusNode.textContent='Impossible de charger le catalogue : '+(error.message||error);}
  };
  window.comptivaUpdateSellerSaleTotal = function(){
    const product=sellerSaleProducts.find(p=>p.productId===$('multiStoreSellerSalesProduct')?.value);
    const currency=$('multiStoreSellerSalesCurrency')?.value||'GNF',price=saleUnitPrice(product,currency);
    const qty=Number($('multiStoreSellerSalesQuantity')?.value||0);
    const node=$('multiStoreSellerSalesTotal');
    if(!node)return;
    if(!product||price===null||!Number.isFinite(qty)||qty<=0){node.textContent='Sélectionnez un article, une devise autorisée et une quantité valide.';return;}
    node.textContent='Prix unitaire : '+price.toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency)+' · Total : '+Math.round(qty*price).toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency)+' · Stock : '+Number(product.quantity).toLocaleString('fr-FR');
  };
  window.comptivaRecordStoreSale = async function(){
    const button=$('multiStoreSellerSaleButton'),statusNode=$('multiStoreSellerSalesStatus');
    if(!ready()||!organization||!button)return;
    const storeId=$('multiStoreSellerSalesStore').value,productId=$('multiStoreSellerSalesProduct').value;
    const product=sellerSaleProducts.find(p=>p.productId===productId);
    const currency=$('multiStoreSellerSalesCurrency').value,unitPrice=saleUnitPrice(product,currency);
    const qty=Number($('multiStoreSellerSalesQuantity').value),method=$('multiStoreSellerSalesMethod').value;
    const cashAmount=Number($('multiStoreSellerSalesCash').value||0),mobileAmount=Number($('multiStoreSellerSalesMobile').value||0);
    const clientName=$('multiStoreSellerSalesClient').value.trim(),clientPhone=$('multiStoreSellerSalesPhone').value.trim();
    if(!storeId||!product||unitPrice===null||!Number.isFinite(qty)||qty<=0||Math.round(qty*100)!==qty*100){statusNode.textContent='Choisissez un magasin, un article, une devise autorisée et une quantité valide.';return;}
    if(qty>Number(product.quantity)){statusNode.textContent='Stock insuffisant dans ce magasin.';return;}
    const total=Math.round(qty*unitPrice);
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
      const result=await callComptivaBusinessEndpoint('/api/sales/record',{saleId:'sale_'+operation.id,idempotencyKey:operation.id,productId,quantity:qty,method,cashAmount,mobileAmount,clientName,clientPhone,currency},{orgId:organization.id,storeId});
      finishOperation(button,true);
      statusNode.textContent='Vente enregistrée dans ce magasin · '+Number(result.total).toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency)+(result.debtId?' · dette client créée':'')+(result.alreadyApplied?' · confirmation récupérée':'')+'.';
      $('multiStoreSellerSalesQuantity').value='1';$('multiStoreSellerSalesClient').value='';$('multiStoreSellerSalesPhone').value='';
      await window.comptivaLoadSellerSaleCatalog();
    }catch(error){button.disabled=false;statusNode.textContent='Vente non confirmée. Réessayez avec exactement les mêmes informations pour éviter un doublon : '+(error.message||error);}
  };

  let patronSaleProducts=[],patronSaleCurrencyPolicy=null;
  window.comptivaLoadPatronSaleCatalog=async function(){
    const storeId=$('multiStoreOwnerSalesStore')?.value,select=$('multiStoreOwnerSalesProduct'),statusNode=$('multiStoreOwnerSalesStatus');
    if(!storeId||!select)return;
    select.innerHTML='<option value="">Chargement du catalogue…</option>';
    try{
      const result=await callComptivaStoreReadOperation(organization.id,storeId,'sale-catalog');
      patronSaleProducts=Array.isArray(result.products)?result.products:[];
      patronSaleCurrencyPolicy=result;
      const priceProductSelect=$('multiStoreOwnerPriceProduct');
      if(priceProductSelect){
        const previous=priceProductSelect.value;
        priceProductSelect.innerHTML='<option value="">Choisir un produit</option>'+patronSaleProducts.map(p=>'<option value="'+esc(p.productId)+'">'+esc(p.name)+'</option>').join('');
        if(patronSaleProducts.some(p=>p.productId===previous))priceProductSelect.value=previous;
      }
      configureSaleCurrencySelect('multiStoreOwnerSalesCurrency',result);
      window.comptivaUpdateProductPriceEditor();
      validateSaleCatalogPrices(patronSaleProducts,result.acceptedCurrencies);
      const currency=result.primaryCurrency;
      select.innerHTML='<option value="">Choisir un article</option>'+patronSaleProducts.map(p=>'<option value="'+esc(p.productId)+'">'+esc(p.name)+' · '+Number(saleUnitPrice(p,currency)).toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency)+' · stock '+esc(p.quantity)+'</option>').join('');
      if(!patronSaleProducts.length)select.innerHTML='<option value="">Aucun article vendable dans ce magasin</option>';
      window.comptivaUpdatePatronSaleTotal();
      if(statusNode)statusNode.textContent=result.truncated?'Catalogue limité aux 200 premiers articles.':'';
    }catch(error){select.innerHTML='<option value="">Catalogue indisponible</option>';if(statusNode)statusNode.textContent='Impossible de charger le catalogue : '+(error.message||error);}
  };
  window.comptivaUpdateProductPriceEditor=function(){
    const product=patronSaleProducts.find(p=>p.productId===$('multiStoreOwnerPriceProduct')?.value);
    const currency=$('multiStoreOwnerPriceCurrency')?.value||'GNF';
    const amount=$('multiStoreOwnerPriceAmount'),statusNode=$('multiStoreOwnerPriceStatus');
    if(amount)amount.value=product&&saleUnitPrice(product,currency)!==null?String(saleUnitPrice(product,currency)):'';
    if(statusNode){
      if(!product)statusNode.textContent='Choisissez un produit et le magasin dans le formulaire de vente.';
      else if(!(patronSaleCurrencyPolicy?.acceptedCurrencies||['GNF']).includes(currency))
        statusNode.textContent='Prix à préparer : '+saleCurrencyLabel(currency)+' n’est pas encore activé pour ce magasin.';
      else statusNode.textContent='Prix actuel du produit : '+(amount&&amount.value?Number(amount.value).toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency):'aucun prix configuré')+'.';
    }
  };
  window.comptivaUpdateProductPrice=async function(){
    const statusNode=$('multiStoreOwnerPriceStatus'),button=$('multiStoreOwnerPriceSaveButton');
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Seul le patron connecté peut modifier les prix.';return;}
    const storeId=$('multiStoreOwnerSalesStore')?.value;
    const productId=$('multiStoreOwnerPriceProduct')?.value;
    const currency=$('multiStoreOwnerPriceCurrency')?.value;
    const amount=Number($('multiStoreOwnerPriceAmount')?.value);
    if(!storeId||!productId||!['GNF','XOF'].includes(currency)||!Number.isSafeInteger(amount)||amount<=0){
      if(statusNode)statusNode.textContent='Choisissez un magasin, un produit, une devise et un prix entier strictement positif.';
      return;
    }
    button.disabled=true;
    if(statusNode)statusNode.textContent='Enregistrement sécurisé du prix et de son historique…';
    try{
      const result=await callComptivaStorePriceWriteOperation(organization.id,storeId,'product-prices-update',{productId,currency,amount});
      if(statusNode)statusNode.textContent=result.alreadyApplied
        ?'Ce prix était déjà enregistré : aucune écriture ni ligne d’audit supplémentaire.'
        :'Prix '+saleCurrencyLabel(currency)+' enregistré. Modification ajoutée au registre d’audit.';
      await window.comptivaLoadPatronSaleCatalog();
    }catch(error){
      if(statusNode)statusNode.textContent='Prix non confirmé. '+(error.message||error);
    }finally{button.disabled=false;}
  };
  window.comptivaUpdatePatronSaleTotal=function(){
    const product=patronSaleProducts.find(p=>p.productId===$('multiStoreOwnerSalesProduct')?.value);
    const currency=$('multiStoreOwnerSalesCurrency')?.value||'GNF',price=saleUnitPrice(product,currency);
    const qty=Number($('multiStoreOwnerSalesQuantity')?.value||0),node=$('multiStoreOwnerSalesTotal');
    if(!node)return;
    if(!product||price===null||!Number.isFinite(qty)||qty<=0){node.textContent='Sélectionnez un article, une devise autorisée et une quantité valide.';return;}
    node.textContent='Prix unitaire : '+price.toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency)+' · Total : '+Math.round(qty*price).toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency)+' · Stock : '+Number(product.quantity).toLocaleString('fr-FR');
  };
  window.comptivaRecordStoreExpense=async function(){
    const button=$('multiStoreOwnerExpenseButton'),statusNode=$('multiStoreOwnerExpenseStatus');
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Accès patron indisponible.';return;}
    const storeId=$('multiStoreOwnerSalesStore')?.value;
    const store=stores.find(item=>item.id===storeId&&item.status==='active');
    const category=$('multiStoreOwnerExpenseCategory')?.value?.trim()||'';
    const description=$('multiStoreOwnerExpenseDescription')?.value?.trim()||'';
    const amount=Number($('multiStoreOwnerExpenseAmount')?.value);
    const currency=$('multiStoreOwnerExpenseCurrency')?.value;
    const date=$('multiStoreOwnerExpenseDate')?.value;
    const method=$('multiStoreOwnerExpenseMethod')?.value;
    const note=$('multiStoreOwnerExpenseNote')?.value||'';
    const allowed=store?.currencyMode==='XOF_ONLY'?['XOF']:store?.currencyMode==='GNF_AND_XOF'?['GNF','XOF']:['GNF'];
    if(!storeId||!store||!category||category.length>80||!description||description.length>240||
       !Number.isSafeInteger(amount)||amount<=0||!allowed.includes(currency)||
       !date||!['Espèces','Orange Money','Mobile Money','Autre'].includes(method)||note.length>500){
      if(statusNode)statusNode.textContent='Vérifiez le magasin, la catégorie, la description, le montant entier, la devise autorisée, la date et le mode de paiement.';
      return;
    }
    const payload={storeId,category,description,amount,currency,date,method,note};
    const pending=pendingOperation('multiStoreOwnerExpenseButton','expense',payload);
    if(pending.error){statusNode.textContent=pending.error;return;}
    button.disabled=true;
    statusNode.textContent='Validation serveur et écriture transactionnelle du registre financier…';
    let success=false;
    try{
      const result=await callComptivaStoreWriteOperation(organization.id,storeId,'expense-record',{
        expenseId:'expense_'+pending.id,idempotencyKey:pending.id,
        category,description,amount,currency,date,method,note
      });
      statusNode.textContent=result.alreadyApplied?'Cette dépense avait déjà été enregistrée. Aucun doublon créé.':'Dépense enregistrée côté serveur et inscrite au registre financier.';
      $('multiStoreOwnerExpenseCategory').value='';
      $('multiStoreOwnerExpenseDescription').value='';
      $('multiStoreOwnerExpenseAmount').value='';
      $('multiStoreOwnerExpenseNote').value='';
      if(window.comptivaLoadPatronDashboard)await window.comptivaLoadPatronDashboard();
      success=true;
    }catch(error){
      statusNode.textContent='Dépense non confirmée : '+(error.message||error)+'. Réessayez avec les mêmes valeurs pour éviter un doublon.';
    }finally{finishOperation(button,success);}
  };

  window.comptivaLoadCancellableCreditSales=async function(){
    const select=$('multiStoreOwnerCancellableSale'),statusNode=$('multiStoreOwnerCancelSaleStatus');
    const storeId=$('multiStoreOwnerSalesStore')?.value;
    if(!select)return;
    select.innerHTML='<option value="">Chargement des ventes éligibles…</option>';
    if(!ready()||!owner()||!storeId){select.innerHTML='<option value="">Choisir un magasin actif</option>';return;}
    try{
      const result=await callComptivaStoreQueryOperation(organization.id,storeId,'cancellable-credit-sales');
      const sales=Array.isArray(result.sales)?result.sales:[];
      select.innerHTML='<option value="">Choisir une vente à crédit impayée</option>'+
        sales.map(s=>'<option value="'+esc(s.saleId)+'">'+esc(s.productName)+' · '+esc(String(s.quantity))+' unité(s) · '+esc(s.saleId)+'</option>').join('');
      if(result.truncated&&statusNode)statusNode.textContent='Liste limitée aux 200 premières ventes du magasin.';
      else if(statusNode)statusNode.textContent=sales.length?'Ventes éligibles chargées depuis le serveur.':'Aucune vente à crédit impayée éligible.';
    }catch(error){
      select.innerHTML='<option value="">Chargement impossible</option>';
      if(statusNode)statusNode.textContent='Liste des ventes indisponible : '+(error.message||error);
    }
  };

  window.comptivaCancelStoreCreditSale=async function(){
    const button=$('multiStoreOwnerCancelSaleButton'),statusNode=$('multiStoreOwnerCancelSaleStatus');
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Accès patron indisponible.';return;}
    const storeId=$('multiStoreOwnerSalesStore')?.value,saleId=$('multiStoreOwnerCancellableSale')?.value;
    if(!storeId||!saleId){statusNode.textContent='Choisissez une vente à crédit éligible.';return;}
    if(!window.confirm('Confirmer l’annulation de cette vente ? Le serveur vérifiera qu’aucun remboursement n’existe et restaurera le stock une seule fois.'))return;
    const pending=pendingOperation('multiStoreOwnerCancelSaleButton','sale_cancel',{storeId,saleId});
    if(pending.error){statusNode.textContent=pending.error;return;}
    button.disabled=true;statusNode.textContent='Vérification de la dette, des remboursements et du stock côté serveur…';
    let success=false;
    try{
      const result=await callComptivaStoreWriteOperation(organization.id,storeId,'credit-sale-cancel',{
        saleId,idempotencyKey:pending.id
      });
      statusNode.textContent=result.alreadyApplied?'Cette annulation avait déjà été appliquée. Aucun second mouvement créé.':'Vente annulée côté serveur ; dette clôturée et stock restauré une seule fois.';
      await window.comptivaLoadCancellableCreditSales();
      await window.comptivaLoadPatronSaleCatalog();
      if(window.comptivaLoadPatronDashboard)await window.comptivaLoadPatronDashboard();
      success=true;
    }catch(error){
      statusNode.textContent='Annulation refusée ou non confirmée : '+(error.message||error);
    }finally{finishOperation(button,success);}
  };

  window.comptivaRecordPatronSale=async function(){
    const button=$('multiStoreOwnerSaleButton'),statusNode=$('multiStoreOwnerSalesStatus');
    if(!ready()||!owner()||!button){if(statusNode)statusNode.textContent='Accès patron indisponible.';return;}
    const storeId=$('multiStoreOwnerSalesStore').value,productId=$('multiStoreOwnerSalesProduct').value;
    const product=patronSaleProducts.find(p=>p.productId===productId),qty=Number($('multiStoreOwnerSalesQuantity').value);
    const currency=$('multiStoreOwnerSalesCurrency').value,unitPrice=saleUnitPrice(product,currency);
    const method=$('multiStoreOwnerSalesMethod').value,cashAmount=Number($('multiStoreOwnerSalesCash').value||0),mobileAmount=Number($('multiStoreOwnerSalesMobile').value||0);
    const clientName=$('multiStoreOwnerSalesClient').value.trim(),clientPhone=$('multiStoreOwnerSalesPhone').value.trim();
    if(!storeId||!product||unitPrice===null||!Number.isFinite(qty)||qty<=0||Math.round(qty*100)!==qty*100){statusNode.textContent='Choisissez un magasin, un article, une devise autorisée et une quantité valide.';return;}
    if(qty>Number(product.quantity)){statusNode.textContent='Stock insuffisant dans ce magasin.';return;}
    const total=Math.round(qty*unitPrice),paid=method==='Crédit client'?0:(method==='Mixte'?cashAmount+mobileAmount:total);
    if(!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(cashAmount)||cashAmount<0||!Number.isSafeInteger(mobileAmount)||mobileAmount<0||paid>total||(method==='Mixte'&&paid<=0)){
      statusNode.textContent='Vérifiez les montants encaissés.';return;
    }
    if(total-paid>0&&!clientName){statusNode.textContent='Le nom du client est obligatoire pour créer la dette.';return;}
    const payload={storeId,productId,qty,method,cashAmount,mobileAmount,clientName,clientPhone};
    const operation=pendingOperation('multiStoreOwnerSaleButton','store_sale',payload);
    if(operation.error){statusNode.textContent=operation.error;return;}
    button.disabled=true;statusNode.textContent='Enregistrement sécurisé en cours…';
    try{
      const result=await callComptivaBusinessEndpoint('/api/sales/record',{saleId:'sale_'+operation.id,idempotencyKey:operation.id,productId,quantity:qty,method,cashAmount,mobileAmount,clientName,clientPhone,currency},{orgId:organization.id,storeId});
      finishOperation(button,true);
      statusNode.textContent='Vente enregistrée dans ce magasin · '+Number(result.total).toLocaleString('fr-FR')+' '+saleCurrencyLabel(currency)+(result.debtId?' · dette client créée':'')+(result.alreadyApplied?' · confirmation récupérée':'')+'.';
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
      // Tout nouveau magasin démarre explicitement en GNF : aucun écran ne
      // doit deviner une devise absente avant la configuration du patron.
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
