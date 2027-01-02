import type { OrderRow, OrderSource, PolaNomorRow, RecordingRecord } from './packingLogic.ts';

export interface GasJsonParseResult {
  ok: boolean;
  data: Record<string, unknown> | null;
  errorMessage?: string;
}

export interface ScanStartedPayload {
  nomorOrder: string;
  nomorResi: string;
  scannedCode: string;
  namaPacker: string;
  tanggalPacking: string;
  jamPacking: string;
  perangkat: string;
  product?: string;
  ceklisProduk?: string;
  isManualInput: boolean;
}

/**
 * Menentukan apakah sebuah URL adalah endpoint HTTP(S) eksternal (Google Apps Script Web App),
 * bukan fallback lokal `/api/gas-webapp` atau localhost.
 */
export function isExternalGasUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (trimmed.includes('localhost:3000/api/gas-webapp')) return false;
  if (trimmed.includes('127.0.0.1:3000/api/gas-webapp')) return false;
  return true;
}

/**
 * Mengambil URL Google Apps Script efektif dengan prioritas:
 * 1. URL eksternal yang dikirim eksplisit (jika valid)
 * 2. Environment variable server saat runtime (VITE_GOOGLE_SCRIPT_URL / GOOGLE_SCRIPT_URL / GAS_WEBAPP_URL)
 * Mengembalikan string kosong jika belum ada URL eksternal yang aktif.
 */
export function resolveEffectiveGasScriptUrl(
  requestedUrl: unknown,
  envCandidates: Array<string | undefined | null> = []
): string {
  if (isExternalGasUrl(requestedUrl)) {
    return String(requestedUrl).trim();
  }
  for (const candidate of envCandidates) {
    if (isExternalGasUrl(candidate)) {
      return String(candidate).trim();
    }
  }
  return '';
}

/**
 * Mem-parsing respons dari Google Apps Script secara ketat.
 * Mencegah halaman error/login HTML (HTTP 200) dianggap berhasil (`status: 'ok'`).
 */
export function parseGasResponseJson(
  rawText: string,
  httpOk: boolean,
  httpStatus = 200
): GasJsonParseResult {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      data: null,
      errorMessage: `Respons kosong dari Google Apps Script (HTTP ${httpStatus}).`,
    };
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (record.status === 'error' || record.status === 'forbidden') {
        return {
          ok: false,
          data: record,
          errorMessage:
            typeof record.message === 'string' && record.message.trim()
              ? record.message.trim()
              : 'Google Apps Script menolak permintaan.',
        };
      }
      return { ok: true, data: record };
    }
  } catch {
    // Non-JSON (kemungkinan halaman login Google / error script HTML)
  }

  const looksLikeHtml =
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html/i.test(trimmed) ||
    trimmed.includes('accounts.google.com') ||
    trimmed.includes('ServiceLogin');

  if (looksLikeHtml) {
    return {
      ok: false,
      data: null,
      errorMessage:
        'Google Apps Script mengembalikan halaman HTML/login. Pastikan Web App di-deploy dengan akses "Anyone" (Siapa saja) dan URL berakhiran /exec.',
    };
  }

  return {
    ok: false,
    data: null,
    errorMessage: httpOk
      ? 'Respons Google Apps Script bukan format JSON yang valid.'
      : `Gagal menghubungi Google Apps Script (HTTP ${httpStatus}).`,
  };
}

export type GasAdminClassifiedResult =
  | { kind: 'ok'; data: Record<string, unknown> }
  | { kind: 'forbidden'; message: string; data: Record<string, unknown> | null }
  | { kind: 'error'; message: string; data: Record<string, unknown> | null }
  | { kind: 'invalid'; message: string; data: Record<string, unknown> | null };

/**
 * Mengklasifikasikan hasil `parseGasResponseJson` untuk endpoint admin GAS secara ketat.
 * Penting: `parseGasResponseJson` mengembalikan `ok: false` ketika `status === 'forbidden'`
 * atau `status === 'error'`, sehingga pemeriksaan WAJIB membaca `parsed.data?.status`
 * terlebih dahulu agar penolakan dari Google Apps Script tidak pernah dianggap sukses.
 */
