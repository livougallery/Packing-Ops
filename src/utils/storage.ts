// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/utils/storage.ts]
// Penyimpanan Lokal & Cache Tab "Pola Nomor" (6 Kolom):
// - Menambahkan loadPolaNomorRows() dan savePolaNomorRows() dengan nilai awal
//   DEFAULT_POLA_NOMOR_ROWS agar deteksi pola nomor tetap berjalan meski offline.
// ============================================================================

import {
  AppSettings,
  DEFAULT_ORDER_ROWS,
  DEFAULT_PACKER_NAMES,
  DEFAULT_POLA_NOMOR_ROWS,
  DEFAULT_DAFTAR_PERANGKAT_ROWS,
  OrderRow,
  PolaNomorRow,
  DaftarPerangkatRow,
  RecordingRecord,
  PackerRole,
  PackerSession,
  LogKejadianEntry,
  PickupRecord,
  normalizePackerRole,
  normalizePickupJenis,
  resolveEffectiveOrderSource,
  sanitizePolaNomorRows,
} from './packingLogic';
import type { ReturRecord } from './returLogic';
import {
  DEFAULT_DRIVE_ROOT_FOLDER_ID,
  DEFAULT_DRIVE_ROOT_FOLDER_NAME,
} from './driveFolder';
import { isIOSDevice, isStandalonePwa } from './hardware';

const STORAGE_KEY_ORDERS = 'packbukti_order_rows_v3';
const STORAGE_KEY_POLA_NOMOR = 'packbukti_pola_nomor_rows_v3';
const STORAGE_KEY_DEVICES = 'packbukti_daftar_perangkat_v1';
const STORAGE_KEY_RECORDINGS = 'packbukti_recordings_v5';
const STORAGE_KEY_SETTINGS = 'packbukti_settings_v5';
const STORAGE_KEY_PACKER_LIST = 'packbukti_packer_names_v2';
const STORAGE_KEY_LOG_KEJADIAN = 'packbukti_log_kejadian_v1';
const STORAGE_KEY_PICKUPS = 'packbukti_pickup_records_v1';
const STORAGE_KEY_RETURS = 'packbukti_retur_records_v1';
const STORAGE_KEY_OFFLINE_PICKUP_QUEUE = 'packbukti_offline_pickup_queue_v1';
const STORAGE_KEY_ONBOARDING_MAP = 'packbukti_onboarding_completed_v1';
const SESSION_KEY_ACTIVE_PACKER = 'packbukti_active_packer_session_v2';

// Maksimal durasi sesi login = 12 jam (sesuai aturan keamanan A4)
export const MAX_SESSION_DURATION_MS = 12 * 60 * 60 * 1000;

export const DEFAULT_SETTINGS: AppSettings = {
  packerName: '',
  deviceName: 'HP-Gudang-01',
  maxDurationMinutes: 10,
  scanCooldownSeconds: 3,
  enableSound: true,
  stopByScanEnabled: true,
  driveRootFolderName: DEFAULT_DRIVE_ROOT_FOLDER_NAME,
  driveRootFolderId: DEFAULT_DRIVE_ROOT_FOLDER_ID,
  videoResolution: '1080p',
};

const LOCAL_PWA_SESSION_BACKUP_KEY = 'packbukti_pwa_active_packer_session_v2';

/**
 * Sesi login packer aktif (nama, peran Admin/Packer, token sesi, waktu kedaluwarsa maksimal 12 jam).
 * Pada iPhone / PWA Layar Utama, cadangan sementara disimpan agar pembaruan izin kamera atau
 * peralihan ke Pengaturan iPhone tidak mengeluarkan packer ke layar login sebelum 12 jam berakhir.
 */
