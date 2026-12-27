const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');

// Firebase environment isolation: host-based config must map TEST and Production explicitly.
if (!html.includes("environment:isTest?'test':'production'") ||
    !html.includes("projectId:'comptiva-test'") ||
    !html.includes("projectId:'comptiva-6c3cb'") ||
    !html.includes("expectedFirebaseProject=COMPTIVA_ENV_CONFIG&&COMPTIVA_ENV_CONFIG.environment==='test'?'comptiva-test':'comptiva-6c3cb'")) {
  throw new Error('Firebase must select the exact TEST or Production project from the deployment hostname and fail closed on mismatch.');
}
if (!html.includes("publicApiUrl:isTest?'':'https://comptiva-public-api.aichamalal224.workers.dev'")) {
  throw new Error('Only the Production environment may configure the COMPTIVA PUB Worker; TEST must remain disconnected.');
}
if (!html.includes("typeof COMPTIVA_ENV_CONFIG.publicApiUrl==='string'") || !html.includes('if(!COMPTIVA_PUBLIC_API)throw new Error')) {
  throw new Error('COMPTIVA PUB API must be explicitly configured per environment and fail closed when absent.');
}
if (!html.includes('creatorIdentityMatches') || !html.includes("String(user.email||'').trim().toLowerCase()===KREDI_CREATOR_EMAIL")) {
  throw new Error('The configured Creator email must see the Creator entry even when Firebase email verification is still pending.');
}
if (!html.includes('fresh.sendEmailVerification()') || !html.includes('Lien de vérification envoyé à')) {
  throw new Error('An unverified configured Creator account must receive a secure email-verification recovery path.');
}
if (!html.includes("claims.email_verified===true&&String(claims.email||'').trim().toLowerCase()===KREDI_CREATOR_EMAIL")) {
  throw new Error('Showing the Creator entry must not weaken server-token email verification.');
}
if (!html.includes('await activeUser.reload()') || !html.includes('await refreshedUser.getIdTokenResult(true)')) {
  throw new Error('Creator navigation must use a refreshed Firebase profile and token claims before role gating.');
}
const mobileToolsStart = html.indexOf('<div class="mobile-tools" aria-label="Langue">');
const mobileToolsEnd = html.indexOf('</div>', mobileToolsStart);
if (mobileToolsStart < 0 || mobileToolsEnd < 0 || /printLatest(Sale|Debt|Payment)/.test(html.slice(mobileToolsStart, mobileToolsEnd))) {
  throw new Error('The Plus menu must not duplicate printer actions; keep printing under the single Imprimer navigation entry.');
}
const mobilePrintStart = html.indexOf('<div id="mobilePrintMenu"');
const mobilePrintEnd = html.indexOf('</div>', mobilePrintStart);
if (mobilePrintStart < 0 || mobilePrintEnd < 0 || /🖨/.test(html.slice(mobilePrintStart, mobilePrintEnd))) {
  throw new Error('The Imprimer menu should contain text-only print actions without repeated printer icons.');
}
if (!html.includes('id="mobilePrintButton"') || !html.includes('<b>🖨</b>Imprimer')) {
  throw new Error('Keep exactly one printer icon on the mobile Imprimer navigation button.');
}

if (!html.includes("krediFirebaseConfig.projectId!==expectedFirebaseProject")) {
  throw new Error('Firebase initialization must fail closed unless the exact environment project is configured.');
}