export function classifyGasAdminResult(
  parsed: GasJsonParseResult
): GasAdminClassifiedResult {
  const status = typeof parsed.data?.status === 'string' ? parsed.data.status.trim().toLowerCase() : '';
  const dataMessage =
    typeof parsed.data?.message === 'string' && parsed.data.message.trim()
      ? parsed.data.message.trim()
      : '';

  if (status === 'forbidden') {
    return {
      kind: 'forbidden',
      message:
        dataMessage ||
        'Sesi admin di Google Sheet sudah berakhir. Silakan keluar lalu masuk ulang sebagai Admin.',
      data: parsed.data,
    };
  }

  if (status === 'error') {
    return {
      kind: 'error',
      message: dataMessage || parsed.errorMessage || 'Permintaan ditolak oleh Google Sheet.',
      data: parsed.data,
    };
  }

  if (!parsed.ok || !parsed.data || status !== 'ok') {
    return {
      kind: 'invalid',
      message:
        parsed.errorMessage ||
        dataMessage ||
        'Google Apps Script tidak mengembalikan konfirmasi sukses. Pastikan kode Apps Script terbaru sudah di-deploy.',
      data: parsed.data,
    };
  }

  return {
    kind: 'ok',
    data: parsed.data,
  };
}

export interface GasAdminResponseVerification {
  verified: boolean;
  outdatedGas?: boolean;
  message?: string;
}

/**
 * Memastikan respons `{ status: "ok" }` dari Google Apps Script benar-benar berasal dari
 * handler aksi admin yang diminta — BUKAN hasil fallthrough GAS versi lama ke handler
 * `uploadRecording` (yang mengembalikan `fileUrl` / `packingColumns` / `updatedOrderRows`).
 */
export function verifyGasAdminActionResponse(
  action:
    | 'adminUpdatePackerPin'
    | 'adminGetPackerPin'
    | 'adminGetPackerRoles'
    | 'adminAddPacker'
    | 'adminUpdatePacker'
    | 'adminUnlockPacker'
    | 'adminDeletePacker',
  data: Record<string, unknown>,
  expected?: { pin?: string }
): GasAdminResponseVerification {
  const looksLikeUploadFallback =
    'updatedOrderRows' in data ||
    'appendedNewRow' in data ||
    'packingColumns' in data ||
    'fileUrl' in data;

  if (looksLikeUploadFallback) {
    return {
      verified: false,
      outdatedGas: true,
      message:
        'Kode Google Apps Script di spreadsheet masih versi lama dan belum mendukung pembaruan ini. Salin Kode Apps Script terbaru di Pengaturan › Kode Apps Script lalu Deploy › Manage deployments › Edit › New version.',
    };
  }

  if (action === 'adminUpdatePackerPin') {
    const returnedDigits = String(data.pin ?? '').replace(/\D/g, '');
    const expectedDigits = String(expected?.pin ?? '').replace(/\D/g, '');
    if (!returnedDigits || (expectedDigits && returnedDigits !== expectedDigits)) {
      return {
        verified: false,
        outdatedGas: true,
        message:
          'Google Apps Script tidak mengonfirmasi PIN baru yang tersimpan. Pastikan Kode Apps Script terbaru sudah di-deploy sebagai versi baru.',
      };
    }
  }

  if (action === 'adminGetPackerPin') {
    const returnedDigits = String(data.pin ?? '').replace(/\D/g, '');
    if (!returnedDigits) {
      return {
        verified: false,
        outdatedGas: true,
        message:
          'Google Apps Script tidak mengembalikan data PIN dari tab Daftar Packer. Pastikan Kode Apps Script terbaru sudah di-deploy.',
      };
    }
  }

  if (action === 'adminGetPackerRoles' && !Array.isArray(data.packers)) {
    return {
      verified: false,
      outdatedGas: true,
      message:
        'Google Apps Script tidak mengembalikan daftar anggota. Pastikan Kode Apps Script terbaru sudah di-deploy.',
    };
  }

  return { verified: true };
}

