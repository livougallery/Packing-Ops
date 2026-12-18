import crypto from 'crypto';

export interface SignedSessionPayload {
  nama: string;
  peran: 'Admin' | 'Packer';
  issuedAtMs: number;
  expiresAtMs: number;
}

const TOKEN_PREFIX = 'pb1';

// In-memory random fallback secret generated once per process if SESSION_SECRET env is absent.
// Never uses a hardcoded literal string.
let processFallbackSecret: Buffer | null = null;

export function resolveSessionSecret(envSecret?: string): string | Buffer {
  const cleaned = String(envSecret ?? '').trim();
  if (cleaned.length >= 16) {
    return cleaned;
  }
  if (!processFallbackSecret) {
    processFallbackSecret = crypto.randomBytes(32);
  }
  return processFallbackSecret;
}

function toBase64Url(input: string): string {
  return Buffer.from(input, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf-8');
}

export function signPackbuktiSessionToken(
  payload: SignedSessionPayload,
  secret: string | Buffer
): string {
  const encodedPayload = toBase64Url(
    JSON.stringify({
      nama: String(payload.nama || '').trim(),
      peran: payload.peran === 'Admin' ? 'Admin' : 'Packer',
      issuedAtMs: Number(payload.issuedAtMs) || Date.now(),
      expiresAtMs: Number(payload.expiresAtMs) || Date.now(),
    })
  );
  const sigHex = crypto
    .createHmac('sha256', secret)
    .update(`${TOKEN_PREFIX}.${encodedPayload}`)
    .digest('hex');
  return `${TOKEN_PREFIX}.${encodedPayload}.${sigHex}`;
}

export type VerifySignedTokenResult =
  | { valid: true; payload: SignedSessionPayload }
  | { valid: false; reason: 'invalid_format' | 'invalid_signature' | 'expired' };

export function verifyPackbuktiSessionToken(
  token: string,
  secret: string | Buffer,
  nowMs: number = Date.now()
): VerifySignedTokenResult {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX || !parts[1] || !parts[2]) {
    return { valid: false, reason: 'invalid_format' };
  }

  const [, encodedPayload, providedSigHex] = parts;
  if (!/^[a-f0-9]{64}$/i.test(providedSigHex)) {
    return { valid: false, reason: 'invalid_format' };
  }

  const expectedSigHex = crypto
    .createHmac('sha256', secret)
    .update(`${TOKEN_PREFIX}.${encodedPayload}`)
    .digest('hex');

  const providedBuf = Buffer.from(providedSigHex, 'hex');
  const expectedBuf = Buffer.from(expectedSigHex, 'hex');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'invalid_signature' };
  }

  try {
    const parsed = JSON.parse(fromBase64Url(encodedPayload)) as Partial<SignedSessionPayload>;
    const nama = String(parsed?.nama || '').trim();
    const expiresAtMs = Number(parsed?.expiresAtMs) || 0;
    const issuedAtMs = Number(parsed?.issuedAtMs) || 0;
    if (!nama || !expiresAtMs) {
      return { valid: false, reason: 'invalid_format' };
    }
    if (expiresAtMs <= nowMs) {
      return { valid: false, reason: 'expired' };
    }
    return {
      valid: true,
      payload: {
        nama,
        peran: parsed?.peran === 'Admin' ? 'Admin' : 'Packer',
        issuedAtMs,
        expiresAtMs,
      },
    };
  } catch {
    return { valid: false, reason: 'invalid_format' };
  }
}

export { isSessionExpiredHttpError } from './sessionHttp.ts';