/* Merchant currency onboarding: no silent currency assumption for new accounts. */
const currencyHelpersStart = html.indexOf('function comptivaHasLegacyCurrencyData(){');
const currencyHelpersEnd = html.indexOf('window.comptivaCurrencyCode=currencyCode;', currencyHelpersStart);
if (currencyHelpersStart < 0 || currencyHelpersEnd < 0) throw new Error('Merchant currency helpers are missing.');
const currencyHelpers = html.slice(currencyHelpersStart, currencyHelpersEnd);
const merchantCurrencyContext = { db: { products: [], sales: [], debts: [], payments: [], purchases: [], expenses: [] } };
vm.runInNewContext(currencyHelpers + '; this.selectedCurrency=comptivaSelectedCurrency; this.hasCurrency=comptivaHasCurrencySelection;', merchantCurrencyContext);
if (merchantCurrencyContext.selectedCurrency() !== '' || merchantCurrencyContext.hasCurrency()) {
  throw new Error('A new merchant without financial history must be prompted to choose GNF or XOF; no silent GNF default is allowed.');
}
merchantCurrencyContext.db.profile = { currency: 'XOF' };
if (merchantCurrencyContext.selectedCurrency() !== 'XOF' || !merchantCurrencyContext.hasCurrency()) {
  throw new Error('A saved XOF selection must be recognized after profile reload.');
}
merchantCurrencyContext.db.profile = {};
merchantCurrencyContext.db.products = [{ id: 'LEGACY-PRODUCT' }];
if (merchantCurrencyContext.selectedCurrency() !== 'GNF') {
  throw new Error('Legacy accounts with existing product history must retain the GNF compatibility rule.');
}
if (!html.includes('id="currencyTopMenu"') ||
    !html.includes("chooseMerchantCurrency('GNF')") ||
    !html.includes("chooseMerchantCurrency('XOF')") ||
    !html.includes('toggleCurrencyMenu()') ||
    !html.includes('aria-expanded="false"')) {
  throw new Error('Currency menu must expose direct GNF and FCFA choices from the top bar');
}
if (!html.includes('id="currencyTopButton"') ||
    !html.includes('id="currencyTopButtonLabel"') ||
    !html.includes('Devise : à choisir') ||
    !html.includes("function chooseMerchantCurrency(code)") ||
    !html.includes("const selected=comptivaSelectedCurrency(),hasHistory=window.comptivaOwnerStoreMode===true||comptivaHasLegacyCurrencyData()") || !html.includes("db.profile={...(previousProfile||{}),currency:code,updatedAt:new Date().toISOString()}") || !html.includes("if(!saveDB()){db.profile=previousProfile;") ||
    !html.includes("label.textContent=selected==='GNF'?'Devise : GNF':selected==='XOF'?'Devise : FCFA':'Devise : à choisir'") ||
    !html.includes("currencyNotice.classList.remove('hidden')") ||
    !html.includes("currencyNotice.classList.add('hidden')")) {
  throw new Error('The top-bar currency menu must open the profile, display the saved GNF/XOF selection, and show or hide the dashboard prompt correctly.');
}
if (!html.includes("Object.keys(db.profile).some(key=>!['name','phone','address','currency','updatedAt'].includes(key))")) {
  throw new Error('The saved currency field must be accepted by local profile integrity validation.');
}
if (!html.includes("(Array.isArray(db.products)&&db.products.length>0)")) {
  throw new Error('Any existing product history must lock the legacy currency consistently with the GNF compatibility rule.');
}
const profileFormStart = html.indexOf("if(kind==='profile'){");
const profileFormEnd = html.indexOf("\nif(kind===", profileFormStart);
if (profileFormStart < 0 || profileFormEnd < 0 ||
    !html.slice(profileFormStart, profileFormEnd).includes("field('currency','Devise choisie par le commerçant'")) {
  throw new Error('Merchant profile must expose the GNF/XOF currency selector.');
}


/* Payment destination visibility: never hide the currency context when none is selected. */
const paymentRenderStart = html.indexOf('function renderPaymentConfig(){');
const paymentRenderEnd = html.indexOf('\nasync function loadPaymentConfig(){', paymentRenderStart);
if (paymentRenderStart < 0 || paymentRenderEnd < 0) throw new Error('Payment configuration renderer is missing.');
const paymentRenderSource = html.slice(paymentRenderStart, paymentRenderEnd);
if (!paymentRenderSource.includes("currency?[currency]:['GNF','XOF']") ||
    !paymentRenderSource.includes("provider.method+' · '+currencyName") ||
    !paymentRenderSource.includes("account.number") ||
    !paymentRenderSource.includes("account.beneficiaryName") ||
    !paymentRenderSource.includes("'Numéro non configuré'")) {
  throw new Error('Payment screen must show the Orange Money/MTN beneficiary state separately for GNF and XOF.');
}
/* Functional profile-currency checks: GNF/XOF save path and legacy lock. */
const profileSaveStart = html.indexOf("if(currentForm==='profile'){");
const profileSaveEnd = html.indexOf("\nif(currentForm==='client')", profileSaveStart);
if (profileSaveStart < 0 || profileSaveEnd < 0) throw new Error('Merchant profile save handler is missing.');
const profileSaveBlock = html.slice(profileSaveStart, profileSaveEnd);
function exerciseProfileCurrency(currency, products = []) {
  const alerts = [];
  const context = {
    currentForm: 'profile',
    db: { profile: {}, products, sales: [], debts: [], payments: [], purchases: [], expenses: [], saleReturns: [], supplierReturns: [], customerCredits: [], financialOperations: [] },
    v: { businessName: 'Commerce TEST', businessPhone: '', businessAddress: '', currency },
    window: { comptivaOwnerStoreMode: false },
    alert: message => alerts.push(String(message)),
    Date
  };
  vm.runInNewContext('function saveProfile(){' + profileSaveBlock + '} this.saveProfile=saveProfile;', context);
  context.saveProfile();
  return { profile: context.db.profile, alerts };
}
for (const currency of ['GNF', 'XOF']) {
  const result = exerciseProfileCurrency(currency);
  if (result.profile.currency !== currency || result.alerts.length) {
    throw new Error('A new merchant must be able to save the selected ' + currency + ' currency without a validation error.');
  }
}
const legacyCurrencyAttempt = exerciseProfileCurrency('XOF', [{ id: 'LEGACY-PRODUCT', name: 'Produit historique' }]);
if (legacyCurrencyAttempt.profile.currency || !legacyCurrencyAttempt.alerts.some(message => message.includes('devise est verrouillée'))) {
  throw new Error('A legacy merchant with an existing product must be prevented from changing its historical currency.');
}
if (!html.includes("const payload=JSON.stringify(db)") ||
    !html.includes("krediStore.runTransaction(async transaction=>") ||
    !html.includes("transaction.set(ref,{db:merged") ||
    !html.includes("Object.keys(data.profile).some(key=>!['name','phone','address','updatedAt','currency'].includes(key))")) {
  throw new Error('The saved profile currency must remain part of the Firestore transaction payload and accepted profile schema.');
}
const currencyMergeStart = html.indexOf('function krediThreeWayMergeDatabases(');
const currencyMergeEnd = html.indexOf('\nfunction krediMergeDatabases(', currencyMergeStart);
if (currencyMergeStart < 0 || currencyMergeEnd < 0 ||
    !html.slice(currencyMergeStart, currencyMergeEnd).includes('merged.profile=localChanged?l:r')) {
  throw new Error('Three-way Firestore synchronization must preserve the selected merchant profile currency.');
}
const currencySaveFormStart = html.indexOf('function saveForm(e)');
const currencySaveFormEnd = html.indexOf('\nfunction openPaymentFor(', currencySaveFormStart);
const currencySaveDbStart = html.indexOf('function saveDB(){');
const currencySaveDbEnd = html.indexOf('\nfunction id(', currencySaveDbStart);
if (currencySaveFormStart < 0 || currencySaveFormEnd < 0 || !html.slice(currencySaveFormStart, currencySaveFormEnd).includes('if(!saveDB())') ||
    currencySaveDbStart < 0 || currencySaveDbEnd < 0 || !html.slice(currencySaveDbStart, currencySaveDbEnd).includes('krediQueueCloudSave()')) {
  throw new Error('Saving a merchant profile must pass through saveDB and queue the Firestore synchronization.');
}

