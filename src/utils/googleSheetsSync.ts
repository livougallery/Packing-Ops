import {
  detectOrderSource,
  formatPickupJenisForSheet,
  normalizePickupJenis,
  resolveEffectiveOrderSource,
  type OrderSource,
} from './packingLogic.ts';
import { normalizePin6Digits } from './registration.ts';

export const SHEET_TABS = {
  DATA_PACKING: 'Data Packing',
  DATA_PICKUP: 'Data Pickup',
  DATA_RETUR: 'Data Retur',
  DAFTAR_PACKER: 'Daftar Packer',
  DAFTAR_PERANGKAT: 'Daftar Perangkat',
  POLA_NOMOR: 'Pola Nomor',
  STATUS_PANDUAN: 'Status Panduan',
} as const;

export const ALL_SYNCED_SHEET_TABS = [
  SHEET_TABS.DATA_PACKING,
  SHEET_TABS.DATA_PICKUP,
  SHEET_TABS.DATA_RETUR,
  SHEET_TABS.DAFTAR_PACKER,
  SHEET_TABS.DAFTAR_PERANGKAT,
  SHEET_TABS.POLA_NOMOR,
  SHEET_TABS.STATUS_PANDUAN,
] as const;

export const SHEET_HEADERS: Record<string, string[]> = {
  [SHEET_TABS.DATA_PACKING]: [
    'Nomor Order',
    'Nomor Resi',
    'Nama Packer',
    'Tanggal Packing',
    'Jam Packing',
    'Link Video',
    'Perangkat',
    'Product',
    'Ceklis Produk',
  ],
  [SHEET_TABS.DATA_PICKUP]: [
    'Nomor Order',
    'Nomor Resi',
    'Jenis Pickup',
    'Waktu Pickup',
    'Tanggal Pickup',
    'Jam Pickup',
    'Nama Petugas',
    'Perangkat',
    'Link Bukti Pickup',
  ],
  [SHEET_TABS.DATA_RETUR]: [
    'Nomor Order',
    'Nomor Resi',
    'Kondisi',
    'Catatan',
    'Jumlah Foto',
    'Link Foto',
    'Link Video',
    'Nama Petugas',
    'Tanggal Retur',
    'Jam Retur',
    'Perangkat',
  ],
  [SHEET_TABS.DAFTAR_PACKER]: [
    'Nama Packer',
    'PIN',
    'Peran',
    'Status',
    'Tanggal Ditambahkan',
    'Gagal Berturut',
    'Terkunci Sampai',
    'Foto Profil',
  ],
  [SHEET_TABS.DAFTAR_PERANGKAT]: [
    'Nama Perangkat',
    'Aktif',
    'Tanggal Ditambahkan',
  ],
  [SHEET_TABS.POLA_NOMOR]: [
    'Jenis',
    'Nama Pola',
    'Awalan',
    'Panjang',
    'Format',
    'Aktif',
  ],
  [SHEET_TABS.STATUS_PANDUAN]: ['Nama Packer', 'Selesai'],
};

export interface SheetPackingRow {
  nomorOrder: string;
  nomorResi: string;
  namaPacker: string;
  tanggalPacking: string;
  jamPacking: string;
  linkVideo: string;
  perangkat: string;
  product?: string;
  ceklisProduk?: string;
  sumber?: OrderSource;
}

export interface SheetPickupRow {
  id: string;
  nomorResi: string;
  nomorOrder: string;
  waktuPickup: string;
  tanggalPickup: string;
  jamPickup: string;
  timestampMs: number;
  namaPetugas: string;
  perangkat: string;
  jenisPickup: 'Reguler' | 'Instant';
  sumber?: OrderSource;
  fileName?: string;
  videoUrl?: string;
  durasiDetik?: number;
  durasiFormatted?: string;
}

export interface SheetReturRow {
  id: string;
  nomorOrder: string;
  nomorResi: string;
  scannedCode: string;
  sumber: OrderSource;
  kondisi: string;
  catatan: string;
  photos: Array<{
    id: string;
    fileName: string;
    url: string;
    capturedAt: string;
  }>;
  videoUrl: string;
  videoFileName: string;
  videoDurationSeconds: number;
  namaPetugas: string;
  perangkat: string;
  tanggalRetur: string;
  jamRetur: string;
  timestampMs: number;
  uploadStatus: 'synced' | 'uploading' | 'pending' | 'failed';
}

export interface SheetPackerRow {
  nama: string;
  pin: string;
  peran: string;
  status: 'Aktif' | 'Nonaktif';
  tanggalDitambahkan: string;
  gagalBerturut: number;
  terkunciSampai: string;
  fotoProfilId: string;
  fotoProfilDataUrl: string;
  lockedUntilMs: number;
}