export function loadActivePackerSession(): PackerSession | null {
  try {
    let raw = sessionStorage.getItem(SESSION_KEY_ACTIVE_PACKER);
    if (!raw && (isIOSDevice() || isStandalonePwa())) {
      raw = localStorage.getItem(LOCAL_PWA_SESSION_BACKUP_KEY);
      if (raw) {
        sessionStorage.setItem(SESSION_KEY_ACTIVE_PACKER, raw);
      }
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PackerSession>;
    if (!parsed || typeof parsed.nama !== 'string' || !parsed.nama.trim()) {
      return null;
    }
    const expiresAtMs =
      typeof parsed.expiresAtMs === 'number' ? parsed.expiresAtMs : 0;
    if (expiresAtMs <= Date.now()) {
      // Sesi sudah lewat 12 jam -> hapus otomatis
      sessionStorage.removeItem(SESSION_KEY_ACTIVE_PACKER);
      localStorage.removeItem(LOCAL_PWA_SESSION_BACKUP_KEY);
      return null;
    }
    return {
      nama: parsed.nama.trim(),
      peran: normalizePackerRole(parsed.peran),
      token: typeof parsed.token === 'string' ? parsed.token : '',
      loginAt:
        typeof parsed.loginAt === 'string'
          ? parsed.loginAt
          : new Date().toISOString(),
      expiresAtMs,
      fotoProfilId:
        typeof parsed.fotoProfilId === 'string' ? parsed.fotoProfilId : '',
      fotoProfilDataUrl:
        typeof parsed.fotoProfilDataUrl === 'string'
          ? parsed.fotoProfilDataUrl
          : '',
      onboardingCompleted: Boolean(parsed.onboardingCompleted),
    };
  } catch {
    return null;
  }
}

export function saveActivePackerSession(
  nama: string,
  peran: PackerRole,
  token: string,
  expiresAtMs?: number,
  fotoProfilId?: string,
  fotoProfilDataUrl?: string,
  onboardingCompleted?: boolean
): PackerSession {
  const session: PackerSession = {
    nama: nama.trim(),
    peran: normalizePackerRole(peran),
    token,
    loginAt: new Date().toISOString(),
    expiresAtMs: expiresAtMs || Date.now() + MAX_SESSION_DURATION_MS,
    fotoProfilId: fotoProfilId || '',
    fotoProfilDataUrl: fotoProfilDataUrl || '',
    onboardingCompleted: Boolean(onboardingCompleted),
  };
  try {
    const serialized = JSON.stringify(session);
    sessionStorage.setItem(SESSION_KEY_ACTIVE_PACKER, serialized);
    if (isIOSDevice() || isStandalonePwa()) {
      localStorage.setItem(LOCAL_PWA_SESSION_BACKUP_KEY, serialized);
    }
  } catch {
    // ignore
  }
  return session;
}

export function clearActivePackerSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY_ACTIVE_PACKER);
    localStorage.removeItem(LOCAL_PWA_SESSION_BACKUP_KEY);
  } catch {
    // ignore
  }
}

/**
 * Daftar Nama Packer Aktif (selalu diurutkan berdasarkan abjad A-Z).
 * PIN TIDAK PERNAH disimpan di browser.
 */
export function loadPackerNamesList(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PACKER_LIST);
    if (!raw) {
      return [...DEFAULT_PACKER_NAMES].sort((a, b) => a.localeCompare(b, 'id'));
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [...DEFAULT_PACKER_NAMES].sort((a, b) => a.localeCompare(b, 'id'));
    }
    return Array.from(
      new Set(
        parsed
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean)
      )
    ).sort((a, b) => a.localeCompare(b, 'id'));
  } catch {
    return [...DEFAULT_PACKER_NAMES].sort((a, b) => a.localeCompare(b, 'id'));
  }
}

export function savePackerNamesList(names: string[]): string[] {
  const cleaned = Array.from(
    new Set(names.map((n) => n.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b, 'id'));
  try {
    localStorage.setItem(STORAGE_KEY_PACKER_LIST, JSON.stringify(cleaned));
  } catch {
    // ignore
  }
  return cleaned;
}

export function loadOrderRows(): OrderRow[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_ORDERS);
    if (!raw) return DEFAULT_ORDER_ROWS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : DEFAULT_ORDER_ROWS;
  } catch {
    return DEFAULT_ORDER_ROWS;
  }
}

export function saveOrderRows(rows: OrderRow[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_ORDERS, JSON.stringify(rows));
  } catch {
    // ignore quota errors
  }
}

