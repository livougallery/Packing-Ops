/**
 * Helper murni untuk mem-parsing & memvalidasi tujuan Folder Google Drive
 * (mendukung Link folder Google Drive maupun Folder ID langsung).
 */

export const DEFAULT_DRIVE_ROOT_FOLDER_NAME = 'Rekaman_Packing_ECommerce';
export const DEFAULT_DRIVE_ROOT_FOLDER_ID = '1YBW-p8zSw0J8BpaWIY_1r8AvpqqC0ygl';

export interface DriveFolderConfigPublic {
  driveRootFolderName: string;
  driveRootFolderId: string;
  source: 'env' | 'saved' | 'default';
}

export interface DriveFolderIdValidationResult {
  valid: boolean;
  folderId: string;
  error?: string;
}

const DRIVE_FOLDER_ID_PATTERN = /^[a-zA-Z0-9_-]{12,128}$/;

/**
 * Mengekstrak Google Drive Folder ID dari URL Google Drive atau string ID langsung.
 * Contoh yang didukung:
 * - https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz
 * - https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing
 * - https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz
 * - 1AbCdEfGhIjKlMnOpQrStUvWxYz
 */
export function extractGoogleDriveFolderId(rawInput?: string | null): string {
  const cleaned = String(rawInput ?? '').trim();
  if (!cleaned) return '';

  // Pola URL /folders/<id>
  const foldersMatch = cleaned.match(/\/folders\/([a-zA-Z0-9_-]{12,128})/i);
  if (foldersMatch?.[1]) {
    return foldersMatch[1].trim();
  }

  // Pola URL query ?id=<id> atau &id=<id>
  const queryIdMatch = cleaned.match(/[?&]id=([a-zA-Z0-9_-]{12,128})/i);
  if (queryIdMatch?.[1]) {
    return queryIdMatch[1].trim();
  }

  // Jika bukan URL (tidak ada spasi / slash / titik dua), validasi sebagai raw Folder ID
  if (
    !/^https?:\/\//i.test(cleaned) &&
    !cleaned.includes('/') &&
    !cleaned.includes(' ') &&
    DRIVE_FOLDER_ID_PATTERN.test(cleaned)
  ) {
    return cleaned;
  }

  return '';
}

/**
 * Validasi input Link/ID Folder Google Drive dari form Pengaturan.
 * String kosong diperbolehkan (berarti pakai nama folder default / ROOT_DRIVE_FOLDER_ID di Apps Script).
 */
export function validateGoogleDriveFolderIdInput(
  rawInput?: string | null
): DriveFolderIdValidationResult {
  const cleaned = String(rawInput ?? '').trim();
  if (!cleaned) {
    return { valid: true, folderId: '' };
  }
  const extracted = extractGoogleDriveFolderId(cleaned);
  if (!extracted) {
    return {
      valid: false,
      folderId: '',
      error:
        'Format link atau ID Folder Google Drive tidak valid. Salin link folder dari address bar Google Drive (contoh: https://drive.google.com/drive/folders/...).',
    };
  }
  return { valid: true, folderId: extracted };
}

export function formatDriveFolderIdShort(folderId?: string | null): string {
  const clean = String(folderId ?? '').trim();
  if (!clean) return '';
  if (clean.length <= 12) return clean;
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}
