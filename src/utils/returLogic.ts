import {
  type OrderRow,
  type OrderSource,
  type PolaNomorRow,
  detectNumberTypeByPola,
  detectOrderSource,
  resolveEffectiveOrderSource,
  extractNormalizedCodeTokens,
  formatDateStringToDDMMYYYY,
  getWibDateTimeParts,
  sanitizePolaNomorRows,
} from './packingLogic.ts';

export type ReturCondition =
  | 'Barang Rusak'
  | 'Salah Kirim'
  | 'Kurang Barang'
  | 'Kemasan Sobek'
  | 'Barang Baik / Lengkap'
  | 'Lainnya';

export const RETUR_CONDITIONS: ReturCondition[] = [
  'Barang Rusak',
  'Salah Kirim',
  'Kurang Barang',
  'Kemasan Sobek',
  'Barang Baik / Lengkap',
  'Lainnya',
];

export type ReturPhotoStage = 'before' | 'after';

export type ReturCaptureStage =
  | 'initial_photos'
  | 'unboxing_video'
  | 'after_photos'
  | 'summary';

export const RETUR_INITIAL_PHOTO_TARGET = 3;

export interface ReturPhotoItem {
  id: string;
  fileName: string;
  url: string; // Server URL (/api/returs/media/...) atau Google Drive URL
  localDataUrl?: string; // Preview lokal (compressed JPEG data URL)
  capturedAt: string;
  stage?: ReturPhotoStage;
}

export interface ReturRecord {
  id: string;
  nomorOrder: string;
  nomorResi: string;
  scannedCode: string;
  sumber: OrderSource;
  kondisi: ReturCondition | '';
  catatan: string;
  photos: ReturPhotoItem[];
  videoUrl: string;
  videoFileName: string;
  videoDurationSeconds: number;
  localVideoUrl?: string;
  namaPetugas: string;
  perangkat: string;
  tanggalRetur: string; // DD/MM/YYYY
  jamRetur: string; // HH:mm
  timestampMs: number;
  uploadStatus: 'synced' | 'uploading' | 'pending' | 'failed';
  uploadProgressPct?: number;
}

export interface ResolvedReturIdentity {
  nomorOrder: string;
  nomorResi: string;
  scannedCode: string;
  detectedLabel: 'Nomor Order' | 'Nomor Resi';
  sumber: OrderSource;
  matchedPackingRow: OrderRow | null;
}

export type ReturMediaFilter = 'all' | 'complete' | 'missing_photo' | 'missing_video';

/**
 * Membersihkan kode barcode retur dan otomatis mengenali apakah Nomor Order atau Nomor Resi.
 * Jika sudah ada di Data Packing, otomatis melengkapi pasangan Nomor Order & Nomor Resi.
 */
export function resolveReturOrderIdentity(
  rawCode: string,
  orderRows: OrderRow[] = [],
  polaRows: PolaNomorRow[] = []
): ResolvedReturIdentity | null {
  const clean = String(rawCode || '').trim();
  if (!clean || clean === '-' || clean.length < 4) return null;

  const cleanLower = clean.toLowerCase();

  // 1. Cek kecocokan di Data Packing lebih dulu agar pasangan Order + Resi langsung terisi
  let matchedRow: OrderRow | null = null;
  for (const row of orderRows) {
    const orderTokens = extractNormalizedCodeTokens(row.nomorOrder).map((t) =>
      t.toLowerCase()
    );
    const resiTokens = extractNormalizedCodeTokens(row.nomorResi).map((t) =>
      t.toLowerCase()
    );
    if (orderTokens.includes(cleanLower) || resiTokens.includes(cleanLower)) {
      matchedRow = row;
      break;
    }
  }

  if (matchedRow) {
    const rowOrder = String(matchedRow.nomorOrder || '').trim();
    const rowResi = String(matchedRow.nomorResi || '').trim();
    const safeOrder = rowOrder === '-' ? '' : rowOrder;
    const safeResi = rowResi === '-' ? '' : rowResi;
    const orderTokens = extractNormalizedCodeTokens(safeOrder).map((t) =>
      t.toLowerCase()
    );
    const matchedAsOrder = orderTokens.includes(cleanLower);
    return {
      nomorOrder: safeOrder,
      nomorResi: safeResi,
      scannedCode: clean,
      detectedLabel: matchedAsOrder ? 'Nomor Order' : 'Nomor Resi',
      sumber: resolveEffectiveOrderSource(matchedRow.sumber, safeOrder, safeResi),
      matchedPackingRow: matchedRow,
    };
  }

  // 2. Deteksi jenis menggunakan Pola Nomor
  const safePola = sanitizePolaNomorRows(polaRows);
  const detectedType = detectNumberTypeByPola(clean, safePola);

  let isOrder = detectedType === 'nomorOrder';
  if (detectedType === 'unknown') {
    // Heuristik ringan: deretan angka panjang >= 10 digit umumnya Nomor Order (TikTok/Tokopedia)
    isOrder = /^\d{10,}$/.test(clean);
  }

  const nomorOrder = isOrder ? clean : '';
  const nomorResi = isOrder ? '' : clean;

  return {
    nomorOrder,
    nomorResi,
    scannedCode: clean,
    detectedLabel: isOrder ? 'Nomor Order' : 'Nomor Resi',
    sumber: detectOrderSource(nomorOrder, nomorResi),
    matchedPackingRow: null,
  };
}

