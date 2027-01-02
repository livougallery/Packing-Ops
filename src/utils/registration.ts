import { validatePackerPin6Digits, validateUniqueName } from './packingLogic.ts';

/**
 * Normalisasi PIN 6 digit dari input pengguna atau sel Google Sheets:
 * - Menghapus apostrof awal ('012345), spasi/NBSP/zero-width char, pemisah ribuan (. / , / -),
 *   dan akhiran desimal (.0 / .00 / ,00) hasil format angka Google Sheets lokal Indonesia.
 * - Mengembalikan angka 0 di depan (padStart 6 digit) bila Sheets menyimpannya sebagai angka (mis. 12345 -> "012345").
 */
export function normalizePin6Digits(rawPin: unknown): string {
  if (rawPin === null || rawPin === undefined) return '';
  if (typeof rawPin === 'number') {
    if (!Number.isFinite(rawPin) || rawPin < 0) return '';
    const rounded = Math.trunc(rawPin);
    const digits = String(rounded);
    return digits.length > 0 && digits.length <= 6
      ? digits.padStart(6, '0')
      : digits;
  }
  let text = String(rawPin)
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim();
  if (!text) return '';
  text = text.replace(/^'+/, '').trim();
  // Hapus akhiran desimal .0 / .00 / ,0 / ,00 jika nilai berasal dari sel numerik spreadsheet
  if (/^\d{1,6}(?:[.,]0+)$/.test(text)) {
    text = text.replace(/[.,]0+$/, '');
  }
  // Jika seluruh karakter hanya digit dan pemisah umum (spasi, titik ribuan, koma, strip)
  if (/^[\d\s.,-]+$/.test(text)) {
    const digitsOnly = text.replace(/\D/g, '');
    if (digitsOnly.length > 0 && digitsOnly.length <= 6) {
      return digitsOnly.padStart(6, '0');
    }
    return digitsOnly;
  }
  return text;
}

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