const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
let checked = 0;
for (let i = 0; i < scripts.length; i++) {
  const attrs = scripts[i][1] || '';
  if (/\bsrc\s*=/.test(attrs)) continue;
  const type = (attrs.match(/\btype\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
  if (/json|importmap|speculationrules/i.test(type)) continue;
  new vm.Script(scripts[i][2], { filename: 'index.html:inline-script-' + (i + 1) });
  checked++;
}
if (!checked) throw new Error('No inline JavaScript blocks were checked.');

const signupStart = html.indexOf('async function krediSignUp(){');
const signupEnd = html.indexOf('\nasync function krediForgotPassword()', signupStart);
if (signupStart < 0 || signupEnd < 0) throw new Error('Automatic merchant signup handler is missing.');
const signupUi = html.slice(signupStart, signupEnd);
if (!signupUi.includes('window.comptivaSignupPending=true') ||
    !signupUi.includes('createUserWithEmailAndPassword') ||
    !signupUi.includes('window.comptivaSignupPendingUid=credential.user.uid')) {
  throw new Error('New merchant signup must wait for the automatic Auth-created trial workflow.');
}
if (!html.includes('Essai gratuit automatique') ||
    !html.includes('Les 14 jours commencent automatiquement dès la création de ton compte COMPTIVA') ||
    !html.includes('trialAutoStatus') ||
    html.includes('startTrialButton') ||
    !signupUi.includes("comptivaWorkerRequest('/api/subscriptions/start-trial'")) {
  throw new Error('Merchant UI must start the 14-day trial automatically through the authenticated Worker after signup, without a manual start button.');
}
if (!html.includes('window.comptivaSignupPending') ||
    !html.includes("merchantSubscriptions').doc(requestedUid).get({source:'server'})") ||
    !html.includes('trialStart') || !html.includes('trialEnd')) {
  throw new Error('New signup must wait for and verify the server-created trial record.');
}

const directoryTrackerStart = html.indexOf('function krediTrackMerchant(user){');
const directoryTrackerEnd = html.indexOf('\nfunction krediUseAccountStore(', directoryTrackerStart);
if (directoryTrackerStart < 0 || directoryTrackerEnd < 0) throw new Error('Merchant directory tracker is missing.');
const directoryTracker = html.slice(directoryTrackerStart, directoryTrackerEnd);
if (!directoryTracker.includes('window.comptivaSignupPending') ||
    !directoryTracker.includes('window.comptivaSignupPendingUid===user.uid')) {
  throw new Error('Client directory tracking must not race the server-atomic signup provisioning.');
}



/* Mobile Money UI: route only to the Worker matching the exact site environment. */
const paymentRoutingStart = html.indexOf('function comptivaPaymentService(){');
const paymentRoutingEnd = html.indexOf('function comptivaIsTestPreview()', paymentRoutingStart);
if (paymentRoutingStart < 0 || paymentRoutingEnd < 0) throw new Error('Environment-specific payment Worker routing helper is missing.');
const paymentRoutingSource = html.slice(paymentRoutingStart, paymentRoutingEnd);
const paymentRoutingContext = { location: { hostname: '' } };
vm.runInNewContext(paymentRoutingSource + '; this.paymentService = comptivaPaymentService;', paymentRoutingContext);
const routingCases = [
  ['comptiva-frontend-test.pages.dev', 'test', 'https://comptiva-business-test.aichamalal224.workers.dev'],
  ['bb7952da.comptiva-frontend-test.pages.dev', 'test', 'https://comptiva-business-test.aichamalal224.workers.dev'],
  ['test-creator-merchant-manage.comptiva-frontend-test.pages.dev', 'test', 'https://comptiva-business-test.aichamalal224.workers.dev'],
  ['localhost', 'test', 'https://comptiva-business-test.aichamalal224.workers.dev'],
  ['127.0.0.1', 'test', 'https://comptiva-business-test.aichamalal224.workers.dev'],
  ['aichamalal224-dot.github.io', 'production', 'https://comptiva-business-production.aichamalal224.workers.dev']
];
for (const [host, environment, baseUrl] of routingCases) {
  paymentRoutingContext.location.hostname = host;
  const service = paymentRoutingContext.paymentService();
  if (!service || service.environment !== environment || service.baseUrl !== baseUrl) {
    throw new Error('Payment Worker routing mismatch for ' + host + '.');
  }
}
for (const host of ['unknown.example', 'test.unrelated.example', 'github.io', 'www.aichamalal224-dot.github.io']) {
  paymentRoutingContext.location.hostname = host;
  if (paymentRoutingContext.paymentService() !== null) {
    throw new Error('Unknown or non-canonical host must not receive a payment Worker: ' + host);
  }
}
if (!html.includes("fetch(service.baseUrl+'/api/payments/config'") ||
    !html.includes("fetch(service.baseUrl+'/api/payments/request'") ||
    !html.includes("data.environment!==service.environment") ||
    !html.includes("comptivaPaymentConfig.environment!==service.environment")) {
  throw new Error('Payment config and requests must use and validate the matching environment Worker.');
}
if (html.includes("https://comptiva-business-test.aichamalal224.workers.dev/api/payments/") ||
    html.includes("https://comptiva-business-production.aichamalal224.workers.dev/api/payments/")) {
  throw new Error('Payment endpoints must not be hardcoded outside the environment routing helper.');
}
if (!html.includes("data.manualVerificationRequired!==true") || !html.includes("data.automaticActivation!==false")) {
  throw new Error('Mobile Money must remain manually verified and must never auto-activate subscriptions.');
}
if (!html.includes("option.disabled=!provider") ||
    !html.includes("const configuredProviders=data.providers.filter(provider=>") ||
    !html.includes("return !!account&&account.configured===true") ||
    !html.includes("submitButton.disabled=!currency||!configuredProviders.length") ||
    !html.includes("provider.accounts[currency]")) {
  throw new Error('Unavailable currency-specific Mobile Money providers must remain disabled and payment submission must require a real configured beneficiary.');
}
if (!html.includes("Authorization:'Bearer '+token") ||
    !html.includes("result.error||('Réponse serveur invalide (HTTP '+response.status+').')")) {
  throw new Error('Merchant payment submissions must remain authenticated and server-guarded.');
}

/* Merchant/Creator separation and account-scoped data must remain explicit. */
if (html.includes('Prototype de démonstration') || html.includes('Version de travail') || html.includes('Prototype à tester')) {
  throw new Error('Internal prototype wording must not appear in the merchant-facing interface.');
}
if (!html.includes('Paiements Mobile Money soumis à vérification manuelle')) {
  throw new Error('Merchant-facing payment copy must accurately disclose manual Mobile Money verification.');
}
const creatorGateStart = html.indexOf('function krediUserIsCreator(user)');
const creatorGateEnd = html.indexOf('async function loadCreatorDirectory()', creatorGateStart);
if (creatorGateStart < 0 || creatorGateEnd < 0) throw new Error('Creator identity gate is missing.');
const creatorGate = html.slice(creatorGateStart, creatorGateEnd);
if (!creatorGate.includes('user.uid===KREDI_CREATOR_UID') ||
    !creatorGate.includes('user.emailVerified===true') ||
    !html.includes("el.classList.toggle('hidden',!creatorIdentityMatches)") ||
    !html.includes("async function navigate(page){") ||
    !html.includes("await krediVerifyCreatorToken();") ||
    !html.includes("Espace Créateur non ouvert :") ||
    !html.includes("creator:'Espace Créateur'")) {
  throw new Error('Creator entry must be visible while Creator route access remains denied for non-Creator identities.');
}
if (!html.includes("STORE='comptiva_user_v1_'+uid;SUB_STORE='comptiva_subscription_v1_'+uid")) {
  throw new Error('Merchant local data and subscription keys must be isolated by Firebase UID.');
}
if (!html.includes("merchantSubscriptions').doc(requestedUid).get({source:'server'})")) {
  throw new Error('Merchant subscription must be read from the authenticated UID document on the Firebase server.');
}
if (!html.includes("krediStore.collection('users').doc(activeUid).collection('comptivaData').doc('main')") ||
    !html.includes("krediStore.collection('users').doc(uid).collection('comptivaData').doc('main')")) {
  throw new Error('Firestore business data must be read and written only under the authenticated Firebase UID.');
}

const timestampStart = html.indexOf('function comptivaIsValidIsoTimestamp(value)');
if (timestampStart < 0) throw new Error('COMPTIVA cancellation timestamp validator is missing.');
const timestampEnd = html.indexOf('\n', timestampStart);
const timestampSource = html.slice(timestampStart, timestampEnd < 0 ? html.length : timestampEnd);
const timestampContext = {};
vm.runInNewContext(timestampSource + '; this.validateTimestamp = comptivaIsValidIsoTimestamp;', timestampContext);
if (timestampContext.validateTimestamp('2026-02-30T14:02:00.000Z')) {
  throw new Error('Impossible calendar date must be rejected for cancellation timestamps.');
}
if (!timestampContext.validateTimestamp('2026-02-28T14:02:00.000Z')) {
  throw new Error('Valid canonical UTC timestamp must be accepted for cancellation.');
}
if (timestampContext.validateTimestamp('2026-02-28T14:02:00+00:00')) {
  throw new Error('Non-canonical timestamp must be rejected for cancellation.');
}

const cancelStart = html.indexOf('function comptivaCancelUnpaidCreditSale(');
const cancelEnd = html.indexOf('\nfunction cancelUnpaidCreditSale(', cancelStart);
if (cancelStart < 0 || cancelEnd < 0) throw new Error('Credit-sale cancellation helper is missing.');
const cancelSource = html.slice(cancelStart, cancelEnd);
const cancelContext = {
  comptivaIsValidIsoTimestamp: timestampContext.validateTimestamp,
  comptivaValidStockQuantity: value => Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8
};
vm.runInNewContext(cancelSource + '; this.cancelCreditSale = comptivaCancelUnpaidCreditSale;', cancelContext);
const cancellationDb = {
  sales: [{ id: 'S-1', product: 'Riz', quantity: 2, total: 200, saleType: 'credit', paidAmount: 0, creditAmount: 200, stockProductId: 'PR-1' }],
  products: [{ id: 'PR-1', quantity: 3 }],
  debts: [{ id: 'D-1', saleId: 'S-1', amount: 200 }],
  payments: []
};
const invalidCancellation = cancelContext.cancelCreditSale(cancellationDb, 'S-1', '2026-02-30T14:02:00.000Z');
if (invalidCancellation.ok || invalidCancellation.reason !== 'invalid-cancellation-timestamp' || cancellationDb.products[0].quantity !== 3 || cancellationDb.sales[0].cancelledAt || cancellationDb.debts[0].cancelledAt) {
  throw new Error('Invalid cancellation timestamp must not mutate sale, debt, or stock.');
}
const validCancellation = cancelContext.cancelCreditSale(cancellationDb, 'S-1', '2026-02-28T14:02:00.000Z');
if (!validCancellation.ok || cancellationDb.products[0].quantity !== 5) {
  throw new Error('Valid cancellation must restore tracked stock exactly once.');
}
const repeatedCancellation = cancelContext.cancelCreditSale(cancellationDb, 'S-1', '2026-02-28T14:03:00.000Z');
if (repeatedCancellation.ok || cancellationDb.products[0].quantity !== 5) {
  throw new Error('Repeated cancellation must not restore stock twice.');
}




const debtLedgerStart = html.indexOf('function debtLedger(d)');
const debtLedgerEnd = html.indexOf('\nfunction paymentLedgerSummary(', debtLedgerStart);
if (debtLedgerStart < 0 || debtLedgerEnd < 0) throw new Error('Debt ledger helper is missing.');
const debtLedgerSource = html.slice(debtLedgerStart, debtLedgerEnd);
const debtLedgerContext = {
  db: { debts: [], payments: [] },
  dayKey: date => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0'),
  isValidDateKey: value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value + 'T00:00:00').toISOString().slice(0, 10) === value
};
vm.runInNewContext(debtLedgerSource + '; this.checkDebtLedger = debtLedger;', debtLedgerContext);
const todayForLedger = debtLedgerContext.dayKey(new Date());
const ledgerDebt = { id: 'D-LEDGER', amount: 1000, date: '2026-01-01' };
debtLedgerContext.db = { debts: [ledgerDebt], payments: [
  { id: 'PAY-1', debtId: 'D-LEDGER', amount: 300, date: '2026-01-02', method: 'Espèces' }
] };
const partialLedger = debtLedgerContext.checkDebtLedger(ledgerDebt);
if (!partialLedger.valid || partialLedger.paid !== 300 || partialLedger.remaining !== 700) {
  throw new Error('A valid partial repayment must produce the exact paid and remaining balances.');
}
debtLedgerContext.db.payments.push({ id: 'PAY-2', debtId: 'D-LEDGER', amount: 701, date: todayForLedger, method: 'Orange Money' });
if (debtLedgerContext.checkDebtLedger(ledgerDebt).valid) {
  throw new Error('Repayments exceeding the original debt must invalidate the ledger.');
}
ledgerDebt.date = '2026-01-03';
debtLedgerContext.db.payments = [
  { id: 'PAY-1', debtId: 'D-LEDGER', amount: 300, date: '2026-01-02', method: 'Espèces' },
  { id: 'PAY-2', debtId: 'D-LEDGER', amount: 100, date: '2026-01-03', method: 'Orange Money' }
];
if (debtLedgerContext.checkDebtLedger(ledgerDebt).valid) {
  throw new Error('A repayment dated before the debt creation must invalidate the ledger.');
}
debtLedgerContext.db.payments = [
  { id: 'PAY-1', debtId: 'D-LEDGER', amount: 300, date: todayForLedger, method: 'Espèces' },
  { id: 'PAY-1', debtId: 'D-LEDGER', amount: 100, date: todayForLedger, method: 'Orange Money' }
];
if (debtLedgerContext.checkDebtLedger(ledgerDebt).valid) {
  throw new Error('Duplicate repayment IDs must invalidate the ledger.');
}



const mergeStart = html.indexOf('function krediStableStringify(value)');
const mergeEnd = html.indexOf('\nfunction krediMergeDatabases(', mergeStart);
if (mergeStart < 0 || mergeEnd < 0) throw new Error('Three-way synchronization merge helpers are missing.');
const mergeSource = html.slice(mergeStart, mergeEnd);
const mergeContext = {
  krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] })
};
vm.runInNewContext(mergeSource + '; this.mergeDatabases = krediThreeWayMergeDatabases;', mergeContext);
const emptySyncBase = mergeContext.krediEmptyDB();
const localSync = { ...emptySyncBase, products: [{ id: 'P-LOCAL', name: 'Riz', quantity: 4 }] };
const remoteSync = { ...emptySyncBase, sales: [{ id: 'S-REMOTE', total: 100 }] };
const independentMerge = mergeContext.mergeDatabases(emptySyncBase, localSync, remoteSync);
if (independentMerge.conflicts.length || independentMerge.data.products.length !== 1 || independentMerge.data.sales.length !== 1) {
  throw new Error('Independent changes from two devices must merge without conflicts or lost records.');
}
const commonBase = { ...emptySyncBase, products: [{ id: 'P-1', name: 'Riz', quantity: 5 }] };
const localEdit = { ...emptySyncBase, products: [{ id: 'P-1', name: 'Riz', quantity: 4 }] };
const remoteEdit = { ...emptySyncBase, products: [{ id: 'P-1', name: 'Riz', quantity: 3 }] };
const concurrentMerge = mergeContext.mergeDatabases(commonBase, localEdit, remoteEdit);
if (concurrentMerge.conflicts.length !== 1 || concurrentMerge.conflicts[0].table !== 'products' || concurrentMerge.conflicts[0].id !== 'P-1' || concurrentMerge.data.products[0].quantity !== 4) {
  throw new Error('Concurrent edits to the same product must be reported and must not silently overwrite the local copy.');
}
const sameEditMerge = mergeContext.mergeDatabases(commonBase, localEdit, localEdit);
if (sameEditMerge.conflicts.length || sameEditMerge.data.products[0].quantity !== 4) {
  throw new Error('Identical edits from two devices must merge without a false conflict.');
}
const deleteVersusEdit = mergeContext.mergeDatabases(commonBase, { ...emptySyncBase, products: [] }, remoteEdit);
if (deleteVersusEdit.conflicts.length !== 1 || deleteVersusEdit.data.products.length !== 0) {
  throw new Error('A deletion racing with an edit must be surfaced as a conflict, not silently resolved.');
}