export interface SheetDeviceRow {
  namaPerangkat: string;
  aktif: 'Ya' | 'Tidak';
  tanggalDitambahkan: string;
}

export interface SheetPolaRow {
  jenis: 'Order' | 'Resi';
  namaPola: string;
  awalan: string;
  panjang: string;
  format: string;
  aktif: 'Ya' | 'Tidak';
}

export interface GoogleSheetConnectionInfo {
  connected: boolean;
  spreadsheetId: string;
  spreadsheetTitle: string;
  spreadsheetUrl: string;
  connectedByEmail: string;
  lastSyncedAt: string | null;
  lastSyncDirection: 'push' | 'pull' | 'both' | null;
  syncError: string | null;
  tokenExpired: boolean;
  hasActiveToken: boolean;
  realtimeActive: boolean;
  syncedTabs: string[];
}

export const EXPECTED_GAS_SCHEMA_VERSION = '2026-12-v13';

/**
 * Memvalidasi apakah folderPath yang dikembalikan initResumableDriveUpload pada Apps Script
 * sesuai dengan kategori folder yang diminta (mis. Retur harus masuk ke /Retur/, bukan /Proses Kirim/).
 * Jika Apps Script yang ter-deploy masih versi lama yang memaksa "Proses Kirim", fungsi ini
 * mengembalikan false untuk kategori 'Retur' agar server bisa fallback mengunggah video langsung
 * via recordRetur ke folder Retur/#<Order/Resi>.
 */
export function doesResumableFolderPathMatchCategory(
  folderPath: unknown,
  categoryFolder: 'Proses Kirim' | 'Pickup' | 'Retur'
): boolean {
  const cleanPath = String(folderPath || '').trim().toLowerCase();
  if (!cleanPath) {
    // Jika GAS tidak mengembalikan folderPath sama sekali, anggap perlu verifikasi/fallback untuk Retur
    return categoryFolder !== 'Retur';
  }
  const segments = cleanPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (categoryFolder === 'Retur') {
    return segments.includes('retur');
  }
  return segments.includes('proses kirim') || segments.includes('pickup');
}

export interface GasSchemaStatus {
  checked: boolean;
  outdated: boolean;
  remoteVersion: string | null;
  expectedVersion: string;
  packingColumns: number | null;
  missingFeatures: string[];
  summaryMessage: string;
  lastCheckedAt: string | null;
}

export function createInitialGasSchemaStatus(): GasSchemaStatus {
  return {
    checked: false,
    outdated: false,
    remoteVersion: null,
    expectedVersion: EXPECTED_GAS_SCHEMA_VERSION,
    packingColumns: null,
    missingFeatures: [],
    summaryMessage: '',
    lastCheckedAt: null,
  };
}

export function evaluateGasSchemaCompatibility(
  payload: unknown,
  checkedAt?: string | null
): GasSchemaStatus {
  if (!payload || typeof payload !== 'object') {
    return createInitialGasSchemaStatus();
  }
  const obj = payload as Record<string, unknown>;
  if (obj.status !== 'ok') {
    return createInitialGasSchemaStatus();
  }

  const remoteVersion =
    typeof obj.schemaVersion === 'string' && obj.schemaVersion.trim()
      ? obj.schemaVersion.trim()
      : null;
  const packingColumns =
    typeof obj.packingColumns === 'number' && Number.isFinite(obj.packingColumns)
      ? obj.packingColumns
      : null;
  const tabs = Array.isArray(obj.tabs)
    ? obj.tabs.map((t) => String(t).trim()).filter(Boolean)
    : null;

  const missingFeatures: string[] = [];
  if (!remoteVersion) {
    missingFeatures.push('Kolom Product & Ceklis Produk (Data Packing 9 Kolom)');
    missingFeatures.push('Tab Data Pickup & Data Retur');
  } else if (remoteVersion !== EXPECTED_GAS_SCHEMA_VERSION) {
    missingFeatures.push(
      `Versi skrip (${remoteVersion}) lebih lama dari ${EXPECTED_GAS_SCHEMA_VERSION}`
    );
  }

  if (packingColumns !== null && packingColumns < 9) {
    const colMsg = `Kolom Data Packing baru ${packingColumns} kolom (perlu 9 kolom)`;
    if (!missingFeatures.includes(colMsg)) {
      missingFeatures.push(colMsg);
    }
  }

  if (tabs) {
    if (!tabs.includes(SHEET_TABS.DATA_PICKUP)) {
      missingFeatures.push('Tab Data Pickup');
    }
    if (!tabs.includes(SHEET_TABS.DATA_RETUR)) {
      missingFeatures.push('Tab Data Retur');
    }
  }

  const outdated =
    remoteVersion !== EXPECTED_GAS_SCHEMA_VERSION ||
    (packingColumns !== null && packingColumns < 9) ||
    Boolean(
      tabs &&
        (!tabs.includes(SHEET_TABS.DATA_PICKUP) ||
          !tabs.includes(SHEET_TABS.DATA_RETUR))
    );

  const summaryMessage = outdated
    ? `Google Apps Script yang aktif masih versi lama${
        remoteVersion ? ` (${remoteVersion})` : ''
      }. Salin ulang Kode Apps Script terbaru (${EXPECTED_GAS_SCHEMA_VERSION}) dan lakukan Deploy > Manage deployments > Edit > New version agar kolom Product, Ceklis Produk, tab Data Pickup, dan tab Data Retur otomatis terbuat.`
    : `Google Apps Script sudah versi terbaru (${EXPECTED_GAS_SCHEMA_VERSION}) dengan Data Packing 9 Kolom, Data Pickup, dan Data Retur.`;

  return {
    checked: true,
    outdated,
    remoteVersion,
    expectedVersion: EXPECTED_GAS_SCHEMA_VERSION,
    packingColumns,
    missingFeatures,
    summaryMessage,
    lastCheckedAt: checkedAt ?? null,
  };
}