export function loadPolaNomorRows(): PolaNomorRow[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_POLA_NOMOR);
    if (!raw) return DEFAULT_POLA_NOMOR_ROWS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? sanitizePolaNomorRows(parsed)
      : DEFAULT_POLA_NOMOR_ROWS;
  } catch {
    return DEFAULT_POLA_NOMOR_ROWS;
  }
}

export function savePolaNomorRows(rows: PolaNomorRow[]): PolaNomorRow[] {
  const validRows =
    Array.isArray(rows) && rows.length > 0
      ? sanitizePolaNomorRows(rows)
      : DEFAULT_POLA_NOMOR_ROWS;
  try {
    localStorage.setItem(STORAGE_KEY_POLA_NOMOR, JSON.stringify(validRows));
  } catch {
    // ignore quota errors
  }
  return validRows;
}

export function loadDevicesList(): DaftarPerangkatRow[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DEVICES);
    if (!raw) return DEFAULT_DAFTAR_PERANGKAT_ROWS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : DEFAULT_DAFTAR_PERANGKAT_ROWS;
  } catch {
    return DEFAULT_DAFTAR_PERANGKAT_ROWS;
  }
}

export function saveDevicesList(
  rows: DaftarPerangkatRow[]
): DaftarPerangkatRow[] {
  const validRows =
    Array.isArray(rows) && rows.length > 0
      ? rows
      : DEFAULT_DAFTAR_PERANGKAT_ROWS;
  try {
    localStorage.setItem(STORAGE_KEY_DEVICES, JSON.stringify(validRows));
  } catch {
    // ignore
  }
  return validRows;
}

export function loadRecordings(): RecordingRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_RECORDINGS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveRecordings(records: RecordingRecord[]): void {
  try {
    const serializable = records.map(({ localVideoUrl, ...rest }) => ({
      ...rest,
      localVideoUrl: localVideoUrl?.startsWith('blob:') ? '' : localVideoUrl,
    }));
    localStorage.setItem(STORAGE_KEY_RECORDINGS, JSON.stringify(serializable));
  } catch {
    // ignore quota errors
  }
}

export function loadLogKejadian(): LogKejadianEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_LOG_KEJADIAN);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLogKejadian(entries: LogKejadianEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_LOG_KEJADIAN, JSON.stringify(entries));
  } catch {
    // ignore
  }
}

export function loadPickupRecords(): PickupRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PICKUPS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => ({
      ...item,
      jenisPickup: normalizePickupJenis(
        item?.jenisPickup,
        item?.nomorResi,
        item?.nomorOrder
      ),
      sumber: resolveEffectiveOrderSource(
        item?.sumber,
        item?.nomorOrder,
        item?.nomorResi
      ),
    }));
  } catch {
    return [];
  }
}

export function savePickupRecords(records: PickupRecord[]): void {
  try {
    const serializable = records.map(({ localVideoUrl, ...rest }) => ({
      ...rest,
      localVideoUrl: localVideoUrl?.startsWith('blob:') ? '' : localVideoUrl,
    }));
    localStorage.setItem(STORAGE_KEY_PICKUPS, JSON.stringify(serializable));
  } catch {
    // ignore
  }
}

export function loadReturRecords(): ReturRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_RETURS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => ({
      ...item,
      sumber: resolveEffectiveOrderSource(
        item?.sumber,
        item?.nomorOrder,
        item?.nomorResi
      ),
      photos: Array.isArray(item?.photos) ? item.photos : [],
      videoUrl: typeof item?.videoUrl === 'string' ? item.videoUrl : '',
      videoFileName:
        typeof item?.videoFileName === 'string' ? item.videoFileName : '',
      videoDurationSeconds: Number(item?.videoDurationSeconds) || 0,
      uploadStatus:
        item?.uploadStatus === 'pending' || item?.uploadStatus === 'failed'
          ? item.uploadStatus
          : 'synced',
    }));
  } catch {
    return [];
  }
}