/**
 * Membuat payload metadata scan awal agar baris segera muncul di Spreadsheet saat scan dimulai.
 */
export function buildScanStartedPayload(params: {
  nomorOrder?: string;
  nomorResi?: string;
  scannedCode?: string;
  namaPacker?: string;
  tanggalPacking?: string;
  jamPacking?: string;
  perangkat?: string;
  product?: string;
  ceklisProduk?: string;
  isManualInput?: boolean;
}): ScanStartedPayload | null {
  const cleanOrder = String(params.nomorOrder || '').trim();
  const cleanResi = String(params.nomorResi || '').trim();
  const cleanScan = String(params.scannedCode || '').trim();
  const safeOrder = cleanOrder === '-' ? '' : cleanOrder;
  const safeResi = cleanResi === '-' ? '' : cleanResi;
  const safeScan = cleanScan === '-' ? '' : cleanScan;

  if (!safeOrder && !safeResi) {
    return null;
  }

  return {
    nomorOrder: safeOrder,
    nomorResi: safeResi,
    scannedCode: safeScan || safeOrder || safeResi,
    namaPacker: String(params.namaPacker || '').trim() || 'Packer',
    tanggalPacking: String(params.tanggalPacking || '').trim(),
    jamPacking: String(params.jamPacking || '').trim(),
    perangkat: String(params.perangkat || '').trim(),
    product: String(params.product || '').trim(),
    ceklisProduk: String(params.ceklisProduk || '').trim(),
    isManualInput: Boolean(params.isManualInput),
  };
}

/**
 * Menggabungkan (upsert) satu baris hasil scan atau hasil upload video ke daftar OrderRow
 * secara langsung tanpa menunggu polling berikutnya.
 */
export function upsertOrderRowRealtime(
  existingRows: OrderRow[],
  incoming: {
    nomorOrder?: string;
    nomorResi?: string;
    scannedCode?: string;
    namaPacker?: string;
    tanggalPacking?: string;
    jamPacking?: string;
    linkVideo?: string;
    perangkat?: string;
    product?: string;
    ceklisProduk?: string;
    sumber?: OrderSource;
  }
): OrderRow[] {
  const targetOrder = String(incoming.nomorOrder || '').trim();
  const targetResi = String(incoming.nomorResi || '').trim();
  const cleanOrder = targetOrder === '-' ? '' : targetOrder;
  const cleanResi = targetResi === '-' ? '' : targetResi;
  const cleanScan = String(incoming.scannedCode || '').trim();

  if (!cleanOrder && !cleanResi) {
    return existingRows;
  }

  const orderLower = cleanOrder.toLowerCase();
  const resiLower = cleanResi.toLowerCase();
  const scanLower = cleanScan.toLowerCase();

  let matched = false;
  const updated = existingRows.map((row) => {
    const rowOrder = String(row.nomorOrder || '').trim().toLowerCase();
    const rowResi = String(row.nomorResi || '').trim().toLowerCase();
    const isMatch =
      (orderLower && (rowOrder === orderLower || rowResi === orderLower)) ||
      (resiLower && (rowResi === resiLower || rowOrder === resiLower)) ||
      (scanLower && (rowOrder === scanLower || rowResi === scanLower));

    if (!isMatch) return row;
    matched = true;
    const incomingProduct = String(incoming.product || '').trim();
    const incomingChecklist = String(incoming.ceklisProduk || '').trim();
    return {
      ...row,
      nomorOrder: row.nomorOrder || cleanOrder,
      nomorResi: row.nomorResi || cleanResi,
      namaPacker: String(incoming.namaPacker || '').trim() || row.namaPacker,
      tanggalPacking:
        String(incoming.tanggalPacking || '').trim() || row.tanggalPacking,
      jamPacking: String(incoming.jamPacking || '').trim() || row.jamPacking,
      linkVideo: String(incoming.linkVideo || '').trim() || row.linkVideo,
      perangkat:
        incoming.perangkat !== undefined && String(incoming.perangkat).trim()
          ? String(incoming.perangkat).trim()
          : row.perangkat,
      product: incomingProduct || row.product || '',
      ceklisProduk: incomingChecklist || row.ceklisProduk || '',
      sumber: incoming.sumber || row.sumber,
    };
  });

  if (matched) return updated;

  return [
    {
      nomorOrder: cleanOrder,
      nomorResi: cleanResi,
      namaPacker: String(incoming.namaPacker || '').trim(),
      tanggalPacking: String(incoming.tanggalPacking || '').trim(),
      jamPacking: String(incoming.jamPacking || '').trim(),
      linkVideo: String(incoming.linkVideo || '').trim(),
      perangkat: String(incoming.perangkat || '').trim(),
      product: String(incoming.product || '').trim(),
      ceklisProduk: String(incoming.ceklisProduk || '').trim(),
      sumber: incoming.sumber,
    },
    ...updated,
  ];
}