const SPREADSHEET_ID_REGEX = /^[a-zA-Z0-9-_]{20,80}$/;

/**
 * Ekstrak dan validasi Spreadsheet ID dari URL Google Sheets atau ID mentah.
 * Menolak host asing dan karakter berbahaya untuk mencegah SSRF/path traversal.
 */
export function extractSpreadsheetId(input: string): string | null {
  const trimmed = String(input || '').trim();
  if (!trimmed) return null;

  // ID mentah (tanpa slash/protokol)
  if (SPREADSHEET_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  // URL Google Sheets resmi
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'docs.google.com'
    ) {
      return null;
    }
    const match = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{20,80})/);
    if (match && match[1] && SPREADSHEET_ID_REGEX.test(match[1])) {
      return match[1];
    }
    return null;
  } catch {
    return null;
  }
}

export function buildSpreadsheetUrl(spreadsheetId: string): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
}

function normalizeCell(val: unknown): string {
  return String(val ?? '').trim();
}

export function isSafeHttpUrl(url: string): boolean {
  const trimmed = normalizeCell(url);
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function serializePackingRowsToSheetValues(
  rows: SheetPackingRow[]
): string[][] {
  return [
    SHEET_HEADERS[SHEET_TABS.DATA_PACKING],
    ...rows.map((r) => [
      normalizeCell(r.nomorOrder),
      normalizeCell(r.nomorResi),
      normalizeCell(r.namaPacker),
      normalizeCell(r.tanggalPacking),
      normalizeCell(r.jamPacking),
      normalizeCell(r.linkVideo),
      normalizeCell(r.perangkat),
      normalizeCell(r.product),
      normalizeCell(r.ceklisProduk),
    ]),
  ];
}

export function parsePackingRowsFromSheetValues(
  values: unknown[][] | undefined
): SheetPackingRow[] {
  if (!Array.isArray(values) || values.length <= 1) return [];
  const header = (values[0] || []).map((h) => normalizeCell(h).toLowerCase());
  const idxOrder = header.findIndex((h) => h.includes('order'));
  const idxResi = header.findIndex((h) => h.includes('resi'));
  const idxPacker = header.findIndex((h) => h.includes('packer'));
  const idxTanggal = header.findIndex((h) => h.includes('tanggal'));
  const idxJam = header.findIndex((h) => h.includes('jam'));
  const idxVideo = header.findIndex(
    (h) => h.includes('video') || h.includes('bukti')
  );
  const idxPerangkat = header.findIndex((h) => h.includes('perangkat'));
  const idxProduct = header.findIndex(
    (h) => h === 'product' || h === 'produk' || h.includes('produk') || h.includes('product')
  );
  const idxCeklis = header.findIndex(
    (h) => h.includes('ceklis') || h.includes('checklist') || h.includes('kesesuaian')
  );

  const cOrder = idxOrder >= 0 ? idxOrder : 0;
  const cResi = idxResi >= 0 ? idxResi : 1;
  const cPacker = idxPacker >= 0 ? idxPacker : 2;
  const cTanggal = idxTanggal >= 0 ? idxTanggal : 3;
  const cJam = idxJam >= 0 ? idxJam : 4;
  const cVideo = idxVideo >= 0 ? idxVideo : 5;
  const cPerangkat = idxPerangkat >= 0 ? idxPerangkat : 6;
  const cProduct = idxProduct >= 0 ? idxProduct : -1;
  const cCeklis = idxCeklis >= 0 ? idxCeklis : -1;

  const out: SheetPackingRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const row = Array.isArray(values[i]) ? values[i] : [];
    const nomorOrder = normalizeCell(row[cOrder]);
    const nomorResi = normalizeCell(row[cResi]);
    if (!nomorOrder && !nomorResi) continue;
    const rawLink = normalizeCell(row[cVideo]);
    out.push({
      nomorOrder,
      nomorResi,
      namaPacker: normalizeCell(row[cPacker]),
      tanggalPacking: normalizeCell(row[cTanggal]),
      jamPacking: normalizeCell(row[cJam]),
      linkVideo: rawLink && isSafeHttpUrl(rawLink) ? rawLink : '',
      perangkat: normalizeCell(row[cPerangkat]),
      product: cProduct >= 0 ? normalizeCell(row[cProduct]) : '',
      ceklisProduk: cCeklis >= 0 ? normalizeCell(row[cCeklis]) : '',
      sumber: detectOrderSource(nomorOrder, nomorResi),
    });
  }
  return out;
}

