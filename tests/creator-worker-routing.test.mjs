import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');

test('Creator workspace is available from the mobile menu only after Creator authorization', () => {
  assert.match(html, /id="mobileCreatorNav" class="hidden"/);
  assert.match(html, /'creatorNav','creatorTopButton','mobileCreatorNav'/);
  assert.match(html, /if\(page==='creator'\)\s*\{[\s\S]*?loadCreatorDirectory\(\);[\s\S]*?loadCreatorPaymentRequests\(\);[\s\S]*?loadCreatorSupportTickets\(\);[\s\S]*?loadCreatorPublicAds\(\);[\s\S]*?\}/);
  assert.match(html, /await krediVerifyCreatorToken\(\)/);
  assert.match(html, /Espace Créateur non ouvert :/);
});

test('Every Creator entry point gives immediate visible feedback and reports open failures', () => {
  assert.match(html, /async function comptivaOpenCreator\(\)/);
  assert.match(html, /krediStatus\(opening\)/);
  assert.match(html, /onclick="comptivaOpenCreator\(\)"/);
  assert.match(html, /onclick="comptivaOpenCreator\(\);toggleMobileMore\(false\)"/);
  assert.match(html, /b\.dataset\.page==='creator'\?comptivaOpenCreator\(\):navigate\(b\.dataset\.page\)/);
  assert.match(html, /krediStatus\(message\);\s*flash\(message,10000\)/);
});

test('Creator payment reads use the environment-specific Worker and Firebase bearer token', () => {
  const start = html.indexOf('async function loadCreatorPaymentRequests(){');
  const end = html.indexOf('async function creatorReviewMerchantPaymentRequest(', start);
  assert.ok(start >= 0 && end > start);
  const fn = html.slice(start, end);
  assert.match(fn, /comptivaPaymentService\(\)/);
  assert.match(fn, /service\.baseUrl\+'\/api\/payments\/requests'/);
  assert.match(fn, /Authorization:'Bearer '\+token/);
  assert.doesNotMatch(fn, /httpsCallable\(['"]getMerchantPaymentRequests/);
});

test('Creator manual payment review uses the correct Worker and requires a written verification note', () => {
  const start = html.indexOf('async function creatorReviewMerchantPaymentRequest(');
  const end = html.indexOf('function renderSubscription()', start);
  assert.ok(start >= 0 && end > start);
  const fn = html.slice(start, end);
  assert.match(fn, /decision==='confirm_manual'&&!note/);
  assert.match(fn, /service\.baseUrl\+'\/api\/admin\/payment-requests\/review'/);
  assert.match(fn, /Authorization:'Bearer '\+token/);
  assert.doesNotMatch(fn, /httpsCallable\(['"]reviewMerchantPaymentRequest/);
});

test('Creator pending subscription count excludes unexpired trials but keeps missing or expired records pending', () => {
  assert.match(html, /const isTrialCurrent=item=>[\\s\\S]*?item\.data\.trialEnd[\\s\\S]*?endDate>now/);
  assert.match(html, /const pending=displayItems\.filter\(item=>!isPaidSubscriptionCurrent\(item\)&&!isTrialCurrent\(item\)\)/);
});