function sanitizeFileSlug(raw: string): string {
  return (
    String(raw || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 32) || 'RETUR'
  );
}

export function buildReturPhotoFileName(
  date: Date,
  identifier: string,
  photoIndex: number
): string {
  const wib = getWibDateTimeParts(date);
  const ymd = wib.dateCompactFile;
  const hm = wib.jamMenit.replace(':', '');
  const slug = sanitizeFileSlug(identifier);
  return `Retur_Foto_${photoIndex}_${ymd}_${hm}_${slug}.jpg`;
}

export function buildReturVideoFileName(
  date: Date,
  identifier: string,
  mimeType = 'video/mp4'
): string {
  const wib = getWibDateTimeParts(date);
  const ymd = wib.dateCompactFile;
  const hm = wib.jamMenit.replace(':', '');
  const slug = sanitizeFileSlug(identifier);
  const ext = String(mimeType || '').toLowerCase().includes('webm')
    ? 'webm'
    : 'mp4';
  return `Retur_Video_${ymd}_${hm}_${slug}.${ext}`;
}

export interface ReturSubmissionValidation {
  valid: boolean;
  isCompletePair: boolean;
  hasPhoto: boolean;
  hasVideo: boolean;
  error?: string;
}

/**
 * Validasi sebelum menyimpan data retur:
 * - Wajib punya Nomor Order atau Nomor Resi
 * - Wajib punya minimal 1 foto atau 1 video (status lengkap jika keduanya ada)
 * - Wajib memilih Kondisi Barang (dan isi catatan jika memilih "Lainnya")
 */
export function validateReturSubmission(params: {
  nomorOrder?: string;
  nomorResi?: string;
  photoCount: number;
  hasVideo: boolean;
  kondisi?: string;
  catatan?: string;
}): ReturSubmissionValidation {
  const cleanOrder = String(params.nomorOrder || '').trim();
  const cleanResi = String(params.nomorResi || '').trim();
  const cleanKondisi = String(params.kondisi || '').trim();
  const cleanCatatan = String(params.catatan || '').trim();
  const hasPhoto = params.photoCount > 0;
  const hasVideo = Boolean(params.hasVideo);

  if (!cleanOrder && !cleanResi) {
    return {
      valid: false,
      isCompletePair: false,
      hasPhoto,
      hasVideo,
      error: 'Masukkan atau scan Nomor Order / Nomor Resi terlebih dahulu.',
    };
  }

  if (!hasPhoto && !hasVideo) {
    return {
      valid: false,
      isCompletePair: false,
      hasPhoto,
      hasVideo,
      error: 'Ambil minimal 1 foto atau rekam 1 video bukti retur.',
    };
  }

  if (!cleanKondisi) {
    return {
      valid: false,
      isCompletePair: hasPhoto && hasVideo,
      hasPhoto,
      hasVideo,
      error: 'Pilih Kondisi Barang terlebih dahulu sebelum menyimpan (wajib diisi).',
    };
  }

  if (cleanKondisi === 'Lainnya' && !cleanCatatan) {
    return {
      valid: false,
      isCompletePair: hasPhoto && hasVideo,
      hasPhoto,
      hasVideo,
      error: 'Isi keterangan kondisi barang pada kolom catatan saat memilih "Lainnya".',
    };
  }

  return {
    valid: true,
    isCompletePair: hasPhoto && hasVideo,
    hasPhoto,
    hasVideo,
  };
}

/**
 * Mengembalikan hanya daftar retur HARI INI (WIB), diurutkan terbaru di atas.
 * Data hari sebelumnya tetap tersimpan di Google Sheet / tab Data.
 */