export function serializePickupRowsToSheetValues(
  rows: SheetPickupRow[]
): string[][] {
  return [
    SHEET_HEADERS[SHEET_TABS.DATA_PICKUP],
    ...rows.map((p) => [
      normalizeCell(p.nomorOrder),
      normalizeCell(p.nomorResi),
      formatPickupJenisForSheet(p.nomorResi, p.nomorOrder, p.jenisPickup),
      normalizeCell(p.waktuPickup),
      normalizeCell(p.tanggalPickup),
      normalizeCell(p.jamPickup),
      normalizeCell(p.namaPetugas),
      normalizeCell(p.perangkat),
      normalizeCell(p.videoUrl),
    ]),
  ];
}

export function parsePickupRowsFromSheetValues(
  values: unknown[][] | undefined
): SheetPickupRow[] {
  if (!Array.isArray(values) || values.length <= 1) return [];
  const header = (values[0] || []).map((h) => normalizeCell(h).toLowerCase());
  const findCol = (candidates: string[], fallback: number): number => {
    for (const c of candidates) {
      const idx = header.findIndex((h) => h === c || h.includes(c));
      if (idx >= 0) return idx;
    }
    return fallback;
  };

  const cOrder = findCol(['nomor order', 'no order', 'order'], 0);
  const cResi = findCol(['nomor resi', 'no resi', 'resi'], 1);
  const cJenis = findCol(['jenis pickup', 'jenis'], 2);
  const cWaktu = header.findIndex((h) => h.includes('waktu'));
  const cTanggal = findCol(['tanggal pickup', 'tanggal'], 4);
  const cJam = findCol(['jam pickup', 'jam'], 5);
  const cPetugas = findCol(['nama petugas', 'petugas'], 6);
  const cPerangkat = findCol(['perangkat', 'device'], 7);
  const cVideo = findCol(
    ['link bukti pickup', 'link video', 'bukti pickup', 'video', 'bukti'],
    8
  );

  const out: SheetPickupRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const row = Array.isArray(values[i]) ? values[i] : [];
    const nomorOrder = normalizeCell(row[cOrder]);
    const nomorResi = normalizeCell(row[cResi]);
    if (!nomorOrder && !nomorResi) continue;
    const jenisPickup = normalizePickupJenis(
      row[cJenis],
      nomorResi,
      nomorOrder
    );
    const waktuPickup = cWaktu >= 0 ? normalizeCell(row[cWaktu]) : '';
    const tanggalPickup = normalizeCell(row[cTanggal]);
    const jamPickup = normalizeCell(row[cJam]);
    const namaPetugas = normalizeCell(row[cPetugas]);
    const perangkat = normalizeCell(row[cPerangkat]);
    const rawVideoUrl = normalizeCell(row[cVideo]);
    const safeVideoUrl =
      rawVideoUrl && (isSafeHttpUrl(rawVideoUrl) || rawVideoUrl.startsWith('/api/'))
        ? rawVideoUrl
        : undefined;
    const key = `${nomorOrder.toUpperCase()}|${nomorResi.toUpperCase()}`;
    out.push({
      id: `sheet-pickup-${key}`,
      nomorOrder,
      nomorResi,
      jenisPickup,
      waktuPickup: waktuPickup || `${tanggalPickup} ${jamPickup}`.trim(),
      tanggalPickup,
      jamPickup,
      timestampMs: Date.now() - i * 1000,
      namaPetugas,
      perangkat,
      sumber: detectOrderSource(nomorOrder, nomorResi),
      videoUrl: safeVideoUrl,
    });
  }
  return out;
}