console.log('PASS: syntax checked for ' + checked + ' inline JavaScript blocks; cancellation atomicity, debt ledger, and three-way multi-device merge regression checks passed.');


// PWA shell: manifest, icon and service worker must remain valid and same-origin only.
const multiStoreApp = fs.readFileSync('multi-store-app.js', 'utf8');
new vm.Script(multiStoreApp, { filename: 'multi-store-app.js' });
if (!multiStoreApp.includes("document.visibilityState==='visible'") ||
    !multiStoreApp.includes("document.addEventListener('visibilitychange'") ||
    !multiStoreApp.includes("if(document.visibilityState==='visible')sendSellerHeartbeat(activeOrgId)") ||
    !multiStoreApp.includes("else setSellerPresence(activeOrgId,false)") ||
    !multiStoreApp.includes("sellerHeartbeat=setInterval(pulse,60000)")) {
  throw new Error('Seller presence must pause heartbeats in hidden tabs, mark the seller offline, and refresh immediately when the tab becomes visible.');
}
if (!multiStoreApp.includes("m.online===true&&seen>0&&seen<=Date.now()&&(Date.now()-seen)<180000")) {
  throw new Error('Seller list must reject future presence timestamps and use the same three-minute freshness rule as the backend.');
}
if (!multiStoreApp.includes("$('multiStorePresenceSummary')") ||
    !multiStoreApp.includes("onlineCount+' vendeur(s) en ligne sur '+activeMembers.length") ||
    !html.includes('id="multiStorePresenceSummary"')) {
  throw new Error('Patron seller presence summary must update from the live member snapshot and 3-minute freshness window.');
}
for (const requiredLoader of ['comptivaLoadOpenDebts', 'comptivaLoadIncomingTransfers']) {
  if (!multiStoreApp.includes('window.' + requiredLoader + '=async function')) {
    throw new Error('Multi-store application data loader is missing: ' + requiredLoader);
  }
}
if (!multiStoreApp.includes("callComptivaTaskFunction('getStoreOpenDebts'") ||
    !multiStoreApp.includes("callComptivaTaskFunction('getStoreIncomingTransfers'") ||
    !multiStoreApp.includes("window.comptivaLoadOpenDebts('multiStore')") ||
    !multiStoreApp.includes("window.comptivaLoadOpenDebts('multiStoreSeller')") ||
    !multiStoreApp.includes("window.comptivaLoadIncomingTransfers")) {
  throw new Error('Shared repayment and incoming transfer selectors must be connected to their Firebase callable loaders.');
}
for (const required of [
  'comptivaCreateOrganization',
  'comptivaCreateStore',
  'comptivaInviteSeller',
  'comptivaLoadSellerInvitation',
  'comptivaAcceptSellerInvitation'
]) {
  if (!multiStoreApp.includes('window.' + required)) throw new Error('Multi-store application action is missing: ' + required);
}
if (!html.includes('id="page-multi-store"') || !html.includes('data-page="multi-store"') || !html.includes('src="multi-store-app.js"')) {
  throw new Error('Patron/seller workspace must be linked from the main COMPTIVA navigation and page.');
}
const manifest = JSON.parse(fs.readFileSync('manifest.webmanifest', 'utf8'));
if (manifest.display !== 'standalone' || manifest.start_url !== './' || manifest.scope !== './') {
  throw new Error('COMPTIVA PWA manifest must launch in standalone mode within its relative app scope.');
}
if (!Array.isArray(manifest.icons) || !manifest.icons.some(icon => icon.src === './comptiva-icon.svg' && icon.sizes === 'any')) {
  throw new Error('COMPTIVA PWA manifest must reference the application SVG icon.');
}
if (!fs.existsSync('comptiva-icon.svg')) throw new Error('COMPTIVA PWA icon asset is missing.');
const serviceWorker = fs.readFileSync('sw.js', 'utf8');
new vm.Script(serviceWorker, { filename: 'sw.js' });
if (!serviceWorker.includes("url.origin !== self.location.origin")) {
  throw new Error('PWA service worker must not intercept cross-origin Firebase or third-party requests.');
}
if (!serviceWorker.includes("'./index.html'")) throw new Error('PWA service worker must provide the cached application shell offline.');


