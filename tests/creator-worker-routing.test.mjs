import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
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

test('Creator pending subscription count excludes only unexpired trials', () => {
  const match = html.match(/const isTrialCurrent=item=>\{([\s\S]*?)\n\s*\};/);
  assert.ok(match, 'La fonction réelle isTrialCurrent doit être présente.');
  const now = new Date('2026-12-17T12:00:00.000Z');
  const paidEndDate = value => {
    if (!value) return null;
    const date = value && typeof value.toDate === 'function' ? value.toDate() : new Date(value);
    return date instanceof Date && Number.isFinite(date.getTime()) ? date : null;
  };
  const isTrialCurrent = vm.runInNewContext('(item)=>{' + match[1] + '}', { paidEndDate, now });
  assert.equal(isTrialCurrent({ exists: true, data: { status: 'trial', trialEnd: '2026-12-18T12:00:00.000Z' } }), true);
  assert.equal(isTrialCurrent({ exists: true, data: { status: 'trial', trialEnd: '2026-12-17T11:59:59.000Z' } }), false);
  assert.equal(isTrialCurrent({ exists: false, data: {} }), false);
  assert.equal(isTrialCurrent({ exists: true, data: { status: 'expired', trialEnd: '2026-12-18T12:00:00.000Z' } }), false);
  assert.equal(isTrialCurrent({ exists: true, data: { status: 'trial', trialEnd: 'date-invalide' } }), false);
  assert.match(html, /const pending=displayItems\.filter\(item=>!isPaidSubscriptionCurrent\(item\)&&!isTrialCurrent\(item\)\)/);
});