export function serializePackersToSheetValues(
  packers: SheetPackerRow[]
): string[][] {
  return [
    SHEET_HEADERS[SHEET_TABS.DAFTAR_PACKER],
    ...packers.map((p) => [
      normalizeCell(p.nama),
      normalizeCell(p.pin),
      normalizeCell(p.peran),
      p.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
      normalizeCell(p.tanggalDitambahkan),
      String(Number(p.gagalBerturut) || 0),
      normalizeCell(p.terkunciSampai),
      normalizeCell(p.fotoProfilId),
    ]),
  ];
}

export function parsePackersFromSheetValues(
  values: unknown[][] | undefined,
  existingPackers: SheetPackerRow[] = []
): SheetPackerRow[] {
  if (!Array.isArray(values) || values.length <= 1) return [];
  const existingMap = new Map(
    existingPackers.map((p) => [p.nama.trim().toLowerCase(), p])
  );
  const out: SheetPackerRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const row = Array.isArray(values[i]) ? values[i] : [];
    const nama = normalizeCell(row[0]);
    const pin = normalizePin6Digits(row[1]);
    if (!nama || !pin) continue;
    const prev = existingMap.get(nama.toLowerCase());
    const peranRaw = normalizeCell(row[2]);
    const statusRaw = normalizeCell(row[3]).toLowerCase();
    const status: 'Aktif' | 'Nonaktif' =
      statusRaw === 'nonaktif' ? 'Nonaktif' : 'Aktif';
    const gagalBerturut = Math.max(0, Number.parseInt(normalizeCell(row[5]), 10) || 0);
    const terkunciSampai = normalizeCell(row[6]);
    const fotoProfilId = normalizeCell(row[7]);
    out.push({
      nama,
      pin,
      peran: peranRaw,
      status,
      tanggalDitambahkan: normalizeCell(row[4]) || prev?.tanggalDitambahkan || '',
      gagalBerturut,
      terkunciSampai,
      fotoProfilId: fotoProfilId || prev?.fotoProfilId || '',
      fotoProfilDataUrl: prev?.fotoProfilDataUrl || '',
      lockedUntilMs: terkunciSampai ? prev?.lockedUntilMs || 0 : 0,
    });
  }
  return out;
}

export function serializeDevicesToSheetValues(
  devices: SheetDeviceRow[]
): string[][] {
  return [
    SHEET_HEADERS[SHEET_TABS.DAFTAR_PERANGKAT],
    ...devices.map((d) => [
      normalizeCell(d.namaPerangkat),
      d.aktif === 'Tidak' ? 'Tidak' : 'Ya',
      normalizeCell(d.tanggalDitambahkan),
    ]),
  ];
}

export function parseDevicesFromSheetValues(
  values: unknown[][] | undefined
): SheetDeviceRow[] {
  if (!Array.isArray(values) || values.length <= 1) return [];
  const out: SheetDeviceRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const row = Array.isArray(values[i]) ? values[i] : [];
    const namaPerangkat = normalizeCell(row[0]);
    if (!namaPerangkat) continue;
    const aktifRaw = normalizeCell(row[1]).toLowerCase();
    out.push({
      namaPerangkat,
      aktif: aktifRaw === 'tidak' ? 'Tidak' : 'Ya',
      tanggalDitambahkan: normalizeCell(row[2]),
    });
  }
  return out;
}

export function serializePolaToSheetValues(rows: SheetPolaRow[]): string[][] {
  return [
    SHEET_HEADERS[SHEET_TABS.POLA_NOMOR],
    ...rows.map((r) => [
      r.jenis === 'Order' ? 'Order' : 'Resi',
      normalizeCell(r.namaPola),
      normalizeCell(r.awalan),
      normalizeCell(r.panjang),
      normalizeCell(r.format),
      r.aktif === 'Tidak' ? 'Tidak' : 'Ya',
    ]),
  ];
}

export function parsePolaFromSheetValues(
  values: unknown[][] | undefined
): SheetPolaRow[] {
  if (!Array.isArray(values) || values.length <= 1) return [];
  const out: SheetPolaRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const row = Array.isArray(values[i]) ? values[i] : [];
    const jenisRaw = normalizeCell(row[0]).toLowerCase();
    const namaPola = normalizeCell(row[1]);
    if (!namaPola) continue;
    out.push({
      jenis: jenisRaw === 'order' ? 'Order' : 'Resi',
      namaPola,
      awalan: normalizeCell(row[2]),
      panjang: normalizeCell(row[3]),
      format: normalizeCell(row[4]),
      aktif: normalizeCell(row[5]).toLowerCase() === 'tidak' ? 'Tidak' : 'Ya',
    });
  }
  return out;
}

export function serializeOnboardingToSheetValues(
  map: Record<string, boolean>
): string[][] {
  const entries = Object.entries(map)
    .filter(([, done]) => Boolean(done))
    .sort(([a], [b]) => a.localeCompare(b, 'id'));
  return [
    SHEET_HEADERS[SHEET_TABS.STATUS_PANDUAN],
    ...entries.map(([nama]) => [nama, 'Ya']),
  ];
}

