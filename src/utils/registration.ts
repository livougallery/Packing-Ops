import { validatePackerPin6Digits, validateUniqueName } from './packingLogic.ts';

export interface SelfRegistrationValidationResult {
  valid: boolean;
  cleanedName: string;
  cleanedPin: string;
  error?: string;
}

/**
 * Validasi formulir pendaftaran mandiri anggota baru (Nama + PIN 6 digit + Konfirmasi PIN).
 * Peran tidak pernah diterima dari input pengguna dan selalu ditetapkan sebagai "Packer" di server.
 */
export function validateSelfRegistrationInput(params: {
  nama: string;
  pin: string;
  confirmPin: string;
  existingNames?: string[];
}): SelfRegistrationValidationResult {
  const nameCheck = validateUniqueName(
    params.nama,
    params.existingNames || [],
    'anggota'
  );
  if (!nameCheck.valid) {
    return {
      valid: false,
      cleanedName: nameCheck.cleanedName,
      cleanedPin: '',
      error: nameCheck.error || 'Nama harus 2 sampai 30 karakter.',
    };
  }

  const pinCheck = validatePackerPin6Digits(params.pin);
  if (!pinCheck.valid) {
    return {
      valid: false,
      cleanedName: nameCheck.cleanedName,
      cleanedPin: '',
      error: pinCheck.error || 'PIN harus tepat 6 digit angka yang aman.',
    };
  }

  const cleanConfirm = String(params.confirmPin || '').trim();
  if (cleanConfirm !== pinCheck.cleanedPin) {
    return {
      valid: false,
      cleanedName: nameCheck.cleanedName,
      cleanedPin: '',
      error: 'Konfirmasi PIN tidak sama dengan PIN yang dimasukkan.',
    };
  }

  return {
    valid: true,
    cleanedName: nameCheck.cleanedName,
    cleanedPin: pinCheck.cleanedPin,
  };
}

/**
 * Validasi apakah URL eksternal adalah endpoint Google Apps Script yang sah (pencegahan SSRF).
 */
export function isTrustedGoogleScriptHost(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    return (
      parsed.hostname === 'script.google.com' ||
      parsed.hostname === 'script.googleusercontent.com'
    );
  } catch {
    return false;
  }
}