/**
 * Mengambil daftar rekaman yang masih perlu diunggah (pending / gagal yang masih bisa dicoba ulang).
 */
export function selectRetryableRecordings(
  recordings: RecordingRecord[],
  maxRetries = 5,
  forceRetryFailed = false
): RecordingRecord[] {
  return recordings.filter((r) => {
    if (r.uploadStatus === 'pending') return true;
    if (r.uploadStatus === 'failed') {
      return forceRetryFailed || (r.retryCount || 0) < maxRetries;
    }
    return false;
  });
}

/**
 * Google Drive Resumable Upload API mewajibkan setiap chunk non-akhir berukuran
 * kelipatan tepat 256 KiB (262.144 byte), jika tidak Drive menolak dengan HTTP 400.
 */
export const DRIVE_RESUMABLE_CHUNK_GRANULARITY = 256 * 1024; // 262,144 bytes
export const DEFAULT_DRIVE_RESUMABLE_CHUNK_BYTES =
  8 * DRIVE_RESUMABLE_CHUNK_GRANULARITY; // 2 MiB (2,097,152 bytes)

/**
 * Membersihkan parameter `;codecs=...` dari MIME type MediaRecorder (khususnya iOS Safari)
 * agar diterima dengan mulus oleh Google Drive Resumable Upload API dan Apps Script Blob.
 */
export function sanitizeVideoMimeType(
  rawMime?: unknown,
  fileName?: unknown
): string {
  const base =
    typeof rawMime === 'string'
      ? rawMime.split(';')[0].trim().toLowerCase()
      : '';
  if (
    base === 'video/mp4' ||
    base === 'video/webm' ||
    base === 'video/quicktime' ||
    base === 'video/3gpp' ||
    base === 'video/x-matroska'
  ) {
    return base;
  }
  const cleanName = typeof fileName === 'string' ? fileName.trim().toLowerCase() : '';
  if (cleanName.endsWith('.mp4') || cleanName.endsWith('.mov')) {
    return 'video/mp4';
  }
  if (cleanName.endsWith('.webm')) {
    return 'video/webm';
  }
  return 'video/mp4';
}

/**
 * Membagi ukuran file total menjadi rentang byte inklusif `{ start, end }`
 * di mana setiap rentang non-akhir PASTI merupakan kelipatan 256 KiB (262.144 byte).
 */
export function buildAlignedByteRanges(
  totalBytes: number,
  requestedChunkBytes: number = DEFAULT_DRIVE_RESUMABLE_CHUNK_BYTES
): Array<{ start: number; end: number }> {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return [];
  const total = Math.floor(totalBytes);
  const alignedChunk = Math.max(
    DRIVE_RESUMABLE_CHUNK_GRANULARITY,
    Math.floor(requestedChunkBytes / DRIVE_RESUMABLE_CHUNK_GRANULARITY) *
      DRIVE_RESUMABLE_CHUNK_GRANULARITY
  );
  const ranges: Array<{ start: number; end: number }> = [];
  let offset = 0;
  while (offset < total) {
    const end = Math.min(total - 1, offset + alignedChunk - 1);
    ranges.push({ start: offset, end });
    offset = end + 1;
  }
  return ranges;
}

export interface RecoveredRecordingsResult {
  recordings: RecordingRecord[];
  changed: boolean;
  reclassifiedUploaded: RecordingRecord[];
}