// COMPTIVA PUB API helper: catch accidental self-recursion and verify environment URL use.
const publicApiHelperStart = html.indexOf('async function comptivaPublicApiFetch(path,options)');
const publicApiHelperEnd = html.indexOf('\nasync function loadCreatorPublicAds()', publicApiHelperStart);
if (publicApiHelperStart < 0 || publicApiHelperEnd < 0) {
  throw new Error('COMPTIVA PUB API request helper is missing.');
}
const publicApiHelperSource = html.slice(publicApiHelperStart, publicApiHelperEnd);
if (publicApiHelperSource.includes('return comptivaPublicApiFetch(path,options)')) {
  throw new Error('COMPTIVA PUB API helper must not call itself recursively.');
}
void (async () => {
  let requestedUrl = '';
  let requestedOptions = null;
  const apiContext = {
    fetch: async (url, options) => {
      requestedUrl = url;
      requestedOptions = options;
      return { ok: true, status: 200 };
    }
  };
  vm.runInNewContext(
    "const COMPTIVA_PUBLIC_API='https://worker.test/';\n" +
    publicApiHelperSource + '\nthis.callPublicApi = comptivaPublicApiFetch;',
    apiContext
  );
  const requestOptions = { method: 'POST', cache: 'no-store' };
  const response = await apiContext.callPublicApi('/api/admin/public-ads', requestOptions);
  if (requestedUrl !== 'https://worker.test/api/admin/public-ads' ||
      requestedOptions !== requestOptions || response.status !== 200) {
    throw new Error('COMPTIVA PUB helper must call fetch using the configured environment URL and preserve request options.');
  }

  const blockedContext = {
    fetch: async () => { throw new Error('fetch must not run when API config is absent'); }
  };
  vm.runInNewContext(
    "const COMPTIVA_PUBLIC_API='';\n" +
    publicApiHelperSource + '\nthis.callPublicApi = comptivaPublicApiFetch;',
    blockedContext
  );
  let blocked = false;
  try {
    await blockedContext.callPublicApi('/api/admin/public-ads');
  } catch (error) {
    blocked = /non configurée/.test(error.message);
  }
  if (!blocked) throw new Error('COMPTIVA PUB helper must fail closed when no environment API URL is configured.');
  console.log('PASS: COMPTIVA PUB helper calls the configured API and fails closed without configuration.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});


// Currency onboarding: the merchant must explicitly choose a currency. The dashboard
// must show a clear setup prompt, never a misleading zero with an unknown currency.
const currencyStart = html.indexOf('function comptivaHasLegacyCurrencyData(){');
const currencyEnd = html.indexOf('\nfunction subscriptionTariff(){', currencyStart);
if (currencyStart < 0 || currencyEnd < 0) throw new Error('Merchant currency selection helpers are missing.');
const currencyUiRegressionContext = { db: { profile: {}, sales: [], debts: [], payments: [], purchases: [], expenses: [], saleReturns: [], supplierReturns: [], customerCredits: [], financialOperations: [], products: [] }, window: {} };
vm.runInNewContext(html.slice(currencyStart, currencyEnd) + '\nthis.selectedCurrency=comptivaSelectedCurrency; this.hasCurrency=comptivaHasCurrencySelection; this.currencyLabel=currencyLabel;', currencyUiRegressionContext);
if (currencyUiRegressionContext.selectedCurrency() !== '' || currencyUiRegressionContext.hasCurrency()) {
  throw new Error('A new merchant must explicitly choose GNF or XOF; no silent currency default is allowed.');
}
const currencyMoneyContext = { comptivaHasCurrencySelection: () => true, currencyLabel: () => 'GNF' };
vm.runInNewContext(html.slice(html.indexOf('function money(n){'), html.indexOf('\nfunction dateFmt(', html.indexOf('function money(n){'))) + '\nthis.money=money;', currencyMoneyContext);
if (currencyMoneyContext.money(12345) !== '12 345 GNF' && currencyMoneyContext.money(12345) !== '12 345 GNF') {
  throw new Error('A GNF merchant must see amounts labelled only in GNF.');
}
currencyMoneyContext.currencyLabel = () => 'FCFA';
if (!/12[  ]345 FCFA/.test(currencyMoneyContext.money(12345)) || /GNF/.test(currencyMoneyContext.money(12345))) {
  throw new Error('An XOF merchant must see amounts labelled only in FCFA, never GNF.');
}
if (!html.includes("amount:5000,label:'FCFA'") || !html.includes('5 000 FCFA')) {
  throw new Error('FCFA subscription tariff must consistently be 5,200 FCFA.');
}
currencyUiRegressionContext.db.profile.currency = 'GNF';
if (currencyUiRegressionContext.selectedCurrency() !== 'GNF' || currencyUiRegressionContext.currencyLabel() !== 'GNF') {
  throw new Error('An explicit GNF selection must be displayed as GNF.');
}
currencyUiRegressionContext.db.profile.currency = 'XOF';
if (currencyUiRegressionContext.selectedCurrency() !== 'XOF' || currencyUiRegressionContext.currencyLabel() !== 'FCFA') {
  throw new Error('An explicit FCFA (XOF) selection must be displayed as FCFA.');
}
currencyUiRegressionContext.db.profile.currency = 'EUR';
if (currencyUiRegressionContext.selectedCurrency() !== '' || currencyUiRegressionContext.hasCurrency()) {
  throw new Error('An unsupported saved currency must remain blocked and require correction.');
}
const moneyContext = { comptivaHasCurrencySelection: () => false, currencyLabel: () => 'Devise à choisir' };
vm.runInNewContext(html.slice(html.indexOf('function money(n){'), html.indexOf('\nfunction dateFmt(', html.indexOf('function money(n){'))) + '\nthis.money=money;', moneyContext);
if (moneyContext.money(0) !== 'Choisir GNF ou FCFA') {
  throw new Error('Dashboard must never display “0 Devise à choisir” when currency is missing or invalid.');
}
if (!html.includes("value:p.currency==='XOF'?'XOF':p.currency==='GNF'?'GNF':comptivaHasLegacyCurrencyData()?'GNF':''")) {
  throw new Error('Merchant profile currency selector must require an explicit choice for new merchants.');
}
if (!html.includes('const needsCurrency=!comptivaHasCurrencySelection();')) {
  throw new Error('Dashboard must show currency setup whenever the saved currency is invalid or absent.');
}
console.log('PASS: explicit GNF/XOF selection, invalid currency blocking and dashboard placeholder regression checks.');
