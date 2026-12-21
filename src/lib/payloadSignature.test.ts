/**
 * Unit tests for payloadSignature.ts — the shared HMAC signer/verifier behind the Steam login handoff
 * token (authOptions.js, api/auth/steam/callback) and player claim links (playerClaim.ts).
 *
 * Run:  npx vitest run src/lib/payloadSignature.test.ts
 */

import assert from 'node:assert/strict';
import { test, report } from './test-support/miniTest';
import { signPayload, verifyPayloadSignature } from './payloadSignature';

// signPayload()/verifyPayloadSignature() read NEXTAUTH_SECRET lazily (inside the function body, not at import
// time), so setting it here — before any test() call runs — is sufficient.
process.env.NEXTAUTH_SECRET = 'test-secret-do-not-use-in-prod';

test('signPayload: same payload always produces the same signature', () => {
  assert.equal(signPayload('a:1'), signPayload('a:1'));
});

test('signPayload: different payloads produce different signatures', () => {
  assert.notEqual(signPayload('a:1'), signPayload('a:2'));
});

test('signPayload: throws if NEXTAUTH_SECRET is unset, rather than signing with an undefined key', () => {
  const saved = process.env.NEXTAUTH_SECRET;
  delete process.env.NEXTAUTH_SECRET;
  try {
    assert.throws(() => signPayload('a:1'));
  } finally {
    process.env.NEXTAUTH_SECRET = saved;
  }
});

test('verifyPayloadSignature: accepts a signature freshly produced by signPayload for the same payload', () => {
  assert.equal(verifyPayloadSignature('a:1', signPayload('a:1')), true);
});

test('verifyPayloadSignature: rejects a signature computed for a different payload', () => {
  assert.equal(verifyPayloadSignature('a:1', signPayload('a:2')), false);
});

test('verifyPayloadSignature: rejects a truncated signature rather than throwing', () => {
  const sig = signPayload('a:1');
  assert.equal(verifyPayloadSignature('a:1', sig.slice(0, -2)), false);
});

test('verifyPayloadSignature: rejects non-hex garbage rather than throwing', () => {
  assert.equal(verifyPayloadSignature('a:1', 'not-a-hex-signature'), false);
});

test('verifyPayloadSignature: rejects an empty signature rather than throwing', () => {
  assert.equal(verifyPayloadSignature('a:1', ''), false);
});

report();