export function getTodaysRetursList(
  records: ReturRecord[],
  nowDate: Date = new Date()
): ReturRecord[] {
  const todayDDMMYYYY = getWibDateTimeParts(nowDate).tanggalDDMMYYYY;
  return [...(records || [])]
    .filter((rec) => {
      const formatted = formatDateStringToDDMMYYYY(rec.tanggalRetur || '');
      if (formatted) {
        return formatted === todayDDMMYYYY;
      }
      if (rec.timestampMs && Number.isFinite(rec.timestampMs)) {
        return (
          getWibDateTimeParts(new Date(rec.timestampMs)).tanggalDDMMYYYY ===
          todayDDMMYYYY
        );
      }
      return false;
    })
    .sort((a, b) => {
      const tsDiff = (b.timestampMs || 0) - (a.timestampMs || 0);
      if (tsDiff !== 0) return tsDiff;
      return String(b.jamRetur || '').localeCompare(String(a.jamRetur || ''));
    });
}

/**
 * Mengekstrak Google Drive File ID dari berbagai format URL Drive
 * (file/d/<ID>/view, open?id=<ID>, uc?id=<ID>, thumbnail?id=<ID>).
 */
export function extractGoogleDriveFileId(rawUrl?: string): string {
  const url = String(rawUrl || '').trim();
  if (!url || !/drive\.google\.com/i.test(url)) return '';
  const pathMatch = url.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (pathMatch?.[1]) return pathMatch[1];
  const queryMatch = url.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (queryMatch?.[1]) return queryMatch[1];
  return '';
}

/**
 * Mengubah URL Google Drive `/file/d/<ID>/view` menjadi URL thumbnail yang bisa
 * langsung dirender oleh elemen `<img>` tanpa ikon gambar rusak.
 */
