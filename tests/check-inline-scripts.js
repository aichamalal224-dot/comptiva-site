const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');

// Firebase environment isolation: the TEST branch must never fall back to production.
if (html.includes('projectId:"comptiva-6c3cb"') || html.includes('authDomain:"comptiva-6c3cb.firebaseapp.com"')) {
  throw new Error('Production Firebase fallback must never be embedded in the TEST application.');
}
if (html.includes("'https://comptiva-public-api.aichamalal224.workers.dev'")) {
  throw new Error('TEST application must never fall back to the production COMPTIVA PUB Worker.');
}
if (!html.includes("typeof COMPTIVA_ENV_CONFIG.publicApiUrl==='string'") || !html.includes('if(!COMPTIVA_PUBLIC_API)throw new Error')) {
  throw new Error('COMPTIVA PUB API must be explicitly configured per environment and fail closed when absent.');
}
if (!html.includes("krediFirebaseConfig.projectId!=='comptiva-test'")) {
  throw new Error('Firebase initialization must fail closed unless the exact TEST project is configured.');
}
if (!html.includes('Configuration Firebase TEST absente, incomplète ou incorrecte')) {
  throw new Error('Missing or invalid TEST Firebase configuration must be clearly blocked.');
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

if (!html.includes("creatorSetMultiStoreEntitlement('+htmlJsArg(x.merchant.uid)+',")) {
  throw new Error('Creator multi-store actions must serialize merchant IDs with the HTML-safe JavaScript argument helper.');
}
if (!html.includes("creatorReviewMerchantPaymentRequest('+htmlJsArg(x.id)+','+htmlJsArg(x.currency)+',")) {
  throw new Error('Creator payment actions must serialize request IDs and currency with the HTML-safe JavaScript argument helper.');
}

for (const supportAction of [
  "openSupportConversation('+htmlJsArg(t.id)+')",
  "replySupportMessage('+htmlJsArg(ticketId)+')",
  "openCreatorSupportConversation('+htmlJsArg(t.id)+')",
  "creatorReplySupportMessage('+htmlJsArg(ticketId)+')"
]) {
  if (!html.includes(supportAction)) {
    throw new Error('Support conversation actions must serialize dynamic ticket IDs with htmlJsArg: ' + supportAction);
  }
}
if (!html.includes('function htmlJsArg(value)')) {
  throw new Error('Dynamic JavaScript arguments in double-quoted HTML attributes must use the dedicated HTML-safe serializer.');
}
const argumentHelperStart = html.indexOf('function jsStringArg(value)');
const argumentHelperEnd = html.indexOf('\nfunction money(', argumentHelperStart);
if (argumentHelperStart < 0 || argumentHelperEnd < 0) throw new Error('JavaScript argument escaping helpers are missing.');
const argumentHelperContext = {};
vm.runInNewContext(html.slice(argumentHelperStart, argumentHelperEnd) + '; this.htmlJsArg = htmlJsArg;', argumentHelperContext);
const hostileTicketId = `ticket');globalThis.injected=true;//"&<`;
const encodedTicketId = argumentHelperContext.htmlJsArg(hostileTicketId);
if (encodedTicketId.includes('"') || !encodedTicketId.includes('&quot;')) {
  throw new Error('HTML attribute serializer must encode all double quotes while preserving a valid JavaScript string literal.');
}
const decodedTicketArgument = encodedTicketId.replace(/&quot;/g, '"');
const argumentExecutionContext = { injected: false, capture: value => value };
const capturedTicketId = vm.runInNewContext('capture(' + decodedTicketArgument + ')', argumentExecutionContext);
if (capturedTicketId !== hostileTicketId || argumentExecutionContext.injected) {
  throw new Error('Ticket IDs must remain inert data after HTML entity decoding and JavaScript execution.');
}


const trialStart = html.indexOf('async function startTrial(){');
const trialEnd = html.indexOf('\nfunction copyMerchantMessage()', trialStart);
if (trialStart < 0 || trialEnd < 0) throw new Error('Secure merchant trial UI handler is missing.');
const trialUi = html.slice(trialStart, trialEnd);
if (!trialUi.includes("krediUser.emailVerified") || !trialUi.includes("await krediUser.reload()")) {
  throw new Error('Trial UI must refresh Firebase Auth and require a verified email before manual trial start.');
}
if (!trialUi.includes("comptivaBusinessRequest('/api/subscriptions/start-trial'") ||
    !trialUi.includes("get({source:'server'})")) {
  throw new Error('Trial UI must use the authenticated Worker endpoint and confirm the subscription from Firestore server data.');
}
if (trialUi.includes("httpsCallable('startMerchantTrial')")) {
  throw new Error('Legacy Firebase callable must never be used to create a merchant trial.');
}
const trackStart = html.indexOf('async function krediTrackMerchant(user){');
const trackEnd = html.indexOf('\nfunction krediUseAccountStore', trackStart);
if (trackStart < 0 || trackEnd < 0) throw new Error('Automatic merchant trial tracking is missing.');
const trialTracking = html.slice(trackStart, trackEnd);
if (!trialTracking.includes('await user.reload()') ||
    !trialTracking.includes('await user.getIdToken(true)') ||
    !trialTracking.includes("comptivaBusinessRequest('/api/subscriptions/start-trial'")) {
  throw new Error('Automatic trial must refresh the verified Firebase identity and call the server Worker on every merchant sign-in.');
}
if (html.includes('comptiva_trial_pending_email')) {
  throw new Error('Trial eligibility must never depend on a browser-local registration marker.');
}
const functionsSource = fs.readFileSync('functions/index.js', 'utf8');
const legacyTrialStart = functionsSource.indexOf("exports.startMerchantTrial = onCall");
const legacyTrialEnd = functionsSource.indexOf("\nconst nonNegativeQty", legacyTrialStart);
if (legacyTrialStart < 0 || legacyTrialEnd < 0 ||
    !functionsSource.slice(legacyTrialStart, legacyTrialEnd).includes("fail('failed-precondition'")) {
  throw new Error('Legacy Firebase callable must remain fail-closed and cannot create a trial.');
}
if (!html.includes('sendEmailVerification()') || !html.includes('krediResendVerificationEmail()')) {
  throw new Error('New merchants must be able to receive or resend their email verification link.');
}


/* Mobile Money UI: use the isolated TEST config endpoint and remove local demo controls. */
for (const legacy of [
  'id="legacyAdminDemo"',
  'id="adminOmNumber"',
  'id="adminOmName"',
  'function savePaymentSettings()',
  'function verifyPayment('
]) {
  if (html.includes(legacy)) throw new Error('Legacy local payment demo must be removed: ' + legacy);
}
if (!html.includes("https://comptiva-business-test.aichamalal224.workers.dev/api/payments/config") ||
    !html.includes("method:'GET',mode:'cors',credentials:'omit',cache:'no-store'") ||
    !html.includes("data.environment!=='test'") ||
    !html.includes("data.manualVerificationRequired!==true") ||
    !html.includes("data.automaticActivation!==false")) {
  throw new Error('Subscription UI must load and strictly validate the read-only Mobile Money TEST configuration.');
}
if (!html.includes("option.disabled=!provider") ||
    !html.includes("provider.configured?provider.number:'Numéro non configuré'") ||
    !html.includes("const configuredProviders=data.providers.filter")) {
  throw new Error('Unavailable Mobile Money providers must remain disabled and must never display invented numbers.');
}
if (!html.includes("submitButton.disabled=!configuredProviders.length") ||
    !html.includes("if(!configuredProvider){alert('Aucun moyen de paiement sélectionné n’est configuré. Aucune demande ne peut être envoyée.');return}") ||
    !html.includes("!['Orange Money','MTN MoMo'].includes(method)")) {
  throw new Error('Payment requests must be blocked in the UI when no real Mobile Money destination is configured.');
}
if (html.includes("httpsCallable('submitMerchantPaymentRequest')") ||
    !html.includes("https://comptiva-business-test.aichamalal224.workers.dev/api/payments/request") ||
    !html.includes("Authorization:'Bearer '+token") ||
    !html.includes("result.error||('Réponse serveur invalide (HTTP '+response.status+').')")) {
  throw new Error('Merchant payment submissions must use the authenticated server-guarded TEST Worker, never the legacy Firebase callable.');
}
const testPreviewStart = html.indexOf('function comptivaIsTestPreview(){');
const testPreviewEnd = html.indexOf('\nfunction renderPaymentConfig()', testPreviewStart);
if (testPreviewStart < 0 || testPreviewEnd < 0) throw new Error('TEST preview origin guard is missing.');
const testPreviewSource = html.slice(testPreviewStart, testPreviewEnd);
const previewContext = { location: { hostname: 'bb7952da.comptiva-frontend-test.pages.dev' } };
vm.runInNewContext(testPreviewSource + '; this.isTestPreview = comptivaIsTestPreview;', previewContext);
if (!previewContext.isTestPreview()) throw new Error('The actual COMPTIVA TEST Pages preview host must load TEST payment configuration.');
previewContext.location.hostname = 'comptiva-frontend-test.pages.dev';
if (!previewContext.isTestPreview()) throw new Error('The COMPTIVA TEST Pages project domain must load TEST payment configuration.');
previewContext.location.hostname = 'test.unrelated.example';
if (previewContext.isTestPreview()) throw new Error('An unrelated hostname containing test must not load the TEST payment endpoint.');
previewContext.location.hostname = 'comptiva.example';
if (previewContext.isTestPreview()) throw new Error('Production/custom public domain must not load the TEST payment endpoint.');
previewContext.location.hostname = 'aichamalal224-dot.github.io';
if (previewContext.isTestPreview()) throw new Error('GitHub Pages origin must not load the TEST payment endpoint.');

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
    !creatorGate.includes("el.classList.toggle('hidden',!allowed)") ||
    !html.includes("function navigate(page){if(page==='creator'&&!krediIsCreator())")) {
  throw new Error('Creator navigation must remain hidden and route access denied for non-Creator identities.');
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
const xofLedgerDebt = { id: 'D-XOF', amount: 12000, currency: 'XOF', date: '2026-01-01' };
debtLedgerContext.db = { debts: [xofLedgerDebt], payments: [
  { id: 'PAY-XOF', debtId: 'D-XOF', amount: 5000, currency: 'XOF', date: '2026-01-02', method: 'Espèces' }
] };
const validXofLedger = debtLedgerContext.checkDebtLedger(xofLedgerDebt);
if (!validXofLedger.valid || validXofLedger.remaining !== 7000) {
  throw new Error('A valid XOF repayment must remain in FCFA and calculate the correct balance.');
}
debtLedgerContext.db.payments[0].currency = 'GNF';
if (debtLedgerContext.checkDebtLedger(xofLedgerDebt).valid) {
  throw new Error('A GNF repayment must never be applied to an XOF debt.');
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
// Classic merchant GNF/XOF regression gates.
const classicCurrencyChecks = [
  ["legacy stores default to GNF only", "if(!hasMode&&!hasPrimary)return model.normalizeStoreCurrencyConfig(undefined)"],
  ["invalid currency settings fail closed", "reason:'incomplete_store_currency_config'"],
  ["classic merchant can configure GNF, XOF or both", "value:'GNF_AND_XOF'"],
  ["classic sales capture a currency", "classicCurrencyField()+field('unitPrice'"],
  ["classic purchases capture a currency", "title='Enregistrer un achat"],
  ["classic expenses capture a currency", "fields=classicCurrencyField()+field('category'"],
  ["classic debts capture a currency", "classicCurrencyField()+field('amount','Montant'"],
  ["sales persist their currency", "total,currency,date:v.date"],
  ["purchases persist their currency", "amount,currency,date:v.date,method:purchaseMethod"],
  ["expenses persist their currency", "amount,currency,date:v.date,method:expenseMethod"],
  ["repayments inherit the debt currency", "currency:recordCurrency(d),date:v.date,method:v.method"],
  ["repayments cannot cross currencies", "debtCurrency"],
  ["sale-linked debt currency matches the sale", "currencyModel.resolveRecordCurrency(sale)!==currencyModel.resolveRecordCurrency(debt)"],
  ["financial summaries keep currency totals separate", "moneyByCurrency(daySummary.totals)"],
  ["receipts print in the source currency", "money(s.total,recordCurrency(s))"],
  ["legacy transactions without currency resolve to GNF", "resolveRecordCurrency(record)"],
  ["classic product prices support both currencies", "purchasePrices[currency]=purchasePrice;salePrices[currency]=salePrice"],
  ["classic stock displays prices by currency", "function productPricesByCurrency(product,kind)"],
  ["classic sale form uses the selected product currency price", "function updateClassicSaleProductPrice()"],
  ["existing classic products can update accepted currency prices", "title='Gérer les prix du produit'"],
  ["classic product price edits preserve the stock record", "product.purchasePrices=purchasePrices;product.salePrices=salePrices;"],
  ["stock page exposes the product price editor", "openForm(\"productPrices\""],
  ["product currency maps are validated before saving", "Object.entries(map)"]
];
for (const [label, marker] of classicCurrencyChecks) {
  if (!html.includes(marker)) throw new Error("Classic merchant currency regression: " + label);
}
if (!html.includes("currencyModel.resolveRecordCurrency(payment)!==currencyModel.resolveRecordCurrency(linkedDebt)") ||
    !html.includes("currencyModel.resolveRecordCurrency(credit)!==currencyModel.resolveRecordCurrency(source)")) {
  throw new Error('Repayments and customer credits must preserve the exact originating debt currency.');
}
const productPriceHelperStart = html.indexOf('function productPricesByCurrency(product,kind)');
const productPriceHelperEnd = html.indexOf('\nfunction moneyForPriceMap(', productPriceHelperStart);
if (productPriceHelperStart < 0 || productPriceHelperEnd < 0) throw new Error('Classic product currency price helper is missing.');
const productPriceContext = {};
vm.runInNewContext(html.slice(productPriceHelperStart, productPriceHelperEnd) + '; this.getProductPrices = productPricesByCurrency;', productPriceContext);
const legacyProductPrices = productPriceContext.getProductPrices({ purchasePrice: 1200, salePrice: 1500 }, 'sale');
const xofProductPrices = productPriceContext.getProductPrices({ priceCurrency: 'XOF', purchasePrice: 600, salePrice: 900 }, 'sale');
const dualProductPrices = productPriceContext.getProductPrices({ purchasePrices: { GNF: 1200, XOF: 600 }, salePrices: { GNF: 1500, XOF: 900 } }, 'sale');
const invalidProductPrices = productPriceContext.getProductPrices({ salePrices: { XAF: 900 } }, 'sale');
if (JSON.stringify(legacyProductPrices) !== JSON.stringify({ GNF: 1500 }) ||
    JSON.stringify(xofProductPrices) !== JSON.stringify({ XOF: 900 }) ||
    JSON.stringify(dualProductPrices) !== JSON.stringify({ GNF: 1500, XOF: 900 }) ||
    invalidProductPrices !== null) {
  throw new Error('Classic product price maps must preserve legacy GNF and validate XOF without mixing currencies.');
}
console.log('PASS: classic merchant GNF/XOF currency and legacy GNF regression guards.');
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
