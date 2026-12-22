import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

test("trial state is hydrated from Firestore before the unverified-email UI branch returns", () => {
  const start = html.indexOf("async function krediTrackMerchant(user){");
  const end = html.indexOf("\nfunction krediUseAccountStore", start);
  assert.notEqual(start, -1, "krediTrackMerchant must exist");
  assert.ok(end > start, "krediTrackMerchant function boundary must exist");
  const source = html.slice(start, end);
  const serverRead = source.indexOf("collection('merchantSubscriptions').doc(uid).get({source:'server'})");
  const apply = source.indexOf("krediApplyCloudTrial(snapshot.data())");
  const render = source.indexOf("renderSubscription()");
  const unverifiedBranch = source.indexOf("if(user.emailVerified!==true)");
  assert.ok(serverRead >= 0, "trial flow must read the authoritative subscription document");
  assert.ok(apply > serverRead, "server subscription must be applied after it is read");
  assert.ok(render > apply, "subscription UI must be refreshed after applying server state");
  assert.ok(unverifiedBranch > render, "unverified users must not return before local subscription hydration");
  assert.match(source.slice(unverifiedBranch), /trialResendVerificationButton/);
  assert.match(source.slice(unverifiedBranch), /Vérifie ton adresse e-mail/);
});

test("signup keeps automatic server trial tracking and the in-app notification listener", () => {
  assert.match(html, /krediTrackMerchant\(activeUser\)/);
  assert.match(html, /collection\('userNotifications'\)[\s\S]{0,180}\.collection\('items'\)[\s\S]{0,180}\.onSnapshot/);
  assert.match(html, /essai gratuit de 14 jours a commencé dès la création du compte/i);
});


test("signup rejects overlapping submissions and always releases the in-flight lock", () => {
  const start = html.indexOf("let krediSignUpInFlight=false;");
  const end = html.indexOf("async function krediForgotPassword", start);
  assert.notEqual(start, -1, "signup in-flight guard must exist");
  assert.ok(end > start, "signup function boundary must exist");
  const source = html.slice(start, end);
  assert.ok(source.indexOf("if(krediSignUpInFlight)return;") < source.indexOf("krediSignUpInFlight=true;"),
    "a second submit must be rejected before starting Firebase Auth");
  assert.match(source, /finally\\s*\\{[\\s\\S]*krediSignUpInFlight=false;/,
    "the lock must be released even when account creation or verification email fails");
  assert.match(source, /setAttribute\\('aria-busy','true'\\)/);
  assert.match(source, /removeAttribute\\('aria-busy'\\)/);
});
