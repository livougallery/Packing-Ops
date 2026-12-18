import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSessionExpiredHttpError,
  resolveSessionSecret,
  signPackbuktiSessionToken,
  verifyPackbuktiSessionToken,
} from './sessionToken.ts';

describe('sessionToken', () => {
  it('signs and verifies a valid PackBukti session token across instances sharing secret', () => {
    const secret = 'test-secret-minimum-16-chars-long';
    const now = 1_700_000_000_000;
    const token = signPackbuktiSessionToken(
      {
        nama: 'Andi',
        peran: 'Admin',
        issuedAtMs: now,
        expiresAtMs: now + 12 * 60 * 60 * 1000,
      },
      secret
    );

    assert.ok(token.startsWith('pb1.'));
    const verified = verifyPackbuktiSessionToken(token, secret, now + 60_000);
    assert.equal(verified.valid, true);
    if (verified.valid) {
      assert.equal(verified.payload.nama, 'Andi');
      assert.equal(verified.payload.peran, 'Admin');
    }
  });

  it('rejects tampered payload or wrong secret', () => {
    const secretA = 'secret-a-minimum-16-chars-long';
    const secretB = 'secret-b-minimum-16-chars-long';
    const now = 1_700_000_000_000;
    const token = signPackbuktiSessionToken(
      {
        nama: 'Budi',
        peran: 'Packer',
        issuedAtMs: now,
        expiresAtMs: now + 60_000,
      },
      secretA
    );

    const wrongSecret = verifyPackbuktiSessionToken(token, secretB, now);
    assert.deepEqual(wrongSecret, { valid: false, reason: 'invalid_signature' });

    const parts = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({
        nama: 'Andi',
        peran: 'Admin',
        issuedAtMs: now,
        expiresAtMs: now + 60_000,
      })
    )
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    const tampered = `${parts[0]}.${forgedPayload}.${parts[2]}`;
    const tamperedRes = verifyPackbuktiSessionToken(tampered, secretA, now);
    assert.deepEqual(tamperedRes, { valid: false, reason: 'invalid_signature' });
  });

  it('rejects expired tokens', () => {
    const secret = 'secret-c-minimum-16-chars-long';
    const now = 1_700_000_000_000;
    const token = signPackbuktiSessionToken(
      {
        nama: 'Dewi',
        peran: 'Admin',
        issuedAtMs: now,
        expiresAtMs: now + 5_000,
      },
      secret
    );

    const expiredRes = verifyPackbuktiSessionToken(token, secret, now + 10_000);
    assert.deepEqual(expiredRes, { valid: false, reason: 'expired' });
  });

  it('generates a secure random buffer fallback when env secret is empty', () => {
    const s1 = resolveSessionSecret('');
    const s2 = resolveSessionSecret('  ');
    assert.ok(Buffer.isBuffer(s1));
    assert.equal(s1, s2);
    assert.ok(s1.length >= 32);
  });

  it('distinguishes session-expiry 401/403 from admin-role 403', () => {
    assert.equal(isSessionExpiredHttpError(403, 'Sesi tidak valid atau sudah berakhir.'), true);
    assert.equal(isSessionExpiredHttpError(403, 'Token sesi diperlukan. Silakan login.'), true);
    assert.equal(isSessionExpiredHttpError(401, 'Unauthorized'), true);
    assert.equal(isSessionExpiredHttpError(403, 'Akses khusus admin'), false);
    assert.equal(isSessionExpiredHttpError(400, 'Bad request'), false);
  });
});