export function saveReturRecords(records: ReturRecord[]): void {
  try {
    const serializable = records.map(({ localVideoUrl, photos, ...rest }) => ({
      ...rest,
      localVideoUrl: localVideoUrl?.startsWith('blob:') ? '' : localVideoUrl,
      photos: (photos || []).map(({ localDataUrl, ...pRest }) => ({
        ...pRest,
        // Simpan localDataUrl hanya bila url server/drive belum ada
        localDataUrl: pRest.url ? undefined : localDataUrl,
      })),
    }));
    localStorage.setItem(STORAGE_KEY_RETURS, JSON.stringify(serializable));
  } catch {
    // ignore quota errors
  }
}

export interface OfflinePickupQueueItem {
  id: string;
  kind: 'reguler' | 'instant';
  pickupRecord: PickupRecord;
  scannedCode?: string;
  mimeType?: string;
  queuedAtMs: number;
}

export function loadOfflinePickupQueue(): OfflinePickupQueueItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_OFFLINE_PICKUP_QUEUE);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveOfflinePickupQueue(items: OfflinePickupQueueItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_OFFLINE_PICKUP_QUEUE, JSON.stringify(items));
  } catch {
    // ignore
  }
}

export function loadLocalOnboardingMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_ONBOARDING_MAP);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function markLocalOnboardingCompleted(nama: string): void {
  const key = String(nama || '').trim().toLowerCase();
  if (!key) return;
  try {
    const map = loadLocalOnboardingMap();
    map[key] = true;
    localStorage.setItem(STORAGE_KEY_ONBOARDING_MAP, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      packerName:
        typeof parsed?.packerName === 'string'
          ? parsed.packerName
          : DEFAULT_SETTINGS.packerName,
      deviceName:
        typeof parsed?.deviceName === 'string'
          ? parsed.deviceName
          : DEFAULT_SETTINGS.deviceName,
      maxDurationMinutes:
        typeof parsed?.maxDurationMinutes === 'number'
          ? parsed.maxDurationMinutes
          : DEFAULT_SETTINGS.maxDurationMinutes,
      scanCooldownSeconds:
        typeof parsed?.scanCooldownSeconds === 'number'
          ? parsed.scanCooldownSeconds
          : DEFAULT_SETTINGS.scanCooldownSeconds,
      enableSound:
        typeof parsed?.enableSound === 'boolean'
          ? parsed.enableSound
          : DEFAULT_SETTINGS.enableSound,
      stopByScanEnabled:
        typeof parsed?.stopByScanEnabled === 'boolean'
          ? parsed.stopByScanEnabled
          : DEFAULT_SETTINGS.stopByScanEnabled,
      driveRootFolderName:
        typeof parsed?.driveRootFolderName === 'string'
          ? parsed.driveRootFolderName
          : DEFAULT_SETTINGS.driveRootFolderName,
      driveRootFolderId:
        typeof parsed?.driveRootFolderId === 'string' &&
        parsed.driveRootFolderId.trim()
          ? parsed.driveRootFolderId.trim()
          : DEFAULT_DRIVE_ROOT_FOLDER_ID,
      // Resolusi video dikunci di 1080p Full HD (HQ)
      videoResolution: '1080p',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    const locked: AppSettings = {
      ...settings,
      videoResolution: '1080p',
    };
    localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(locked));
  } catch {
    // ignore
  }
}

// ============================================================================
// IndexedDB Storage for Video Blobs (Offline Queue & Local Playback)
// ============================================================================
const IDB_NAME = 'PackBuktiVideoDB';
const IDB_STORE = 'videos';
const IDB_VERSION = 1;

function openVideoDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteVideoBlobFromIdb(recordId: string): Promise<void> {
  if (!recordId) return;
  try {
    const db = await openVideoDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(recordId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore IDB errors on restricted browsers
  }
}

export interface PrunableVideoRecordLike {
  id: string;
  uploadStatus?: string;
  endedAt?: string;
  startedAt?: string;
  timestampMs?: number;
}

/**
 * Pilih ID rekaman yang sudah selesai terunggah ('uploaded' atau 'synced')
 * melebihi batas simpan lokal (default 10 video terbaru) agar memori HP
 * tidak pernah penuh (QuotaExceededError). Video 'pending', 'uploading',
 * atau 'failed' TIDAK PERNAH dihapus.
 */
export function selectPrunableUploadedVideoIds(
  records: ReadonlyArray<PrunableVideoRecordLike>,
  keepLatestUploaded: number = 10
): string[] {
  const safeKeep = Math.max(0, Math.floor(keepLatestUploaded));
  const uploaded = records.filter(
    (r) =>
      r &&
      typeof r.id === 'string' &&
      r.id.trim().length > 0 &&
      (r.uploadStatus === 'uploaded' || r.uploadStatus === 'synced')
  );
  if (uploaded.length <= safeKeep) return [];

  const getSortTime = (r: PrunableVideoRecordLike): number => {
    if (typeof r.timestampMs === 'number' && Number.isFinite(r.timestampMs)) {
      return r.timestampMs;
    }
    const iso = r.endedAt || r.startedAt || '';
    const parsed = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const sortedNewestFirst = [...uploaded].sort(
    (a, b) => getSortTime(b) - getSortTime(a)
  );
  return sortedNewestFirst.slice(safeKeep).map((r) => r.id);
}

export async function pruneUploadedVideoBlobsInIdb(
  records: ReadonlyArray<PrunableVideoRecordLike>,
  keepLatestUploaded: number = 10
): Promise<number> {
  const idsToPrune = selectPrunableUploadedVideoIds(records, keepLatestUploaded);
  if (idsToPrune.length === 0) return 0;
  try {
    const db = await openVideoDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const id of idsToPrune) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return idsToPrune.length;
  } catch {
    return 0;
  }
}

export async function saveVideoBlobToIdb(
  recordId: string,
  blob: Blob
): Promise<void> {
  try {
    const db = await openVideoDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(blob, recordId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore IDB errors on restricted browsers
  }
}

export async function getVideoBlobFromIdb(
  recordId: string
): Promise<Blob | null> {
  try {
    const db = await openVideoDB();
    const blob = await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(recordId);
      req.onsuccess = () => resolve((req.result as Blob) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return blob;
  } catch {
    return null;
  }
}

/**
 * Membersihkan hasil Data URL / string base64 sebelum dikirim ke server & Google Apps Script.
 * Penting untuk Safari iOS: MIME seperti `video/mp4;codecs="avc1.42E01E,mp4a.40.2"` mengandung
 * karakter KOMA (`,`) di dalam header data URL — memecah dengan `split(',')[1]` akan merusak
 * payload menjadi `mp4a.40.2;base64` dan memicu `Exception: Could not decode string.` di GAS.
 */
export function sanitizeBase64Payload(raw: string): string {
  const input = String(raw || '').trim();
  if (!input) return '';

  let payload = input;
  const base64MarkerIdx = payload.toLowerCase().indexOf(';base64,');
  if (base64MarkerIdx !== -1) {
    payload = payload.slice(base64MarkerIdx + ';base64,'.length);
  } else if (payload.toLowerCase().startsWith('data:')) {
    const lastCommaIdx = payload.lastIndexOf(',');
    if (lastCommaIdx !== -1) {
      payload = payload.slice(lastCommaIdx + 1);
    }
  }

  // Hapus spasi/newline dan normalisasi URL-safe base64
  payload = payload
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');

  // Validasi hanya berisi karakter base64 yang sah
  if (!payload || /[^A-Za-z0-9+/=]/.test(payload)) {
    return '';
  }

  // Pastikan panjang kelipatan 4 dengan padding '='
  const remainder = payload.length % 4;
  if (remainder === 1) {
    return '';
  }
  if (remainder > 0) {
    payload += '='.repeat(4 - remainder);
  }
  return payload;
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!blob || blob.size === 0) {
      resolve('');
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      resolve(sanitizeBase64Payload(res));
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function blobSliceToBase64(blobSlice: Blob): Promise<string> {
  return blobToBase64(blobSlice);
}
// ============================================================================
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/storage.ts]
// ============================================================================