/**
 * Memulihkan antrean rekaman yang tertahan setelah reload/redeploy:
 * 1. Rekaman dengan status 'uploading' yang tidak sedang aktif diproses dikembalikan ke 'pending'.
 * 2. Rekaman dengan `awaitingTypeSelection: true` (mis. akibat pola nomor sebelumnya korup)
 *    dievaluasi ulang dengan `polaRows` yang sehat; jika kini dikenali sebagai Nomor Order / Resi,
 *    otomatis diklasifikasi dan dikembalikan di `reclassifiedUploaded` bila videonya sudah di Drive.
 */
export function recoverStuckRecordings(
  recordings: RecordingRecord[],
  polaRows: PolaNomorRow[],
  activeInFlightIds: ReadonlySet<string> = new Set(),
  detectTypeFn?: (code: string, rows: PolaNomorRow[]) => 'nomorOrder' | 'nomorResi' | 'unknown',
  detectSourceFn?: (nomorOrder?: string, nomorResi?: string) => OrderSource
): RecoveredRecordingsResult {
  let changed = false;
  const reclassifiedUploaded: RecordingRecord[] = [];

  const next = recordings.map((rec) => {
    let updated = rec;

    if (rec.uploadStatus === 'uploading' && !activeInFlightIds.has(rec.id)) {
      updated = {
        ...updated,
        uploadStatus: 'pending',
      };
      changed = true;
    }

    if (updated.awaitingTypeSelection && detectTypeFn) {
      const candidateCode = String(
        updated.scannedCode || updated.nomorOrder || updated.nomorResi || ''
      ).trim();
      if (candidateCode && candidateCode !== '-') {
        const detected = detectTypeFn(candidateCode, polaRows);
        if (detected === 'nomorOrder' || detected === 'nomorResi') {
          const nextOrder =
            detected === 'nomorOrder' ? candidateCode : updated.nomorOrder || '';
          const nextResi =
            detected === 'nomorResi' ? candidateCode : updated.nomorResi || '';
          updated = {
            ...updated,
            nomorOrder: nextOrder,
            nomorResi: nextResi,
            sumber: detectSourceFn
              ? detectSourceFn(nextOrder, nextResi)
              : updated.sumber,
            awaitingTypeSelection: false,
          };
          changed = true;
          if (updated.uploadStatus === 'uploaded') {
            reclassifiedUploaded.push(updated);
          }
        }
      }
    }

    return updated;
  });

  return {
    recordings: next,
    changed,
    reclassifiedUploaded,
  };
}

/**
 * Membaca respons JSON dari endpoint upload secara aman agar respons HTML error
 * (seperti HTTP 413 / 502 / 504 dari reverse proxy) menghasilkan pesan yang jelas.
 */
export function parseUploadHttpResponse(
  rawText: string,
  httpOk: boolean,
  httpStatus: number
): { ok: boolean; data: Record<string, unknown> | null; errorMessage?: string } {
  const trimmed = String(rawText || '').trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (httpOk && record.status === 'ok') {
          return { ok: true, data: record };
        }
        return {
          ok: false,
          data: record,
          errorMessage:
            typeof record.message === 'string' && record.message.trim()
              ? record.message.trim()
              : `Upload gagal dari server (HTTP ${httpStatus}).`,
        };
      }
    } catch {
      // Non-JSON response (e.g., nginx/openresty HTML error page)
    }
  }

  if (httpStatus === 413) {
    return {
      ok: false,
      data: null,
      errorMessage:
        'Ukuran bagian video terlalu besar untuk server (HTTP 413). Aplikasi akan mencoba mengirim ulang secara bertahap.',
    };
  }
  if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return {
      ok: false,
      data: null,
      errorMessage: `Server atau Google Drive sedang sibuk / timeout (HTTP ${httpStatus}). Coba kirim ulang.`,
    };
  }
  return {
    ok: false,
    data: null,
    errorMessage: `Respons server tidak valid saat mengunggah video (HTTP ${httpStatus}).`,
  };
}