export function parseOnboardingFromSheetValues(
  values: unknown[][] | undefined
): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  if (!Array.isArray(values) || values.length <= 1) return result;
  for (let i = 1; i < values.length; i++) {
    const row = Array.isArray(values[i]) ? values[i] : [];
    const nama = normalizeCell(row[0]).toLowerCase();
    const status = normalizeCell(row[1]).toLowerCase();
    if (nama && (status === 'ya' || status === 'true' || status === '1' || status === 'selesai')) {
      result[nama] = true;
    }
  }
  return result;
}

function packingRowKey(r: Pick<SheetPackingRow, 'nomorOrder' | 'nomorResi'>): string {
  const order = normalizeCell(r.nomorOrder).toUpperCase();
  const resi = normalizeCell(r.nomorResi).toUpperCase();
  return order ? `O:${order}` : `R:${resi}`;
}

/**
 * Gabungkan baris dari Google Sheet (sumber utama saat initial connect) dengan data app
 * agar data di Google Sheet yang sudah ada tetap terjaga dan data baru di app tidak hilang.
 */
export function mergePackingRowsInitial(
  sheetRows: SheetPackingRow[],
  appRows: SheetPackingRow[]
): SheetPackingRow[] {
  if (sheetRows.length === 0) return [...appRows];
  const merged = sheetRows.map((r) => ({ ...r }));
  const byKey = new Map<string, SheetPackingRow>();
  for (const r of merged) {
    if (r.nomorOrder) byKey.set(`O:${r.nomorOrder.toUpperCase()}`, r);
    if (r.nomorResi) byKey.set(`R:${r.nomorResi.toUpperCase()}`, r);
  }
  for (const r of appRows) {
    const oKey = r.nomorOrder ? `O:${r.nomorOrder.toUpperCase()}` : '';
    const rKey = r.nomorResi ? `R:${r.nomorResi.toUpperCase()}` : '';
    const existing =
      (oKey && byKey.get(oKey)) || (rKey && byKey.get(rKey)) || null;
    if (existing) {
      if (!existing.nomorOrder && r.nomorOrder) {
        existing.nomorOrder = r.nomorOrder;
      }
      if (!existing.nomorResi && r.nomorResi) {
        existing.nomorResi = r.nomorResi;
      }
      if (!existing.namaPacker && r.namaPacker) {
        existing.namaPacker = r.namaPacker;
      }
      if (!existing.tanggalPacking && r.tanggalPacking) {
        existing.tanggalPacking = r.tanggalPacking;
      }
      if (!existing.jamPacking && r.jamPacking) {
        existing.jamPacking = r.jamPacking;
      }
      if (!existing.linkVideo && r.linkVideo) {
        existing.linkVideo = r.linkVideo;
      }
      if (!existing.perangkat && r.perangkat) {
        existing.perangkat = r.perangkat;
      }
      if (!existing.product && r.product) {
        existing.product = r.product;
      }
      if (!existing.ceklisProduk && r.ceklisProduk) {
        existing.ceklisProduk = r.ceklisProduk;
      }
      continue;
    }
    const copy = { ...r };
    merged.push(copy);
    if (oKey) byKey.set(oKey, copy);
    if (rKey) byKey.set(rKey, copy);
  }
  return merged;
}

export function mergePickupRowsInitial(
  sheetRows: SheetPickupRow[],
  appRows: SheetPickupRow[]
): SheetPickupRow[] {
  const normalizeRow = (p: SheetPickupRow): SheetPickupRow => ({
    ...p,
    jenisPickup: normalizePickupJenis(p.jenisPickup, p.nomorResi, p.nomorOrder),
    sumber: resolveEffectiveOrderSource(p.sumber, p.nomorOrder, p.nomorResi),
  });

  if (sheetRows.length === 0) return appRows.map(normalizeRow);
  const merged = sheetRows.map(normalizeRow);
  const byKey = new Map<string, SheetPickupRow>();
  const registerKeys = (row: SheetPickupRow) => {
    const o = normalizeCell(row.nomorOrder).toUpperCase();
    const r = normalizeCell(row.nomorResi).toUpperCase();
    if (o) byKey.set(`O:${o}`, row);
    if (r) byKey.set(`R:${r}`, row);
  };
  for (const row of merged) {
    registerKeys(row);
  }

  for (const rawApp of appRows) {
    const p = normalizeRow(rawApp);
    const oKey = normalizeCell(p.nomorOrder)
      ? `O:${normalizeCell(p.nomorOrder).toUpperCase()}`
      : '';
    const rKey = normalizeCell(p.nomorResi)
      ? `R:${normalizeCell(p.nomorResi).toUpperCase()}`
      : '';
    const existing =
      (rKey && byKey.get(rKey)) || (oKey && byKey.get(oKey)) || null;
    if (existing) {
      if (!existing.nomorOrder && p.nomorOrder) existing.nomorOrder = p.nomorOrder;
      if (!existing.nomorResi && p.nomorResi) existing.nomorResi = p.nomorResi;
      if (!existing.videoUrl && p.videoUrl) existing.videoUrl = p.videoUrl;
      if (!existing.fileName && p.fileName) existing.fileName = p.fileName;
      if (!existing.durasiDetik && p.durasiDetik) existing.durasiDetik = p.durasiDetik;
      if (!existing.durasiFormatted && p.durasiFormatted) {
        existing.durasiFormatted = p.durasiFormatted;
      }
      existing.jenisPickup = normalizePickupJenis(
        existing.jenisPickup === 'Instant' || p.jenisPickup === 'Instant'
          ? 'Instant'
          : existing.jenisPickup,
        existing.nomorResi,
        existing.nomorOrder
      );
      existing.sumber = resolveEffectiveOrderSource(
        existing.sumber,
        existing.nomorOrder,
        existing.nomorResi
      );
      registerKeys(existing);
      continue;
    }
    merged.push(p);
    registerKeys(p);
  }
  return merged;
}