export function toDisplayableDriveImageUrl(
  rawUrl?: string,
  size: number = 800
): string {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  if (url.startsWith('data:') || url.startsWith('blob:')) return url;
  const fileId = extractGoogleDriveFileId(url);
  if (!fileId) return url;
  return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w${Math.max(200, Math.round(size))}`;
}

/**
 * URL cadangan (fallback) jika `drive.google.com/thumbnail` gagal dimuat.
 */
export function toFallbackDriveImageUrl(
  rawUrl?: string,
  size: number = 800
): string {
  const fileId = extractGoogleDriveFileId(rawUrl);
  if (!fileId) return '';
  return `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}=w${Math.max(200, Math.round(size))}`;
}

/**
 * Mengecek apakah dua record retur merujuk pada Nomor Order / Resi yang sama.
 */
export function isSameReturPackage(
  a: Pick<ReturRecord, 'nomorOrder' | 'nomorResi' | 'scannedCode'>,
  b: Pick<ReturRecord, 'nomorOrder' | 'nomorResi' | 'scannedCode'>
): boolean {
  const tokensA = new Set(
    [
      ...extractNormalizedCodeTokens(a.nomorOrder),
      ...extractNormalizedCodeTokens(a.nomorResi),
      ...extractNormalizedCodeTokens(a.scannedCode),
    ]
      .map((t) => t.toLowerCase())
      .filter((t) => t && t !== '-')
  );

  const tokensB = [
    ...extractNormalizedCodeTokens(b.nomorOrder),
    ...extractNormalizedCodeTokens(b.nomorResi),
    ...extractNormalizedCodeTokens(b.scannedCode),
  ]
    .map((t) => t.toLowerCase())
    .filter((t) => t && t !== '-');

  return tokensB.some((t) => tokensA.has(t));
}

/**
 * Menggabungkan (upsert) 1 retur ke daftar ReturRecord.
 * Dalam 1 Nomor Order / Resi yang sama, foto dan video digabung dalam 1 entri (tidak dobel),
 * dan daftar selalu terurut terbaru di atas.
 */
export function upsertReturRecord(
  existingList: ReturRecord[],
  incoming: ReturRecord
): ReturRecord[] {
  const idx = existingList.findIndex(
    (item) => item.id === incoming.id || isSameReturPackage(item, incoming)
  );

  if (idx === -1) {
    return [incoming, ...existingList].sort(
      (a, b) => (b.timestampMs || 0) - (a.timestampMs || 0)
    );
  }

  const prev = existingList[idx];
  const mergedPhotosMap = new Map<string, ReturPhotoItem>();
  for (const p of prev.photos || []) {
    mergedPhotosMap.set(p.id, p);
  }
  for (const p of incoming.photos || []) {
    mergedPhotosMap.set(p.id, {
      ...(mergedPhotosMap.get(p.id) || {}),
      ...p,
    });
  }

  const merged: ReturRecord = {
    ...prev,
    ...incoming,
    id: prev.id,
    nomorOrder: prev.nomorOrder || incoming.nomorOrder,
    nomorResi: prev.nomorResi || incoming.nomorResi,
    scannedCode: incoming.scannedCode || prev.scannedCode,
    sumber:
      incoming.sumber && incoming.sumber !== 'Lainnya'
        ? incoming.sumber
        : prev.sumber || incoming.sumber || 'Lainnya',
    kondisi: incoming.kondisi || prev.kondisi,
    catatan: incoming.catatan || prev.catatan,
    photos: Array.from(mergedPhotosMap.values()),
    videoUrl: incoming.videoUrl || prev.videoUrl,
    videoFileName: incoming.videoFileName || prev.videoFileName,
    videoDurationSeconds:
      incoming.videoDurationSeconds > 0
        ? incoming.videoDurationSeconds
        : prev.videoDurationSeconds,
    localVideoUrl: incoming.localVideoUrl || prev.localVideoUrl,
    timestampMs: Math.max(prev.timestampMs || 0, incoming.timestampMs || 0),
  };

  const next = [...existingList];
  next[idx] = merged;
  return next.sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
}

/**
 * Mencari data Retur yang cocok dengan 1 baris Data Packing (OrderRow).
 */
export function findReturForOrderRow(
  row: Pick<OrderRow, 'nomorOrder' | 'nomorResi'>,
  returRecords: ReturRecord[]
): ReturRecord | null {
  if (!returRecords || returRecords.length === 0) return null;
  return (
    returRecords.find((ret) =>
      isSameReturPackage(
        {
          nomorOrder: row.nomorOrder || '',
          nomorResi: row.nomorResi || '',
          scannedCode: '',
        },
        ret
      )
    ) || null
  );
}

/**
 * Filter daftar Retur berdasarkan kata kunci & kelengkapan bukti (foto + video).
 */
export function filterReturRecords(
  records: ReturRecord[],
  searchTerm: string,
  mediaFilter: ReturMediaFilter = 'all'
): ReturRecord[] {
  const q = String(searchTerm || '').trim().toLowerCase();
  return records
    .filter((rec) => {
      const hasPhoto = (rec.photos?.length || 0) > 0;
      const hasVideo = Boolean(rec.videoUrl || rec.localVideoUrl);

      if (mediaFilter === 'complete' && !(hasPhoto && hasVideo)) return false;
      if (mediaFilter === 'missing_photo' && hasPhoto) return false;
      if (mediaFilter === 'missing_video' && hasVideo) return false;

      if (!q) return true;
      const haystack = [
        rec.nomorOrder,
        rec.nomorResi,
        rec.scannedCode,
        rec.kondisi,
        rec.catatan,
        rec.namaPetugas,
        rec.tanggalRetur,
        rec.sumber,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    })
    .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
}

export function countReturPhotosByStage(
  photos: Array<{ stage?: ReturPhotoStage }> = []
): { before: number; after: number; untagged: number; total: number } {
  let before = 0;
  let after = 0;
  let untagged = 0;
  for (const p of photos) {
    if (p?.stage === 'before') {
      before += 1;
    } else if (p?.stage === 'after') {
      after += 1;
    } else {
      untagged += 1;
    }
  }
  return { before, after, untagged, total: photos.length };
}

export function getInitialReturCaptureStage(params: {
  photos?: Array<{ stage?: ReturPhotoStage }>;
  hasVideo: boolean;
  isEditingExisting?: boolean;
}): ReturCaptureStage {
  const photos = params.photos || [];
  if (params.isEditingExisting && (photos.length > 0 || params.hasVideo)) {
    return 'summary';
  }
  return 'initial_photos';
}

export function getNextReturCaptureStage(
  currentStage: ReturCaptureStage,
  params: {
    beforeCount: number;
    afterCount: number;
    hasVideo: boolean;
    initialTarget?: number;
  }
): ReturCaptureStage {
  const target = params.initialTarget ?? RETUR_INITIAL_PHOTO_TARGET;
  if (currentStage === 'initial_photos') {
    if (params.beforeCount >= target) {
      return params.hasVideo ? 'after_photos' : 'unboxing_video';
    }
    return 'initial_photos';
  }
  if (currentStage === 'unboxing_video') {
    if (params.hasVideo) {
      return 'after_photos';
    }
    return 'unboxing_video';
  }
  if (currentStage === 'after_photos') {
    if (params.afterCount >= 1) {
      return 'summary';
    }
    return 'after_photos';
  }
  return 'summary';
}