export function serializeReturRowsToSheetValues(
  rows: SheetReturRow[]
): string[][] {
  return [
    SHEET_HEADERS[SHEET_TABS.DATA_RETUR],
    ...rows.map((r) => [
      normalizeCell(r.nomorOrder),
      normalizeCell(r.nomorResi),
      normalizeCell(r.kondisi),
      normalizeCell(r.catatan),
      String((r.photos || []).length),
      (r.photos || [])
        .map((p) => normalizeCell(p.url))
        .filter(Boolean)
        .join('\n'),
      normalizeCell(r.videoUrl),
      normalizeCell(r.namaPetugas),
      normalizeCell(r.tanggalRetur),
      normalizeCell(r.jamRetur),
      normalizeCell(r.perangkat),
    ]),
  ];
}

export function parseReturRowsFromSheetValues(
  values: unknown[][] | undefined
): SheetReturRow[] {
  if (!Array.isArray(values) || values.length <= 1) return [];
  const header = (values[0] || []).map((h) => normalizeCell(h).toLowerCase());
  const findCol = (candidates: string[], fallback: number): number => {
    for (const c of candidates) {
      const idx = header.findIndex((h) => h === c || h.includes(c));
      if (idx >= 0) return idx;
    }
    return fallback;
  };
  const cOrder = findCol(['nomor order', 'no order', 'order'], 0);
  const cResi = findCol(['nomor resi', 'no resi', 'resi'], 1);
  const cKondisi = findCol(['kondisi'], 2);
  const cCatatan = findCol(['catatan'], 3);
  const cLinks = findCol(['link foto', 'foto'], 5);
  const cVideo = findCol(['link video', 'video'], 6);
  const cPetugas = findCol(['nama petugas', 'petugas'], 7);
  const cTanggal = findCol(['tanggal retur', 'tanggal'], 8);
  const cJam = findCol(['jam retur', 'jam'], 9);
  const cPerangkat = findCol(['perangkat', 'device'], 10);

  const out: SheetReturRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const row = Array.isArray(values[i]) ? values[i] : [];
    const nomorOrder = normalizeCell(row[cOrder]);
    const nomorResi = normalizeCell(row[cResi]);
    if (!nomorOrder && !nomorResi) continue;
    const kondisi = normalizeCell(row[cKondisi]);
    const catatan = normalizeCell(row[cCatatan]);
    const rawLinks = normalizeCell(row[cLinks]);
    const photoUrls = rawLinks
      ? rawLinks
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const rawVideoCell = normalizeCell(row[cVideo]);
    const videoUrl =
      rawVideoCell.toLowerCase() === 'lihat video retur' ? '' : rawVideoCell;
    const namaPetugas = normalizeCell(row[cPetugas]);
    const tanggalRetur = normalizeCell(row[cTanggal]);
    const jamRetur = normalizeCell(row[cJam]);
    const perangkat = normalizeCell(row[cPerangkat]);

    out.push({
      id: `ret_sheet_${i}_${(nomorOrder || nomorResi).replace(/[^a-zA-Z0-9]/g, '').slice(0, 16)}`,
      nomorOrder,
      nomorResi,
      scannedCode: nomorOrder || nomorResi,
      sumber: detectOrderSource(nomorOrder, nomorResi),
      kondisi,
      catatan,
      photos: photoUrls.map((url, idx) => ({
        id: `ret_sh_ph_${i}_${idx + 1}`,
        fileName: `Retur_Foto_${idx + 1}.jpg`,
        url,
        capturedAt: `${tanggalRetur} ${jamRetur}`.trim(),
      })),
      videoUrl,
      videoFileName: videoUrl ? `Retur_Video_${nomorOrder || nomorResi}.mp4` : '',
      videoDurationSeconds: 0,
      namaPetugas,
      perangkat,
      tanggalRetur,
      jamRetur,
      timestampMs: Date.now() - i * 1000,
      uploadStatus: 'synced',
    });
  }
  return out;
}

function pickPreferredReturVideoUrl(a: string | undefined, b: string | undefined): string {
  const cleanA = String(a || '').trim();
  const cleanB = String(b || '').trim();
  const isHttp = (u: string) => /^https?:\/\//i.test(u);
  if (isHttp(cleanA)) return cleanA;
  if (isHttp(cleanB)) return cleanB;
  if (cleanA) return cleanA;
  return cleanB;
}

function areSameReturRow(a: SheetReturRow, b: SheetReturRow): boolean {
  if (packingRowKey(a) === packingRowKey(b)) return true;
  const aOrd = String(a.nomorOrder || '').trim().toLowerCase();
  const bOrd = String(b.nomorOrder || '').trim().toLowerCase();
  if (aOrd && bOrd && aOrd === bOrd) return true;
  const aResi = String(a.nomorResi || '').trim().toLowerCase();
  const bResi = String(b.nomorResi || '').trim().toLowerCase();
  if (aResi && bResi && aResi === bResi) return true;
  return false;
}

export function mergeReturRowsInitial(
  sheetRows: SheetReturRow[],
  appRows: SheetReturRow[]
): SheetReturRow[] {
  if (sheetRows.length === 0) return [...appRows];
  const merged: SheetReturRow[] = sheetRows.map((row) => ({
    ...row,
    photos: Array.isArray(row.photos) ? [...row.photos] : [],
  }));

  for (const appRow of appRows) {
    const matchIdx = merged.findIndex((existing) => areSameReturRow(existing, appRow));
    if (matchIdx === -1) {
      merged.push(appRow);
      continue;
    }

    const existing = merged[matchIdx];
    const bestVideoUrl = pickPreferredReturVideoUrl(existing.videoUrl, appRow.videoUrl);
    const existingPhotos = Array.isArray(existing.photos) ? existing.photos : [];
    const appPhotos = Array.isArray(appRow.photos) ? appRow.photos : [];
    const bestPhotos =
      existingPhotos.length >= appPhotos.length ? existingPhotos : appPhotos;

    merged[matchIdx] = {
      ...existing,
      id:
        appRow.id && !appRow.id.startsWith('ret_sheet_')
          ? appRow.id
          : existing.id || appRow.id,
      nomorOrder: existing.nomorOrder || appRow.nomorOrder,
      nomorResi: existing.nomorResi || appRow.nomorResi,
      scannedCode: existing.scannedCode || appRow.scannedCode,
      sumber: resolveEffectiveOrderSource(
        existing.sumber || appRow.sumber,
        existing.nomorOrder || appRow.nomorOrder,
        existing.nomorResi || appRow.nomorResi
      ),
      kondisi: existing.kondisi || appRow.kondisi,
      catatan: existing.catatan || appRow.catatan,
      photos: bestPhotos,
      videoUrl: bestVideoUrl,
      videoFileName: existing.videoFileName || appRow.videoFileName,
      videoDurationSeconds:
        existing.videoDurationSeconds || appRow.videoDurationSeconds || 0,
      namaPetugas: existing.namaPetugas || appRow.namaPetugas,
      perangkat: existing.perangkat || appRow.perangkat,
      tanggalRetur: existing.tanggalRetur || appRow.tanggalRetur,
      jamRetur: existing.jamRetur || appRow.jamRetur,
      timestampMs: Math.max(existing.timestampMs || 0, appRow.timestampMs || 0),
    };
  }
  return merged;
}

export function computeSyncFingerprint(data: {
  orders: SheetPackingRow[];
  pickups: SheetPickupRow[];
  returs?: SheetReturRow[];
  packers: SheetPackerRow[];
  devices: SheetDeviceRow[];
  patterns: SheetPolaRow[];
  onboarding: Record<string, boolean>;
}): string {
  return JSON.stringify({
    o: serializePackingRowsToSheetValues(data.orders),
    p: serializePickupRowsToSheetValues(data.pickups),
    rt: serializeReturRowsToSheetValues(data.returs || []),
    u: serializePackersToSheetValues(data.packers),
    d: serializeDevicesToSheetValues(data.devices),
    r: serializePolaToSheetValues(data.patterns),
    g: serializeOnboardingToSheetValues(data.onboarding),
  });
}
