// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI server.ts]
// Dukungan Pengaturan Baru ("Nama perangkat" Dropdown + (+), "Kelola peran & kunci akun" (+) + Detail & PIN,
// serta Kolom Keenam "Perangkat" pada Tab "Data Packing"):
// 1. TAB BARU "Daftar Perangkat" (3 Kolom: Nama Perangkat, Aktif ("Ya"/"Tidak"), Tanggal Ditambahkan):
//    - Isi awal: "HP-Gudang-01 | Ya | [tanggal]".
//    - Dapat diambil melalui GET /api/devices atau action=getDevices di /api/gas-webapp (serta ikut pada getDataPacking).
//    - Penambahan perangkat (POST /api/admin/devices / action=adminAddDevice) dan penonaktifan perangkat
//      (POST /api/admin/devices/deactivate / action=adminDeactivateDevice) WAJIB token Admin valid
//      (verifyRequestToken(req, true)) dan tercatat di "Log Kejadian".
// 2. KELOLA PERAN & KUNCI AKUN ((+) Tambah Anggota & Layar Detail Anggota + PIN):
//    - POST /api/admin/packers/add (action=adminAddPacker): tambah anggota baru (validasi nama 2-30 karakter unik,
//      PIN 6 digit tidak kembar semua & tidak berurutan naik/turun), disimpan sebagai teks (0 di depan terjaga),
//      langsung aktif untuk login, dan tercatat di "Log Kejadian" ("Tambah anggota") TANPA menulis nilai PIN.
//    - GET /api/admin/packer-roles (action=adminGetPackerRoles): mengembalikan daftar anggota TANPA field `pin`.
//    - POST /api/admin/packer-pin (action=adminGetPackerPin): HANYA dikirim saat Admin membuka layar detail anggota,
//      diverifikasi dengan token Admin valid (Packer/tanpa token ditolak 403 "Akses khusus admin"),
//      dan mencatat "Lihat PIN" di "Log Kejadian" TANPA menulis nilai PIN.
//    - POST /api/admin/packer-pin/update (action=adminUpdatePackerPin): ubah PIN 6 digit dengan validasi sama,
//      langsung berlaku saat login berikutnya, dan mencatat "Ubah PIN" di "Log Kejadian" TANPA menulis nilai PIN.
// 3. TAB "Data Packing" (6 Kolom: Nomor Order, Nomor Resi, Nama Packer, Tanggal Packing, Link Video, Perangkat):
//    - Kolom keenam "Perangkat" terisi otomatis dengan perangkat yang terpilih di HP saat rekaman DIMULAI
//      (kosong "" jika perangkat belum dipilih).
// ============================================================================

import 'dotenv/config';
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  evaluatePickupScan,
  buildInstantPickupRecord,
  buildPickupVideoFileName,
  buildDriveOrderFolderName,
  buildDriveFolderPath,
  getWibDateTimeParts,
  extractNormalizedCodeTokens,
  detectOrderSource,
  detectNumberTypeByPola,
  formatPickupJenisForSheet,
  normalizePickupJenis,
  resolveEffectiveOrderSource,
  sanitizePolaNomorRows,
  type OrderSource,
  type RecordingRecord,
} from './src/utils/packingLogic.ts';
import {
  buildAlignedByteRanges,
  classifyGasAdminResult,
  DEFAULT_DRIVE_RESUMABLE_CHUNK_BYTES,
  isExternalGasUrl,
  parseGasResponseJson,
  resolveEffectiveGasScriptUrl,
  sanitizeVideoMimeType,
  verifyGasAdminActionResponse,
  type GasAdminClassifiedResult,
} from './src/utils/gasSync.ts';
import {
  DEFAULT_DRIVE_ROOT_FOLDER_ID,
  DEFAULT_DRIVE_ROOT_FOLDER_NAME,
  extractGoogleDriveFolderId,
  validateGoogleDriveFolderIdInput,
  type DriveFolderConfigPublic,
} from './src/utils/driveFolder.ts';
import { isTrustedGoogleScriptHost, normalizePin6Digits } from './src/utils/registration.ts';
import {
  SHEET_TABS,
  SHEET_HEADERS,
  ALL_SYNCED_SHEET_TABS,
  EXPECTED_GAS_SCHEMA_VERSION,
  createInitialGasSchemaStatus,
  doesResumableFolderPathMatchCategory,
  evaluateGasSchemaCompatibility,
  extractSpreadsheetId,
  buildSpreadsheetUrl,
  serializePackingRowsToSheetValues,
  parsePackingRowsFromSheetValues,
  serializePickupRowsToSheetValues,
  parsePickupRowsFromSheetValues,
  serializeReturRowsToSheetValues,
  parseReturRowsFromSheetValues,
  serializePackersToSheetValues,
  parsePackersFromSheetValues,
  serializeDevicesToSheetValues,
  parseDevicesFromSheetValues,
  serializePolaToSheetValues,
  parsePolaFromSheetValues,
  serializeOnboardingToSheetValues,
  parseOnboardingFromSheetValues,
  mergePackingRowsInitial,
  mergePickupRowsInitial,
  mergeReturRowsInitial,
  computeSyncFingerprint,
  type GasSchemaStatus,
  type GoogleSheetConnectionInfo,
} from './src/utils/googleSheetsSync.ts';
import {
  buildReturPhotoFileName,
  buildReturVideoFileName,
  upsertReturRecord,
  type ReturCondition,
  type ReturPhotoItem,
  type ReturRecord,
} from './src/utils/returLogic.ts';
import {
  parseAndValidateImageDataUrl,
  parseProductListText,
  sanitizePackingItem,
  type PackingItemSpec,
} from './src/utils/packingVerification.ts';
import {
  detectCourierHandoffWithGemini,
  readShippingLabelWithGemini,
  verifyPackedItemsWithGemini,
} from './src/server/geminiPackingVerifier.ts';
import { sanitizeBase64Payload } from './src/utils/storage.ts';
import {
  buildPancakeApiUrl,
  mapPancakeOrderToPackBuktiRow,
  maskPancakeApiKey,
  matchPancakeOrderByCode,
  validatePancakeApiKey,
  validatePancakeShopId,
  type PancakeConnectionPublicStatus,
} from './src/utils/pancakePos.ts';
import {
  resolveSessionSecret,
  signPackbuktiSessionToken,
  verifyPackbuktiSessionToken,
} from './src/utils/sessionToken.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// [AWAL BAGIAN YANG DIGANTI DI server.ts: Struktur 8 Kolom Tab "Daftar Packer" (Kolom ke-8: "Foto Profil")]
/**
 * Struktur 8 Kolom Baku Tab "Daftar Packer":
 * A Nama Packer | B PIN | C Peran | D Status | E Tanggal Ditambahkan | F Gagal Berturut | G Terkunci Sampai | H Foto Profil
 * Kolom F dan G diisi otomatis oleh aplikasi. Kolom H berisi ID file foto profil di folder Google Drive "Foto Profil".
 */
interface ServerPackerEntry {
  nama: string; // Kolom A: Nama Packer
  pin: string; // Kolom B: PIN (6 digit angka - disimpan sebagai teks, TIDAK PERNAH dikirim di daftar anggota)
  peran: string; // Kolom C: Peran ('Admin' | 'Packer' | '', kosong dianggap Packer)
  status: 'Aktif' | 'Nonaktif'; // Kolom D: Status
  tanggalDitambahkan: string; // Kolom E: Tanggal Ditambahkan (DD/MM/YYYY HH:mm)
  gagalBerturut: number; // Kolom F: Gagal Berturut (otomatis)
  terkunciSampai: string; // Kolom G: Terkunci Sampai (otomatis, DD/MM/YYYY HH:mm)
  fotoProfilId: string; // Kolom H: Foto Profil (ID file di folder Google Drive "Foto Profil")
  fotoProfilDataUrl: string; // Data URL JPEG 256x256 yang dimuat saat login
  lockedUntilMs: number; // Timestamp ms internal untuk pengecekan cepat
}

const serverDaftarPacker: ServerPackerEntry[] = [
  {
    nama: 'Andi',
    pin: '112233',
    peran: 'Admin',
    status: 'Aktif',
    tanggalDitambahkan: '01/08/2025 08:00',
    gagalBerturut: 0,
    terkunciSampai: '',
    fotoProfilId: '',
    fotoProfilDataUrl: '',
    lockedUntilMs: 0,
  },
  {
    nama: 'Budi',
    pin: '012345',
    peran: 'Packer',
    status: 'Aktif',
    tanggalDitambahkan: '01/08/2025 08:00',
    gagalBerturut: 0,
    terkunciSampai: '',
    fotoProfilId: '',
    fotoProfilDataUrl: '',
    lockedUntilMs: 0,
  },
  {
    nama: 'Dewi',
    pin: '223344',
    peran: 'Admin',
    status: 'Aktif',
    tanggalDitambahkan: '03/08/2025 09:00',
    gagalBerturut: 0,
    terkunciSampai: '',
    fotoProfilId: '',
    fotoProfilDataUrl: '',
    lockedUntilMs: 0,
  },
  {
    nama: 'Rizky',
    pin: '334455',
    peran: 'Packer',
    status: 'Aktif',
    tanggalDitambahkan: '05/08/2025 10:00',
    gagalBerturut: 0,
    terkunciSampai: '',
    fotoProfilId: '',
    fotoProfilDataUrl: '',
    lockedUntilMs: 0,
  },
  {
    nama: 'Siti',
    pin: '445566',
    peran: '', // Kolom Peran kosong -> dianggap Packer
    status: 'Aktif',
    tanggalDitambahkan: '01/08/2025 08:00',
    gagalBerturut: 0,
    terkunciSampai: '',
    fotoProfilId: '',
    fotoProfilDataUrl: '',
    lockedUntilMs: 0,
  },
  {
    nama: 'Hendra',
    pin: '998877',
    peran: 'Packer',
    status: 'Nonaktif',
    tanggalDitambahkan: '15/07/2025 10:00',
    gagalBerturut: 0,
    terkunciSampai: '',
    fotoProfilId: '',
    fotoProfilDataUrl: '',
    lockedUntilMs: 0,
  },
];
// [AKHIR BAGIAN YANG DIGANTI DI server.ts: Struktur 8 Kolom Tab "Daftar Packer"]

function normalizeRole(rawRole?: string): 'Admin' | 'Packer' {
  return String(rawRole || '').trim().toLowerCase() === 'admin' ? 'Admin' : 'Packer';
}

/**
 * Validasi Nama (Perangkat atau Anggota) di Server:
 * - 2 sampai 30 karakter (setelah spasi depan/belakang dihapus)
 * - Tidak boleh sama dengan nama yang sudah ada (tanpa membedakan huruf besar/kecil)
 */
function validateServerUniqueName(
  rawName: unknown,
  existingNames: string[],
  entityLabel: 'perangkat' | 'anggota'
): { valid: boolean; cleanedName: string; error?: string } {
  const cleanedName = String(rawName ?? '').trim();
  if (cleanedName.length < 2 || cleanedName.length > 30) {
    return {
      valid: false,
      cleanedName,
      error: `Nama ${entityLabel} harus terdiri dari 2 sampai 30 karakter.`,
    };
  }
  const lower = cleanedName.toLowerCase();
  const isDuplicate = existingNames.some(
    (n) => String(n ?? '').trim().toLowerCase() === lower
  );
  if (isDuplicate) {
    return {
      valid: false,
      cleanedName,
      error: `Nama ${entityLabel} "${cleanedName}" sudah ada. Gunakan nama lain.`,
    };
  }
  return { valid: true, cleanedName };
}

/**
 * Validasi Kata Sandi (PIN 6 Digit) di Server:
 * - Tepat 6 digit angka
 * - Tidak boleh semua angka sama (misalnya 000000, 111111)
 * - Tidak boleh berurutan naik atau turun (misalnya 123456, 654321, 012345)
 */
function validateServerPin6Digits(rawPin: unknown): {
  valid: boolean;
  cleanedPin: string;
  error?: string;
} {
  const cleanedPin = String(rawPin ?? '').trim();
  if (!/^\d{6}$/.test(cleanedPin)) {
    return {
      valid: false,
      cleanedPin,
      error: 'Kata sandi (PIN) harus tepat 6 digit angka.',
    };
  }
  if (/^(\d)\1{5}$/.test(cleanedPin)) {
    return {
      valid: false,
      cleanedPin,
      error: 'PIN tidak boleh terdiri dari angka yang sama semua (misalnya 000000).',
    };
  }
  let isAsc = true;
  let isDesc = true;
  for (let i = 1; i < cleanedPin.length; i++) {
    const prev = Number(cleanedPin[i - 1]);
    const curr = Number(cleanedPin[i]);
    if (curr - prev !== 1) isAsc = false;
    if (prev - curr !== 1) isDesc = false;
  }
  if (isAsc || isDesc) {
    return {
      valid: false,
      cleanedPin,
      error: 'PIN tidak boleh berurutan naik atau turun (misalnya 123456 atau 654321).',
    };
  }
  return { valid: true, cleanedPin };
}

/**
 * [BARU] Tab "Daftar Perangkat" (3 Kolom):
 * Nama Perangkat | Aktif ("Ya" / "Tidak") | Tanggal Ditambahkan (DD/MM/YYYY)
 * Isi awal: satu baris "HP-Gudang-01".
 */
interface ServerDaftarPerangkatRow {
  namaPerangkat: string;
  aktif: 'Ya' | 'Tidak';
  tanggalDitambahkan: string;
}

const serverDaftarPerangkat: ServerDaftarPerangkatRow[] = [
  {
    namaPerangkat: 'HP-Gudang-01',
    aktif: 'Ya',
    tanggalDitambahkan: '01/08/2025',
  },
];

/**
 * Tab "Log Login" (5 Kolom):
 * Tanggal | Jam | Nama Packer | Peran | Hasil (Berhasil / PIN salah / Terkunci)
 */
interface LoginLogEntry {
  tanggal: string; // DD/MM/YYYY
  jam: string; // HH:mm
  namaPacker: string;
  peran: 'Admin' | 'Packer';
  hasil: 'Berhasil' | 'PIN salah' | 'Terkunci';
}

const serverLoginLogs: LoginLogEntry[] = [];

/**
 * Tab "Log Kejadian"
 * Mencatat: Batal rekaman, Ubah peran, Tambah perangkat, Nonaktifkan perangkat,
 * Tambah anggota, Lihat PIN, Ubah PIN, Aktifkan anggota, Nonaktifkan anggota (tanpa pernah menulis nilai PIN).
 * (Jenis kejadian "Rekam ulang" tidak lagi dibuat; jenis kejadian "Batal rekaman" tetap ada).
 */
type ServerLogKejadianJenis =
  | 'Batal rekaman'
  | 'Ubah peran'
  | 'Tambah perangkat'
  | 'Nonaktifkan perangkat'
  | 'Tambah anggota'
  | 'Lihat PIN'
  | 'Ubah PIN'
  | 'Aktifkan anggota'
  | 'Nonaktifkan anggota'
  | 'Hapus akun karyawan'
  | 'Peringatan beda barang';

interface ServerLogKejadianEntry {
  id: string;
  waktu: string; // DD/MM/YYYY HH:mm
  namaPacker: string;
  jenis: ServerLogKejadianJenis;
  nomorOrder: string;
  nomorResi: string;
  keterangan: string;
}

const serverLogKejadian: ServerLogKejadianEntry[] = [
  {
    id: 'kej_seed_1',
    waktu: '12/08/2025 09:30',
    namaPacker: 'Budi',
    jenis: 'Batal rekaman',
    nomorOrder: '240812ABCDEF',
    nomorResi: 'SPXID049281726',
    keterangan: 'Durasi saat dibatalkan: 00:14',
  },
];

function appendServerLogKejadian(
  namaPacker: string,
  jenis: ServerLogKejadianJenis,
  nomorOrder: string,
  nomorResi: string,
  keterangan: string
): ServerLogKejadianEntry {
  const { waktuLogKejadian } = getWibDateAndTime();
  const entry: ServerLogKejadianEntry = {
    id: `kej_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    waktu: waktuLogKejadian,
    namaPacker,
    jenis,
    nomorOrder: String(nomorOrder || '-').trim() || '-',
    nomorResi: String(nomorResi || '-').trim() || '-',
    keterangan: String(keterangan || '-').trim() || '-',
  };
  serverLogKejadian.unshift(entry);
  return entry;
}

/**
 * Tab "Pola Nomor" (6 Kolom):
 * Jenis ("Order" / "Resi") | Nama Pola | Awalan | Panjang | Format (regex, opsional) | Aktif ("Ya" / "Tidak")
 */
interface ServerPolaNomorRow {
  jenis: 'Order' | 'Resi';
  namaPola: string;
  awalan: string;
  panjang: string;
  format: string;
  aktif: 'Ya' | 'Tidak';
}

const serverPolaNomorRows: ServerPolaNomorRow[] = [
  {
    jenis: 'Order',
    namaPola: 'Order Shopee (Instant/Sameday & Pesanan Shopee)',
    awalan: '',
    panjang: '12-16',
    format: '^\\d{6}(?=.*[A-Za-z])[A-Za-z0-9]{6,10}$',
    aktif: 'Ya',
  },
  {
    jenis: 'Order',
    namaPola: 'TikTok Shop Order ID',
    awalan: '5',
    panjang: '18',
    format: '^5\\d{17}$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi Shopee Xpress (SPX + Kode Negara)',
    awalan: 'SPX',
    panjang: '10-22',
    format: '^SPX[A-Za-z]{2}\\d+[A-Za-z]?$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi J&T / Shopee / TikTok (JP, JT, JX)',
    awalan: 'JP, JT, JX',
    panjang: '10-18',
    format: '^J[PTX]\\d+[A-Za-z]?$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi JNE (JNAP-)',
    awalan: 'JNAP-',
    panjang: '10-20',
    format: '^JNAP-[A-Za-z0-9-]+$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi SiCepat (SCP-)',
    awalan: 'SCP-',
    panjang: '10-20',
    format: '^SCP-[A-Za-z0-9-]+$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi AnterAja (ANTERAJA-)',
    awalan: 'ANTERAJA-',
    panjang: '12-22',
    format: '^ANTERAJA-[A-Za-z0-9-]+$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi Instant Grab Shopee (IN-)',
    awalan: 'IN-',
    panjang: '10-36',
    format: '^IN-\\d+-[A-Za-z0-9-]+$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi Instant Grab TikTok (SD-)',
    awalan: 'SD-',
    panjang: '10-36',
    format: '^SD-\\d+-[A-Za-z0-9-]+$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi Sameday Blitz-ID (BEMAWB)',
    awalan: 'BEMAWB',
    panjang: '10-36',
    format: '^BEMAWB-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi Sameday Anteraja Sameday (TSA)',
    awalan: 'TSA',
    panjang: '10-36',
    format: '^TSA-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi Instant Shopee (34...)',
    awalan: '34',
    panjang: '13-22',
    format: '^34\\d{11,20}$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi Instant Gojek (GK)',
    awalan: 'GK',
    panjang: '10-32',
    format: '^GK-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$',
    aktif: 'Ya',
  },
  {
    jenis: 'Resi',
    namaPola: 'Resi Diawali Huruf Lain (Reguler)',
    awalan: '',
    panjang: '8-35',
    format: '^[A-Za-z][A-Za-z0-9-]*\\d[A-Za-z0-9-]*$',
    aktif: 'Ya',
  },
];

function filterServerOrdersBySession(
  rows: ServerDataPackingRow[],
  session: ActiveServerSession
): ServerDataPackingRow[] {
  if (session.peran === 'Admin') {
    return rows;
  }
  const packerLower = session.nama.trim().toLowerCase();
  return rows.filter(
    (r) => String(r.namaPacker || '').trim().toLowerCase() === packerLower
  );
}

// [AWAL BAGIAN YANG DIGANTI DI server.ts: Tab Utama "Data Packing" 9 Kolom (dengan Product & Ceklis Produk)]
/**
 * Tab Utama "Data Packing" (9 Kolom):
 * Nomor Order | Nomor Resi | Nama Packer | Tanggal Packing | Jam Packing | Link Video | Perangkat | Product | Ceklis Produk
 */
interface ServerDataPackingRow {
  nomorOrder: string;
  nomorResi: string;
  namaPacker: string;
  tanggalPacking: string; // DD/MM/YYYY
  jamPacking: string; // HH:mm (24 jam WIB saat scan mulai rekam; kosong "" untuk baris lama)
  linkVideo: string;
  perangkat: string;
  product?: string;
  ceklisProduk?: string;
  sumber?: OrderSource;
}

const serverDataPackingRows: ServerDataPackingRow[] = [
  {
    nomorOrder: '240812ABCDEF',
    nomorResi: 'SPXID049281726',
    namaPacker: 'Budi',
    tanggalPacking: '12/08/2025',
    jamPacking: '09:15',
    linkVideo: 'https://drive.google.com/file/d/1PackBuktiSampleVideo01/view',
    perangkat: 'HP-Gudang-01',
    product: 'Gena Pants (Hitam) ×1',
    ceklisProduk: '✓ Sesuai',
    sumber: 'Shopee',
  },
  {
    nomorOrder: '240812GHIJKL',
    nomorResi: 'JNAP-99283711',
    namaPacker: 'Siti',
    tanggalPacking: '12/08/2025',
    jamPacking: '10:42',
    linkVideo: 'https://drive.google.com/file/d/1PackBuktiSampleVideo02/view',
    perangkat: 'HP-Gudang-01',
    product: 'Kaos Polos (Putih) ×2',
    ceklisProduk: '✓ Sesuai',
    sumber: 'Lainnya',
  },
  {
    nomorOrder: '587265943645882362',
    nomorResi: 'JX5910284912',
    namaPacker: 'Andi',
    tanggalPacking: '13/08/2025',
    jamPacking: '11:20',
    linkVideo: 'https://drive.google.com/file/d/1PackBuktiSampleVideo03/view',
    perangkat: 'HP-Gudang-01',
    product: 'Kemeja Linen (Cream) ×1',
    ceklisProduk: '✓ Sesuai',
    sumber: 'TikTok',
  },
  {
    nomorOrder: '261126AN0XTT7G',
    nomorResi: '',
    namaPacker: 'Andi',
    tanggalPacking: '14/08/2025',
    jamPacking: '14:05',
    linkVideo: 'https://drive.google.com/file/d/1PackBuktiSampleVideo04/view',
    perangkat: 'HP-Gudang-01',
    product: 'Setelan Kulot (Navy) ×1',
    ceklisProduk: '✓ Sesuai',
    sumber: 'Shopee',
  },
];
// [AKHIR BAGIAN YANG DIGANTI DI server.ts: Tab Utama "Data Packing" 9 Kolom]

/**
 * Tab "Pickup" (Penyerahan Paket — Jalur A Reguler Tanpa Video & Jalur B Instant Dengan Video):
 */
interface ServerPickupRecord {
  id: string;
  nomorResi: string;
  nomorOrder: string;
  waktuPickup: string; // DD/MM/YYYY HH:mm (WIB)
  tanggalPickup: string; // DD/MM/YYYY (WIB)
  jamPickup: string; // HH:mm (WIB)
  timestampMs: number;
  namaPetugas: string;
  perangkat: string;
  jenisPickup: 'Reguler' | 'Instant';
  sumber?: OrderSource;
  fileName?: string;
  videoUrl?: string;
  durasiDetik?: number;
  durasiFormatted?: string;
  dateFolder?: string;
  orderFolderName?: string;
}

const serverPickupRecords: ServerPickupRecord[] = [];
const serverReturRecords: ReturRecord[] = [];
const PICKUP_VIDEO_TMP_ROOT = path.join(os.tmpdir(), 'packbukti_pickup_videos');
const RETUR_MEDIA_TMP_ROOT = path.join(os.tmpdir(), 'packbukti_retur_media');
const PACKING_VIDEO_TMP_ROOT = path.join(os.tmpdir(), 'packbukti_packing_videos');
const UPLOAD_CHUNK_TMP_ROOT_GLOBAL = path.join(os.tmpdir(), 'packbukti_uploads');
const PERSISTENT_DB_PATH = path.join(os.tmpdir(), 'packbukti_realtime_db_v1.json');
const PERSISTENT_VAULT_KEY_PATH = path.join(os.tmpdir(), '.packbukti_vault_v1.key');
let cachedDeterministicVaultKey: Buffer | null = null;
let lastTempMediaPruneMs = 0;

/**
 * Bersihkan cache media sementara di /tmp (Cloud Run berbasis RAM) secara berkala:
 * - Hapus file video/foto sementara lebih tua dari 6 jam
 * - Pangkas file tertua bila total cache media melebihi 320 MB
 * - Hapus folder upload chunk terbengkalai (> 90 menit) dari HP yang putus sinyal
 */
function pruneServerTempMediaCaches(force = false): void {
  const now = Date.now();
  if (!force && now - lastTempMediaPruneMs < 5 * 60 * 1000) return;
  lastTempMediaPruneMs = now;

  try {
    const MAX_MEDIA_AGE_MS = 6 * 60 * 60 * 1000;
    const MAX_TOTAL_MEDIA_BYTES = 320 * 1024 * 1024;
    const mediaDirs = [
      PACKING_VIDEO_TMP_ROOT,
      PICKUP_VIDEO_TMP_ROOT,
      RETUR_MEDIA_TMP_ROOT,
    ];
    const entries: Array<{ fullPath: string; size: number; mtimeMs: number }> = [];

    for (const dir of mediaDirs) {
      if (!fs.existsSync(dir)) continue;
      let files: string[] = [];
      try {
        files = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of files) {
        const fullPath = path.join(dir, name);
        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile()) continue;
          if (now - stat.mtimeMs > MAX_MEDIA_AGE_MS) {
            fs.unlinkSync(fullPath);
          } else {
            entries.push({ fullPath, size: stat.size, mtimeMs: stat.mtimeMs });
          }
        } catch {
          // ignore
        }
      }
    }

    let totalBytes = entries.reduce((sum, item) => sum + item.size, 0);
    if (totalBytes > MAX_TOTAL_MEDIA_BYTES) {
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of entries) {
        if (totalBytes <= MAX_TOTAL_MEDIA_BYTES) break;
        try {
          fs.unlinkSync(item.fullPath);
          totalBytes -= item.size;
        } catch {
          // ignore
        }
      }
    }

    // Bersihkan folder chunk upload yang terputus > 90 menit
    const MAX_CHUNK_DIR_AGE_MS = 90 * 60 * 1000;
    if (fs.existsSync(UPLOAD_CHUNK_TMP_ROOT_GLOBAL)) {
      const dirs = fs.readdirSync(UPLOAD_CHUNK_TMP_ROOT_GLOBAL);
      for (const name of dirs) {
        const fullPath = path.join(UPLOAD_CHUNK_TMP_ROOT_GLOBAL, name);
        try {
          const stat = fs.statSync(fullPath);
          if (now - stat.mtimeMs > MAX_CHUNK_DIR_AGE_MS) {
            fs.rmSync(fullPath, { recursive: true, force: true });
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // non-fatal cleanup
  }
}

pruneServerTempMediaCaches(true);
setInterval(() => pruneServerTempMediaCaches(false), 30 * 60 * 1000).unref();

function getDeterministicVaultEncryptionKey(): Buffer {
  if (cachedDeterministicVaultKey) return cachedDeterministicVaultKey;
  const envSecret = String(process.env.SESSION_SECRET || '').trim();
  if (envSecret && envSecret.length >= 16) {
    cachedDeterministicVaultKey = crypto
      .createHash('sha256')
      .update(`packbukti-vault-v2:${envSecret}`)
      .digest();
    return cachedDeterministicVaultKey;
  }
  // Turunkan kunci deterministik khusus aplikasi dari identitas project agar tetap konsisten
  // meski container Cloud Run di-restart / cold-start (API key tidak pernah disimpan plaintext).
  let projectSeed = '';
  try {
    const fbCfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(fbCfgPath)) {
      const fb = JSON.parse(fs.readFileSync(fbCfgPath, 'utf-8')) as {
        projectId?: string;
        appId?: string;
      };
      projectSeed = `${fb.projectId || ''}:${fb.appId || ''}`;
    }
  } catch {
    projectSeed = '';
  }
  const stableMaterial =
    projectSeed ||
    String(process.env.GOOGLE_CLOUD_PROJECT || process.env.K_SERVICE || 'packbukti-server-vault');
  cachedDeterministicVaultKey = crypto
    .createHash('sha256')
    .update(`packbukti-pos-vault-v2:${stableMaterial}:packbukti-internal`)
    .digest();
  return cachedDeterministicVaultKey;
}

function getLegacyTmpVaultKey(): Buffer | null {
  try {
    if (fs.existsSync(PERSISTENT_VAULT_KEY_PATH)) {
      const hex = fs.readFileSync(PERSISTENT_VAULT_KEY_PATH, 'utf-8').trim();
      if (/^[a-f0-9]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function encryptSecretAtRest(plainText: string): string {
  const clean = String(plainText || '').trim();
  if (!clean) return '';
  try {
    const key = getDeterministicVaultEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v2:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  } catch {
    return '';
  }
}

function decryptSecretAtRest(payload: string): string {
  const raw = String(payload || '').trim();
  if (!raw || (!raw.startsWith('v1:') && !raw.startsWith('v2:'))) return '';
  const parts = raw.split(':');
  if (parts.length !== 4) return '';
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const enc = Buffer.from(parts[3], 'base64');

  const candidateKeys: Buffer[] = [getDeterministicVaultEncryptionKey()];
  const legacyKey = getLegacyTmpVaultKey();
  if (legacyKey) candidateKeys.push(legacyKey);

  for (const key of candidateKeys) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8').trim();
    } catch {
      // Coba kandidat key berikutnya
    }
  }
  return '';
}

// Akun yang sudah ada sebelumnya dianggap sudah menyelesaikan panduan awal
const PRE_EXISTING_ONBOARDED_ACCOUNTS = [
  'andi',
  'budi',
  'dewi',
  'rizky',
  'siti',
  'hendra',
];

// Status onboarding pertama kali per username (key lowercase nama -> true jika sudah selesai/dilewati)
const serverOnboardingCompleted: Record<string, boolean> = Object.fromEntries(
  PRE_EXISTING_ONBOARDED_ACCOUNTS.map((name) => [name, true])
);

// Active server sessions (token -> { nama, peran, expiresAtMs, gasToken? }, max 12 hours)
interface ActiveServerSession {
  token: string;
  nama: string;
  peran: 'Admin' | 'Packer';
  expiresAtMs: number;
  gasToken?: string;
}

const SESSION_DURATION_MS = 12 * 60 * 60 * 1000; // Maksimal 12 jam
const SERVER_SESSION_SECRET = resolveSessionSecret(process.env.SESSION_SECRET);
const serverSessionMap = new Map<string, ActiveServerSession>();

function issueSignedServerSession(
  nama: string,
  peran: 'Admin' | 'Packer',
  nowMs: number = Date.now(),
  expiresAtMsOverride?: number
): { token: string; expiresAtMs: number } {
  const expiresAtMs =
    expiresAtMsOverride && expiresAtMsOverride > nowMs
      ? expiresAtMsOverride
      : nowMs + SESSION_DURATION_MS;
  const token = signPackbuktiSessionToken(
    {
      nama,
      peran,
      issuedAtMs: nowMs,
      expiresAtMs,
    },
    SERVER_SESSION_SECRET
  );
  serverSessionMap.set(token, {
    token,
    nama,
    peran,
    expiresAtMs,
  });
  return { token, expiresAtMs };
}

// Konfigurasi koneksi Google Sheet realtime (token OAuth HANYA di memori, tidak pernah ditulis ke disk)
interface ServerGoogleSheetConfig {
  connected: boolean;
  spreadsheetId: string;
  spreadsheetTitle: string;
  spreadsheetUrl: string;
  connectedByEmail: string;
  lastSyncedAt: string | null;
  lastSyncDirection: 'push' | 'pull' | 'both' | null;
  syncError: string | null;
  tokenExpired: boolean;
}

const serverGoogleSheetConfig: ServerGoogleSheetConfig = {
  connected: false,
  spreadsheetId: '',
  spreadsheetTitle: '',
  spreadsheetUrl: '',
  connectedByEmail: '',
  lastSyncedAt: null,
  lastSyncDirection: null,
  syncError: null,
  tokenExpired: false,
};

let activeGoogleAccessToken: string | null = null;
let sheetPushDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let sheetPollIntervalTimer: ReturnType<typeof setInterval> | null = null;
let isSheetSyncInProgress = false;
let lastSyncedFingerprint = '';

// Konfigurasi POS Pancake (API Key disimpan HANYA di memori / env server, tidak pernah ditulis ke disk atau dikirim ke browser)
interface ServerPancakeConfig {
  connected: boolean;
  shopId: string;
  shopName: string;
  autoLookupOnScan: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  syncedOrdersCount: number;
}

const serverPancakeConfig: ServerPancakeConfig = {
  connected: Boolean(
    String(process.env.PANCAKE_SHOP_ID || '').trim() &&
      String(process.env.PANCAKE_API_KEY || '').trim()
  ),
  shopId: String(process.env.PANCAKE_SHOP_ID || '').trim(),
  shopName: String(process.env.PANCAKE_SHOP_ID || '').trim()
    ? `Shop ${String(process.env.PANCAKE_SHOP_ID || '').trim()}`
    : '',
  autoLookupOnScan: true,
  lastSyncedAt: null,
  lastError: null,
  syncedOrdersCount: 0,
};

let activePancakeApiKey: string = String(process.env.PANCAKE_API_KEY || '').trim();
let pancakeExplicitlyDisconnected = false;

function resolveEffectivePancakeCredentials(): {
  connected: boolean;
  shopId: string;
  shopName: string;
  apiKey: string;
} {
  const envShop = String(process.env.PANCAKE_SHOP_ID || '').trim();
  const envKey = String(process.env.PANCAKE_API_KEY || '').trim();
  const shopId = serverPancakeConfig.shopId || envShop;
  const apiKey = activePancakeApiKey || envKey;
  const hasEnvCreds = Boolean(envShop && envKey);
  const connected =
    !pancakeExplicitlyDisconnected &&
    Boolean(shopId && apiKey) &&
    (serverPancakeConfig.connected || hasEnvCreds);

  if (connected && !serverPancakeConfig.connected) {
    serverPancakeConfig.connected = true;
    serverPancakeConfig.shopId = shopId;
    if (!serverPancakeConfig.shopName) {
      serverPancakeConfig.shopName = `Shop ${shopId}`;
    }
    if (!activePancakeApiKey) {
      activePancakeApiKey = apiKey;
    }
  }

  return {
    connected,
    shopId: connected ? shopId : serverPancakeConfig.shopId,
    shopName:
      serverPancakeConfig.shopName || (shopId ? `Shop ${shopId}` : ''),
    apiKey: connected ? apiKey : '',
  };
}

function getPublicPancakeConfig(): PancakeConnectionPublicStatus {
  const resolved = resolveEffectivePancakeCredentials();
  return {
    connected: resolved.connected,
    shopId: resolved.shopId,
    shopName: resolved.shopName,
    maskedApiKey:
      resolved.connected && resolved.apiKey
        ? maskPancakeApiKey(resolved.apiKey)
        : '',
    autoLookupOnScan: serverPancakeConfig.autoLookupOnScan,
    lastSyncedAt: serverPancakeConfig.lastSyncedAt,
    lastError: serverPancakeConfig.lastError,
    syncedOrdersCount: serverPancakeConfig.syncedOrdersCount,
  };
}

/**
 * Mengenkripsi konfigurasi POS Pancake aktif menjadi token tersegel (AES-256-GCM server-only)
 * agar tetap otomatis pulih setelah container restart/cold-start tanpa pernah mengirim API key plaintext.
 */
function sealCurrentPancakeConfig(): string {
  const resolved = resolveEffectivePancakeCredentials();
  if (!resolved.connected || !resolved.shopId || !resolved.apiKey) {
    return '';
  }
  return encryptSecretAtRest(
    JSON.stringify({
      shopId: resolved.shopId,
      shopName: resolved.shopName || `Shop ${resolved.shopId}`,
      apiKey: resolved.apiKey,
      autoLookupOnScan: serverPancakeConfig.autoLookupOnScan !== false,
    })
  );
}

/**
 * Memulihkan konfigurasi POS Pancake ke memori server dari header/body tersegel (AES-256-GCM)
 * bila container baru cold-start dan kredensial env/Apps Script belum aktif.
 */
function tryHydratePancakeFromSealedRequest(req: express.Request): boolean {
  if (pancakeExplicitlyDisconnected) return false;
  const existing = resolveEffectivePancakeCredentials();
  if (existing.connected && existing.shopId && existing.apiKey) {
    return true;
  }
  const rawHeader = req.headers['x-packbukti-pos-sealed'];
  const sealedCandidate = String(
    (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) ||
      req.body?.sealedPancakeConfig ||
      ''
  ).trim();
  if (!sealedCandidate) return false;
  const decrypted = decryptSecretAtRest(sealedCandidate);
  if (!decrypted) return false;
  try {
    const parsed = JSON.parse(decrypted) as {
      shopId?: string;
      shopName?: string;
      apiKey?: string;
      autoLookupOnScan?: boolean;
    };
    const shopCheck = validatePancakeShopId(parsed.shopId);
    const keyCheck = validatePancakeApiKey(parsed.apiKey);
    if (!shopCheck.valid || !keyCheck.valid) return false;
    pancakeExplicitlyDisconnected = false;
    serverPancakeConfig.connected = true;
    serverPancakeConfig.shopId = shopCheck.shopId;
    serverPancakeConfig.shopName =
      String(parsed.shopName || '').trim() || `Shop ${shopCheck.shopId}`;
    serverPancakeConfig.autoLookupOnScan = parsed.autoLookupOnScan !== false;
    serverPancakeConfig.lastError = null;
    activePancakeApiKey = keyCheck.apiKey;
    persistDbToDisk();
    return true;
  } catch {
    return false;
  }
}

let lastPancakeGasHydrateAttemptMs = 0;

async function syncPancakeConfigToGas(
  requestedScriptUrl: unknown,
  sessionToken: string,
  action: 'savePancakeConfig' | 'clearPancakeConfig'
): Promise<boolean> {
  const effectiveScriptUrl = getServerGasScriptUrl(requestedScriptUrl);
  if (!effectiveScriptUrl) return false;
  try {
    const body =
      action === 'savePancakeConfig'
        ? {
            action: 'savePancakeConfig',
            token: sessionToken,
            pancakeConfig: {
              connected: serverPancakeConfig.connected,
              shopId: serverPancakeConfig.shopId,
              shopName: serverPancakeConfig.shopName,
              apiKey: activePancakeApiKey,
              autoLookupOnScan: serverPancakeConfig.autoLookupOnScan,
            },
          }
        : {
            action: 'clearPancakeConfig',
            token: sessionToken,
          };
    const resp = await fetch(effectiveScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
    });
    const text = await resp.text();
    const parsed = parseGasResponseJson(text, resp.ok, resp.status);
    return Boolean(parsed.ok && parsed.data && parsed.data.status === 'ok');
  } catch {
    return false;
  }
}

async function hydratePancakeConfigFromGasIfNeeded(
  requestedScriptUrl: unknown,
  sessionToken: string,
  force = false
): Promise<boolean> {
  if (pancakeExplicitlyDisconnected) {
    return false;
  }
  const existing = resolveEffectivePancakeCredentials();
  if (existing.connected && existing.shopId && existing.apiKey) {
    return true;
  }
  const now = Date.now();
  if (!force && now - lastPancakeGasHydrateAttemptMs < 10_000) {
    return false;
  }
  const effectiveScriptUrl = getServerGasScriptUrl(requestedScriptUrl);
  if (!effectiveScriptUrl) return false;
  lastPancakeGasHydrateAttemptMs = now;
  try {
    const resp = await fetch(effectiveScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'getPancakeConfig',
        token: sessionToken,
      }),
    });
    const text = await resp.text();
    const parsed = parseGasResponseJson(text, resp.ok, resp.status);
    const cfg =
      parsed.ok && parsed.data && typeof parsed.data.pancakeConfig === 'object'
        ? (parsed.data.pancakeConfig as {
            connected?: boolean;
            shopId?: string;
            shopName?: string;
            apiKey?: string;
            autoLookupOnScan?: boolean;
          })
        : null;
    if (cfg && cfg.connected && cfg.shopId && cfg.apiKey) {
      serverPancakeConfig.connected = true;
      serverPancakeConfig.shopId = String(cfg.shopId).trim();
      serverPancakeConfig.shopName =
        String(cfg.shopName || '').trim() || `Shop ${serverPancakeConfig.shopId}`;
      serverPancakeConfig.autoLookupOnScan = cfg.autoLookupOnScan !== false;
      serverPancakeConfig.lastError = null;
      activePancakeApiKey = String(cfg.apiKey).trim();
      persistDbToDisk();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

interface ServerDriveFolderConfig {
  driveRootFolderName: string;
  driveRootFolderId: string;
  source: 'env' | 'saved' | 'default';
}

const ENV_DRIVE_FOLDER_ID = extractGoogleDriveFolderId(
  process.env.GOOGLE_DRIVE_FOLDER_ID || ''
);
const ENV_DRIVE_FOLDER_NAME =
  String(process.env.GOOGLE_DRIVE_FOLDER_NAME || '').trim() ||
  DEFAULT_DRIVE_ROOT_FOLDER_NAME;

const serverDriveFolderConfig: ServerDriveFolderConfig = {
  driveRootFolderName: ENV_DRIVE_FOLDER_NAME,
  driveRootFolderId: ENV_DRIVE_FOLDER_ID || DEFAULT_DRIVE_ROOT_FOLDER_ID,
  source: ENV_DRIVE_FOLDER_ID ? 'env' : 'default',
};

function getPublicDriveFolderConfig(): DriveFolderConfigPublic {
  return {
    driveRootFolderName:
      serverDriveFolderConfig.driveRootFolderName || DEFAULT_DRIVE_ROOT_FOLDER_NAME,
    driveRootFolderId:
      serverDriveFolderConfig.driveRootFolderId || DEFAULT_DRIVE_ROOT_FOLDER_ID,
    source: serverDriveFolderConfig.source,
  };
}

function resolveEffectiveDriveFolder(
  reqFolderName?: unknown,
  reqFolderId?: unknown
): { driveRootFolderName: string; driveRootFolderId: string } {
  const reqId = extractGoogleDriveFolderId(String(reqFolderId || ''));
  const reqNameRaw = String(reqFolderName || '').trim();
  const reqIdFromName =
    !reqId && (reqNameRaw.includes('/folders/') || reqNameRaw.includes('id='))
      ? extractGoogleDriveFolderId(reqNameRaw)
      : '';

  const effectiveId =
    serverDriveFolderConfig.driveRootFolderId || reqId || reqIdFromName || '';
  const effectiveName =
    (reqNameRaw && !reqIdFromName ? reqNameRaw : '') ||
    serverDriveFolderConfig.driveRootFolderName ||
    'Rekaman_Packing_ECommerce';

  return {
    driveRootFolderName: effectiveName,
    driveRootFolderId: effectiveId,
  };
}

function formatWibDateTimeShort(date: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
    return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}:${get('second')} WIB`;
  } catch {
    return date.toISOString();
  }
}

function getPublicGoogleSheetConfig(): GoogleSheetConnectionInfo {
  const hasActiveToken = Boolean(activeGoogleAccessToken);
  return {
    connected: serverGoogleSheetConfig.connected,
    spreadsheetId: serverGoogleSheetConfig.spreadsheetId,
    spreadsheetTitle: serverGoogleSheetConfig.spreadsheetTitle,
    spreadsheetUrl: serverGoogleSheetConfig.spreadsheetUrl,
    connectedByEmail: serverGoogleSheetConfig.connectedByEmail,
    lastSyncedAt: serverGoogleSheetConfig.lastSyncedAt,
    lastSyncDirection: serverGoogleSheetConfig.lastSyncDirection,
    syncError: serverGoogleSheetConfig.syncError,
    tokenExpired: serverGoogleSheetConfig.tokenExpired,
    hasActiveToken,
    realtimeActive: Boolean(
      serverGoogleSheetConfig.connected &&
        hasActiveToken &&
        !serverGoogleSheetConfig.tokenExpired
    ),
    syncedTabs: [...ALL_SYNCED_SHEET_TABS],
  };
}

function getCurrentServerFingerprint(): string {
  return computeSyncFingerprint({
    orders: serverDataPackingRows,
    pickups: serverPickupRecords,
    returs: serverReturRecords,
    packers: serverDaftarPacker,
    devices: serverDaftarPerangkat,
    patterns: serverPolaNomorRows,
    onboarding: serverOnboardingCompleted,
  });
}

function stopGoogleSheetPoller(): void {
  if (sheetPollIntervalTimer) {
    clearInterval(sheetPollIntervalTimer);
    sheetPollIntervalTimer = null;
  }
  if (sheetPushDebounceTimer) {
    clearTimeout(sheetPushDebounceTimer);
    sheetPushDebounceTimer = null;
  }
}

function handleGoogleApiUnauthorized(): void {
  activeGoogleAccessToken = null;
  serverGoogleSheetConfig.tokenExpired = true;
  serverGoogleSheetConfig.syncError =
    'Sesi izin Google telah habis. Silakan masuk dengan Google kembali di Pengaturan › Google Sheet untuk melanjutkan sync realtime.';
  stopGoogleSheetPoller();
  broadcastRealtimeSync('google_sheet_status');
}

async function googleSheetsFetch(
  apiPath: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<Response> {
  const url = `https://sheets.googleapis.com/v4/${apiPath.replace(/^\/+/, '')}`;
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(url, { ...init, headers });
}

let serverGasSchemaStatus: GasSchemaStatus = createInitialGasSchemaStatus();

function getPublicGasSchemaStatus(): GasSchemaStatus | null {
  return getServerGasScriptUrl() ? serverGasSchemaStatus : null;
}

function recordGasSchemaFromResponse(data: unknown): GasSchemaStatus {
  const checked = evaluateGasSchemaCompatibility(
    data,
    formatWibDateTimeShort(new Date())
  );
  if (checked.checked) {
    const changed =
      !serverGasSchemaStatus.checked ||
      serverGasSchemaStatus.outdated !== checked.outdated ||
      serverGasSchemaStatus.remoteVersion !== checked.remoteVersion;
    serverGasSchemaStatus = checked;
    if (changed && realtimeSseClients.size > 0) {
      broadcastRealtimeSync('gas_schema_status');
    }
  }
  return checked;
}

async function ensurePackBuktiSheetTabs(
  spreadsheetId: string,
  accessToken: string
): Promise<{ title: string; existingTabs: Set<string> }> {
  const metaRes = await googleSheetsFetch(
    `spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`,
    accessToken
  );
  if (metaRes.status === 401) {
    throw Object.assign(new Error('Sesi Google kedaluwarsa. Silakan masuk ulang.'), {
      statusCode: 401,
    });
  }
  if (!metaRes.ok) {
    const errText = await metaRes.text().catch(() => '');
    throw Object.assign(
      new Error(
        `Tidak dapat membuka Google Sheet (${metaRes.status}). Pastikan akun Google Anda memiliki izin edit pada sheet tersebut.${errText ? '' : ''}`
      ),
      { statusCode: metaRes.status }
    );
  }
  const metaJson = (await metaRes.json()) as {
    properties?: { title?: string };
    sheets?: Array<{
      properties?: {
        sheetId?: number;
        title?: string;
        gridProperties?: { rowCount?: number; columnCount?: number };
      };
    }>;
  };
  const title = metaJson.properties?.title || 'Google Sheet PackBukti';
  const sheetPropsByTitle = new Map<
    string,
    { sheetId: number; columnCount: number }
  >();
  const existingTabs = new Set<string>();
  for (const s of metaJson.sheets || []) {
    const tabTitle = s.properties?.title || '';
    if (!tabTitle) continue;
    existingTabs.add(tabTitle);
    if (typeof s.properties?.sheetId === 'number') {
      sheetPropsByTitle.set(tabTitle, {
        sheetId: s.properties.sheetId,
        columnCount: s.properties.gridProperties?.columnCount ?? 0,
      });
    }
  }

  const batchRequests: Array<Record<string, unknown>> = [];
  const missingTabs = ALL_SYNCED_SHEET_TABS.filter((t) => !existingTabs.has(t));
  for (const tabTitle of missingTabs) {
    const minCols = Math.max(SHEET_HEADERS[tabTitle]?.length || 12, 12);
    batchRequests.push({
      addSheet: {
        properties: {
          title: tabTitle,
          gridProperties: { columnCount: minCols, frozenRowCount: 1 },
        },
      },
    });
  }

  for (const tabTitle of ALL_SYNCED_SHEET_TABS) {
    const info = sheetPropsByTitle.get(tabTitle);
    const requiredCols = SHEET_HEADERS[tabTitle]?.length || 0;
    if (info && requiredCols > 0 && info.columnCount < requiredCols) {
      batchRequests.push({
        updateSheetProperties: {
          properties: {
            sheetId: info.sheetId,
            gridProperties: { columnCount: requiredCols, frozenRowCount: 1 },
          },
          fields: 'gridProperties(columnCount,frozenRowCount)',
        },
      });
    }
    if (info && requiredCols > 0 && (tabTitle === SHEET_TABS.DATA_PACKING || info.columnCount < requiredCols)) {
      batchRequests.push({
        repeatCell: {
          range: {
            sheetId: info.sheetId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: requiredCols,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.059, green: 0.09, blue: 0.165 },
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                bold: true,
              },
            },
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat)',
        },
      });
    }
  }

  if (batchRequests.length > 0) {
    const addRes = await googleSheetsFetch(
      `spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          requests: batchRequests,
        }),
      }
    );
    if (addRes.status === 401) {
      throw Object.assign(new Error('Sesi Google kedaluwarsa. Silakan masuk ulang.'), {
        statusCode: 401,
      });
    }
    if (!addRes.ok) {
      throw Object.assign(
        new Error(`Gagal memperbarui struktur tab PackBukti di Google Sheet (${addRes.status}).`),
        { statusCode: addRes.status }
      );
    }
    const addJson = (await addRes.json().catch(() => null)) as {
      replies?: Array<{ addSheet?: { properties?: { sheetId?: number; title?: string } } }>;
    } | null;
    const styleNewTabsRequests: Array<Record<string, unknown>> = [];
    for (const rep of addJson?.replies || []) {
      const addedProps = rep.addSheet?.properties;
      if (addedProps && typeof addedProps.sheetId === 'number' && addedProps.title) {
        const reqCols = SHEET_HEADERS[addedProps.title]?.length || 9;
        styleNewTabsRequests.push({
          repeatCell: {
            range: {
              sheetId: addedProps.sheetId,
              startRowIndex: 0,
              endRowIndex: 1,
              startColumnIndex: 0,
              endColumnIndex: reqCols,
            },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.059, green: 0.09, blue: 0.165 },
                textFormat: {
                  foregroundColor: { red: 1, green: 1, blue: 1 },
                  bold: true,
                },
              },
            },
            fields: 'userEnteredFormat(backgroundColor,textFormat)',
          },
        });
      }
    }
    if (styleNewTabsRequests.length > 0) {
      await googleSheetsFetch(
        `spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
        accessToken,
        {
          method: 'POST',
          body: JSON.stringify({ requests: styleNewTabsRequests }),
        }
      ).catch(() => {});
    }
    for (const t of missingTabs) {
      existingTabs.add(t);
    }
  }

  return { title, existingTabs };
}

const SHEET_RANGES_FOR_SYNC = [
  `'${SHEET_TABS.DATA_PACKING}'!A:I`,
  `'${SHEET_TABS.DATA_PICKUP}'!A:I`,
  `'${SHEET_TABS.DATA_RETUR}'!A:K`,
  `'${SHEET_TABS.DAFTAR_PACKER}'!A:H`,
  `'${SHEET_TABS.DAFTAR_PERANGKAT}'!A:C`,
  `'${SHEET_TABS.POLA_NOMOR}'!A:F`,
  `'${SHEET_TABS.STATUS_PANDUAN}'!A:B`,
] as const;

async function pushAllTabsToGoogleSheet(
  spreadsheetId: string,
  accessToken: string
): Promise<void> {
  const canSafelyPushDaftarPacker =
    serverDaftarPacker.length > 0 &&
    serverDaftarPacker.every((p) => Boolean(normalizePin6Digits(p.pin)));
  const effectiveClearRanges = canSafelyPushDaftarPacker
    ? [...SHEET_RANGES_FOR_SYNC]
    : SHEET_RANGES_FOR_SYNC.filter(
        (r) => !r.startsWith(`'${SHEET_TABS.DAFTAR_PACKER}'!`)
      );

  // Bersihkan area lama lalu tulis data terbaru dengan RAW agar 0 di depan & angka 18 digit tetap utuh
  let clearRes = await googleSheetsFetch(
    `spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        ranges: effectiveClearRanges,
      }),
    }
  );
  if (clearRes.status === 400) {
    // Pastikan tab baru (seperti Data Pickup / Data Retur) dibuat di spreadsheet yang sudah pernah terhubung
    await ensurePackBuktiSheetTabs(spreadsheetId, accessToken);
    clearRes = await googleSheetsFetch(
      `spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          ranges: effectiveClearRanges,
        }),
      }
    );
  }
  if (clearRes.status === 401) {
    handleGoogleApiUnauthorized();
    throw Object.assign(new Error('Sesi Google kedaluwarsa.'), { statusCode: 401 });
  }
  if (!clearRes.ok) {
    throw Object.assign(
      new Error(`Gagal membersihkan range Google Sheet (${clearRes.status}).`),
      { statusCode: clearRes.status }
    );
  }

  const updateDataPayload: Array<{ range: string; values: string[][] }> = [
    {
      range: `'${SHEET_TABS.DATA_PACKING}'!A1`,
      values: serializePackingRowsToSheetValues(serverDataPackingRows),
    },
    {
      range: `'${SHEET_TABS.DATA_PICKUP}'!A1`,
      values: serializePickupRowsToSheetValues(serverPickupRecords),
    },
    {
      range: `'${SHEET_TABS.DATA_RETUR}'!A1`,
      values: serializeReturRowsToSheetValues(serverReturRecords),
    },
    ...(canSafelyPushDaftarPacker
      ? [
          {
            range: `'${SHEET_TABS.DAFTAR_PACKER}'!A1`,
            values: serializePackersToSheetValues(serverDaftarPacker),
          },
        ]
      : []),
    {
      range: `'${SHEET_TABS.DAFTAR_PERANGKAT}'!A1`,
      values: serializeDevicesToSheetValues(serverDaftarPerangkat),
    },
    {
      range: `'${SHEET_TABS.POLA_NOMOR}'!A1`,
      values: serializePolaToSheetValues(serverPolaNomorRows),
    },
    {
      range: `'${SHEET_TABS.STATUS_PANDUAN}'!A1`,
      values: serializeOnboardingToSheetValues(serverOnboardingCompleted),
    },
  ];

  const updateRes = await googleSheetsFetch(
    `spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: updateDataPayload,
      }),
    }
  );
  if (updateRes.status === 401) {
    handleGoogleApiUnauthorized();
    throw Object.assign(new Error('Sesi Google kedaluwarsa.'), { statusCode: 401 });
  }
  if (!updateRes.ok) {
    throw Object.assign(
      new Error(`Gagal menulis data ke Google Sheet (${updateRes.status}).`),
      { statusCode: updateRes.status }
    );
  }

  lastSyncedFingerprint = getCurrentServerFingerprint();
  serverGoogleSheetConfig.lastSyncedAt = formatWibDateTimeShort(new Date());
  serverGoogleSheetConfig.lastSyncDirection = 'push';
  serverGoogleSheetConfig.syncError = null;
  serverGoogleSheetConfig.tokenExpired = false;
  persistDbToDisk();
}

async function pullAllTabsFromGoogleSheet(
  spreadsheetId: string,
  accessToken: string,
  mode: 'initial_merge' | 'live_pull'
): Promise<boolean> {
  const query = SHEET_RANGES_FOR_SYNC.map(
    (r) => `ranges=${encodeURIComponent(r)}`
  ).join('&');
  let res = await googleSheetsFetch(
    `spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`,
    accessToken
  );
  if (res.status === 400) {
    await ensurePackBuktiSheetTabs(spreadsheetId, accessToken);
    res = await googleSheetsFetch(
      `spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`,
      accessToken
    );
  }
  if (res.status === 401) {
    handleGoogleApiUnauthorized();
    throw Object.assign(new Error('Sesi Google kedaluwarsa.'), { statusCode: 401 });
  }
  if (!res.ok) {
    throw Object.assign(
      new Error(`Gagal membaca Google Sheet (${res.status}).`),
      { statusCode: res.status }
    );
  }
  const data = (await res.json()) as {
    valueRanges?: Array<{ range?: string; values?: unknown[][] }>;
  };
  const ranges = data.valueRanges || [];
  const rawPacking = ranges[0]?.values;
  const rawPickup = ranges[1]?.values;
  const rawRetur = ranges[2]?.values;
  const rawPackers = ranges[3]?.values;
  const rawDevices = ranges[4]?.values;
  const rawPatterns = ranges[5]?.values;
  const rawOnboarding = ranges[6]?.values;

  const beforeFp = getCurrentServerFingerprint();

  const parsedPacking = parsePackingRowsFromSheetValues(rawPacking);
  const parsedPickup = parsePickupRowsFromSheetValues(rawPickup);
  const parsedRetur = parseReturRowsFromSheetValues(rawRetur);
  const parsedPackers = parsePackersFromSheetValues(rawPackers, serverDaftarPacker);
  const parsedDevices = parseDevicesFromSheetValues(rawDevices);
  const parsedPatterns = parsePolaFromSheetValues(rawPatterns);
  const parsedOnboarding = parseOnboardingFromSheetValues(rawOnboarding);

  if (mode === 'initial_merge') {
    const mergedPacking = mergePackingRowsInitial(
      parsedPacking,
      serverDataPackingRows
    );
    serverDataPackingRows.length = 0;
    serverDataPackingRows.push(...mergedPacking);

    const mergedPickup = mergePickupRowsInitial(parsedPickup, serverPickupRecords);
    serverPickupRecords.length = 0;
    serverPickupRecords.push(...mergedPickup);

    const mergedRetur = mergeReturRowsInitial(parsedRetur, serverReturRecords);
    serverReturRecords.length = 0;
    serverReturRecords.push(...(mergedRetur as ReturRecord[]));

    if (parsedPackers.length > 0) {
      const existingByLower = new Map(
        parsedPackers.map((p) => [p.nama.trim().toLowerCase(), p])
      );
      for (const localPacker of serverDaftarPacker) {
        const key = localPacker.nama.trim().toLowerCase();
        if (!existingByLower.has(key)) {
          parsedPackers.push(localPacker);
        }
      }
      serverDaftarPacker.length = 0;
      serverDaftarPacker.push(...parsedPackers);
    }

    if (parsedDevices.length > 0) {
      const devSet = new Set(
        parsedDevices.map((d) => d.namaPerangkat.trim().toLowerCase())
      );
      for (const d of serverDaftarPerangkat) {
        if (!devSet.has(d.namaPerangkat.trim().toLowerCase())) {
          parsedDevices.push(d);
        }
      }
      serverDaftarPerangkat.length = 0;
      serverDaftarPerangkat.push(...parsedDevices);
    }

    if (parsedPatterns.length > 0) {
      serverPolaNomorRows.length = 0;
      serverPolaNomorRows.push(...parsedPatterns);
    }

    for (const [k, v] of Object.entries(parsedOnboarding)) {
      if (v) serverOnboardingCompleted[k.toLowerCase()] = true;
    }
    for (const existingName of PRE_EXISTING_ONBOARDED_ACCOUNTS) {
      serverOnboardingCompleted[existingName] = true;
    }
  } else {
    // Live pull: jika tab di Google Sheet memiliki data, terapkan perubahan dari Sheet
    // tanpa menghapus linkVideo RichText ("Lihat video") atau data Pickup/Retur lokal saat tab baru masih hanya 1 baris header
    if (Array.isArray(rawPacking) && rawPacking.length >= 1) {
      if (parsedPacking.length > 0) {
        const existingByKey = new Map<string, ServerDataPackingRow>();
        for (const prevRow of serverDataPackingRows) {
          if (prevRow.nomorOrder) {
            existingByKey.set(`O:${prevRow.nomorOrder.toUpperCase()}`, prevRow);
          }
          if (prevRow.nomorResi) {
            existingByKey.set(`R:${prevRow.nomorResi.toUpperCase()}`, prevRow);
          }
        }
        const enrichedFromLocal = parsedPacking.map((sheetRow) => {
          const prev =
            (sheetRow.nomorOrder &&
              existingByKey.get(`O:${sheetRow.nomorOrder.toUpperCase()}`)) ||
            (sheetRow.nomorResi &&
              existingByKey.get(`R:${sheetRow.nomorResi.toUpperCase()}`)) ||
            null;
          if (!prev) return sheetRow;
          return {
            ...sheetRow,
            linkVideo: sheetRow.linkVideo || prev.linkVideo || '',
            jamPacking: sheetRow.jamPacking || prev.jamPacking || '',
            perangkat: sheetRow.perangkat || prev.perangkat || '',
            product: sheetRow.product || prev.product || '',
            ceklisProduk: sheetRow.ceklisProduk || prev.ceklisProduk || '',
          };
        });
        serverDataPackingRows.length = 0;
        serverDataPackingRows.push(...enrichedFromLocal);
      }
    }
    if (parsedPickup.length > 0) {
      const existingPickupByKey = new Map<string, ServerPickupRecord>();
      for (const prevP of serverPickupRecords) {
        if (prevP.nomorOrder) {
          existingPickupByKey.set(`O:${prevP.nomorOrder.toUpperCase()}`, prevP);
        }
        if (prevP.nomorResi) {
          existingPickupByKey.set(`R:${prevP.nomorResi.toUpperCase()}`, prevP);
        }
      }
      const enrichedPickups = parsedPickup.map((sheetP) => {
        const prev =
          (sheetP.nomorResi &&
            existingPickupByKey.get(`R:${sheetP.nomorResi.toUpperCase()}`)) ||
          (sheetP.nomorOrder &&
            existingPickupByKey.get(`O:${sheetP.nomorOrder.toUpperCase()}`)) ||
          null;
        return {
          ...sheetP,
          id: prev?.id || sheetP.id,
          jenisPickup: normalizePickupJenis(
            sheetP.jenisPickup,
            sheetP.nomorResi || prev?.nomorResi,
            sheetP.nomorOrder || prev?.nomorOrder
          ),
          sumber: resolveEffectiveOrderSource(
            sheetP.sumber || prev?.sumber,
            sheetP.nomorOrder || prev?.nomorOrder,
            sheetP.nomorResi || prev?.nomorResi
          ),
          videoUrl: sheetP.videoUrl || prev?.videoUrl || undefined,
          fileName: sheetP.fileName || prev?.fileName,
          durasiDetik: sheetP.durasiDetik || prev?.durasiDetik,
          durasiFormatted: sheetP.durasiFormatted || prev?.durasiFormatted,
          dateFolder: prev?.dateFolder,
          orderFolderName: prev?.orderFolderName,
        };
      });
      serverPickupRecords.length = 0;
      serverPickupRecords.push(...enrichedPickups);
    }
    if (parsedRetur.length > 0) {
      const existingReturByKey = new Map<string, ReturRecord>();
      for (const prevR of serverReturRecords) {
        if (prevR.nomorOrder) {
          existingReturByKey.set(`O:${prevR.nomorOrder.toUpperCase()}`, prevR);
        }
        if (prevR.nomorResi) {
          existingReturByKey.set(`R:${prevR.nomorResi.toUpperCase()}`, prevR);
        }
      }
      const enrichedReturs = parsedRetur.map((sheetR) => {
        const prev =
          (sheetR.nomorOrder &&
            existingReturByKey.get(`O:${sheetR.nomorOrder.toUpperCase()}`)) ||
          (sheetR.nomorResi &&
            existingReturByKey.get(`R:${sheetR.nomorResi.toUpperCase()}`)) ||
          null;
        return {
          ...sheetR,
          id: prev?.id || sheetR.id,
          sumber: resolveEffectiveOrderSource(
            sheetR.sumber || prev?.sumber,
            sheetR.nomorOrder || prev?.nomorOrder,
            sheetR.nomorResi || prev?.nomorResi
          ),
          photos:
            sheetR.photos && sheetR.photos.length > 0
              ? sheetR.photos
              : prev?.photos || [],
          videoUrl: sheetR.videoUrl || prev?.videoUrl || '',
          videoFileName: sheetR.videoFileName || prev?.videoFileName || '',
          videoDurationSeconds:
            sheetR.videoDurationSeconds || prev?.videoDurationSeconds || 0,
        };
      });
      serverReturRecords.length = 0;
      serverReturRecords.push(...(enrichedReturs as ReturRecord[]));
    }
    if (parsedPackers.length > 0) {
      serverDaftarPacker.length = 0;
      serverDaftarPacker.push(...parsedPackers);
    }
    if (parsedDevices.length > 0) {
      serverDaftarPerangkat.length = 0;
      serverDaftarPerangkat.push(...parsedDevices);
    }
    if (parsedPatterns.length > 0) {
      serverPolaNomorRows.length = 0;
      serverPolaNomorRows.push(...parsedPatterns);
    }
    if (Array.isArray(rawOnboarding) && rawOnboarding.length >= 1) {
      for (const key of Object.keys(serverOnboardingCompleted)) {
        delete serverOnboardingCompleted[key];
      }
      for (const [k, v] of Object.entries(parsedOnboarding)) {
        if (v) serverOnboardingCompleted[k.toLowerCase()] = true;
      }
      for (const existingName of PRE_EXISTING_ONBOARDED_ACCOUNTS) {
        serverOnboardingCompleted[existingName] = true;
      }
    }
  }

  const afterFp = getCurrentServerFingerprint();
  lastSyncedFingerprint = afterFp;
  serverGoogleSheetConfig.lastSyncedAt = formatWibDateTimeShort(new Date());
  serverGoogleSheetConfig.lastSyncDirection =
    mode === 'initial_merge' ? 'both' : 'pull';
  serverGoogleSheetConfig.syncError = null;
  serverGoogleSheetConfig.tokenExpired = false;
  persistDbToDisk();

  return beforeFp !== afterFp;
}

function schedulePushToGoogleSheet(): void {
  if (
    !serverGoogleSheetConfig.connected ||
    !serverGoogleSheetConfig.spreadsheetId ||
    !activeGoogleAccessToken ||
    serverGoogleSheetConfig.tokenExpired
  ) {
    return;
  }
  if (sheetPushDebounceTimer) {
    clearTimeout(sheetPushDebounceTimer);
  }
  sheetPushDebounceTimer = setTimeout(async () => {
    sheetPushDebounceTimer = null;
    if (
      !serverGoogleSheetConfig.connected ||
      !activeGoogleAccessToken ||
      serverGoogleSheetConfig.tokenExpired
    ) {
      return;
    }
    if (isSheetSyncInProgress) {
      // Jangan pernah membuang antrean push bila poller sedang berjalan; jadwalkan ulang
      schedulePushToGoogleSheet();
      return;
    }
    const currentFp = getCurrentServerFingerprint();
    if (currentFp === lastSyncedFingerprint) return;

    isSheetSyncInProgress = true;
    try {
      await pushAllTabsToGoogleSheet(
        serverGoogleSheetConfig.spreadsheetId,
        activeGoogleAccessToken
      );
      broadcastRealtimeSync('google_sheet_status');
    } catch (err) {
      if ((err as { statusCode?: number })?.statusCode !== 401) {
        serverGoogleSheetConfig.syncError =
          err instanceof Error
            ? err.message
            : 'Gagal mengirim pembaruan ke Google Sheet.';
        broadcastRealtimeSync('google_sheet_status');
      }
    } finally {
      isSheetSyncInProgress = false;
    }
  }, 600);
}

async function flushPushToGoogleSheetNow(): Promise<{
  synced: boolean;
  reason?: 'not_connected' | 'token_expired' | 'in_progress' | 'error';
  error?: string;
}> {
  if (!serverGoogleSheetConfig.connected || !serverGoogleSheetConfig.spreadsheetId) {
    return { synced: false, reason: 'not_connected' };
  }
  if (!activeGoogleAccessToken || serverGoogleSheetConfig.tokenExpired) {
    return {
      synced: false,
      reason: 'token_expired',
      error:
        'Sesi Google Sheet telah berakhir. Buka Pengaturan › Google Sheet lalu masuk ulang dengan Google agar perubahan tersimpan ke Spreadsheet.',
    };
  }
  if (sheetPushDebounceTimer) {
    clearTimeout(sheetPushDebounceTimer);
    sheetPushDebounceTimer = null;
  }
  // Tunggu sebentar bila poller sedang berjalan agar perubahan admin tidak ditimpa balik
  for (let wait = 0; wait < 20 && isSheetSyncInProgress; wait++) {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (isSheetSyncInProgress) {
    schedulePushToGoogleSheet();
    return { synced: false, reason: 'in_progress', error: 'Sinkronisasi Google Sheet sedang sibuk.' };
  }
  isSheetSyncInProgress = true;
  try {
    await pushAllTabsToGoogleSheet(
      serverGoogleSheetConfig.spreadsheetId,
      activeGoogleAccessToken
    );
    broadcastRealtimeSync('google_sheet_status');
    return { synced: true };
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? err.message
        : 'Gagal mengirim pembaruan ke Google Sheet.';
    if ((err as { statusCode?: number })?.statusCode === 401) {
      return { synced: false, reason: 'token_expired', error: errMsg };
    }
    serverGoogleSheetConfig.syncError = errMsg;
    broadcastRealtimeSync('google_sheet_status');
    return { synced: false, reason: 'error', error: errMsg };
  } finally {
    isSheetSyncInProgress = false;
  }
}

function startGoogleSheetPoller(): void {
  stopGoogleSheetPoller();
  if (
    !serverGoogleSheetConfig.connected ||
    !serverGoogleSheetConfig.spreadsheetId ||
    !activeGoogleAccessToken
  ) {
    return;
  }
  sheetPollIntervalTimer = setInterval(async () => {
    if (
      isSheetSyncInProgress ||
      sheetPushDebounceTimer !== null ||
      !serverGoogleSheetConfig.connected ||
      !activeGoogleAccessToken
    ) {
      return;
    }
    isSheetSyncInProgress = true;
    try {
      const changed = await pullAllTabsFromGoogleSheet(
        serverGoogleSheetConfig.spreadsheetId,
        activeGoogleAccessToken,
        'live_pull'
      );
      if (changed) {
        broadcastRealtimeSync('google_sheet_pull');
      }
    } catch (err) {
      if ((err as { statusCode?: number })?.statusCode !== 401) {
        serverGoogleSheetConfig.syncError =
          err instanceof Error
            ? err.message
            : 'Gagal menarik pembaruan dari Google Sheet.';
      }
    } finally {
      isSheetSyncInProgress = false;
    }
  }, 5000);
}

function loadPersistedDb(): void {
  try {
    if (!fs.existsSync(PERSISTENT_DB_PATH)) return;
    const raw = fs.readFileSync(PERSISTENT_DB_PATH, 'utf-8');
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.orders) && parsed.orders.length > 0) {
      const seedSnapshotByKey = new Map<string, ServerDataPackingRow>();
      for (const seed of serverDataPackingRows) {
        if (seed.nomorOrder) {
          seedSnapshotByKey.set(`o:${seed.nomorOrder.trim().toLowerCase()}`, seed);
        }
        if (seed.nomorResi) {
          seedSnapshotByKey.set(`r:${seed.nomorResi.trim().toLowerCase()}`, seed);
        }
      }
      serverDataPackingRows.length = 0;
      for (const r of parsed.orders) {
        const nomorOrder = String(r.nomorOrder ?? '').trim();
        const nomorResi = String(r.nomorResi ?? '').trim();
        const seedMatch =
          (nomorOrder && seedSnapshotByKey.get(`o:${nomorOrder.toLowerCase()}`)) ||
          (nomorResi && seedSnapshotByKey.get(`r:${nomorResi.toLowerCase()}`)) ||
          undefined;
        serverDataPackingRows.push({
          nomorOrder,
          nomorResi,
          namaPacker: String(r.namaPacker ?? '').trim(),
          tanggalPacking: String(r.tanggalPacking ?? '').trim(),
          jamPacking: String(r.jamPacking ?? '').trim(),
          linkVideo: String(r.linkVideo ?? '').trim(),
          perangkat: String(r.perangkat ?? '').trim(),
          product: String(r.product ?? '').trim() || seedMatch?.product || '',
          ceklisProduk:
            String(r.ceklisProduk ?? '').trim() || seedMatch?.ceklisProduk || '',
          sumber: resolveEffectiveOrderSource(r.sumber, nomorOrder, nomorResi),
        });
      }
    }
    if (Array.isArray(parsed.pickups)) {
      serverPickupRecords.length = 0;
      for (const p of parsed.pickups) {
        serverPickupRecords.push({
          ...p,
          jenisPickup: normalizePickupJenis(
            p.jenisPickup,
            p.nomorResi,
            p.nomorOrder
          ),
          sumber: resolveEffectiveOrderSource(p.sumber, p.nomorOrder, p.nomorResi),
        });
      }
    }
    if (Array.isArray(parsed.returs)) {
      serverReturRecords.length = 0;
      for (const r of parsed.returs) {
        if (!r || (!r.nomorOrder && !r.nomorResi)) continue;
        serverReturRecords.push({
          ...r,
          photos: Array.isArray(r.photos) ? r.photos : [],
          sumber: resolveEffectiveOrderSource(r.sumber, r.nomorOrder, r.nomorResi),
        });
      }
    }
    if (Array.isArray(parsed.devices) && parsed.devices.length > 0) {
      serverDaftarPerangkat.length = 0;
      serverDaftarPerangkat.push(...parsed.devices);
    }
    if (Array.isArray(parsed.packers) && parsed.packers.length > 0) {
      serverDaftarPacker.length = 0;
      serverDaftarPacker.push(...parsed.packers);
    }
    if (parsed.onboardingCompleted && typeof parsed.onboardingCompleted === 'object') {
      for (const [k, v] of Object.entries(parsed.onboardingCompleted)) {
        if (v) serverOnboardingCompleted[k.toLowerCase()] = true;
      }
    }
    for (const existingName of PRE_EXISTING_ONBOARDED_ACCOUNTS) {
      serverOnboardingCompleted[existingName] = true;
    }
    if (parsed.googleSheet && typeof parsed.googleSheet === 'object') {
      const gs = parsed.googleSheet;
      const validId = extractSpreadsheetId(String(gs.spreadsheetId || ''));
      if (gs.connected && validId) {
        serverGoogleSheetConfig.connected = true;
        serverGoogleSheetConfig.spreadsheetId = validId;
        serverGoogleSheetConfig.spreadsheetTitle = String(
          gs.spreadsheetTitle || 'Google Sheet PackBukti'
        );
        serverGoogleSheetConfig.spreadsheetUrl = buildSpreadsheetUrl(validId);
        serverGoogleSheetConfig.connectedByEmail = String(
          gs.connectedByEmail || ''
        );
        serverGoogleSheetConfig.lastSyncedAt =
          typeof gs.lastSyncedAt === 'string' ? gs.lastSyncedAt : null;
        serverGoogleSheetConfig.tokenExpired = true; // Token tidak disimpan di disk; perlu masuk ulang saat restart server
      }
    }
    if (parsed.driveFolder && typeof parsed.driveFolder === 'object') {
      const df = parsed.driveFolder;
      const savedName = String(df.driveRootFolderName || '').trim();
      const savedId = extractGoogleDriveFolderId(String(df.driveRootFolderId || ''));
      if (savedName) {
        serverDriveFolderConfig.driveRootFolderName = savedName;
      }
      if (!ENV_DRIVE_FOLDER_ID && savedId) {
        serverDriveFolderConfig.driveRootFolderId = savedId;
        serverDriveFolderConfig.source = 'saved';
      }
    }
    if (parsed.pancake && typeof parsed.pancake === 'object') {
      const pk = parsed.pancake;
      const envKey = String(process.env.PANCAKE_API_KEY || '').trim();
      const envShop = String(process.env.PANCAKE_SHOP_ID || '').trim();
      const savedShopId = String(pk.shopId || '').trim();
      const decryptedKey =
        typeof pk.encryptedApiKey === 'string'
          ? decryptSecretAtRest(pk.encryptedApiKey)
          : '';
      if (!envShop && savedShopId) {
        serverPancakeConfig.shopId = savedShopId;
        serverPancakeConfig.shopName =
          String(pk.shopName || '').trim() || `Shop ${savedShopId}`;
      }
      if (!envKey && decryptedKey) {
        activePancakeApiKey = decryptedKey;
      }
      if (typeof pk.autoLookupOnScan === 'boolean') {
        serverPancakeConfig.autoLookupOnScan = pk.autoLookupOnScan;
      }
      if (typeof pk.lastSyncedAt === 'string') {
        serverPancakeConfig.lastSyncedAt = pk.lastSyncedAt;
      }
      if (typeof pk.syncedOrdersCount === 'number' && Number.isFinite(pk.syncedOrdersCount)) {
        serverPancakeConfig.syncedOrdersCount = pk.syncedOrdersCount;
      }
      const effectiveKey = activePancakeApiKey || envKey;
      const effectiveShop = serverPancakeConfig.shopId || envShop;
      if (pk.connected && effectiveShop && effectiveKey) {
        serverPancakeConfig.connected = true;
      }
    }
    if (Array.isArray(parsed.sessions)) {
      const now = Date.now();
      for (const s of parsed.sessions) {
        if (s && typeof s.token === 'string' && typeof s.expiresAtMs === 'number' && s.expiresAtMs > now) {
          serverSessionMap.set(s.token, {
            token: s.token,
            nama: String(s.nama ?? '').trim(),
            peran: s.peran === 'Admin' ? 'Admin' : 'Packer',
            expiresAtMs: s.expiresAtMs,
            gasToken: typeof s.gasToken === 'string' && s.gasToken.trim() ? s.gasToken.trim() : undefined,
          });
        }
      }
    }
  } catch {
    // Gunakan data bawaan jika file belum ada atau rusak
  }
}

function persistDbToDisk(): void {
  try {
    const now = Date.now();
    const activeSessions = Array.from(serverSessionMap.values()).filter(
      (s) => s.expiresAtMs > now
    );
    const payload = {
      updatedAt: now,
      orders: serverDataPackingRows,
      pickups: serverPickupRecords,
      returs: serverReturRecords,
      devices: serverDaftarPerangkat,
      packers: serverDaftarPacker,
      onboardingCompleted: serverOnboardingCompleted,
      googleSheet: {
        connected: serverGoogleSheetConfig.connected,
        spreadsheetId: serverGoogleSheetConfig.spreadsheetId,
        spreadsheetTitle: serverGoogleSheetConfig.spreadsheetTitle,
        spreadsheetUrl: serverGoogleSheetConfig.spreadsheetUrl,
        connectedByEmail: serverGoogleSheetConfig.connectedByEmail,
        lastSyncedAt: serverGoogleSheetConfig.lastSyncedAt,
      },
      driveFolder: {
        driveRootFolderName: serverDriveFolderConfig.driveRootFolderName,
        driveRootFolderId: serverDriveFolderConfig.driveRootFolderId,
      },
      pancake: {
        connected: serverPancakeConfig.connected,
        shopId: serverPancakeConfig.shopId,
        shopName: serverPancakeConfig.shopName,
        autoLookupOnScan: serverPancakeConfig.autoLookupOnScan,
        lastSyncedAt: serverPancakeConfig.lastSyncedAt,
        syncedOrdersCount: serverPancakeConfig.syncedOrdersCount,
        encryptedApiKey: activePancakeApiKey
          ? encryptSecretAtRest(activePancakeApiKey)
          : '',
      },
      sessions: activeSessions,
    };
    fs.writeFileSync(PERSISTENT_DB_PATH, JSON.stringify(payload), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch {
    // ignore disk errors
  }
}

loadPersistedDb();

// Daftar klien SSE realtime aktif untuk sinkronisasi otomatis lintas perangkat/tab
interface RealtimeSseClient {
  res: express.Response;
  session: ActiveServerSession;
}
const realtimeSseClients = new Set<RealtimeSseClient>();

function buildRealtimeSnapshotForSession(
  session: ActiveServerSession,
  reason: string
) {
  const visibleOrders = filterServerOrdersBySession(
    serverDataPackingRows,
    session
  );
  const activePackers = serverDaftarPacker
    .filter((p) => p.status === 'Aktif')
    .map((p) => p.nama)
    .sort((a, b) => a.localeCompare(b, 'id'));
  return {
    type: 'sync',
    reason,
    timestampMs: Date.now(),
    orders: visibleOrders,
    pickups: serverPickupRecords,
    returs: serverReturRecords,
    devices: serverDaftarPerangkat,
    packers: activePackers,
    onboardingCompleted: Boolean(
      serverOnboardingCompleted[session.nama.trim().toLowerCase()]
    ),
    googleSheet: getPublicGoogleSheetConfig(),
    gasSchemaStatus: getPublicGasSchemaStatus(),
  };
}

function broadcastRealtimeSync(reason: string): void {
  persistDbToDisk();
  if (
    reason !== 'google_sheet_pull' &&
    reason !== 'google_sheet_status' &&
    reason !== 'init'
  ) {
    schedulePushToGoogleSheet();
  }
  for (const client of Array.from(realtimeSseClients)) {
    try {
      const payload = buildRealtimeSnapshotForSession(client.session, reason);
      client.res.write(`event: sync\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      realtimeSseClients.delete(client);
    }
  }
}

// Simulated LockService mutex
let writeLockPromise: Promise<void> = Promise.resolve();

function withServerScriptLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = writeLockPromise.then(() => fn());
  writeLockPromise = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

const MAX_PIN_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000; // 15 menit sesuai A3

function getWibDateAndTime(targetDate?: Date): {
  tanggalYMD: string;
  tanggalDDMMYYYY: string;
  jamHHMM: string;
  waktuLogKejadian: string;
} {
  const now = targetDate || new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  const tanggalDDMMYYYY = `${map.day}/${map.month}/${map.year}`;
  const jamHHMM = `${hour}:${map.minute}`;
  return {
    tanggalYMD: `${map.year}-${map.month}-${map.day}`,
    tanggalDDMMYYYY,
    jamHHMM,
    waktuLogKejadian: `${tanggalDDMMYYYY} ${jamHHMM}`,
  };
}

function recordLoginLog(
  namaPacker: string,
  peran: 'Admin' | 'Packer',
  hasil: 'Berhasil' | 'PIN salah' | 'Terkunci'
) {
  const { tanggalDDMMYYYY, jamHHMM } = getWibDateAndTime();
  serverLoginLogs.unshift({
    tanggal: tanggalDDMMYYYY,
    jam: jamHHMM,
    namaPacker,
    peran,
    hasil,
  });
}

function extractRequestToken(req: express.Request): string {
  const explicitPackbuktiToken = req.headers['x-packbukti-token'];
  if (typeof explicitPackbuktiToken === 'string' && explicitPackbuktiToken.trim()) {
    return explicitPackbuktiToken.trim();
  }
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const headerToken = req.headers['x-session-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  if (req.body && typeof req.body.token === 'string' && req.body.token.trim()) {
    return req.body.token.trim();
  }
  return '';
}

function extractGoogleBearerToken(req: express.Request): string {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

/**
 * Verifikasi Token Sesi & Peran di Server:
 * - Jika `requireAdmin === true`, hanya sesi dengan `peran === 'Admin'` yang diizinkan.
 * - Jika tidak ada token atau token milik Packer, server menolak dengan HTTP 403 `{ status: 'forbidden', message: 'Akses khusus admin' }`.
 */
function verifyRequestToken(
  req: express.Request,
  requireAdmin: boolean
):
  | { valid: true; session: ActiveServerSession }
  | { valid: false; status: number; body: { status: string; message: string } } {
  const token = extractRequestToken(req);
  if (!token) {
    return {
      valid: false,
      status: 403,
      body: {
        status: 'forbidden',
        message: requireAdmin ? 'Akses khusus admin' : 'Token sesi diperlukan. Silakan login.',
      },
    };
  }

  let session = serverSessionMap.get(token);
  if (!session) {
    const signedResult = verifyPackbuktiSessionToken(token, SERVER_SESSION_SECRET);
    if (signedResult.valid) {
      const matchedEntry = serverDaftarPacker.find(
        (p) =>
          p.nama.toLowerCase() === signedResult.payload.nama.toLowerCase() &&
          p.status === 'Aktif'
      );
      if (matchedEntry) {
        session = {
          token,
          nama: matchedEntry.nama,
          peran: normalizeRole(matchedEntry.peran),
          expiresAtMs: signedResult.payload.expiresAtMs,
        };
        serverSessionMap.set(token, session);
      }
    } else if (signedResult.reason === 'expired') {
      return {
        valid: false,
        status: 401,
        body: {
          status: 'unauthorized',
          message: 'Sesi telah berakhir (maksimal 12 jam). Silakan login ulang.',
        },
      };
    }
  }

  if (!session) {
    return {
      valid: false,
      status: 401,
      body: {
        status: 'unauthorized',
        message: 'Sesi tidak valid atau sudah berakhir. Silakan login ulang.',
      },
    };
  }

  if (session.expiresAtMs <= Date.now()) {
    serverSessionMap.delete(token);
    return {
      valid: false,
      status: 401,
      body: {
        status: 'unauthorized',
        message: 'Sesi telah berakhir (maksimal 12 jam). Silakan login ulang.',
      },
    };
  }

  // Pastikan akun masih terdaftar & aktif, serta gunakan peran terkini di serverDaftarPacker
  const activeEntry = serverDaftarPacker.find(
    (p) => p.nama.toLowerCase() === session!.nama.toLowerCase()
  );
  if (!activeEntry) {
    serverSessionMap.delete(token);
    return {
      valid: false,
      status: 403,
      body: {
        status: 'forbidden',
        message: 'Akun sudah dihapus atau tidak terdaftar. Silakan login ulang.',
      },
    };
  }
  if (activeEntry.status !== 'Aktif') {
    serverSessionMap.delete(token);
    return {
      valid: false,
      status: 403,
      body: {
        status: 'forbidden',
        message: 'Akun packer sudah dinonaktifkan. Silakan login ulang.',
      },
    };
  }
  session.peran = normalizeRole(activeEntry.peran);
  session.nama = activeEntry.nama;

  if (requireAdmin && session.peran !== 'Admin') {
    return {
      valid: false,
      status: 403,
      body: {
        status: 'forbidden',
        message: 'Akses khusus admin',
      },
    };
  }

  return { valid: true, session };
}

function isExternalHttpUrl(url: string): boolean {
  return isExternalGasUrl(url);
}

function getServerGasScriptUrl(requestedUrl?: unknown): string {
  return resolveEffectiveGasScriptUrl(requestedUrl, [
    process.env.VITE_GOOGLE_SCRIPT_URL,
    process.env.GOOGLE_SCRIPT_URL,
    process.env.GAS_WEBAPP_URL,
  ]);
}

type GasAdminCallResult =
  | GasAdminClassifiedResult
  | { kind: 'network_error'; message: string; data: null };

/**
 * Mengirim aksi Admin ke Google Apps Script Web App dengan:
 * 1. Klasifikasi ketat via `classifyGasAdminResult` (tidak pernah menganggap `forbidden`/`error`/HTML sebagai sukses).
 * 2. Auto-reauth sekali bila GAS menolak token dengan `forbidden` (mis. token berasal dari sesi lokal server atau
 *    token GAS di PropertiesService kedaluwarsa) selama Admin aktif tersebut memiliki PIN tervalidasi di server.
 */
async function callGasAdminActionWithAutoReauth(
  effectiveScriptUrl: string,
  session: ActiveServerSession,
  payload: Record<string, unknown>,
  timeoutMs = 25_000
): Promise<GasAdminCallResult> {
  const sendOnce = async (tokenToUse: string): Promise<GasAdminCallResult> => {
    try {
      const gasResp = await fetch(effectiveScriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          ...payload,
          token: tokenToUse,
        }),
      });
      const gasText = await gasResp.text();
      const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
      return classifyGasAdminResult(parsed);
    } catch {
      return {
        kind: 'network_error',
        message: 'Gagal terhubung ke Google Sheet. Periksa koneksi internet lalu coba lagi.',
        data: null,
      };
    }
  };

  const primaryToken = session.gasToken || session.token;
  const firstResult = await sendOnce(primaryToken);
  if (firstResult.kind !== 'forbidden') {
    return firstResult;
  }

  // Sesi Admin di server Express valid, namun token belum dikenal / sudah kedaluwarsa di GAS PropertiesService.
  // Coba segarkan token GAS secara otomatis menggunakan akun Admin yang sama jika PIN lokal tersedia.
  const adminEntry = serverDaftarPacker.find(
    (p) =>
      p.nama.replace(/\s+/g, ' ').trim().toLowerCase() ===
        session.nama.replace(/\s+/g, ' ').trim().toLowerCase() &&
      p.status === 'Aktif' &&
      normalizeRole(p.peran) === 'Admin'
  );
  const adminPin = adminEntry ? normalizePin6Digits(adminEntry.pin) : '';
  if (!adminEntry || !adminPin) {
    return firstResult;
  }

  try {
    const loginResp = await fetch(effectiveScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        action: 'verifyPin',
        nama: adminEntry.nama,
        pin: adminPin,
      }),
    });
    const loginText = await loginResp.text();
    const loginParsed = parseGasResponseJson(loginText, loginResp.ok, loginResp.status);
    if (
      loginParsed.ok &&
      loginParsed.data &&
      loginParsed.data.success === true &&
      typeof loginParsed.data.token === 'string' &&
      loginParsed.data.token.trim()
    ) {
      const refreshedGasToken = loginParsed.data.token.trim();
      session.gasToken = refreshedGasToken;
      persistDbToDisk();
      return await sendOnce(refreshedGasToken);
    }
  } catch {
    // Kembalikan hasil forbidden pertama jika auto-reauth gagal
  }

  return firstResult;
}

function upsertServerDataPackingRow(params: {
  nomorOrder?: unknown;
  nomorResi?: unknown;
  scannedCode?: unknown;
  namaPacker?: unknown;
  tanggalPacking?: unknown;
  jamPacking?: unknown;
  linkVideo?: unknown;
  perangkat?: unknown;
  product?: unknown;
  ceklisProduk?: unknown;
  isManualInput?: boolean;
  preserveExistingLinkIfEmpty?: boolean;
}): { matchedCount: number; appendedNewRow: boolean; oldLinksFound: string[] } {
  const targetOrderRaw = cleanColumnNumber(params.nomorOrder);
  const targetOrdersList = targetOrderRaw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const targetResiClean = cleanColumnNumber(params.nomorResi);
  const targetResi = targetResiClean.toLowerCase();
  const targetScan = cleanColumnNumber(params.scannedCode).toLowerCase();
  const packerStarted = String(params.namaPacker || '').trim();
  const perangkatStarted = String(params.perangkat ?? '').trim();
  const { tanggalDDMMYYYY, jamHHMM } = getWibDateAndTime();
  const tanggalStarted = String(params.tanggalPacking || tanggalDDMMYYYY).trim();
  const jamStarted = normalizeServerTimeHHMM(params.jamPacking) || jamHHMM;
  const incomingLink = String(params.linkVideo || '').trim();
  const incomingProduct = String(params.product || '').trim();
  const incomingChecklist = String(params.ceklisProduk || '').trim();

  let matchedCount = 0;
  const oldLinksFound: string[] = [];

  for (const row of serverDataPackingRows) {
    const rowOrder = row.nomorOrder.trim().toLowerCase();
    const rowResi = row.nomorResi.trim().toLowerCase();
    const isMatch =
      (targetOrdersList.length > 0 &&
        (targetOrdersList.includes(rowOrder) || targetOrdersList.includes(rowResi))) ||
      (targetResi && (rowResi === targetResi || rowOrder === targetResi)) ||
      (!params.isManualInput &&
        targetScan &&
        (rowOrder === targetScan || rowResi === targetScan));

    if (isMatch) {
      if (row.linkVideo && !oldLinksFound.includes(row.linkVideo)) {
        oldLinksFound.push(row.linkVideo);
      }
      if (!row.nomorOrder && targetOrdersList.length === 1) {
        row.nomorOrder = targetOrderRaw;
      }
      if (!row.nomorResi && targetResiClean) {
        row.nomorResi = targetResiClean;
      }
      if (packerStarted) row.namaPacker = packerStarted;
      if (tanggalStarted) row.tanggalPacking = tanggalStarted;
      if (jamStarted) row.jamPacking = jamStarted;
      if (incomingLink || !params.preserveExistingLinkIfEmpty) {
        if (incomingLink) {
          row.linkVideo = incomingLink;
        }
      }
      if (perangkatStarted) row.perangkat = perangkatStarted;
      if (incomingProduct) row.product = incomingProduct;
      if (incomingChecklist) row.ceklisProduk = incomingChecklist;
      row.sumber = detectOrderSource(row.nomorOrder, row.nomorResi);
      matchedCount++;
    }
  }

  let appendedNewRow = false;
  if (matchedCount === 0 && (targetOrderRaw || targetResiClean)) {
    serverDataPackingRows.push({
      nomorOrder: targetOrderRaw,
      nomorResi: targetResiClean,
      namaPacker: packerStarted,
      tanggalPacking: tanggalStarted,
      jamPacking: jamStarted,
      linkVideo: incomingLink,
      perangkat: perangkatStarted,
      product: incomingProduct,
      ceklisProduk: incomingChecklist,
      sumber: detectOrderSource(targetOrderRaw, targetResiClean),
    });
    matchedCount = 1;
    appendedNewRow = true;
  }

  return { matchedCount, appendedNewRow, oldLinksFound };
}

function cleanColumnNumber(raw: unknown): string {
  const val = String(raw ?? '').trim();
  return val === '-' ? '' : val;
}

function normalizeServerTimeHHMM(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed === '-') return '';
  const m = trimmed.match(/^(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?$/);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return '';
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function getSafePackerRolesList() {
  const now = Date.now();
  // KEAMANAN WAJIB: Field `pin` TIDAK PERNAH disertakan dalam daftar anggota
  return serverDaftarPacker.map((p) => {
    if (p.lockedUntilMs > 0 && p.lockedUntilMs <= now) {
      p.gagalBerturut = 0;
      p.terkunciSampai = '';
      p.lockedUntilMs = 0;
    }
    return {
      nama: p.nama,
      peran: p.peran,
      normalizedPeran: normalizeRole(p.peran),
      status: p.status,
      tanggalDitambahkan: p.tanggalDitambahkan,
      gagalBerturut: p.gagalBerturut,
      terkunciSampai: p.terkunciSampai,
      isLocked: p.lockedUntilMs > now,
    };
  });
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '50mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'PackBukti Backend Proxy' });
  });

  app.get('/api/config', (_req, res) => {
    const externalUrl = getServerGasScriptUrl();
    res.json({
      status: 'ok',
      hasExternalGas: Boolean(externalUrl),
      scriptUrl: externalUrl || '/api/gas-webapp',
      expectedGasSchemaVersion: EXPECTED_GAS_SCHEMA_VERSION,
      gasSchemaStatus: getPublicGasSchemaStatus(),
    });
  });

  /**
   * Endpoint bawaan untuk URL Google Apps Script tertanam (`/api/gas-webapp`)
   */
  app.get('/api/gas-webapp', (req, res) => {
    const action = String(req.query.action || '').trim();
    if (action === 'getPolaNomor') {
      return res.json({
        status: 'ok',
        patterns: serverPolaNomorRows,
        total: serverPolaNomorRows.length,
      });
    }
    if (action === 'getDevices' || action === 'getDaftarPerangkat') {
      const activeDevices = serverDaftarPerangkat
        .filter((d) => d.aktif === 'Ya')
        .map((d) => d.namaPerangkat);
      return res.json({
        status: 'ok',
        devices: serverDaftarPerangkat,
        activeDevices,
      });
    }
    if (action === 'getDataPacking' || action === 'getOrders') {
      const auth = verifyRequestToken(req, false);
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      const visibleOrders = filterServerOrdersBySession(
        serverDataPackingRows,
        auth.session
      );
      return res.json({
        status: 'ok',
        role: auth.session.peran,
        orders: visibleOrders,
        total: visibleOrders.length,
        patterns: serverPolaNomorRows,
        devices: serverDaftarPerangkat,
      });
    }
    if (action === 'exportDataPacking') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      return res.json({
        status: 'ok',
        orders: serverDataPackingRows,
        total: serverDataPackingRows.length,
      });
    }
    if (action === 'getLogKejadian' || action === 'exportLogKejadian') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      return res.json({
        status: 'ok',
        logs: serverLogKejadian,
      });
    }
    if (action === 'adminGetPackerRoles') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      return res.json({
        status: 'ok',
        packers: getSafePackerRolesList(),
      });
    }
    return res.json({
      status: 'ok',
      service: 'PackBukti Embedded Google Apps Script Web App',
    });
  });

  app.post('/api/gas-webapp', (req, res) => {
    const { action } = req.body || {};
    if (action === 'testConnection') {
      return res.json({
        status: 'ok',
        schemaVersion: EXPECTED_GAS_SCHEMA_VERSION,
        packingColumns: 9,
        tabs: [...ALL_SYNCED_SHEET_TABS],
        message:
          'Koneksi ke Google Sheet (Data Packing 9 Kolom, Data Pickup 9 Kolom, Data Retur 11 Kolom, Daftar Perangkat 3 Kolom, Pola Nomor 6 Kolom, Daftar Packer 8 Kolom, Log Login, Log Kejadian) & Google Drive berhasil!',
      });
    }
    if (action === 'getPolaNomor') {
      return res.json({
        status: 'ok',
        patterns: serverPolaNomorRows,
        total: serverPolaNomorRows.length,
      });
    }
    if (action === 'getDevices' || action === 'getDaftarPerangkat') {
      const activeDevices = serverDaftarPerangkat
        .filter((d) => d.aktif === 'Ya')
        .map((d) => d.namaPerangkat);
      return res.json({
        status: 'ok',
        devices: serverDaftarPerangkat,
        activeDevices,
      });
    }
    if (action === 'adminAddDevice') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      const existingNames = serverDaftarPerangkat.map((d) => d.namaPerangkat);
      const nameCheck = validateServerUniqueName(
        req.body?.namaPerangkat,
        existingNames,
        'perangkat'
      );
      if (!nameCheck.valid) {
        return res.status(400).json({ status: 'error', message: nameCheck.error });
      }
      const { tanggalDDMMYYYY } = getWibDateAndTime();
      const newDevice: ServerDaftarPerangkatRow = {
        namaPerangkat: nameCheck.cleanedName,
        aktif: 'Ya',
        tanggalDitambahkan: tanggalDDMMYYYY,
      };
      serverDaftarPerangkat.push(newDevice);
      const logEntry = appendServerLogKejadian(
        auth.session.nama,
        'Tambah perangkat',
        '-',
        '-',
        `Perangkat "${newDevice.namaPerangkat}" ditambahkan oleh ${auth.session.nama}`
      );
      return res.json({
        status: 'ok',
        device: newDevice,
        devices: serverDaftarPerangkat,
        logEntry,
        logKejadian: serverLogKejadian,
        message: `Perangkat "${newDevice.namaPerangkat}" berhasil ditambahkan.`,
      });
    }
    if (action === 'adminDeactivateDevice') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      const targetName = String(req.body?.namaPerangkat || '').trim();
      const target = serverDaftarPerangkat.find(
        (d) => d.namaPerangkat.toLowerCase() === targetName.toLowerCase()
      );
      if (!target) {
        return res.status(404).json({ status: 'error', message: 'Perangkat tidak ditemukan.' });
      }
      target.aktif = 'Tidak';
      const logEntry = appendServerLogKejadian(
        auth.session.nama,
        'Nonaktifkan perangkat',
        '-',
        '-',
        `Perangkat "${target.namaPerangkat}" dinonaktifkan oleh ${auth.session.nama}`
      );
      return res.json({
        status: 'ok',
        devices: serverDaftarPerangkat,
        logEntry,
        logKejadian: serverLogKejadian,
        message: `Perangkat "${target.namaPerangkat}" telah dinonaktifkan.`,
      });
    }
    if (action === 'adminGetPackerRoles') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      return res.json({
        status: 'ok',
        packers: getSafePackerRolesList(),
      });
    }
    if (action === 'adminAddPacker') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      const existingNames = serverDaftarPacker.map((p) => p.nama);
      const nameCheck = validateServerUniqueName(req.body?.nama, existingNames, 'anggota');
      if (!nameCheck.valid) {
        return res.status(400).json({ status: 'error', message: nameCheck.error });
      }
      const pinCheck = validateServerPin6Digits(req.body?.pin);
      if (!pinCheck.valid) {
        return res.status(400).json({ status: 'error', message: pinCheck.error });
      }
      const roleNormalized = normalizeRole(req.body?.peran);
      const { waktuLogKejadian } = getWibDateAndTime();
      const newPacker: ServerPackerEntry = {
        nama: nameCheck.cleanedName,
        pin: pinCheck.cleanedPin, // Disimpan sebagai string (0 di depan tetap utuh)
        peran: roleNormalized,
        status: 'Aktif',
        tanggalDitambahkan: waktuLogKejadian,
        gagalBerturut: 0,
        terkunciSampai: '',
        fotoProfilId: '',
        fotoProfilDataUrl: '',
        lockedUntilMs: 0,
      };
      serverDaftarPacker.push(newPacker);
      // Catat di Log Kejadian TANPA menulis nilai PIN
      const logEntry = appendServerLogKejadian(
        auth.session.nama,
        'Tambah anggota',
        '-',
        '-',
        `Anggota "${newPacker.nama}" (Peran: ${roleNormalized}, Status: Aktif) ditambahkan oleh ${auth.session.nama}`
      );
      return res.json({
        status: 'ok',
        packer: {
          nama: newPacker.nama,
          peran: newPacker.peran,
          normalizedPeran: roleNormalized,
          status: newPacker.status,
          tanggalDitambahkan: newPacker.tanggalDitambahkan,
          gagalBerturut: 0,
          terkunciSampai: '',
          isLocked: false,
        },
        packers: getSafePackerRolesList(),
        logEntry,
        logKejadian: serverLogKejadian,
        message: `Anggota "${newPacker.nama}" berhasil ditambahkan dan langsung dapat login.`,
      });
    }
    if (action === 'adminGetPackerPin') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      const targetName = String(req.body?.nama || '').trim();
      const target = serverDaftarPacker.find(
        (p) => p.nama.toLowerCase() === targetName.toLowerCase()
      );
      if (!target) {
        return res.status(404).json({ status: 'error', message: 'Nama anggota tidak ditemukan.' });
      }
      // Catat "Lihat PIN" di Log Kejadian TANPA menulis nilai PIN
      const logEntry = appendServerLogKejadian(
        auth.session.nama,
        'Lihat PIN',
        '-',
        '-',
        `PIN anggota "${target.nama}" dilihat oleh admin ${auth.session.nama}`
      );
      return res.json({
        status: 'ok',
        nama: target.nama,
        pin: target.pin,
        logEntry,
        logKejadian: serverLogKejadian,
      });
    }
    if (action === 'adminUpdatePackerPin') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      const targetName = String(req.body?.nama || '').trim();
      const target = serverDaftarPacker.find(
        (p) => p.nama.toLowerCase() === targetName.toLowerCase()
      );
      if (!target) {
        return res.status(404).json({ status: 'error', message: 'Nama anggota tidak ditemukan.' });
      }
      const pinCheck = validateServerPin6Digits(req.body?.newPin ?? req.body?.pin);
      if (!pinCheck.valid) {
        return res.status(400).json({ status: 'error', message: pinCheck.error });
      }
      target.pin = pinCheck.cleanedPin;
      target.gagalBerturut = 0;
      target.terkunciSampai = '';
      target.lockedUntilMs = 0;
      // Catat "Ubah PIN" di Log Kejadian TANPA menulis nilai PIN
      const logEntry = appendServerLogKejadian(
        auth.session.nama,
        'Ubah PIN',
        '-',
        '-',
        `PIN anggota "${target.nama}" diubah oleh admin ${auth.session.nama}`
      );
      persistDbToDisk();
      broadcastRealtimeSync('packer_pin_updated');
      return res.json({
        status: 'ok',
        nama: target.nama,
        pin: target.pin,
        logEntry,
        logKejadian: serverLogKejadian,
        message: `Kata sandi (PIN) untuk "${target.nama}" berhasil diperbarui.`,
      });
    }
    if (action === 'getDataPacking' || action === 'getOrders') {
      const auth = verifyRequestToken(req, false);
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      const visibleOrders = filterServerOrdersBySession(
        serverDataPackingRows,
        auth.session
      );
      return res.json({
        status: 'ok',
        role: auth.session.peran,
        orders: visibleOrders,
        total: visibleOrders.length,
        patterns: serverPolaNomorRows,
        devices: serverDaftarPerangkat,
      });
    }
    if (action === 'exportDataPacking') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      return res.json({
        status: 'ok',
        orders: serverDataPackingRows,
        total: serverDataPackingRows.length,
      });
    }
    if (action === 'getLogKejadian' || action === 'exportLogKejadian') {
      const auth = verifyRequestToken(req, true); // WAJIB ADMIN
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      return res.json({
        status: 'ok',
        logs: serverLogKejadian,
      });
    }
    // [AWAL BAGIAN YANG DIGANTI DI server.ts: Action uploadProfilePhoto di /api/gas-webapp]
    if (action === 'uploadProfilePhoto') {
      const auth = verifyRequestToken(req, false);
      if (!auth.valid) {
        return res.status(auth.status).json(auth.body);
      }
      const rawImage = String(req.body?.imageDataUrl || req.body?.imageBase64 || '').trim();
      if (!rawImage || !rawImage.startsWith('data:image/jpeg;base64,')) {
        return res.status(400).json({
          status: 'error',
          message: 'Format foto profil harus JPEG 256x256.',
        });
      }
      // Packer dan Admin hanya bisa mengubah foto profilnya sendiri (auth.session.nama)
      const targetEntry = serverDaftarPacker.find(
        (p) => p.nama.toLowerCase() === auth.session.nama.toLowerCase()
      );
      if (!targetEntry) {
        return res.status(404).json({
          status: 'error',
          message: 'Akun tidak ditemukan di Daftar Packer.',
        });
      }
      const newFileId = `foto_profil_${targetEntry.nama.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now()}`;
      targetEntry.fotoProfilId = newFileId;
      targetEntry.fotoProfilDataUrl = rawImage;
      // Perubahan foto profil TIDAK dicatat di Log Kejadian
      return res.json({
        status: 'ok',
        nama: targetEntry.nama,
        fotoProfilId: targetEntry.fotoProfilId,
        fotoProfilDataUrl: targetEntry.fotoProfilDataUrl,
        folderPath: 'Foto Profil',
        message: 'Foto profil berhasil diperbarui.',
      });
    }
    // [AKHIR BAGIAN YANG DIGANTI DI server.ts: Action uploadProfilePhoto di /api/gas-webapp]
    return res.json({ status: 'ok' });
  });

  /**
   * [BARU] Endpoint membaca & mengelola tab "Daftar Perangkat" (3 Kolom):
   * - GET /api/devices: mengambil daftar perangkat (semua & yang aktif)
   * - POST /api/admin/devices: menambah perangkat baru (WAJIB Admin, validasi nama 2-30 karakter unik, catat Log Kejadian)
   * - POST /api/admin/devices/deactivate: menonaktifkan perangkat (WAJIB Admin, catat Log Kejadian)
   */
  app.get('/api/devices', async (req, res) => {
    const scriptUrl = getServerGasScriptUrl(req.query.scriptUrl);

    if (scriptUrl) {
      try {
        const url = new URL(scriptUrl);
        url.searchParams.set('action', 'getDevices');
        const response = await fetch(url.toString(), { method: 'GET' });
        const text = await response.text();
        const parsed = parseGasResponseJson(text, response.ok, response.status);
        if (parsed.ok && parsed.data && Array.isArray(parsed.data.devices)) {
          const devices = parsed.data.devices as ServerDaftarPerangkatRow[];
          return res.json({
            status: 'ok',
            devices,
            activeDevices: devices
              .filter((d) => d.aktif === 'Ya')
              .map((d) => d.namaPerangkat),
          });
        }
      } catch {
        // Fallback ke daftar perangkat server lokal
      }
    }

    const activeDevices = serverDaftarPerangkat
      .filter((d) => d.aktif === 'Ya')
      .map((d) => d.namaPerangkat);

    return res.json({
      status: 'ok',
      devices: serverDaftarPerangkat,
      activeDevices,
    });
  });

  app.post('/api/admin/devices', (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const existingNames = serverDaftarPerangkat.map((d) => d.namaPerangkat);
    const nameCheck = validateServerUniqueName(
      req.body?.namaPerangkat,
      existingNames,
      'perangkat'
    );
    if (!nameCheck.valid) {
      return res.status(400).json({
        status: 'error',
        message: nameCheck.error,
      });
    }

    const { tanggalDDMMYYYY } = getWibDateAndTime();
    const newDevice: ServerDaftarPerangkatRow = {
      namaPerangkat: nameCheck.cleanedName,
      aktif: 'Ya',
      tanggalDitambahkan: tanggalDDMMYYYY,
    };
    serverDaftarPerangkat.push(newDevice);

    const logEntry = appendServerLogKejadian(
      auth.session.nama,
      'Tambah perangkat',
      '-',
      '-',
      `Perangkat "${newDevice.namaPerangkat}" ditambahkan oleh ${auth.session.nama}`
    );

    broadcastRealtimeSync('device_added');

    return res.json({
      status: 'ok',
      device: newDevice,
      devices: serverDaftarPerangkat,
      logEntry,
      logKejadian: serverLogKejadian,
      message: `Perangkat "${newDevice.namaPerangkat}" berhasil ditambahkan.`,
    });
  });

  app.post('/api/admin/devices/deactivate', (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const targetName = String(req.body?.namaPerangkat || '').trim();
    const target = serverDaftarPerangkat.find(
      (d) => d.namaPerangkat.toLowerCase() === targetName.toLowerCase()
    );
    if (!target) {
      return res.status(404).json({
        status: 'error',
        message: 'Perangkat tidak ditemukan.',
      });
    }

    target.aktif = 'Tidak';

    const logEntry = appendServerLogKejadian(
      auth.session.nama,
      'Nonaktifkan perangkat',
      '-',
      '-',
      `Perangkat "${target.namaPerangkat}" dinonaktifkan oleh ${auth.session.nama}`
    );

    broadcastRealtimeSync('device_deactivated');

    return res.json({
      status: 'ok',
      devices: serverDaftarPerangkat,
      logEntry,
      logKejadian: serverLogKejadian,
      message: `Perangkat "${target.namaPerangkat}" telah dinonaktifkan.`,
    });
  });

  /**
   * Endpoint membaca & memperbarui tab "Pola Nomor" (6 Kolom):
   */
  app.get('/api/pola-nomor', async (req, res) => {
    const scriptUrl = getServerGasScriptUrl(req.query.scriptUrl);

    if (scriptUrl) {
      try {
        const url = new URL(scriptUrl);
        url.searchParams.set('action', 'getPolaNomor');
        const response = await fetch(url.toString(), { method: 'GET' });
        const text = await response.text();
        const parsed = parseGasResponseJson(text, response.ok, response.status);
        if (parsed.ok && parsed.data && Array.isArray(parsed.data.patterns)) {
          const cleanPatterns = sanitizePolaNomorRows(
            parsed.data.patterns as ServerPolaNomorRow[]
          );
          return res.json({
            status: 'ok',
            patterns: cleanPatterns,
            total: cleanPatterns.length,
          });
        }
      } catch {
        // Fallback ke daftar pola server lokal
      }
    }

    return res.json({
      status: 'ok',
      patterns: serverPolaNomorRows,
      total: serverPolaNomorRows.length,
    });
  });

  app.post('/api/pola-nomor', (req, res) => {
    const { action, pattern, patterns } = req.body || {};

    if (action === 'append' && pattern && typeof pattern === 'object') {
      const jenisRaw = String(pattern.jenis || 'Resi').trim().toLowerCase();
      const jenis: 'Order' | 'Resi' =
        jenisRaw === 'order' || jenisRaw === 'nomor order' ? 'Order' : 'Resi';
      const aktifRaw = String(pattern.aktif || 'Ya').trim().toLowerCase();
      const aktif: 'Ya' | 'Tidak' =
        aktifRaw === 'tidak' || aktifRaw === 'no' ? 'Tidak' : 'Ya';

      serverPolaNomorRows.push({
        jenis,
        namaPola: String(pattern.namaPola || '').trim(),
        awalan: String(pattern.awalan || '').trim(),
        panjang: String(pattern.panjang || '').trim(),
        format: String(pattern.format || '').trim(),
        aktif,
      });
    } else if (Array.isArray(patterns)) {
      serverPolaNomorRows.length = 0;
      for (const p of patterns) {
        const jenisRaw = String(p.jenis || 'Resi').trim().toLowerCase();
        const jenis: 'Order' | 'Resi' =
          jenisRaw === 'order' || jenisRaw === 'nomor order' ? 'Order' : 'Resi';
        const aktifRaw = String(p.aktif || 'Ya').trim().toLowerCase();
        const aktif: 'Ya' | 'Tidak' =
          aktifRaw === 'tidak' || aktifRaw === 'no' ? 'Tidak' : 'Ya';
        serverPolaNomorRows.push({
          jenis,
          namaPola: String(p.namaPola || '').trim(),
          awalan: String(p.awalan || '').trim(),
          panjang: String(p.panjang || '').trim(),
          format: String(p.format || '').trim(),
          aktif,
        });
      }
    }

    return res.json({
      status: 'ok',
      patterns: serverPolaNomorRows,
      total: serverPolaNomorRows.length,
    });
  });

  /**
   * Ambil daftar nama packer yang berstatus "Aktif" (diurutkan sesuai abjad).
   * PIN TIDAK PERNAH dikirim ke browser pada layar login.
   */
  app.get('/api/packers', async (req, res) => {
    const scriptUrl = getServerGasScriptUrl(req.query.scriptUrl);

    if (scriptUrl) {
      try {
        const response = await fetch(scriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'getPackers' }),
        });
        const text = await response.text();
        const parsed = parseGasResponseJson(text, response.ok, response.status);
        if (parsed.ok && parsed.data && Array.isArray(parsed.data.packers)) {
          return res.json({ status: 'ok', packers: parsed.data.packers });
        }
      } catch {
        // Fallback ke daftar simulasi lokal
      }
    }

    const activeNames = serverDaftarPacker
      .filter((p) => p.status === 'Aktif')
      .map((p) => p.nama)
      .sort((a, b) => a.localeCompare(b, 'id'));

    return res.json({
      status: 'ok',
      packers: activeNames,
    });
  });

  /**
   * Cek validitas token sesi aktif (dipanggil saat buka tab atau app kembali fokus)
   */
  app.get('/api/session/check', (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    return res.json({
      status: 'ok',
      nama: auth.session.nama,
      peran: auth.session.peran,
      expiresAtMs: auth.session.expiresAtMs,
    });
  });

  /**
   * Verifikasi PIN 6 digit di sisi server
   */
  app.post('/api/packer-login', async (req, res) => {
    const { scriptUrl, nama, pin } = req.body || {};
    const packerName = String(nama || '').replace(/\s+/g, ' ').trim();
    const pinInput = normalizePin6Digits(pin);

    if (!packerName || !pinInput) {
      return res.status(400).json({
        status: 'error',
        success: false,
        message: 'Nama packer dan PIN 6 digit wajib diisi.',
      });
    }

    const effectiveScriptUrl = getServerGasScriptUrl(scriptUrl);
    if (effectiveScriptUrl) {
      try {
        const response = await fetch(effectiveScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'verifyPin',
            nama: packerName,
            pin: pinInput,
          }),
        });
        const text = await response.text();
        const data = JSON.parse(text);
        if (data && data.success && data.token) {
          const canonicalName = String(data.nama || packerName).trim();
          const role = normalizeRole(data.peran);
          serverSessionMap.set(data.token, {
            token: data.token,
            nama: canonicalName,
            peran: role,
            expiresAtMs: data.expiresAt || Date.now() + SESSION_DURATION_MS,
            gasToken: data.token,
          });
          // Jaga cache serverDaftarPacker tetap sinkron dengan akun & PIN terverifikasi di Google Sheet
          const existingLocal = serverDaftarPacker.find(
            (p) => p.nama.replace(/\s+/g, ' ').trim().toLowerCase() === canonicalName.toLowerCase()
          );
          if (existingLocal) {
            existingLocal.pin = pinInput;
            existingLocal.peran = role;
            existingLocal.status = 'Aktif';
            existingLocal.gagalBerturut = 0;
            existingLocal.terkunciSampai = '';
            existingLocal.lockedUntilMs = 0;
          } else {
            serverDaftarPacker.push({
              nama: canonicalName,
              pin: pinInput,
              peran: role,
              status: 'Aktif',
              tanggalDitambahkan: getWibDateAndTime().waktuLogKejadian,
              gagalBerturut: 0,
              terkunciSampai: '',
              fotoProfilId: String(data.fotoProfilId || ''),
              fotoProfilDataUrl: String(data.fotoProfilDataUrl || ''),
              lockedUntilMs: 0,
            });
          }
          persistDbToDisk();
          void hydratePancakeConfigFromGasIfNeeded(effectiveScriptUrl, data.token);
        }
        return res.json(data);
      } catch {
        // Lanjutkan ke verifikasi server lokal jika URL tidak dapat dijangkau
      }
    }

    const key = packerName.toLowerCase();
    const now = Date.now();

    const entry = serverDaftarPacker.find(
      (p) => p.nama.replace(/\s+/g, ' ').trim().toLowerCase() === key && p.status === 'Aktif'
    );
    const resolvedRole = normalizeRole(entry?.peran);

    if (!entry) {
      recordLoginLog(packerName, 'Packer', 'PIN salah');
      return res.status(404).json({
        status: 'error',
        success: false,
        message: 'Nama packer tidak ditemukan atau sudah dinonaktifkan.',
      });
    }

    // Jika waktu kunci sudah lewat, reset otomatis
    if (entry.lockedUntilMs > 0 && entry.lockedUntilMs <= now) {
      entry.gagalBerturut = 0;
      entry.terkunciSampai = '';
      entry.lockedUntilMs = 0;
    }

    // Cek apakah akun masih dalam masa terkunci 15 menit
    if (entry.lockedUntilMs > now) {
      const remainingSeconds = Math.ceil((entry.lockedUntilMs - now) / 1000);
      recordLoginLog(entry.nama, resolvedRole, 'Terkunci');
      return res.status(429).json({
        status: 'locked',
        success: false,
        lockedUntil: entry.lockedUntilMs,
        terkunciSampai: entry.terkunciSampai,
        remainingSeconds,
        remainingAttempts: 0,
        message: 'Akun terkunci sementara, coba lagi nanti atau hubungi admin',
      });
    }

    // Cek kecocokan PIN (termasuk normalisasi 0 di depan / spasi)
    const normalizedStoredPin = normalizePin6Digits(entry.pin);
    if (normalizedStoredPin && normalizedStoredPin === pinInput) {
      entry.pin = normalizedStoredPin;
      entry.gagalBerturut = 0;
      entry.terkunciSampai = '';
      entry.lockedUntilMs = 0;

      const { token, expiresAtMs } = issueSignedServerSession(
        entry.nama,
        resolvedRole,
        now
      );
      persistDbToDisk();
      void hydratePancakeConfigFromGasIfNeeded(effectiveScriptUrl, token);

      // [AWAL BAGIAN YANG DIGANTI DI server.ts: Muat Foto Profil Saat Login & Endpoint Ganti Foto Profil]
      recordLoginLog(entry.nama, resolvedRole, 'Berhasil');
      return res.json({
        status: 'ok',
        success: true,
        nama: entry.nama,
        peran: resolvedRole,
        token,
        expiresAt: expiresAtMs,
        fotoProfilId: entry.fotoProfilId || '',
        fotoProfilDataUrl: entry.fotoProfilDataUrl || '',
        onboardingCompleted: Boolean(
          serverOnboardingCompleted[entry.nama.trim().toLowerCase()]
        ),
        message: 'Login berhasil.',
      });
      // [AKHIR BAGIAN YANG DIGANTI DI server.ts: Muat Foto Profil Saat Login]
    } else {
      const nextFailed = (entry.gagalBerturut || 0) + 1;
      entry.gagalBerturut = nextFailed;
      const remainingAttempts = Math.max(0, MAX_PIN_ATTEMPTS - nextFailed);

      if (nextFailed >= MAX_PIN_ATTEMPTS) {
        const lockedUntilMs = now + LOCK_DURATION_MS;
        const lockParts = getWibDateAndTime(new Date(lockedUntilMs));
        entry.lockedUntilMs = lockedUntilMs;
        entry.terkunciSampai = lockParts.waktuLogKejadian;

        recordLoginLog(entry.nama, resolvedRole, 'Terkunci');
        return res.status(429).json({
          status: 'locked',
          success: false,
          lockedUntil: lockedUntilMs,
          terkunciSampai: entry.terkunciSampai,
          remainingSeconds: Math.ceil(LOCK_DURATION_MS / 1000),
          remainingAttempts: 0,
          message: 'Akun terkunci sementara, coba lagi nanti atau hubungi admin',
        });
      }

      recordLoginLog(entry.nama, resolvedRole, 'PIN salah');
      return res.status(401).json({
        status: 'invalid_pin',
        success: false,
        remainingAttempts,
        message: `PIN salah. Sisa percobaan: ${remainingAttempts} kali.`,
      });
    }
  });

  // Rate limiter per-IP untuk pendaftaran mandiri anggota baru (maks 10 percobaan / 15 menit)
  const REGISTER_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
  const REGISTER_RATE_LIMIT_MAX_ATTEMPTS = 10;
  const registerRateLimitByIp = new Map<string, number[]>();

  /**
   * Pendaftaran mandiri dari layar awal DINONAKTIFKAN.
   * Hanya Admin terautentikasi yang dapat menambahkan anggota baru melalui /api/admin/packers/add.
   */
  app.post('/api/packer-register', async (req, res) => {
    const auth = verifyRequestToken(req, true);
    if (!auth.valid) {
      return res.status(403).json({
        status: 'error',
        success: false,
        message: 'Pendaftaran akun baru hanya dapat dilakukan oleh Admin melalui menu Kelola Tim.',
      });
    }
    const now = Date.now();
    const clientIp = String(
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
        req.ip ||
        req.socket?.remoteAddress ||
        'unknown'
    );
    const recentAttempts = (registerRateLimitByIp.get(clientIp) || []).filter(
      (ts) => now - ts < REGISTER_RATE_LIMIT_WINDOW_MS
    );
    if (recentAttempts.length >= REGISTER_RATE_LIMIT_MAX_ATTEMPTS) {
      registerRateLimitByIp.set(clientIp, recentAttempts);
      return res.status(429).json({
        status: 'error',
        success: false,
        message: 'Terlalu banyak percobaan pendaftaran. Coba lagi dalam beberapa menit.',
      });
    }
    recentAttempts.push(now);
    registerRateLimitByIp.set(clientIp, recentAttempts);

    const { scriptUrl, nama, pin, confirmPin } = req.body || {};
    const cleanedNama = String(nama ?? '').trim();
    if (cleanedNama.length < 2 || cleanedNama.length > 30) {
      return res.status(400).json({
        status: 'error',
        success: false,
        message: 'Nama anggota harus terdiri dari 2 sampai 30 karakter.',
      });
    }

    const pinCheck = validateServerPin6Digits(pin);
    if (!pinCheck.valid) {
      return res.status(400).json({
        status: 'error',
        success: false,
        message: pinCheck.error || 'Kata sandi (PIN) harus tepat 6 digit angka.',
      });
    }

    if (confirmPin !== undefined && String(confirmPin).trim() !== pinCheck.cleanedPin) {
      return res.status(400).json({
        status: 'error',
        success: false,
        message: 'Konfirmasi PIN tidak sama dengan PIN yang dimasukkan.',
      });
    }

    const fixedRole: 'Packer' = 'Packer';
    const envGasUrl = getServerGasScriptUrl();
    const trustedClientGasUrl = isTrustedGoogleScriptHost(scriptUrl)
      ? String(scriptUrl).trim()
      : '';
    const effectiveScriptUrl = envGasUrl || trustedClientGasUrl;

    if (effectiveScriptUrl) {
      try {
        const response = await fetch(effectiveScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'registerPacker',
            nama: cleanedNama,
            pin: pinCheck.cleanedPin,
          }),
        });
        const text = await response.text();
        const parsed = parseGasResponseJson(text, response.ok, response.status);
        if (!parsed.ok || !parsed.data) {
          return res.status(502).json({
            status: 'error',
            success: false,
            message:
              'Gagal menyimpan pendaftaran ke Google Sheet. Pastikan Apps Script sudah diperbarui ke versi terbaru.',
          });
        }
        const data = parsed.data;
        if (!data.success) {
          return res.status(400).json({
            status: 'error',
            success: false,
            message: data.message || 'Gagal mendaftar. Nama mungkin sudah terdaftar.',
          });
        }

        const canonicalName = String(data.nama || cleanedNama).trim();
        const token =
          typeof data.token === 'string' && data.token.trim()
            ? data.token.trim()
            : `tok_${crypto.randomBytes(16).toString('hex')}`;
        const expiresAtMs =
          typeof data.expiresAt === 'number'
            ? data.expiresAt
            : now + SESSION_DURATION_MS;

        serverSessionMap.set(token, {
          token,
          nama: canonicalName,
          peran: fixedRole,
          expiresAtMs,
        });

        // Cerminkan ke daftar lokal bila belum ada agar konsisten secara realtime
        const existsLocally = serverDaftarPacker.some(
          (p) => p.nama.toLowerCase() === canonicalName.toLowerCase()
        );
        if (!existsLocally) {
          const { waktuLogKejadian } = getWibDateAndTime(new Date(now));
          serverDaftarPacker.push({
            nama: canonicalName,
            pin: pinCheck.cleanedPin,
            peran: fixedRole,
            status: 'Aktif',
            tanggalDitambahkan: waktuLogKejadian,
            gagalBerturut: 0,
            terkunciSampai: '',
            fotoProfilId: '',
            fotoProfilDataUrl: '',
            lockedUntilMs: 0,
          });
        }
        delete serverOnboardingCompleted[canonicalName.toLowerCase()];
        persistDbToDisk();
        broadcastRealtimeSync('packer_added');

        const activeNames = Array.isArray(data.packers)
          ? data.packers
          : serverDaftarPacker
              .filter((p) => p.status === 'Aktif')
              .map((p) => p.nama)
              .sort((a, b) => a.localeCompare(b, 'id'));

        return res.json({
          status: 'ok',
          success: true,
          nama: canonicalName,
          peran: fixedRole,
          token,
          expiresAt: expiresAtMs,
          fotoProfilId: '',
          fotoProfilDataUrl: '',
          onboardingCompleted: false,
          packers: activeNames,
          message: data.message || `Pendaftaran berhasil. Selamat datang, ${canonicalName}!`,
        });
      } catch {
        return res.status(502).json({
          status: 'error',
          success: false,
          message: 'Gagal menghubungi Google Apps Script untuk pendaftaran. Periksa koneksi internet.',
        });
      }
    }

    // Mode server lokal / embedded
    const existingNames = serverDaftarPacker.map((p) => p.nama);
    const nameCheck = validateServerUniqueName(cleanedNama, existingNames, 'anggota');
    if (!nameCheck.valid) {
      return res.status(400).json({
        status: 'error',
        success: false,
        message: nameCheck.error || `Nama anggota "${cleanedNama}" sudah terdaftar.`,
      });
    }

    const { waktuLogKejadian } = getWibDateAndTime(new Date(now));
    const newPacker: ServerPackerEntry = {
      nama: nameCheck.cleanedName,
      pin: pinCheck.cleanedPin,
      peran: fixedRole,
      status: 'Aktif',
      tanggalDitambahkan: waktuLogKejadian,
      gagalBerturut: 0,
      terkunciSampai: '',
      fotoProfilId: '',
      fotoProfilDataUrl: '',
      lockedUntilMs: 0,
    };
    serverDaftarPacker.push(newPacker);
    delete serverOnboardingCompleted[newPacker.nama.toLowerCase()];

    const { token, expiresAtMs } = issueSignedServerSession(
      newPacker.nama,
      fixedRole,
      now
    );

    // Catat di Log Kejadian TANPA menulis nilai PIN
    appendServerLogKejadian(
      newPacker.nama,
      'Tambah anggota',
      '-',
      '-',
      `Pendaftaran mandiri sebagai Packer (Status: Aktif)`
    );
    recordLoginLog(newPacker.nama, fixedRole, 'Berhasil');
    persistDbToDisk();
    broadcastRealtimeSync('packer_added');

    const activeNames = serverDaftarPacker
      .filter((p) => p.status === 'Aktif')
      .map((p) => p.nama)
      .sort((a, b) => a.localeCompare(b, 'id'));

    return res.json({
      status: 'ok',
      success: true,
      nama: newPacker.nama,
      peran: fixedRole,
      token,
      expiresAt: expiresAtMs,
      fotoProfilId: '',
      fotoProfilDataUrl: '',
      onboardingCompleted: false,
      packers: activeNames,
      message: `Pendaftaran berhasil. Selamat datang, ${newPacker.nama}!`,
    });
  });

  // [AWAL BAGIAN YANG DIGANTI DI server.ts: Endpoint POST /api/packer/profile-photo]
  /**
   * Ganti foto profil pengguna yang sedang login (Packer dan Admin hanya bisa mengubah fotonya sendiri).
   * Foto disimpan di folder Google Drive "Foto Profil" (satu file per orang, foto baru menggantikan foto lama)
   * dan ID file-nya dicatat di kolom baru ke-8 "Foto Profil" pada tab "Daftar Packer".
   * Perubahan foto TIDAK dicatat di Log Kejadian.
   */
  app.post('/api/packer/profile-photo', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const { scriptUrl, imageDataUrl, simulateFailure } = req.body || {};
    if (simulateFailure) {
      return res.status(500).json({
        status: 'error',
        message: 'Gagal mengunggah foto profil ke Google Drive. Silakan coba lagi.',
      });
    }

    const rawImage = String(imageDataUrl || '').trim();
    if (!rawImage || !rawImage.startsWith('data:image/jpeg;base64,')) {
      return res.status(400).json({
        status: 'error',
        message: 'Format foto profil harus berupa JPEG 256x256 piksel.',
      });
    }

    // Pastikan ukuran base64 sekitar 100 KB atau kurang (batas aman base64 ~180 KB)
    const base64Part = rawImage.slice('data:image/jpeg;base64,'.length);
    const approxBytes = Math.floor((base64Part.length * 3) / 4);
    if (approxBytes > 150 * 1024) {
      return res.status(400).json({
        status: 'error',
        message: 'Ukuran foto terlalu besar (maksimal sekitar 100 KB).',
      });
    }

    // Pengguna hanya bisa mengubah fotonya sendiri (berdasarkan sesi login auth.session.nama)
    const targetEntry = serverDaftarPacker.find(
      (p) => p.nama.toLowerCase() === auth.session.nama.toLowerCase()
    );
    if (!targetEntry) {
      return res.status(404).json({
        status: 'error',
        message: 'Akun tidak ditemukan di Daftar Packer.',
      });
    }

    let remoteFileId = '';
    const effectiveProfileScriptUrl = getServerGasScriptUrl(scriptUrl);
    if (effectiveProfileScriptUrl) {
      try {
        const effectiveProfileFolder = resolveEffectiveDriveFolder(
          req.body?.driveRootFolderName,
          req.body?.driveRootFolderId
        );
        const response = await fetch(effectiveProfileScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'uploadProfilePhoto',
            token: auth.session.token,
            imageDataUrl: rawImage,
            driveRootFolderName: effectiveProfileFolder.driveRootFolderName,
            driveRootFolderId: effectiveProfileFolder.driveRootFolderId,
          }),
        });
        const text = await response.text();
        const parsed = parseGasResponseJson(text, response.ok, response.status);
        if (parsed.ok && parsed.data && parsed.data.fotoProfilId) {
          remoteFileId = String(parsed.data.fotoProfilId).trim();
        } else if (!parsed.ok && parsed.data?.status === 'error') {
          return res.status(502).json({
            status: 'error',
            message: parsed.errorMessage || 'Gagal menyimpan foto profil ke Google Drive.',
          });
        }
      } catch {
        // Fallback ke penyimpanan server lokal jika URL Apps Script eksternal gagal dijangkau
      }
    }

    const newFileId =
      remoteFileId ||
      `foto_profil_${targetEntry.nama.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now()}`;
    // Satu file per orang: foto baru menggantikan foto lama di Kolom ke-8 ("Foto Profil")
    targetEntry.fotoProfilId = newFileId;
    targetEntry.fotoProfilDataUrl = rawImage;
    persistDbToDisk();

    // Perubahan foto TIDAK dicatat di Log Kejadian
    return res.json({
      status: 'ok',
      nama: targetEntry.nama,
      fotoProfilId: targetEntry.fotoProfilId,
      fotoProfilDataUrl: targetEntry.fotoProfilDataUrl,
      folderPath: 'Foto Profil',
      message: 'Foto profil berhasil diperbarui.',
    });
  });
  // [AKHIR BAGIAN YANG DIGANTI DI server.ts: Endpoint POST /api/packer/profile-photo]

  /**
   * Stream realtime SSE (Server-Sent Events) agar perubahan packing, pickup, perangkat, & packer
   * langsung terkirim otomatis ke seluruh perangkat/tab tanpa muat ulang manual.
   */
  app.get('/api/realtime/events', (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const client: RealtimeSseClient = { res, session: auth.session };
    realtimeSseClients.add(client);

    const initialPayload = buildRealtimeSnapshotForSession(
      auth.session,
      'init'
    );
    res.write(`event: sync\ndata: ${JSON.stringify(initialPayload)}\n\n`);

    const heartbeat = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        clearInterval(heartbeat);
        realtimeSseClients.delete(client);
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      realtimeSseClients.delete(client);
    });
  });

  /**
   * Status & penanda selesai panduan onboarding pertama kali per username (tersimpan di database).
   */
  app.get('/api/onboarding/status', (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    const key = auth.session.nama.trim().toLowerCase();
    return res.json({
      status: 'ok',
      nama: auth.session.nama,
      onboardingCompleted: Boolean(serverOnboardingCompleted[key]),
    });
  });

  app.post('/api/onboarding/complete', (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    const key = auth.session.nama.trim().toLowerCase();
    serverOnboardingCompleted[key] = true;
    broadcastRealtimeSync('onboarding_completed');
    return res.json({
      status: 'ok',
      nama: auth.session.nama,
      onboardingCompleted: true,
    });
  });

  /**
   * ==========================================================================
   * INTEGRASI GOOGLE SHEETS LANGSUNG & SINKRONISASI REALTIME 2 ARAH
   * Token OAuth Google diterima dari klien via Authorization: Bearer <token>,
   * disimpan HANYA di memori (tidak pernah ditulis ke disk), dan digunakan
   * hanya untuk endpoint resmi https://sheets.googleapis.com/v4/spreadsheets/...
   * ==========================================================================
   */
  app.get('/api/sheets/config', (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    return res.json({
      status: 'ok',
      config: getPublicGoogleSheetConfig(),
    });
  });

  app.post('/api/sheets/refresh-token', async (req, res) => {
    const auth = verifyRequestToken(req, true); // Wajib Admin
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    const googleToken = extractGoogleBearerToken(req);
    if (!googleToken) {
      return res.status(401).json({
        status: 'error',
        message: 'Token Google tidak ditemukan. Silakan masuk dengan Google.',
      });
    }
    activeGoogleAccessToken = googleToken;
    if (req.body?.email && typeof req.body.email === 'string') {
      serverGoogleSheetConfig.connectedByEmail = req.body.email.trim();
    }
    serverGoogleSheetConfig.tokenExpired = false;
    serverGoogleSheetConfig.syncError = null;

    if (
      serverGoogleSheetConfig.connected &&
      serverGoogleSheetConfig.spreadsheetId
    ) {
      try {
        await ensurePackBuktiSheetTabs(
          serverGoogleSheetConfig.spreadsheetId,
          googleToken
        );
        const changed = await pullAllTabsFromGoogleSheet(
          serverGoogleSheetConfig.spreadsheetId,
          googleToken,
          'live_pull'
        );
        startGoogleSheetPoller();
        broadcastRealtimeSync(changed ? 'google_sheet_pull' : 'google_sheet_status');
      } catch (err) {
        const status = (err as { statusCode?: number })?.statusCode || 500;
        if (status === 401) {
          handleGoogleApiUnauthorized();
        }
        return res.status(status).json({
          status: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Gagal menyambung ulang Google Sheet.',
          config: getPublicGoogleSheetConfig(),
        });
      }
    }

    return res.json({
      status: 'ok',
      config: getPublicGoogleSheetConfig(),
    });
  });

  app.post('/api/sheets/create', async (req, res) => {
    const auth = verifyRequestToken(req, true); // Wajib Admin
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    const googleToken = extractGoogleBearerToken(req);
    if (!googleToken) {
      return res.status(401).json({
        status: 'error',
        message: 'Silakan masuk dengan Google terlebih dahulu.',
      });
    }
    const requestedTitle =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim().slice(0, 100)
        : 'PackBukti - Data Gudang';
    const email =
      typeof req.body?.email === 'string' ? req.body.email.trim() : '';

    try {
      const createRes = await googleSheetsFetch('spreadsheets', googleToken, {
        method: 'POST',
        body: JSON.stringify({
          properties: {
            title: requestedTitle,
            locale: 'id_ID',
            timeZone: 'Asia/Jakarta',
          },
          sheets: ALL_SYNCED_SHEET_TABS.map((tabTitle) => ({
            properties: {
              title: tabTitle,
              gridProperties: { frozenRowCount: 1 },
            },
          })),
        }),
      });
      if (createRes.status === 401) {
        return res.status(401).json({
          status: 'error',
          message: 'Izin Google telah kedaluwarsa. Silakan masuk dengan Google lagi.',
        });
      }
      if (!createRes.ok) {
        return res.status(createRes.status).json({
          status: 'error',
          message: `Gagal membuat Google Sheet baru (${createRes.status}).`,
        });
      }
      const created = (await createRes.json()) as {
        spreadsheetId?: string;
        properties?: { title?: string };
      };
      const spreadsheetId = extractSpreadsheetId(created.spreadsheetId || '');
      if (!spreadsheetId) {
        return res.status(502).json({
          status: 'error',
          message: 'Respons Google Sheets tidak mengembalikan ID spreadsheet yang valid.',
        });
      }

      activeGoogleAccessToken = googleToken;
      serverGoogleSheetConfig.connected = true;
      serverGoogleSheetConfig.spreadsheetId = spreadsheetId;
      serverGoogleSheetConfig.spreadsheetTitle =
        created.properties?.title || requestedTitle;
      serverGoogleSheetConfig.spreadsheetUrl = buildSpreadsheetUrl(spreadsheetId);
      serverGoogleSheetConfig.connectedByEmail = email;
      serverGoogleSheetConfig.tokenExpired = false;
      serverGoogleSheetConfig.syncError = null;

      await pushAllTabsToGoogleSheet(spreadsheetId, googleToken);
      startGoogleSheetPoller();
      broadcastRealtimeSync('google_sheet_status');

      return res.json({
        status: 'ok',
        config: getPublicGoogleSheetConfig(),
      });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      return res.status(status).json({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal membuat dan menyinkronkan Google Sheet.',
      });
    }
  });

  app.post('/api/sheets/connect', async (req, res) => {
    const auth = verifyRequestToken(req, true); // Wajib Admin
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    const googleToken = extractGoogleBearerToken(req);
    if (!googleToken) {
      return res.status(401).json({
        status: 'error',
        message: 'Silakan masuk dengan Google terlebih dahulu.',
      });
    }
    const spreadsheetId = extractSpreadsheetId(
      String(req.body?.spreadsheetId || req.body?.url || '')
    );
    if (!spreadsheetId) {
      return res.status(400).json({
        status: 'error',
        message: 'Link atau ID Google Sheet tidak valid.',
      });
    }
    const email =
      typeof req.body?.email === 'string' ? req.body.email.trim() : '';

    try {
      const { title } = await ensurePackBuktiSheetTabs(
        spreadsheetId,
        googleToken
      );

      activeGoogleAccessToken = googleToken;
      serverGoogleSheetConfig.connected = true;
      serverGoogleSheetConfig.spreadsheetId = spreadsheetId;
      serverGoogleSheetConfig.spreadsheetTitle = title;
      serverGoogleSheetConfig.spreadsheetUrl = buildSpreadsheetUrl(spreadsheetId);
      serverGoogleSheetConfig.connectedByEmail = email;
      serverGoogleSheetConfig.tokenExpired = false;
      serverGoogleSheetConfig.syncError = null;

      // Gabungkan data yang sudah ada di Sheet dengan data app, lalu tulis hasil lengkap ke Sheet
      await pullAllTabsFromGoogleSheet(
        spreadsheetId,
        googleToken,
        'initial_merge'
      );
      await pushAllTabsToGoogleSheet(spreadsheetId, googleToken);
      startGoogleSheetPoller();
      broadcastRealtimeSync('google_sheet_pull');

      return res.json({
        status: 'ok',
        config: getPublicGoogleSheetConfig(),
      });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      return res.status(status).json({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal menghubungkan Google Sheet.',
      });
    }
  });

  app.post('/api/sheets/pull', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    if (
      !serverGoogleSheetConfig.connected ||
      !serverGoogleSheetConfig.spreadsheetId ||
      !activeGoogleAccessToken ||
      serverGoogleSheetConfig.tokenExpired
    ) {
      return res.json({
        status: 'ok',
        pulled: false,
        config: getPublicGoogleSheetConfig(),
      });
    }
    if (isSheetSyncInProgress) {
      return res.json({
        status: 'ok',
        pulled: false,
        config: getPublicGoogleSheetConfig(),
      });
    }
    try {
      isSheetSyncInProgress = true;
      const changed = await pullAllTabsFromGoogleSheet(
        serverGoogleSheetConfig.spreadsheetId,
        activeGoogleAccessToken,
        'live_pull'
      );
      if (changed) {
        broadcastRealtimeSync('google_sheet_pull');
      }
      return res.json({
        status: 'ok',
        pulled: true,
        changed,
        config: getPublicGoogleSheetConfig(),
      });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      return res.status(status).json({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal menarik data terbaru dari Google Sheet.',
      });
    } finally {
      isSheetSyncInProgress = false;
    }
  });

  app.post('/api/sheets/sync-now', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    const incomingGoogleToken = extractGoogleBearerToken(req);
    if (incomingGoogleToken && auth.session.peran === 'Admin') {
      activeGoogleAccessToken = incomingGoogleToken;
      serverGoogleSheetConfig.tokenExpired = false;
    }

    if (
      !serverGoogleSheetConfig.connected ||
      !serverGoogleSheetConfig.spreadsheetId
    ) {
      return res.status(400).json({
        status: 'error',
        message: 'Belum ada Google Sheet yang terhubung.',
      });
    }
    if (!activeGoogleAccessToken) {
      return res.status(401).json({
        status: 'error',
        message:
          'Sesi izin Google telah habis. Admin perlu masuk dengan Google lagi di Pengaturan › Google Sheet.',
        config: getPublicGoogleSheetConfig(),
      });
    }

    try {
      isSheetSyncInProgress = true;
      await ensurePackBuktiSheetTabs(
        serverGoogleSheetConfig.spreadsheetId,
        activeGoogleAccessToken
      );
      const changed = await pullAllTabsFromGoogleSheet(
        serverGoogleSheetConfig.spreadsheetId,
        activeGoogleAccessToken,
        'live_pull'
      );
      await pushAllTabsToGoogleSheet(
        serverGoogleSheetConfig.spreadsheetId,
        activeGoogleAccessToken
      );
      if (!sheetPollIntervalTimer) {
        startGoogleSheetPoller();
      }
      broadcastRealtimeSync(changed ? 'google_sheet_pull' : 'google_sheet_status');
      return res.json({
        status: 'ok',
        config: getPublicGoogleSheetConfig(),
      });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      return res.status(status).json({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal menyinkronkan dengan Google Sheet.',
        config: getPublicGoogleSheetConfig(),
      });
    } finally {
      isSheetSyncInProgress = false;
    }
  });

  app.post('/api/sheets/disconnect', (req, res) => {
    const auth = verifyRequestToken(req, true); // Wajib Admin
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    stopGoogleSheetPoller();
    activeGoogleAccessToken = null;
    serverGoogleSheetConfig.connected = false;
    serverGoogleSheetConfig.spreadsheetId = '';
    serverGoogleSheetConfig.spreadsheetTitle = '';
    serverGoogleSheetConfig.spreadsheetUrl = '';
    serverGoogleSheetConfig.connectedByEmail = '';
    serverGoogleSheetConfig.lastSyncedAt = null;
    serverGoogleSheetConfig.lastSyncDirection = null;
    serverGoogleSheetConfig.syncError = null;
    serverGoogleSheetConfig.tokenExpired = false;
    lastSyncedFingerprint = '';
    broadcastRealtimeSync('google_sheet_status');
    return res.json({
      status: 'ok',
      config: getPublicGoogleSheetConfig(),
    });
  });

  /**
   * ==========================================================================
   * VERIFIKASI KESESUAIAN PRODUK, WARNA, DAN PCS (AI VISION SERVER-SIDE)
   * Membandingkan label pengiriman dengan barang fisik yang dipacking.
   * ==========================================================================
   */
  app.post('/api/packing-verify/read-label', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const imgCheck = parseAndValidateImageDataUrl(req.body?.imageDataUrl);
    if (!imgCheck.valid) {
      return res.status(400).json({
        status: 'error',
        message: imgCheck.error,
      });
    }

    try {
      const result = await readShippingLabelWithGemini(
        imgCheck.mimeType,
        imgCheck.base64Data
      );
      return res.json({
        status: 'ok',
        ...result,
      });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 502;
      return res.status(status).json({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal membaca detail produk pada label pengiriman.',
      });
    }
  });

  app.post('/api/packing-verify/check-items', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const itemsImgCheck = parseAndValidateImageDataUrl(
      req.body?.itemsImageDataUrl
    );
    if (!itemsImgCheck.valid) {
      return res.status(400).json({
        status: 'error',
        message: itemsImgCheck.error,
      });
    }

    let labelImage: { mimeType: string; base64Data: string } | null = null;
    if (req.body?.labelImageDataUrl) {
      const labelImgCheck = parseAndValidateImageDataUrl(
        req.body.labelImageDataUrl
      );
      if (!labelImgCheck.valid) {
        return res.status(400).json({
          status: 'error',
          message: `Foto label tidak valid: ${labelImgCheck.error}`,
        });
      }
      labelImage = {
        mimeType: labelImgCheck.mimeType,
        base64Data: labelImgCheck.base64Data,
      };
    }

    const knownLabelItems: PackingItemSpec[] = Array.isArray(req.body?.labelItems)
      ? req.body.labelItems
          .slice(0, 20)
          .map((item: Partial<PackingItemSpec>) => sanitizePackingItem(item))
          .filter((item: PackingItemSpec | null): item is PackingItemSpec => item !== null)
      : [];

    try {
      const verification = await verifyPackedItemsWithGemini({
        itemsImage: {
          mimeType: itemsImgCheck.mimeType,
          base64Data: itemsImgCheck.base64Data,
        },
        labelImage,
        knownLabelItems,
        autoCheck: Boolean(req.body?.autoCheck),
      });

      if (verification.status === 'mismatch') {
        appendServerLogKejadian(
          auth.session.nama,
          'Peringatan beda barang',
          String(req.body?.nomorOrder || '').trim(),
          String(req.body?.nomorResi || '').trim(),
          verification.summary
        );
      }

      return res.json({
        status: 'ok',
        verification,
      });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 502;
      return res.status(status).json({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal memeriksa kesesuaian barang dengan label.',
      });
    }
  });

  app.post('/api/pickup-verify/check-handoff', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const imgCheck = parseAndValidateImageDataUrl(req.body?.imageDataUrl);
    if (!imgCheck.valid) {
      return res.status(400).json({
        status: 'error',
        message: imgCheck.error,
      });
    }

    try {
      const result = await detectCourierHandoffWithGemini(
        imgCheck.mimeType,
        imgCheck.base64Data
      );
      return res.json({
        status: 'ok',
        ...result,
      });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 502;
      return res.status(status).json({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Gagal mendeteksi penyerahan paket ke kurir.',
      });
    }
  });

  /**
   * Endpoint membaca Data Packing (wajib membawa token sesi aktif; Packer hanya menerima baris miliknya sendiri)
   */
  app.get('/api/data-packing', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const effectiveScriptUrl = getServerGasScriptUrl(req.query.scriptUrl);
    if (effectiveScriptUrl) {
      try {
        const gasResp = await fetch(effectiveScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'getDataPacking',
            token: auth.session.token,
          }),
        });
        const gasText = await gasResp.text();
        const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
        if (parsed.ok && parsed.data) {
          recordGasSchemaFromResponse(parsed.data);
        }
        if (parsed.ok && parsed.data && Array.isArray(parsed.data.orders)) {
          const remoteOrders = (parsed.data.orders as Array<Record<string, unknown>>).map((r) => {
            const nomorOrder = cleanColumnNumber(r.nomorOrder);
            const nomorResi = cleanColumnNumber(r.nomorResi);
            return {
              nomorOrder,
              nomorResi,
              namaPacker: String(r.namaPacker ?? '').trim(),
              tanggalPacking: String(r.tanggalPacking ?? '').trim(),
              jamPacking: normalizeServerTimeHHMM(r.jamPacking),
              linkVideo: String(r.linkVideo ?? '').trim(),
              perangkat: String(r.perangkat ?? '').trim(),
              product: String(r.product ?? '').trim(),
              ceklisProduk: String(r.ceklisProduk ?? '').trim(),
              sumber: detectOrderSource(nomorOrder, nomorResi),
            };
          });

          const mergedOrders = mergePackingRowsInitial(
            remoteOrders,
            serverDataPackingRows
          ).map((row) => ({
            ...row,
            sumber: detectOrderSource(row.nomorOrder, row.nomorResi),
          }));

          if (auth.session.peran === 'Admin') {
            serverDataPackingRows.length = 0;
            serverDataPackingRows.push(...mergedOrders);
            persistDbToDisk();
          }

          const visibleOrders = filterServerOrdersBySession(
            mergedOrders,
            auth.session
          );

          let cleanPatterns: ServerPolaNomorRow[] = serverPolaNomorRows;
          if (Array.isArray(parsed.data.patterns) && parsed.data.patterns.length > 0) {
            cleanPatterns = sanitizePolaNomorRows(
              parsed.data.patterns as ServerPolaNomorRow[]
            );
            serverPolaNomorRows.length = 0;
            for (const p of cleanPatterns) {
              serverPolaNomorRows.push(p);
            }
          }
          if (Array.isArray(parsed.data.devices) && parsed.data.devices.length > 0) {
            serverDaftarPerangkat.length = 0;
            for (const d of parsed.data.devices as ServerDaftarPerangkatRow[]) {
              serverDaftarPerangkat.push(d);
            }
          }

          return res.json({
            status: 'ok',
            source: 'gas',
            role: auth.session.peran,
            orders: visibleOrders,
            total: visibleOrders.length,
            gasSchemaStatus: getPublicGasSchemaStatus(),
            patterns: cleanPatterns,
            devices:
              Array.isArray(parsed.data.devices) && parsed.data.devices.length > 0
                ? parsed.data.devices
                : serverDaftarPerangkat,
          });
        }
      } catch {
        // Gunakan cache server lokal jika Apps Script sedang tidak terjangkau
      }
    }

    const visibleOrders = filterServerOrdersBySession(
      serverDataPackingRows,
      auth.session
    );
    return res.json({
      status: 'ok',
      source: 'local',
      role: auth.session.peran,
      orders: visibleOrders,
      total: visibleOrders.length,
      gasSchemaStatus: getPublicGasSchemaStatus(),
      patterns: serverPolaNomorRows,
      devices: serverDaftarPerangkat,
    });
  });

  /**
   * Catat baris scan ke Data Packing & Google Spreadsheet secara realtime segera setelah scan dimulai
   */
  app.post('/api/data-packing/record-scan', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const {
      scriptUrl,
      nomorOrder,
      nomorResi,
      scannedCode,
      namaPacker,
      tanggalPacking,
      jamPacking,
      perangkat,
      product,
      ceklisProduk,
      isManualInput,
    } = req.body || {};

    const cleanOrder = cleanColumnNumber(nomorOrder);
    const cleanResi = cleanColumnNumber(nomorResi);
    if (!cleanOrder && !cleanResi) {
      return res.status(400).json({
        status: 'error',
        message: 'Nomor Order atau Nomor Resi tidak ditemukan.',
      });
    }

    const { tanggalDDMMYYYY, jamHHMM } = getWibDateAndTime();
    const effectivePacker = String(namaPacker || auth.session.nama || '').trim();
    const effectiveTanggal = String(tanggalPacking || tanggalDDMMYYYY).trim();
    const effectiveJam = normalizeServerTimeHHMM(jamPacking) || jamHHMM;
    const effectivePerangkat = String(perangkat ?? '').trim();
    const effectiveProduct = String(product || '').trim();
    const effectiveChecklist = String(ceklisProduk || '').trim();

    await withServerScriptLock(() => {
      upsertServerDataPackingRow({
        nomorOrder: cleanOrder,
        nomorResi: cleanResi,
        scannedCode: cleanColumnNumber(scannedCode),
        namaPacker: effectivePacker,
        tanggalPacking: effectiveTanggal,
        jamPacking: effectiveJam,
        linkVideo: '',
        perangkat: effectivePerangkat,
        product: effectiveProduct,
        ceklisProduk: effectiveChecklist,
        isManualInput: Boolean(isManualInput),
        preserveExistingLinkIfEmpty: true,
      });
      broadcastRealtimeSync('scan_started');
    });

    const effectiveScriptUrl = getServerGasScriptUrl(scriptUrl);
    let syncedToGas = false;
    if (effectiveScriptUrl) {
      try {
        const scanMetaPayload = {
          nomorOrder: cleanOrder,
          nomorResi: cleanResi,
          scannedCode: cleanColumnNumber(scannedCode) || cleanOrder || cleanResi,
          namaPacker: effectivePacker,
          tanggalPackingStarted: effectiveTanggal,
          jamPackingStarted: effectiveJam,
          perangkat: effectivePerangkat,
          product: effectiveProduct,
          ceklisProduk: effectiveChecklist,
          isManualInput: Boolean(isManualInput),
          awaitingTypeSelection: false,
          driveFileUrl: '',
        };
        const gasResp = await fetch(effectiveScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'recordScanStarted',
            token: auth.session.token,
            scanMetadata: scanMetaPayload,
            metadata: scanMetaPayload,
            videoBase64: '',
          }),
        });
        const gasText = await gasResp.text();
        const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
        if (parsed.ok && parsed.data) {
          recordGasSchemaFromResponse(parsed.data);
        }
        syncedToGas = parsed.ok;
      } catch {
        // Tetap tercatat di server lokal & akan dilengkapi saat upload video selesai
      }
    }

    return res.json({
      status: 'ok',
      syncedToGas,
      orders: filterServerOrdersBySession(serverDataPackingRows, auth.session),
    });
  });

  /**
   * Perbarui kolom Product dan Ceklis Produk secara realtime saat scan / verifikasi QC berjalan
   */
  app.post('/api/data-packing/update-product-check', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const {
      scriptUrl,
      nomorOrder,
      nomorResi,
      scannedCode,
      product,
      ceklisProduk,
    } = req.body || {};

    const cleanOrder = cleanColumnNumber(nomorOrder);
    const cleanResi = cleanColumnNumber(nomorResi);
    const cleanScan = cleanColumnNumber(scannedCode);
    const cleanProduct = String(product || '').trim();
    const cleanChecklist = String(ceklisProduk || '').trim();

    if (!cleanOrder && !cleanResi && !cleanScan) {
      return res.status(400).json({
        status: 'error',
        message: 'Nomor Order atau Nomor Resi wajib diisi.',
      });
    }

    await withServerScriptLock(() => {
      upsertServerDataPackingRow({
        nomorOrder: cleanOrder,
        nomorResi: cleanResi,
        scannedCode: cleanScan,
        product: cleanProduct,
        ceklisProduk: cleanChecklist,
        preserveExistingLinkIfEmpty: true,
      });
      broadcastRealtimeSync('product_checklist_updated');
    });

    const effectiveScriptUrl = getServerGasScriptUrl(scriptUrl);
    if (effectiveScriptUrl) {
      try {
        const gasResp = await fetch(effectiveScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'updateDataPackingProduct',
            token: auth.session.token,
            metadata: {
              nomorOrder: cleanOrder,
              nomorResi: cleanResi,
              scannedCode: cleanScan || cleanOrder || cleanResi,
              product: cleanProduct,
              ceklisProduk: cleanChecklist,
            },
          }),
        });
        const gasText = await gasResp.text();
        const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
        if (parsed.ok && parsed.data) {
          recordGasSchemaFromResponse(parsed.data);
        }
      } catch {
        // Tetap aman tersimpan lokal
      }
    }

    return res.json({
      status: 'ok',
      orders: filterServerOrdersBySession(serverDataPackingRows, auth.session),
    });
  });

  /**
   * ==========================================================================
   * INTEGRASI POS PANCAKE (Koneksi Shop ID + API Key Server-Side & Tarik Order)
   * ==========================================================================
   */
  app.get('/api/drive-folder/config', (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    return res.json({
      status: 'ok',
      driveFolder: getPublicDriveFolderConfig(),
    });
  });

  app.post('/api/drive-folder/config', (req, res) => {
    const auth = verifyRequestToken(req, true);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const rawName = String(req.body?.driveRootFolderName ?? '').trim();
    const rawIdOrUrl = String(req.body?.driveRootFolderId ?? '').trim();
    const validation = validateGoogleDriveFolderIdInput(rawIdOrUrl);
    if (!validation.valid) {
      return res.status(400).json({
        status: 'error',
        message: validation.error || 'Link atau ID Folder Google Drive tidak valid.',
      });
    }

    serverDriveFolderConfig.driveRootFolderName =
      rawName || 'Rekaman_Packing_ECommerce';
    serverDriveFolderConfig.driveRootFolderId = validation.folderId;
    serverDriveFolderConfig.source = validation.folderId ? 'saved' : 'default';
    persistDbToDisk();
    broadcastRealtimeSync('drive_folder_updated');

    return res.json({
      status: 'ok',
      driveFolder: getPublicDriveFolderConfig(),
      message: validation.folderId
        ? 'Folder tujuan Google Drive (berdasarkan Link/ID) berhasil disimpan untuk semua perangkat.'
        : 'Nama folder utama Google Drive berhasil disimpan.',
    });
  });

  app.get('/api/pancake/status', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    tryHydratePancakeFromSealedRequest(req);
    await hydratePancakeConfigFromGasIfNeeded(
      req.query.scriptUrl,
      auth.session.token,
      true
    );
    return res.json({
      status: 'ok',
      pancake: getPublicPancakeConfig(),
      sealedConfig: sealCurrentPancakeConfig(),
    });
  });

  app.post('/api/pancake/connect', async (req, res) => {
    const auth = verifyRequestToken(req, true);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const shopCheck = validatePancakeShopId(req.body?.shopId);
    if (!shopCheck.valid) {
      return res.status(400).json({ status: 'error', message: shopCheck.error });
    }
    tryHydratePancakeFromSealedRequest(req);
    await hydratePancakeConfigFromGasIfNeeded(
      req.body?.scriptUrl,
      auth.session.token
    );
    const incomingKeyRaw = String(req.body?.apiKey || '').trim();
    const resolvedKey =
      incomingKeyRaw ||
      activePancakeApiKey ||
      String(process.env.PANCAKE_API_KEY || '').trim();
    const keyCheck = validatePancakeApiKey(resolvedKey);
    if (!keyCheck.valid) {
      return res.status(400).json({ status: 'error', message: keyCheck.error });
    }

    try {
      const testUrl = buildPancakeApiUrl(
        `shops/${encodeURIComponent(shopCheck.shopId)}/orders`,
        {
          api_key: keyCheck.apiKey,
          page_size: 1,
          page_number: 1,
        }
      );
      const apiRes = await fetch(testUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const apiJson = (await apiRes.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
        error?: string;
        data?: unknown[];
      };

      if (!apiRes.ok || apiJson.success === false) {
        const errMsg =
          apiJson.message ||
          apiJson.error ||
          `POS Pancake menolak koneksi (HTTP ${apiRes.status}). Periksa Shop ID & API Key Anda.`;
        serverPancakeConfig.lastError = errMsg;
        return res.status(400).json({ status: 'error', message: errMsg });
      }

      pancakeExplicitlyDisconnected = false;
      serverPancakeConfig.connected = true;
      serverPancakeConfig.shopId = shopCheck.shopId;
      serverPancakeConfig.shopName = `Shop ${shopCheck.shopId}`;
      serverPancakeConfig.autoLookupOnScan = req.body?.autoLookupOnScan !== false;
      serverPancakeConfig.lastError = null;
      activePancakeApiKey = keyCheck.apiKey;
      persistDbToDisk();
      const cloudSaved = await syncPancakeConfigToGas(
        req.body?.scriptUrl,
        auth.session.token,
        'savePancakeConfig'
      );

      return res.json({
        status: 'ok',
        cloudSaved,
        message: cloudSaved
          ? 'POS Pancake terhubung & tersimpan permanen di server dan Apps Script!'
          : 'POS Pancake terhubung & tersimpan permanen untuk sesi berikutnya.',
        pancake: getPublicPancakeConfig(),
        sealedConfig: sealCurrentPancakeConfig(),
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Gagal menghubungi POS Pancake: ${err.message}`
          : 'Gagal menghubungi server POS Pancake.';
      serverPancakeConfig.lastError = msg;
      return res.status(502).json({ status: 'error', message: msg });
    }
  });

  app.post('/api/pancake/disconnect', async (req, res) => {
    const auth = verifyRequestToken(req, true);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    pancakeExplicitlyDisconnected = true;
    serverPancakeConfig.connected = false;
    serverPancakeConfig.shopId = '';
    serverPancakeConfig.shopName = '';
    serverPancakeConfig.lastError = null;
    activePancakeApiKey = '';
    persistDbToDisk();
    await syncPancakeConfigToGas(
      req.body?.scriptUrl,
      auth.session.token,
      'clearPancakeConfig'
    );
    return res.json({
      status: 'ok',
      pancake: getPublicPancakeConfig(),
    });
  });

  app.post('/api/pancake/sync-orders', async (req, res) => {
    const auth = verifyRequestToken(req, true);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    tryHydratePancakeFromSealedRequest(req);
    await hydratePancakeConfigFromGasIfNeeded(
      req.body?.scriptUrl,
      auth.session.token
    );
    const resolvedPancake = resolveEffectivePancakeCredentials();
    const effectiveKey = resolvedPancake.apiKey;
    if (!resolvedPancake.connected || !resolvedPancake.shopId || !effectiveKey) {
      return res.status(400).json({
        status: 'error',
        message: 'POS Pancake belum terhubung. Masukkan Shop ID & API Key terlebih dahulu.',
      });
    }

    try {
      const pageSize = Math.min(100, Math.max(10, Number(req.body?.pageSize) || 50));
      const ordersUrl = buildPancakeApiUrl(
        `shops/${encodeURIComponent(resolvedPancake.shopId)}/orders`,
        {
          api_key: effectiveKey,
          page_size: pageSize,
          page_number: 1,
        }
      );
      const apiRes = await fetch(ordersUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const apiJson = (await apiRes.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
        data?: unknown[];
      };
      if (!apiRes.ok || apiJson.success === false || !Array.isArray(apiJson.data)) {
        const errMsg =
          apiJson.message || `Gagal menarik order POS Pancake (HTTP ${apiRes.status}).`;
        serverPancakeConfig.lastError = errMsg;
        return res.status(502).json({ status: 'error', message: errMsg });
      }

      let importedCount = 0;
      await withServerScriptLock(() => {
        for (const rawOrder of apiJson.data || []) {
          const mapped = mapPancakeOrderToPackBuktiRow(rawOrder);
          if (!mapped) continue;
          upsertServerDataPackingRow({
            nomorOrder: mapped.nomorOrder,
            nomorResi: mapped.nomorResi,
            product: mapped.productText,
            ceklisProduk: mapped.productText ? '☐ Belum Dicek' : '',
            preserveExistingLinkIfEmpty: true,
          });
          importedCount++;
        }
        serverPancakeConfig.syncedOrdersCount = importedCount;
        serverPancakeConfig.lastSyncedAt = formatWibDateTimeShort(new Date());
        serverPancakeConfig.lastError = null;
        persistDbToDisk();
        broadcastRealtimeSync('pancake_synced');
      });

      return res.json({
        status: 'ok',
        importedCount,
        pancake: getPublicPancakeConfig(),
        orders: serverDataPackingRows,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Gagal sinkron order POS Pancake: ${err.message}`
          : 'Gagal sinkron order POS Pancake.';
      serverPancakeConfig.lastError = msg;
      return res.status(502).json({ status: 'error', message: msg });
    }
  });

  app.post('/api/pancake/lookup-order', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const scannedCode = cleanColumnNumber(req.body?.scannedCode);
    const nomorOrder = cleanColumnNumber(req.body?.nomorOrder);
    const nomorResi = cleanColumnNumber(req.body?.nomorResi);
    const candidates = [nomorOrder, nomorResi, scannedCode].filter(Boolean);
    if (candidates.length === 0) {
      return res.json({ status: 'ok', found: false, items: [], productText: '' });
    }

    // 1. Cek di cache Data Packing (Google Sheet / sinkronisasi sebelumnya) terlebih dahulu
    const candidateLower = candidates.map((c) => c.replace(/^#/, '').toLowerCase());
    const localMatched = serverDataPackingRows.find((r) => {
      const rOrd = r.nomorOrder.trim().replace(/^#/, '').toLowerCase();
      const rResi = r.nomorResi.trim().replace(/^#/, '').toLowerCase();
      return (
        Boolean(r.product && r.product.trim()) &&
        candidateLower.some((c) => (rOrd && rOrd === c) || (rResi && rResi === c))
      );
    });

    if (localMatched && localMatched.product) {
      return res.json({
        status: 'ok',
        found: true,
        source: 'sheet',
        nomorOrder: localMatched.nomorOrder,
        nomorResi: localMatched.nomorResi,
        productText: localMatched.product,
        ceklisProduk: localMatched.ceklisProduk || '',
        items: parseProductListText(localMatched.product),
      });
    }

    // 2. Jika POS Pancake terhubung, cari order langsung via search API POS Pancake
    tryHydratePancakeFromSealedRequest(req);
    await hydratePancakeConfigFromGasIfNeeded(
      req.body?.scriptUrl,
      auth.session.token
    );
    const resolvedLookup = resolveEffectivePancakeCredentials();
    const effectiveKey = resolvedLookup.apiKey;
    if (
      !resolvedLookup.connected ||
      !resolvedLookup.shopId ||
      !effectiveKey
    ) {
      return res.json({
        status: 'ok',
        found: false,
        pancakeConnected: false,
        reason: 'pancake_not_connected',
        items: [],
        productText: '',
      });
    }

    try {
      const uniqueQueries = Array.from(
        new Set(
          [nomorResi, nomorOrder, scannedCode]
            .map((v) => String(v || '').trim().replace(/^#/, ''))
            .filter(Boolean)
        )
      );
      let matched = null;
      for (const searchQuery of uniqueQueries) {
        const lookupUrl = buildPancakeApiUrl(
          `shops/${encodeURIComponent(resolvedLookup.shopId)}/orders`,
          {
            api_key: effectiveKey,
            search: searchQuery,
            page_size: 10,
            page_number: 1,
          }
        );
        const apiRes = await fetch(lookupUrl, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        if (!apiRes.ok) continue;
        const apiJson = (await apiRes.json().catch(() => ({}))) as {
          data?: unknown[];
        };
        const candidateMatch = matchPancakeOrderByCode(
          apiJson.data || [],
          candidates
        );
        if (candidateMatch && candidateMatch.items.length > 0) {
          matched = candidateMatch;
          break;
        }
      }
      if (!matched || matched.items.length === 0) {
        return res.json({
          status: 'ok',
          found: false,
          pancakeConnected: true,
          reason: 'not_found',
          items: [],
          productText: '',
        });
      }

      await withServerScriptLock(() => {
        upsertServerDataPackingRow({
          nomorOrder: matched.nomorOrder || nomorOrder,
          nomorResi: matched.nomorResi || nomorResi,
          scannedCode,
          product: matched.productText,
          ceklisProduk: '☐ Belum Dicek',
          preserveExistingLinkIfEmpty: true,
        });
        broadcastRealtimeSync('pancake_lookup');
      });

      return res.json({
        status: 'ok',
        found: true,
        pancakeConnected: true,
        source: 'pancake',
        nomorOrder: matched.nomorOrder,
        nomorResi: matched.nomorResi,
        productText: matched.productText,
        items: matched.items,
      });
    } catch {
      return res.json({
        status: 'ok',
        found: false,
        pancakeConnected: true,
        reason: 'api_error',
        items: [],
        productText: '',
      });
    }
  });

  /**
   * Endpoint Ekspor CSV Data Packing & Log Kejadian (diperiksa di server: HANYA Admin dengan token valid)
   */
  app.get('/api/export-csv/data-packing', (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    return res.json({
      status: 'ok',
      orders: serverDataPackingRows,
      total: serverDataPackingRows.length,
    });
  });

  app.get('/api/export-csv/log-kejadian', (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    return res.json({
      status: 'ok',
      logs: serverLogKejadian,
      total: serverLogKejadian.length,
    });
  });

  // [AWAL BAGIAN YANG DIGANTI DI server.ts: Simpan "Jam Packing" di /api/data-packing/modify & /api/data-packing/classify-unlisted]
  /**
   * Endpoint khusus Admin untuk menambah / menempel / menghapus baris di Data Packing
   */
  app.post('/api/data-packing/modify', (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const { rows, action } = req.body || {};
    if (Array.isArray(rows)) {
      if (action === 'appendSheetRows') {
        for (const r of rows) {
          const nomorOrder = cleanColumnNumber(r.nomorOrder);
          const nomorResi = cleanColumnNumber(r.nomorResi);
          serverDataPackingRows.push({
            nomorOrder,
            nomorResi,
            namaPacker: String(r.namaPacker ?? '').trim(),
            tanggalPacking: String(r.tanggalPacking ?? '').trim(),
            jamPacking: normalizeServerTimeHHMM(r.jamPacking),
            linkVideo: String(r.linkVideo ?? '').trim(),
            perangkat: String(r.perangkat ?? '').trim(),
            product: String(r.product ?? '').trim(),
            ceklisProduk: String(r.ceklisProduk ?? '').trim(),
            sumber: detectOrderSource(nomorOrder, nomorResi),
          });
        }
      } else {
        serverDataPackingRows.length = 0;
        for (const r of rows) {
          const nomorOrder = cleanColumnNumber(r.nomorOrder);
          const nomorResi = cleanColumnNumber(r.nomorResi);
          serverDataPackingRows.push({
            nomorOrder,
            nomorResi,
            namaPacker: String(r.namaPacker ?? '').trim(),
            tanggalPacking: String(r.tanggalPacking ?? '').trim(),
            jamPacking: normalizeServerTimeHHMM(r.jamPacking),
            linkVideo: String(r.linkVideo ?? '').trim(),
            perangkat: String(r.perangkat ?? '').trim(),
            product: String(r.product ?? '').trim(),
            ceklisProduk: String(r.ceklisProduk ?? '').trim(),
            sumber: detectOrderSource(nomorOrder, nomorResi),
          });
        }
      }
      broadcastRealtimeSync('orders_modified');
    }

    return res.json({
      status: 'ok',
      orders: serverDataPackingRows,
      total: serverDataPackingRows.length,
    });
  });

  /**
   * Simpan atau koreksi ("Tukar jenis") baris di "Data Packing" (9 Kolom):
   * Kolom yang tidak diketahui selalu dibiarkan KOSONG ("").
   */
  app.post('/api/data-packing/classify-unlisted', async (req, res) => {
    const {
      scriptUrl,
      nomorOrder,
      nomorResi,
      scannedCode,
      namaPacker,
      tanggalPacking,
      jamPacking,
      linkVideo,
      perangkat,
      product,
      ceklisProduk,
      swapColumns,
    } = req.body || {};

    const cleanOrder = cleanColumnNumber(nomorOrder);
    const cleanResi = cleanColumnNumber(nomorResi);
    const cleanScan = cleanColumnNumber(scannedCode);
    const cleanPacker = String(namaPacker || '').trim();
    const cleanTanggal = String(
      tanggalPacking || getWibDateAndTime().tanggalDDMMYYYY
    ).trim();
    const cleanJam = normalizeServerTimeHHMM(jamPacking);
    const cleanLink = String(linkVideo || '').trim();
    const cleanPerangkat = String(perangkat ?? '').trim();
    const cleanProduct = String(product ?? '').trim();
    const cleanChecklist = String(ceklisProduk ?? '').trim();

    if (!cleanOrder && !cleanResi) {
      return res.status(400).json({
        status: 'error',
        message: 'Nomor Order atau Nomor Resi wajib dipilih sebelum disimpan.',
      });
    }

    await withServerScriptLock(() => {
      let matched = false;
      for (const row of serverDataPackingRows) {
        const rowOrdLower = row.nomorOrder.trim().toLowerCase();
        const rowResiLower = row.nomorResi.trim().toLowerCase();
        const matchOrder =
          cleanOrder &&
          (rowOrdLower === cleanOrder.toLowerCase() ||
            (swapColumns && rowResiLower === cleanOrder.toLowerCase()));
        const matchResi =
          cleanResi &&
          (rowResiLower === cleanResi.toLowerCase() ||
            (swapColumns && rowOrdLower === cleanResi.toLowerCase()));
        const matchScan =
          cleanScan &&
          (rowOrdLower === cleanScan.toLowerCase() ||
            rowResiLower === cleanScan.toLowerCase());

        if (matchOrder || matchResi || (swapColumns && matchScan)) {
          if (swapColumns) {
            row.nomorOrder = cleanOrder;
            row.nomorResi = cleanResi;
          } else {
            if (cleanOrder) row.nomorOrder = cleanOrder;
            if (cleanResi) row.nomorResi = cleanResi;
          }
          if (cleanPacker) row.namaPacker = cleanPacker;
          if (cleanTanggal) row.tanggalPacking = cleanTanggal;
          if (cleanJam) row.jamPacking = cleanJam;
          if (cleanLink) row.linkVideo = cleanLink;
          if (perangkat !== undefined) row.perangkat = cleanPerangkat;
          if (cleanProduct) row.product = cleanProduct;
          if (cleanChecklist) row.ceklisProduk = cleanChecklist;
          row.sumber = detectOrderSource(row.nomorOrder, row.nomorResi);
          matched = true;
        }
      }

      if (!matched) {
        serverDataPackingRows.push({
          nomorOrder: cleanOrder,
          nomorResi: cleanResi,
          namaPacker: cleanPacker,
          tanggalPacking: cleanTanggal,
          jamPacking: cleanJam,
          linkVideo: cleanLink,
          perangkat: cleanPerangkat,
          product: cleanProduct,
          ceklisProduk: cleanChecklist,
          sumber: detectOrderSource(cleanOrder, cleanResi),
        });
      }

      broadcastRealtimeSync('orders_classified');
    });

    const effectiveScriptUrl = getServerGasScriptUrl(scriptUrl);
    if (effectiveScriptUrl) {
      try {
        const classifyPayload = {
          nomorOrder: cleanOrder,
          nomorResi: cleanResi,
          scannedCode: cleanScan || cleanOrder || cleanResi,
          namaPacker: cleanPacker,
          tanggalPacking: cleanTanggal,
          tanggalPackingStarted: cleanTanggal,
          jamPacking: cleanJam,
          jamPackingStarted: cleanJam,
          linkVideo: cleanLink,
          driveFileUrl: cleanLink,
          perangkat: cleanPerangkat,
          product: cleanProduct,
          ceklisProduk: cleanChecklist,
          swapColumns: Boolean(swapColumns),
          awaitingTypeSelection: false,
        };
        const gasResp = await fetch(effectiveScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'classifyDataPacking',
            classifyData: classifyPayload,
            metadata: classifyPayload,
            videoBase64: '',
          }),
        });
        const gasText = await gasResp.text();
        const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
        if (parsed.ok && parsed.data) {
          recordGasSchemaFromResponse(parsed.data);
        }
      } catch {
        // Tetap tersimpan di server lokal
      }
    }

    return res.json({
      status: 'ok',
      orders: serverDataPackingRows,
      total: serverDataPackingRows.length,
    });
  });
  // [AKHIR BAGIAN YANG DIGANTI DI server.ts: Simpan "Jam Packing" di /api/data-packing/modify & /api/data-packing/classify-unlisted]

  /**
   * Endpoint Pickup (Penyerahan Paket — Scan Resi Tanpa Video):
   * - GET /api/pickups: ambil daftar pickup (butuh token sesi valid)
   * - POST /api/pickups/scan: validasi Nomor Resi terhadap Data Packing (linkVideo terisi / bukti lokal) & langsung simpan
   */
  app.get('/api/pickups', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const effectiveScriptUrl = getServerGasScriptUrl(req.query.scriptUrl);
    if (effectiveScriptUrl) {
      try {
        const gasResp = await fetch(effectiveScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'getPickups',
            token: auth.session.token,
          }),
        });
        const gasText = await gasResp.text();
        const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
        if (parsed.ok && parsed.data) {
          recordGasSchemaFromResponse(parsed.data);
        }
        if (parsed.ok && parsed.data && Array.isArray(parsed.data.pickups)) {
          const remotePickups = parsed.data.pickups as ServerPickupRecord[];
          const merged = mergePickupRowsInitial(serverPickupRecords, remotePickups);
          serverPickupRecords.length = 0;
          serverPickupRecords.push(...merged);
          persistDbToDisk();
        }
      } catch {
        // Tetap gunakan cache pickup server lokal
      }
    }

    return res.json({
      status: 'ok',
      pickups: serverPickupRecords,
      total: serverPickupRecords.length,
    });
  });

  // [AWAL BAGIAN YANG DIGANTI DI server.ts: Endpoint POST /api/pickups/scan Mencari di Nomor Order & Nomor Resi + Deteksi Jenis Nomor Sama dengan Tab Rekam]
  app.post('/api/pickups/scan', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const scanResult = await withServerScriptLock(() => {
      const rawCode = String(
        req.body?.code ?? req.body?.scannedCode ?? req.body?.nomorResi ?? ''
      ).trim();
      if (!rawCode || rawCode === '-' || rawCode.length > 120) {
        return {
          status: 400,
          body: {
            status: 'error',
            message: 'Nomor order atau resi pickup tidak valid.',
          },
        };
      }

      const perangkat = String(req.body?.perangkat ?? '').trim() || '-';
      const hasLocalProof = Boolean(req.body?.hasLocalProof);
      const localNomorResi = String(req.body?.localNomorResi ?? '').trim();
      const localNomorOrder = String(req.body?.localNomorOrder ?? '').trim();

      const localProofRecordings: RecordingRecord[] = hasLocalProof
        ? [
            {
              id: 'local-proof',
              tanggal: '',
              jamMulai: '',
              jamSelesai: '',
              durasiDetik: 0,
              durasiFormatted: '00:00',
              namaPacker: auth.session.nama,
              nomorOrder: localNomorOrder,
              nomorResi: localNomorResi,
              scannedCode: rawCode,
              uploadStatus: 'pending',
              awaitingTypeSelection: false,
              driveFileUrl: '',
              driveFolderPath: '',
              fileName: '',
              perangkat,
              version: 1,
              isManualInput: false,
              retryCount: 0,
            },
          ]
        : [];

      const evaluation = evaluatePickupScan(
        rawCode,
        serverDataPackingRows,
        localProofRecordings,
        serverPickupRecords,
        auth.session.nama,
        perangkat,
        new Date(),
        serverPolaNomorRows
      );

      if (evaluation.outcome === 'not_found') {
        return {
          status: 200,
          body: {
            status: 'ok',
            outcome: 'not_found',
            message: evaluation.message,
            scannedCode: evaluation.scannedCode,
            detectedType: evaluation.detectedType,
            nomorOrder: evaluation.nomorOrder,
            nomorResi: evaluation.nomorResi,
            pickups: serverPickupRecords,
          },
        };
      }

      if (evaluation.outcome === 'already_picked_up') {
        return {
          status: 200,
          body: {
            status: 'ok',
            outcome: 'already_picked_up',
            message: evaluation.message,
            scannedCode: evaluation.scannedCode,
            detectedType: evaluation.detectedType,
            nomorOrder: evaluation.nomorOrder,
            nomorResi: evaluation.nomorResi,
            existingPickup: evaluation.existingPickup,
            pickups: serverPickupRecords,
          },
        };
      }

      if (evaluation.outcome === 'ready_for_instant_recording') {
        return {
          status: 200,
          body: {
            status: 'ok',
            outcome: 'ready_for_instant_recording',
            message: evaluation.message,
            scannedCode: evaluation.scannedCode,
            detectedType: evaluation.detectedType,
            jenisPickup: 'Instant',
            nomorOrder: evaluation.nomorOrder,
            nomorResi: evaluation.nomorResi,
            pickups: serverPickupRecords,
          },
        };
      }

      serverPickupRecords.unshift(evaluation.pickupRecord);
      broadcastRealtimeSync('pickup_reguler_added');

      return {
        status: 200,
        savedPickup: evaluation.pickupRecord,
        body: {
          status: 'ok',
          outcome: 'success',
          message: evaluation.message,
          scannedCode: evaluation.scannedCode,
          detectedType: evaluation.detectedType,
          jenisPickup: 'Reguler',
          nomorOrder: evaluation.nomorOrder,
          nomorResi: evaluation.nomorResi,
          pickupRecord: evaluation.pickupRecord,
          pickups: serverPickupRecords,
        },
      };
    });

    // Jalankan sinkronisasi Google Sheet pickup Reguler di latar belakang agar scan pickup langsung merespons (<30ms)
    if (scanResult.savedPickup) {
      const effectiveScriptUrl = getServerGasScriptUrl(req.body?.scriptUrl);
      if (effectiveScriptUrl) {
        const bgPickup = scanResult.savedPickup;
        const bgToken = auth.session.token;
        void (async () => {
          try {
            const gasResp = await fetch(effectiveScriptUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'text/plain;charset=utf-8' },
              signal: AbortSignal.timeout(25_000),
              body: JSON.stringify({
                action: 'recordPickup',
                token: bgToken,
                pickupData: {
                  id: bgPickup.id,
                  nomorOrder: bgPickup.nomorOrder,
                  nomorResi: bgPickup.nomorResi,
                  jenisPickup: 'Reguler',
                  jenisDetail: formatPickupJenisForSheet(
                    bgPickup.nomorResi,
                    bgPickup.nomorOrder,
                    'Reguler'
                  ),
                  namaPetugas: bgPickup.namaPetugas,
                  tanggalPickup: bgPickup.tanggalPickup,
                  jamPickup: bgPickup.jamPickup,
                  perangkat: bgPickup.perangkat,
                  linkVideo: '',
                },
              }),
            });
            const gasText = await gasResp.text();
            const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
            if (parsed.ok && parsed.data) {
              recordGasSchemaFromResponse(parsed.data);
            }
          } catch {
            // Tetap tersimpan di server lokal
          }
        })();
      }
    }

    return res.status(scanResult.status).json(scanResult.body);
  });

  /**
   * Simpan pickup Jalur B (Paket Instant dengan video rekaman):
   * Mendukung unggahan langsung (videoBase64) maupun bertahap (uploadId + totalChunks).
   */
  app.post('/api/pickups/instant', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const {
      id: requestedId,
      nomorOrder,
      nomorResi,
      scannedCode,
      perangkat,
      durasiDetik,
      fileName: requestedFileName,
      dateFolder: requestedDateFolder,
      orderFolderName: requestedOrderFolderName,
      mimeType,
      videoBase64,
      uploadId,
      totalChunks,
      startedAtIso,
    } = req.body || {};

    const cleanOrder = String(nomorOrder || '').trim();
    const cleanResi = String(nomorResi || '').trim();
    const cleanScan = String(scannedCode || cleanOrder || cleanResi).trim();
    if (!cleanOrder && !cleanResi && !cleanScan) {
      return res.status(400).json({
        status: 'error',
        message: 'Nomor order atau resi pickup Instant tidak valid.',
      });
    }

    const recordId =
      typeof requestedId === 'string' &&
      /^[a-zA-Z0-9_-]{6,80}$/.test(requestedId.trim())
        ? requestedId.trim()
        : `pkp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const lowerMime = String(mimeType || '').toLowerCase();
    const ext = lowerMime.includes('mp4') ? 'mp4' : 'webm';
    const hasChunkedUpload =
      typeof uploadId === 'string' &&
      uploadId.trim().length > 0 &&
      Number.isInteger(Number(totalChunks)) &&
      Number(totalChunks) > 0;

    let chunkDir = '';
    let savedVideoPath = '';

    try {
      if (hasChunkedUpload) {
        chunkDir = getSafeChunkDir(uploadId);
        const total = Number(totalChunks);
        const buffers: Buffer[] = [];
        for (let i = 0; i < total; i++) {
          const p = path.join(chunkDir, `chunk_${i}.bin`);
          if (!fs.existsSync(p)) {
            return res.status(400).json({
              status: 'error',
              message: `Bagian video ke-${i + 1} dari ${total} belum diterima server.`,
            });
          }
          buffers.push(await fs.promises.readFile(p));
        }
        const merged = Buffer.concat(buffers);
        if (merged.length > 0) {
          fs.mkdirSync(PICKUP_VIDEO_TMP_ROOT, { recursive: true });
          savedVideoPath = path.join(PICKUP_VIDEO_TMP_ROOT, `${recordId}.${ext}`);
          await fs.promises.writeFile(savedVideoPath, merged);
        }
      } else if (typeof videoBase64 === 'string' && videoBase64.length > 0) {
        const cleanBase64 = sanitizeBase64Payload(videoBase64);
        const videoBuf = cleanBase64 ? Buffer.from(cleanBase64, 'base64') : Buffer.alloc(0);
        if (videoBuf.length > 0) {
          fs.mkdirSync(PICKUP_VIDEO_TMP_ROOT, { recursive: true });
          savedVideoPath = path.join(PICKUP_VIDEO_TMP_ROOT, `${recordId}.${ext}`);
          await fs.promises.writeFile(savedVideoPath, videoBuf);
        }
      }

      return await withServerScriptLock(async () => {
        const targetOrdersLower = extractNormalizedCodeTokens(cleanOrder).map((t) =>
          t.toLowerCase()
        );
        const targetResisLower = extractNormalizedCodeTokens(cleanResi).map((t) =>
          t.toLowerCase()
        );
        const targetScanLower = cleanScan.toLowerCase();

        const existingPickup = serverPickupRecords.find((p) => {
          const pOrderTokens = extractNormalizedCodeTokens(p.nomorOrder).map((t) =>
            t.toLowerCase()
          );
          const pResiTokens = extractNormalizedCodeTokens(p.nomorResi).map((t) =>
            t.toLowerCase()
          );
          if (
            targetResisLower.length > 0 &&
            pResiTokens.some((t) => targetResisLower.includes(t))
          ) {
            return true;
          }
          if (
            targetOrdersLower.length > 0 &&
            pOrderTokens.some((t) => targetOrdersLower.includes(t))
          ) {
            return true;
          }
          if (
            targetScanLower &&
            (pOrderTokens.includes(targetScanLower) ||
              pResiTokens.includes(targetScanLower))
          ) {
            return true;
          }
          return false;
        });

        if (existingPickup) {
          if (savedVideoPath && fs.existsSync(savedVideoPath)) {
            try {
              fs.unlinkSync(savedVideoPath);
            } catch {
              // ignore
            }
          }
          return res.json({
            status: 'ok',
            outcome: 'already_picked_up',
            message: 'Sudah di-pickup',
            existingPickup,
            pickups: serverPickupRecords,
          });
        }

        const nowDate =
          typeof startedAtIso === 'string' && startedAtIso
            ? new Date(startedAtIso)
            : new Date();
        const safeStartedDate = Number.isNaN(nowDate.getTime())
          ? new Date()
          : nowDate;
        // Lengkapi nomorOrder & tanggal packing asal dari serverDataPackingRows agar folder Drive menyatu
        const matchedPackingForPickup = serverDataPackingRows.find((r) => {
          const rOrd = String(r.nomorOrder || '').trim().toLowerCase();
          const rResiTokens = extractNormalizedCodeTokens(r.nomorResi).map((t) =>
            t.toLowerCase()
          );
          if (targetOrdersLower.length > 0 && rOrd && targetOrdersLower.includes(rOrd)) {
            return true;
          }
          if (
            targetResisLower.length > 0 &&
            rResiTokens.some((t) => targetResisLower.includes(t))
          ) {
            return true;
          }
          if (targetScanLower && (rOrd === targetScanLower || rResiTokens.includes(targetScanLower))) {
            return true;
          }
          return false;
        });
        const finalPickupOrder =
          cleanOrder || String(matchedPackingForPickup?.nomorOrder || '').trim();
        const finalPickupResi =
          cleanResi || String(matchedPackingForPickup?.nomorResi || '').trim();
        const resolvedFileName =
          typeof requestedFileName === 'string' && requestedFileName.trim()
            ? requestedFileName.trim()
            : buildPickupVideoFileName(
                safeStartedDate,
                finalPickupOrder || finalPickupResi || cleanScan,
                mimeType || 'video/webm',
                auth.session.nama
              );
        const resolvedDateFolder =
          String(matchedPackingForPickup?.tanggalPacking || '').trim() ||
          (typeof requestedDateFolder === 'string' && requestedDateFolder.trim()
            ? requestedDateFolder.trim()
            : getWibDateTimeParts(safeStartedDate).dateFolderDDMMYYYY);
        const resolvedOrderFolderName =
          buildDriveOrderFolderName(
            finalPickupOrder,
            finalPickupResi || cleanScan
          );

        const pickupRecord: ServerPickupRecord = {
          ...buildInstantPickupRecord({
            id: recordId,
            nomorOrder: finalPickupOrder,
            nomorResi: finalPickupResi,
            namaPetugas: auth.session.nama,
            perangkat: String(perangkat ?? '').trim() || '-',
            nowDate: new Date(),
            durasiDetik: Math.max(1, Number(durasiDetik) || 1),
            fileName: resolvedFileName,
            videoUrl: savedVideoPath ? `/api/pickups/video/${recordId}` : '',
          }),
          dateFolder: resolvedDateFolder,
          orderFolderName: resolvedOrderFolderName,
        };

        const effectiveScriptUrl = getServerGasScriptUrl(req.body?.scriptUrl);
        const driveFolderPayload = resolveEffectiveDriveFolder(
          req.body?.driveRootFolderName,
          req.body?.driveRootFolderId
        );

        serverPickupRecords.unshift(pickupRecord);
        broadcastRealtimeSync('pickup_instant_added');

        // Sinkronkan video pickup Instant ke Google Drive + Sheet di latar belakang
        // menggunakan Resumable Upload untuk video > 2 MB (tanpa batas 30 MB) agar Link Video selalu tercatat!
        if (effectiveScriptUrl) {
          void (async () => {
            try {
              let pickupVideoBase64 = '';
              let resumablePickupUrl = '';
              let resumablePickupFileId = '';
              if (savedVideoPath && fs.existsSync(savedVideoPath)) {
                const stat = await fs.promises.stat(savedVideoPath);
                if (stat.size > 2 * 1024 * 1024) {
                  const uploaded = await uploadLocalVideoToGoogleDriveViaResumable({
                    gasUrl: effectiveScriptUrl,
                    filePath: savedVideoPath,
                    fileName: resolvedFileName,
                    mimeType: mimeType || 'video/webm',
                    nomorOrder: pickupRecord.nomorOrder,
                    nomorResi: pickupRecord.nomorResi,
                    namaPacker: pickupRecord.namaPetugas,
                    dateFolder: resolvedDateFolder,
                    orderFolderName: resolvedOrderFolderName,
                    categoryFolder: 'Pickup',
                    driveRootFolderName: driveFolderPayload.driveRootFolderName,
                    driveRootFolderId: driveFolderPayload.driveRootFolderId,
                  });
                  if (uploaded) {
                    resumablePickupUrl = uploaded.fileUrl;
                    resumablePickupFileId = uploaded.fileId;
                  }
                }
                if (!resumablePickupUrl && stat.size <= 24 * 1024 * 1024) {
                  pickupVideoBase64 = (await fs.promises.readFile(savedVideoPath)).toString('base64');
                }
              }
              const gasResp = await fetch(effectiveScriptUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                signal: AbortSignal.timeout(60_000),
                body: JSON.stringify({
                  action: 'recordPickup',
                  token: auth.session.token,
                  pickupData: {
                    id: pickupRecord.id,
                    nomorOrder: pickupRecord.nomorOrder,
                    nomorResi: pickupRecord.nomorResi,
                    jenisPickup: 'Instant',
                    jenisDetail: formatPickupJenisForSheet(
                      pickupRecord.nomorResi,
                      pickupRecord.nomorOrder,
                      'Instant'
                    ),
                    namaPetugas: pickupRecord.namaPetugas,
                    waktuPickup: pickupRecord.waktuPickup,
                    tanggalPickup: pickupRecord.tanggalPickup,
                    jamPickup: pickupRecord.jamPickup,
                    perangkat: pickupRecord.perangkat,
                    fileName: resolvedFileName,
                    dateFolder: resolvedDateFolder,
                    orderFolderName: resolvedOrderFolderName,
                    ...driveFolderPayload,
                    mimeType: mimeType || 'video/webm',
                    linkVideo: resumablePickupUrl,
                    videoFileId: resumablePickupFileId,
                    videoBase64: resumablePickupUrl ? '' : pickupVideoBase64,
                  },
                }),
              });
              const gasText = await gasResp.text();
              const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
              if (parsed.ok && parsed.data) {
                recordGasSchemaFromResponse(parsed.data);
              }
              const finalUrl =
                (parsed.ok &&
                parsed.data &&
                typeof parsed.data.fileUrl === 'string' &&
                parsed.data.fileUrl.trim().startsWith('http')
                  ? parsed.data.fileUrl.trim()
                  : '') || resumablePickupUrl;
              if (finalUrl) {
                const target = serverPickupRecords.find((p) => p.id === pickupRecord.id);
                if (target) {
                  target.videoUrl = finalUrl;
                  persistDbToDisk();
                  broadcastRealtimeSync('pickup_instant_added');
                }
              }
            } catch {
              // Tetap tersimpan lokal bila Drive sedang sibuk
            }
          })();
        }

        return res.json({
          status: 'ok',
          outcome: 'success',
          message: 'Berhasil',
          pickupRecord,
          pickups: serverPickupRecords,
        });
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Gagal menyimpan video pickup Instant.';
      return res.status(400).json({ status: 'error', message });
    } finally {
      if (chunkDir) cleanupChunkDir(chunkDir);
    }
  });

  /**
   * Putar ulang video pickup Instant yang tersimpan sementara di server.
   */
  app.get('/api/pickups/video/:id', (req, res) => {
    const safeId = String(req.params.id || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) {
      return res.status(400).json({ status: 'error', message: 'ID video tidak valid.' });
    }
    const mp4Path = path.join(PICKUP_VIDEO_TMP_ROOT, `${safeId}.mp4`);
    const webmPath = path.join(PICKUP_VIDEO_TMP_ROOT, `${safeId}.webm`);
    if (fs.existsSync(mp4Path)) {
      res.setHeader('Content-Type', 'video/mp4');
      return res.sendFile(mp4Path);
    }
    if (fs.existsSync(webmPath)) {
      res.setHeader('Content-Type', 'video/webm');
      return res.sendFile(webmPath);
    }
    return res.status(404).json({ status: 'error', message: 'Video pickup tidak ditemukan.' });
  });
  // [AKHIR BAGIAN YANG DIGANTI DI server.ts: Endpoint POST /api/pickups/scan & /api/pickups/instant]

  // =========================================================================
  // HELPER UPLOAD VIDEO RESUMABLE GOOGLE DRIVE (UNTUK RETUR & PICKUP TANPA BATAS 30 MB)
  // =========================================================================
  async function uploadLocalVideoToGoogleDriveViaResumable(params: {
    gasUrl: string;
    filePath: string;
    fileName: string;
    mimeType: string;
    nomorOrder: string;
    nomorResi: string;
    namaPacker: string;
    dateFolder: string;
    orderFolderName: string;
    categoryFolder: 'Proses Kirim' | 'Pickup' | 'Retur';
    requireExactCategoryFolder?: boolean;
    driveRootFolderName?: string;
    driveRootFolderId?: string;
  }): Promise<{ fileId: string; fileUrl: string; folderPath?: string } | null> {
    try {
      if (!params.filePath || !fs.existsSync(params.filePath)) return null;
      const stat = await fs.promises.stat(params.filePath);
      const totalBytes = stat.size;
      if (totalBytes <= 0) return null;

      const cleanMime = sanitizeVideoMimeType(params.mimeType, params.fileName);
      const initResp = await fetch(params.gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({
          action: 'initResumableDriveUpload',
          metadata: {
            nomorOrder: params.nomorOrder,
            nomorResi: params.nomorResi,
            scannedCode: params.nomorOrder || params.nomorResi,
            namaPacker: params.namaPacker,
            fileName: params.fileName,
            dateFolder: params.dateFolder,
            orderFolderName: params.orderFolderName,
            categoryFolder: params.categoryFolder,
            driveRootFolderName: params.driveRootFolderName || '',
            driveRootFolderId: params.driveRootFolderId || '',
          },
          mimeType: cleanMime,
          totalBytes,
        }),
      });
      const initText = await initResp.text();
      const initResult = parseGasResponseJson(initText, initResp.ok, initResp.status);
      const initParsed = initResult.data || {};
      const resumableUploadUrl =
        initResult.ok && typeof initParsed.uploadUrl === 'string'
          ? initParsed.uploadUrl.trim()
          : '';
      if (!resumableUploadUrl) return null;

      const initFolderPath =
        typeof initParsed.folderPath === 'string' ? initParsed.folderPath.trim() : '';
      if (
        params.requireExactCategoryFolder &&
        !doesResumableFolderPathMatchCategory(initFolderPath, params.categoryFolder)
      ) {
        // Apps Script ter-deploy masih versi lama (menaruh upload resumable di Proses Kirim, bukan Retur).
        // Batalkan sesi resumable sebelum mengirim byte apa pun agar video Retur <= 24 MB dikirim langsung
        // via recordRetur ke folder Retur/#<Order/Resi> bersama foto retur!
        return null;
      }

      const readFileRange = async (start: number, end: number): Promise<Buffer> => {
        const len = end - start + 1;
        const buf = Buffer.alloc(len);
        const fh = await fs.promises.open(params.filePath, 'r');
        try {
          let offset = 0;
          while (offset < len) {
            const { bytesRead } = await fh.read(buf, offset, len - offset, start + offset);
            if (bytesRead <= 0) break;
            offset += bytesRead;
          }
        } finally {
          await fh.close();
        }
        return buf;
      };

      const alignedRanges = buildAlignedByteRanges(
        totalBytes,
        DEFAULT_DRIVE_RESUMABLE_CHUNK_BYTES
      );
      let driveResultData: Record<string, unknown> = {};

      for (const range of alignedRanges) {
        const sliceBuf = await readFileRange(range.start, range.end);
        let chunkSucceeded = false;
        let finishedUpload = false;

        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const putResp = await fetch(resumableUploadUrl, {
              method: 'PUT',
              signal: AbortSignal.timeout(60_000),
              headers: {
                'Content-Type': cleanMime,
                'Content-Length': String(sliceBuf.length),
                'Content-Range': `bytes ${range.start}-${range.end}/${totalBytes}`,
              },
              body: new Uint8Array(sliceBuf),
            });

            if (putResp.status === 200 || putResp.status === 201) {
              const doneText = await putResp.text();
              try {
                driveResultData = JSON.parse(doneText);
              } catch {
                driveResultData = {};
              }
              chunkSucceeded = true;
              finishedUpload = true;
              break;
            } else if (putResp.status === 308) {
              chunkSucceeded = true;
              break;
            }
          } catch {
            // Coba ulang sekali bila terjadi gangguan jaringan sementara
          }
        }

        if (!chunkSucceeded) return null;
        if (finishedUpload) break;
      }

      const uploadedFileId =
        typeof driveResultData.id === 'string' ? driveResultData.id.trim() : '';
      if (!uploadedFileId) return null;
      return {
        fileId: uploadedFileId,
        fileUrl: `https://drive.google.com/file/d/${uploadedFileId}/view?usp=drivesdk`,
        folderPath: initFolderPath,
      };
    } catch {
      return null;
    }
  };

  // Auto-heal video retur yang masih lokal (/api/returs/media/...) agar otomatis terunggah ke Google Drive & tercatat di Sheet Data Retur
  const inFlightReturVideoSyncIds = new Set<string>();
  const lastReturVideoSyncAttemptMs = new Map<string, number>();

  const scheduleUnsyncedReturVideosDriveSync = (
    effectiveScriptUrl: string,
    authToken: string
  ) => {
    if (!effectiveScriptUrl || !authToken) return;
    const nowMs = Date.now();
    const candidates = serverReturRecords.filter((r) => {
      if (!r || !r.id || !r.videoUrl || !r.videoUrl.startsWith('/api/returs/media/')) {
        return false;
      }
      if (inFlightReturVideoSyncIds.has(r.id)) return false;
      const lastAttempt = lastReturVideoSyncAttemptMs.get(r.id) || 0;
      if (nowMs - lastAttempt < 120_000) return false;
      const fileNameOnDisk = path.basename(r.videoUrl);
      if (!/^[a-zA-Z0-9._-]{4,120}$/.test(fileNameOnDisk)) return false;
      return fs.existsSync(path.join(RETUR_MEDIA_TMP_ROOT, fileNameOnDisk));
    });

    for (const candidate of candidates.slice(0, 3)) {
      inFlightReturVideoSyncIds.add(candidate.id);
      lastReturVideoSyncAttemptMs.set(candidate.id, nowMs);

      void (async () => {
        try {
          const diskName = path.basename(candidate.videoUrl);
          const diskPath = path.join(RETUR_MEDIA_TMP_ROOT, diskName);
          if (!fs.existsSync(diskPath)) return;
          const stat = await fs.promises.stat(diskPath);
          if (stat.size <= 0) return;

          const driveFolderPayload = resolveEffectiveDriveFolder('', '');
          const cleanMime = sanitizeVideoMimeType(
            diskName.endsWith('.webm') ? 'video/webm' : 'video/mp4',
            candidate.videoFileName || diskName
          );
          const videoFileName =
            candidate.videoFileName ||
            buildReturVideoFileName(
              new Date(),
              candidate.nomorOrder || candidate.nomorResi || candidate.scannedCode,
              cleanMime
            );
          const dateFolder =
            candidate.tanggalRetur || getWibDateTimeParts(new Date()).dateFolderDDMMYYYY;
          const orderFolderName = buildDriveOrderFolderName(
            candidate.nomorOrder,
            candidate.nomorResi || candidate.scannedCode
          );

          let uploadedVideoUrl = '';
          let uploadedVideoFileId = '';
          let inlineVideoBase64 = '';

          if (stat.size > 2 * 1024 * 1024) {
            const uploaded = await uploadLocalVideoToGoogleDriveViaResumable({
              gasUrl: effectiveScriptUrl,
              filePath: diskPath,
              fileName: videoFileName,
              mimeType: cleanMime,
              nomorOrder: candidate.nomorOrder,
              nomorResi: candidate.nomorResi,
              namaPacker: candidate.namaPetugas || 'Petugas',
              dateFolder,
              orderFolderName,
              categoryFolder: 'Retur',
              requireExactCategoryFolder: stat.size <= 24 * 1024 * 1024,
              driveRootFolderName: driveFolderPayload.driveRootFolderName,
              driveRootFolderId: driveFolderPayload.driveRootFolderId,
            });
            if (uploaded) {
              uploadedVideoUrl = uploaded.fileUrl;
              uploadedVideoFileId = uploaded.fileId;
            }
          }

          if (!uploadedVideoUrl && stat.size <= 24 * 1024 * 1024) {
            inlineVideoBase64 = (await fs.promises.readFile(diskPath)).toString('base64');
          }

          if (!uploadedVideoUrl && !inlineVideoBase64) return;

          const gasResp = await fetch(effectiveScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            signal: AbortSignal.timeout(inlineVideoBase64 ? 120_000 : 60_000),
            body: JSON.stringify({
              action: 'recordRetur',
              token: authToken,
              returData: {
                id: candidate.id,
                nomorOrder: candidate.nomorOrder,
                nomorResi: candidate.nomorResi,
                kondisi: candidate.kondisi,
                catatan: candidate.catatan,
                namaPetugas: candidate.namaPetugas,
                tanggalRetur: candidate.tanggalRetur,
                jamRetur: candidate.jamRetur,
                dateFolder,
                orderFolderName,
                ...driveFolderPayload,
                perangkat: candidate.perangkat || '-',
                photos: [],
                videoUrl: uploadedVideoUrl,
                videoFileId: uploadedVideoFileId,
                videoBase64: uploadedVideoUrl ? '' : inlineVideoBase64,
                videoFileName,
                mimeType: cleanMime,
              },
            }),
          });
          const gasText = await gasResp.text();
          const parsedGas = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
          const resolvedDriveUrl =
            (parsedGas.ok &&
            parsedGas.data &&
            typeof parsedGas.data.videoUrl === 'string' &&
            parsedGas.data.videoUrl.trim().startsWith('http')
              ? parsedGas.data.videoUrl.trim()
              : '') || uploadedVideoUrl;
          if (resolvedDriveUrl) {
            await withServerScriptLock(async () => {
              const target = serverReturRecords.find((r) => r.id === candidate.id);
              if (!target) return;
              target.videoUrl = resolvedDriveUrl;
              persistDbToDisk();
              broadcastRealtimeSync('retur_updated');
            });
          }
        } catch {
          // Akan dicoba ulang otomatis pada refresh berikutnya
        } finally {
          inFlightReturVideoSyncIds.delete(candidate.id);
        }
      })();
    }
  };

  // =========================================================================
  // ENDPOINT PROSES RETUR (FOTO + VIDEO DALAM 1 NOMOR ORDER / RESI)
  // =========================================================================
  app.get('/api/returs', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const effectiveScriptUrl = getServerGasScriptUrl(req.query.scriptUrl);
    if (effectiveScriptUrl) {
      try {
        const gasResp = await fetch(effectiveScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'getReturs',
            token: auth.session.token,
          }),
        });
        const gasText = await gasResp.text();
        const parsed = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
        if (parsed.ok && parsed.data) {
          recordGasSchemaFromResponse(parsed.data);
          if (Array.isArray(parsed.data.returs)) {
            const remoteReturs = parsed.data.returs as ReturRecord[];
            const merged = mergeReturRowsInitial(remoteReturs, serverReturRecords);
            serverReturRecords.length = 0;
            serverReturRecords.push(...(merged as ReturRecord[]));
            persistDbToDisk();
          }
        }
      } catch {
        // Tetap gunakan cache retur server lokal
      }

      // Auto-heal video retur yang sebelumnya belum terunggah ke Google Drive/Sheet (mis. video > 30 MB)
      scheduleUnsyncedReturVideosDriveSync(effectiveScriptUrl, auth.session.token);
    }

    return res.json({
      status: 'ok',
      returs: serverReturRecords,
      total: serverReturRecords.length,
    });
  });

  app.post('/api/returs', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const {
      id: requestedId,
      nomorOrder,
      nomorResi,
      scannedCode,
      kondisi,
      catatan,
      perangkat,
      photos,
      videoBase64,
      videoFileName,
      videoDurationSeconds,
      mimeType,
      uploadId,
      totalChunks,
    } = req.body || {};

    const rawOrder = String(nomorOrder || '').trim();
    let cleanResi = String(nomorResi || '').trim();
    const cleanScan = String(scannedCode || rawOrder || cleanResi).trim();
    if (!rawOrder && !cleanResi && !cleanScan) {
      return res.status(400).json({
        status: 'error',
        message: 'Nomor Order atau Nomor Resi retur wajib diisi.',
      });
    }
    // Cari Nomor Order & tanggal packing asal dari serverDataPackingRows agar folder Drive Retur langsung menyatu ke #<NomorOrder>
    let cleanOrder = rawOrder;
    let matchedPackingDateForRetur = '';
    const lookupLower = (cleanOrder || cleanResi || cleanScan).toLowerCase();
    if (lookupLower) {
      const matchedPacking = serverDataPackingRows.find((r) => {
        const rOrd = String(r.nomorOrder || '').trim().toLowerCase();
        const rResiTokens = extractNormalizedCodeTokens(r.nomorResi).map((t) =>
          t.toLowerCase()
        );
        return (
          (rOrd && rOrd === lookupLower) ||
          (cleanResi && rResiTokens.includes(cleanResi.toLowerCase())) ||
          rResiTokens.includes(lookupLower)
        );
      });
      if (matchedPacking) {
        if (!cleanOrder && matchedPacking.nomorOrder) {
          cleanOrder = matchedPacking.nomorOrder.trim();
        }
        if (!cleanResi && matchedPacking.nomorResi) {
          cleanResi = matchedPacking.nomorResi.trim();
        }
        if (matchedPacking.tanggalPacking) {
          matchedPackingDateForRetur = matchedPacking.tanggalPacking.trim();
        }
      }
    }

    const incomingPhotos = Array.isArray(photos) ? photos.slice(0, 10) : [];
    const hasChunkedUpload =
      typeof uploadId === 'string' &&
      uploadId.trim().length > 0 &&
      Number.isInteger(Number(totalChunks)) &&
      Number(totalChunks) > 0;
    const hasInlineVideo =
      typeof videoBase64 === 'string' && videoBase64.trim().length > 0;

    if (incomingPhotos.length === 0 && !hasChunkedUpload && !hasInlineVideo) {
      return res.status(400).json({
        status: 'error',
        message: 'Sertakan minimal 1 foto atau 1 video bukti retur.',
      });
    }

    const recordId =
      typeof requestedId === 'string' &&
      /^[a-zA-Z0-9_-]{6,80}$/.test(requestedId.trim())
        ? requestedId.trim()
        : `ret_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    let chunkDir = '';
    const now = new Date();
    const wib = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const getPart = (t: string) => wib.find((p) => p.type === t)?.value || '00';
    const tanggalRetur = `${getPart('day')}/${getPart('month')}/${getPart('year')}`;
    const jamRetur = `${getPart('hour')}:${getPart('minute')}`;

    try {
      fs.mkdirSync(RETUR_MEDIA_TMP_ROOT, { recursive: true });

      // 1. Simpan semua foto retur ke disk sementara secara PARALEL & siapkan payload untuk Drive
      const photoResults = await Promise.all(
        incomingPhotos.map(async (rawPhotoObj, i) => {
          const rawPhoto = rawPhotoObj || {};
          const photoId =
            typeof rawPhoto.id === 'string' &&
            /^[a-zA-Z0-9_-]{4,64}$/.test(rawPhoto.id)
              ? rawPhoto.id
              : `rph_${Date.now()}_${i + 1}_${Math.random().toString(36).slice(2, 5)}`;

          const parsedImg = parseAndValidateImageDataUrl(rawPhoto.dataUrl);
          if (parsedImg.valid && parsedImg.base64Data) {
            const imgExt =
              parsedImg.mimeType === 'image/png'
                ? 'png'
                : parsedImg.mimeType === 'image/webp'
                ? 'webp'
                : 'jpg';
            const safeDiskFile = `${photoId}.${imgExt}`;
            const imgBuf = Buffer.from(parsedImg.base64Data, 'base64');
            await fs.promises.writeFile(
              path.join(RETUR_MEDIA_TMP_ROOT, safeDiskFile),
              imgBuf
            );
            const displayFileName =
              typeof rawPhoto.fileName === 'string' && rawPhoto.fileName.trim()
                ? rawPhoto.fileName.trim()
                : buildReturPhotoFileName(now, cleanOrder || cleanResi || cleanScan, i + 1);
            const photoStage =
              rawPhoto.stage === 'before' || rawPhoto.stage === 'after'
                ? rawPhoto.stage
                : undefined;
            return {
              saved: {
                id: photoId,
                fileName: displayFileName,
                url: `/api/returs/media/${safeDiskFile}`,
                capturedAt: `${tanggalRetur} ${jamRetur}`,
                ...(photoStage ? { stage: photoStage } : {}),
              } as ReturPhotoItem,
              gasPayload: {
                fileName: displayFileName,
                mimeType: parsedImg.mimeType || 'image/jpeg',
                base64: parsedImg.base64Data,
              },
            };
          } else if (typeof rawPhoto.url === 'string' && rawPhoto.url.trim()) {
            const photoStage =
              rawPhoto.stage === 'before' || rawPhoto.stage === 'after'
                ? rawPhoto.stage
                : undefined;
            return {
              saved: {
                id: photoId,
                fileName:
                  typeof rawPhoto.fileName === 'string' && rawPhoto.fileName.trim()
                    ? rawPhoto.fileName.trim()
                    : `Retur_Foto_${i + 1}.jpg`,
                url: rawPhoto.url.trim(),
                capturedAt:
                  typeof rawPhoto.capturedAt === 'string' && rawPhoto.capturedAt.trim()
                    ? rawPhoto.capturedAt.trim()
                    : `${tanggalRetur} ${jamRetur}`,
                ...(photoStage ? { stage: photoStage } : {}),
              } as ReturPhotoItem,
              gasPayload: null,
            };
          }
          return null;
        })
      );

      const savedPhotos: ReturPhotoItem[] = [];
      const gasPhotosPayload: Array<{
        fileName: string;
        mimeType: string;
        base64: string;
        url?: string;
      }> = [];
      for (const item of photoResults) {
        if (!item) continue;
        savedPhotos.push(item.saved);
        if (item.gasPayload) gasPhotosPayload.push(item.gasPayload);
      }

      // 2. Simpan video retur (jika ada)
      let savedVideoPath = '';
      let resolvedVideoUrl = '';
      const cleanMime = sanitizeVideoMimeType(mimeType, videoFileName);
      const videoExt = cleanMime.includes('webm') ? 'webm' : 'mp4';
      const resolvedVideoFileName =
        typeof videoFileName === 'string' && videoFileName.trim()
          ? videoFileName.trim()
          : buildReturVideoFileName(now, cleanOrder || cleanResi || cleanScan, cleanMime);

      if (hasChunkedUpload) {
        chunkDir = getSafeChunkDir(uploadId);
        const total = Number(totalChunks);
        const chunkPaths = Array.from({ length: total }, (_, i) =>
          path.join(chunkDir, `chunk_${i}.bin`)
        );
        for (let i = 0; i < total; i++) {
          if (!fs.existsSync(chunkPaths[i])) {
            return res.status(400).json({
              status: 'error',
              message: `Bagian video retur ke-${i + 1} dari ${total} belum diterima server.`,
            });
          }
        }
        const buffers = await Promise.all(
          chunkPaths.map((p) => fs.promises.readFile(p))
        );
        const merged = Buffer.concat(buffers);
        if (merged.length > 0) {
          const diskVideoName = `${recordId}_vid.${videoExt}`;
          savedVideoPath = path.join(RETUR_MEDIA_TMP_ROOT, diskVideoName);
          await fs.promises.writeFile(savedVideoPath, merged);
          resolvedVideoUrl = `/api/returs/media/${diskVideoName}`;
        }
      } else if (hasInlineVideo) {
        const cleanReturBase64 = sanitizeBase64Payload(String(videoBase64));
        const vidBuf = cleanReturBase64 ? Buffer.from(cleanReturBase64, 'base64') : Buffer.alloc(0);
        if (vidBuf.length > 0) {
          const diskVideoName = `${recordId}_vid.${videoExt}`;
          savedVideoPath = path.join(RETUR_MEDIA_TMP_ROOT, diskVideoName);
          await fs.promises.writeFile(savedVideoPath, vidBuf);
          resolvedVideoUrl = `/api/returs/media/${diskVideoName}`;
        }
      }

      // 3. Simpan langsung ke state server & balas cepat ke UI (<100ms), lalu sinkronkan Drive + Sheet di latar belakang!
      const effectiveScriptUrl = getServerGasScriptUrl(req.body?.scriptUrl);
      const driveFolderPayload = resolveEffectiveDriveFolder(
        req.body?.driveRootFolderName,
        req.body?.driveRootFolderId
      );

      const savedItem = await withServerScriptLock(async () => {
        const incomingRecord: ReturRecord = {
          id: recordId,
          nomorOrder: cleanOrder,
          nomorResi: cleanResi,
          scannedCode: cleanScan,
          sumber: detectOrderSource(cleanOrder, cleanResi),
          kondisi: (String(kondisi || '').trim() as ReturCondition) || '',
          catatan: String(catatan || '').trim(),
          photos: savedPhotos,
          videoUrl: resolvedVideoUrl,
          videoFileName: resolvedVideoUrl ? resolvedVideoFileName : '',
          videoDurationSeconds: resolvedVideoUrl
            ? Math.max(1, Number(videoDurationSeconds) || 1)
            : 0,
          namaPetugas: auth.session.nama,
          perangkat: String(perangkat || '').trim() || '-',
          tanggalRetur,
          jamRetur,
          timestampMs: Date.now(),
          uploadStatus: 'synced',
        };

        const mergedList = upsertReturRecord(serverReturRecords, incomingRecord);
        serverReturRecords.length = 0;
        serverReturRecords.push(...mergedList);

        const match =
          serverReturRecords.find(
            (r) =>
              r.id === recordId ||
              (cleanOrder && r.nomorOrder.toLowerCase() === cleanOrder.toLowerCase()) ||
              (cleanResi && r.nomorResi.toLowerCase() === cleanResi.toLowerCase())
          ) || incomingRecord;

        persistDbToDisk();
        broadcastRealtimeSync('retur_updated');
        return match;
      });

      // Jalankan unggah ke Google Drive & Spreadsheet di latar belakang agar user tidak menunggu 20-45 detik
      // Gunakan Resumable Upload langsung ke Google Drive untuk video > 2 MB (tanpa batas 30 MB) agar Link Video selalu tercatat!
      if (effectiveScriptUrl) {
        const bgDateFolder =
          tanggalRetur ||
          matchedPackingDateForRetur ||
          getWibDateTimeParts(now).dateFolderDDMMYYYY;
        const bgOrderFolderName = buildDriveOrderFolderName(
          cleanOrder,
          cleanResi || cleanScan
        );
        const bgKondisi = String(kondisi || '').trim();
        const bgCatatan = String(catatan || '').trim();
        const bgPerangkat = String(perangkat || '').trim() || '-';
        const bgPetugas = auth.session.nama;
        const bgToken = auth.session.token;
        const bgSavedVideoPath = savedVideoPath;

        void (async () => {
          try {
            let resumableVideoUrl = '';
            let resumableVideoFileId = '';
            let returVideoBase64 = '';
            let videoSizeBytes = 0;

            if (bgSavedVideoPath && fs.existsSync(bgSavedVideoPath)) {
              const stat = await fs.promises.stat(bgSavedVideoPath);
              videoSizeBytes = stat.size;
              if (videoSizeBytes > 2 * 1024 * 1024) {
                const uploaded = await uploadLocalVideoToGoogleDriveViaResumable({
                  gasUrl: effectiveScriptUrl,
                  filePath: bgSavedVideoPath,
                  fileName: resolvedVideoFileName,
                  mimeType: cleanMime,
                  nomorOrder: cleanOrder,
                  nomorResi: cleanResi,
                  namaPacker: bgPetugas,
                  dateFolder: bgDateFolder,
                  orderFolderName: bgOrderFolderName,
                  categoryFolder: 'Retur',
                  // Jika video <= 24 MB & GAS ter-deploy masih versi lama (menaruh resumable di Proses Kirim),
                  // batalkan resumable agar video langsung masuk folder Retur/#<Order/Resi> melalui recordRetur!
                  requireExactCategoryFolder: videoSizeBytes <= 24 * 1024 * 1024,
                  driveRootFolderName: driveFolderPayload.driveRootFolderName,
                  driveRootFolderId: driveFolderPayload.driveRootFolderId,
                });
                if (uploaded) {
                  resumableVideoUrl = uploaded.fileUrl;
                  resumableVideoFileId = uploaded.fileId;
                }
              }
              if (!resumableVideoUrl && videoSizeBytes > 0 && videoSizeBytes <= 24 * 1024 * 1024) {
                returVideoBase64 = (await fs.promises.readFile(bgSavedVideoPath)).toString('base64');
              }
            }

            const sendRecordReturToGas = async (override: {
              photos: typeof gasPhotosPayload;
              videoUrl: string;
              videoFileId: string;
              videoBase64: string;
            }) => {
              const hasLargeInline = Boolean(override.videoBase64 && override.videoBase64.length > 4 * 1024 * 1024);
              const gasResp = await fetch(effectiveScriptUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                signal: AbortSignal.timeout(hasLargeInline ? 120_000 : 90_000),
                body: JSON.stringify({
                  action: 'recordRetur',
                  token: bgToken,
                  returData: {
                    id: recordId,
                    nomorOrder: cleanOrder,
                    nomorResi: cleanResi,
                    kondisi: bgKondisi,
                    catatan: bgCatatan,
                    namaPetugas: bgPetugas,
                    tanggalRetur,
                    jamRetur,
                    dateFolder: bgDateFolder,
                    orderFolderName: bgOrderFolderName,
                    ...driveFolderPayload,
                    perangkat: bgPerangkat,
                    photos: override.photos,
                    videoUrl: override.videoUrl,
                    videoFileId: override.videoFileId,
                    videoBase64: override.videoBase64,
                    videoFileName: resolvedVideoFileName,
                    mimeType: cleanMime,
                  },
                }),
              });
              const gasText = await gasResp.text();
              return parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
            };

            const shouldSplitPhotosAndInlineVideo =
              !resumableVideoUrl &&
              gasPhotosPayload.length > 0 &&
              returVideoBase64.length > 6 * 1024 * 1024;

            let parsedGas;
            let step1PhotoUrls: string[] = [];

            if (shouldSplitPhotosAndInlineVideo) {
              // Kirim foto retur terlebih dahulu lalu video retur agar payload tetap aman dan keduanya masuk Retur/#<Order/Resi>
              const step1 = await sendRecordReturToGas({
                photos: gasPhotosPayload,
                videoUrl: '',
                videoFileId: '',
                videoBase64: '',
              });
              if (step1.ok && step1.data && Array.isArray(step1.data.photoUrls)) {
                step1PhotoUrls = step1.data.photoUrls.filter(
                  (u): u is string => typeof u === 'string' && u.trim().startsWith('http')
                );
              }
              parsedGas = await sendRecordReturToGas({
                photos: [],
                videoUrl: '',
                videoFileId: '',
                videoBase64: returVideoBase64,
              });
            } else {
              parsedGas = await sendRecordReturToGas({
                photos: gasPhotosPayload,
                videoUrl: resumableVideoUrl,
                videoFileId: resumableVideoFileId,
                videoBase64: resumableVideoUrl ? '' : returVideoBase64,
              });

              const returnedVideoHttp = Boolean(
                parsedGas.ok &&
                  parsedGas.data &&
                  typeof parsedGas.data.videoUrl === 'string' &&
                  parsedGas.data.videoUrl.trim().startsWith('http')
              );

              // Jika pengiriman gabungan foto + inline video gagal atau belum menghasilkan link video, pisah jadi 2 tahap!
              if (
                !resumableVideoUrl &&
                returVideoBase64 &&
                (!parsedGas.ok || !returnedVideoHttp)
              ) {
                if (!parsedGas.ok && gasPhotosPayload.length > 0) {
                  const step1 = await sendRecordReturToGas({
                    photos: gasPhotosPayload,
                    videoUrl: '',
                    videoFileId: '',
                    videoBase64: '',
                  });
                  if (step1.ok && step1.data && Array.isArray(step1.data.photoUrls)) {
                    step1PhotoUrls = step1.data.photoUrls.filter(
                      (u): u is string => typeof u === 'string' && u.trim().startsWith('http')
                    );
                  }
                } else if (parsedGas.ok && parsedGas.data && Array.isArray(parsedGas.data.photoUrls)) {
                  step1PhotoUrls = parsedGas.data.photoUrls.filter(
                    (u): u is string => typeof u === 'string' && u.trim().startsWith('http')
                  );
                }
                parsedGas = await sendRecordReturToGas({
                  photos: [],
                  videoUrl: '',
                  videoFileId: '',
                  videoBase64: returVideoBase64,
                });
              }
            }

            if (parsedGas.ok && parsedGas.data) {
              recordGasSchemaFromResponse(parsedGas.data);
            }

            const driveVideoUrl =
              (parsedGas.ok &&
              parsedGas.data &&
              typeof parsedGas.data.videoUrl === 'string' &&
              parsedGas.data.videoUrl.trim().startsWith('http')
                ? parsedGas.data.videoUrl.trim()
                : '') || resumableVideoUrl;
            const step2PhotoUrls =
              parsedGas.ok && parsedGas.data && Array.isArray(parsedGas.data.photoUrls)
                ? parsedGas.data.photoUrls.filter(
                    (u): u is string => typeof u === 'string' && u.trim().startsWith('http')
                  )
                : [];
            const driveUrls = step2PhotoUrls.length > 0 ? step2PhotoUrls : step1PhotoUrls;

            if (driveVideoUrl || driveUrls.length > 0) {
              await withServerScriptLock(async () => {
                const target = serverReturRecords.find((r) => r.id === savedItem.id);
                if (!target) return;
                if (driveVideoUrl) {
                  target.videoUrl = driveVideoUrl;
                }
                for (let idx = 0; idx < target.photos.length && idx < driveUrls.length; idx++) {
                  if (!target.photos[idx].url || target.photos[idx].url.startsWith('/api/returs/media/')) {
                    target.photos[idx].url = driveUrls[idx];
                  }
                }
                persistDbToDisk();
                broadcastRealtimeSync('retur_updated');
              });
            }
          } catch {
            // Tetap tersimpan lokal di server & akan otomatis di-sync ulang via scheduleUnsyncedReturVideosDriveSync
          }
        })();
      }

      return res.json({
        status: 'ok',
        returRecord: savedItem,
        returs: serverReturRecords,
        message: 'Bukti foto & video retur berhasil disimpan.',
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Gagal menyimpan bukti retur.';
      return res.status(400).json({ status: 'error', message });
    } finally {
      if (chunkDir) cleanupChunkDir(chunkDir);
    }
  });

  app.delete('/api/returs/:id/photo/:photoId', async (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    const targetId = String(req.params.id || '').trim();
    const targetPhotoId = String(req.params.photoId || '').trim();
    return await withServerScriptLock(async () => {
      const idx = serverReturRecords.findIndex((r) => r.id === targetId);
      if (idx === -1) {
        return res.status(404).json({ status: 'error', message: 'Data retur tidak ditemukan.' });
      }
      const rec = serverReturRecords[idx];
      const nextPhotos = (rec.photos || []).filter((p) => p.id !== targetPhotoId);
      serverReturRecords[idx] = {
        ...rec,
        photos: nextPhotos,
        timestampMs: Date.now(),
      };
      broadcastRealtimeSync('retur_updated');
      return res.json({
        status: 'ok',
        returRecord: serverReturRecords[idx],
        returs: serverReturRecords,
      });
    });
  });

  app.get('/api/returs/media/:filename', (req, res) => {
    const rawFile = String(req.params.filename || '').trim();
    if (!/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|mp4|webm)$/.test(rawFile)) {
      return res.status(400).json({ status: 'error', message: 'Nama file media retur tidak valid.' });
    }
    const fullPath = path.join(RETUR_MEDIA_TMP_ROOT, rawFile);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ status: 'error', message: 'Media retur tidak ditemukan.' });
    }
    const ext = rawFile.split('.').pop()?.toLowerCase();
    const contentTypeMap: Record<string, string> = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
      mp4: 'video/mp4',
      webm: 'video/webm',
    };
    res.setHeader('Content-Type', contentTypeMap[ext || 'jpg'] || 'application/octet-stream');
    return res.sendFile(fullPath);
  });

  /**
   * Endpoint Riwayat
   */
  app.post('/api/history', (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const inputRecords = Array.isArray(req.body?.records) ? req.body.records : [];
    if (auth.session.peran !== 'Admin') {
      const ownRecords = inputRecords.filter((r: { namaPacker?: string }) => {
        const rawPacker = String(r?.namaPacker || '').trim().toLowerCase();
        return rawPacker === auth.session.nama.toLowerCase();
      });
      return res.json({
        status: 'ok',
        role: 'Packer',
        records: ownRecords,
      });
    }

    return res.json({
      status: 'ok',
      role: 'Admin',
      records: inputRecords,
    });
  });

  app.get('/api/history', (req, res) => {
    const auth = verifyRequestToken(req, false);
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const recordedRows = serverDataPackingRows.filter((r) => Boolean(r.linkVideo));
    if (auth.session.peran !== 'Admin') {
      const ownRows = recordedRows.filter(
        (r) => r.namaPacker.trim().toLowerCase() === auth.session.nama.toLowerCase()
      );
      return res.json({
        status: 'ok',
        role: 'Packer',
        records: ownRows,
      });
    }

    return res.json({
      status: 'ok',
      role: 'Admin',
      records: recordedRows,
    });
  });

  /**
   * Endpoint Khusus Admin: Log Login, Daftar Packer, dan Log Kejadian
   */
  app.get('/api/login-logs', (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    return res.json({ status: 'ok', logs: serverLoginLogs });
  });

  app.get('/api/log-kejadian', (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }
    return res.json({ status: 'ok', logs: serverLogKejadian });
  });

  /**
   * Catat pembatalan rekaman, rekam ulang, atau kejadian lain ke tab "Log Kejadian"
   */
  app.post('/api/log-kejadian', (req, res) => {
    const auth = verifyRequestToken(req, false);
    const { jenis, nomorOrder, nomorResi, keterangan, namaPacker } = req.body || {};
    const actorName = auth.valid
      ? auth.session.nama
      : String(namaPacker || 'Packer').trim();

    const allowedJenis: ServerLogKejadianJenis[] = [
      'Batal rekaman',
      'Ubah peran',
      'Tambah perangkat',
      'Nonaktifkan perangkat',
      'Tambah anggota',
      'Lihat PIN',
      'Ubah PIN',
      'Aktifkan anggota',
      'Nonaktifkan anggota',
    ];
    const resolvedJenis: ServerLogKejadianJenis = allowedJenis.includes(jenis)
      ? jenis
      : 'Batal rekaman';

    const entry = appendServerLogKejadian(
      actorName,
      resolvedJenis,
      String(nomorOrder || '-').trim() || '-',
      String(nomorResi || '-').trim() || '-',
      String(keterangan || '-').trim() || '-'
    );

    return res.json({ status: 'ok', entry, logs: serverLogKejadian });
  });

  /**
   * Endpoint Khusus Admin untuk melihat & mengelola "Daftar Packer"
   * KEAMANAN WAJIB: PIN TIDAK PERNAH disertakan dalam respons daftar anggota ini!
   */
  app.get('/api/admin/packer-roles', async (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const effectiveScriptUrl = getServerGasScriptUrl(req.query.scriptUrl);
    if (effectiveScriptUrl) {
      const gasRes = await callGasAdminActionWithAutoReauth(
        effectiveScriptUrl,
        auth.session,
        { action: 'adminGetPackerRoles' },
        20_000
      );
      if (gasRes.kind === 'ok' && Array.isArray(gasRes.data.packers)) {
        const remotePackers = gasRes.data.packers as Array<{
          nama?: string;
          peran?: string;
          normalizedPeran?: string;
          status?: string;
          tanggalDitambahkan?: string;
          gagalBerturut?: number;
          terkunciSampai?: string;
          isLocked?: boolean;
        }>;
        // Sinkronkan metadata anggota dari Google Sheet ke cache lokal (PIN lokal tidak pernah ditimpa kosong)
        const existingByLower = new Map(
          serverDaftarPacker.map((p) => [p.nama.replace(/\s+/g, ' ').trim().toLowerCase(), p])
        );
        const mergedEntries: ServerPackerEntry[] = [];
        for (const rp of remotePackers) {
          const cleanName = String(rp.nama || '').trim();
          if (!cleanName) continue;
          const prev = existingByLower.get(cleanName.replace(/\s+/g, ' ').trim().toLowerCase());
          const statusNorm: 'Aktif' | 'Nonaktif' =
            String(rp.status || 'Aktif').trim().toLowerCase() === 'nonaktif'
              ? 'Nonaktif'
              : 'Aktif';
          mergedEntries.push({
            nama: cleanName,
            pin: prev?.pin || '',
            peran: String(rp.peran || rp.normalizedPeran || prev?.peran || 'Packer').trim(),
            status: statusNorm,
            tanggalDitambahkan: String(rp.tanggalDitambahkan || prev?.tanggalDitambahkan || '').trim(),
            gagalBerturut: Number(rp.gagalBerturut) || 0,
            terkunciSampai: String(rp.terkunciSampai || '').trim(),
            fotoProfilId: prev?.fotoProfilId || '',
            fotoProfilDataUrl: prev?.fotoProfilDataUrl || '',
            lockedUntilMs: rp.isLocked ? Math.max(prev?.lockedUntilMs || 0, Date.now() + 60_000) : 0,
          });
        }
        if (mergedEntries.length > 0) {
          serverDaftarPacker.length = 0;
          serverDaftarPacker.push(...mergedEntries);
          persistDbToDisk();
        }
        return res.json({
          status: 'ok',
          packers: remotePackers,
          loginLogs: serverLoginLogs,
          logKejadian: Array.isArray(gasRes.data.logKejadian)
            ? gasRes.data.logKejadian
            : serverLogKejadian,
        });
      }
    }

    return res.json({
      status: 'ok',
      packers: getSafePackerRolesList(),
      loginLogs: serverLoginLogs,
      logKejadian: serverLogKejadian,
    });
  });

  /**
   * [BARU] Tambah Anggota Baru (Nama + PIN 6 digit + Peran) dari Pengaturan Admin
   * - Diperiksa di server: HANYA Admin dengan token valid (verifyRequestToken(req, true))
   * - Validasi nama (2-30 karakter, unik tanpa beda huruf besar/kecil)
   * - Validasi PIN (tepat 6 digit, tidak boleh kembar semua, tidak boleh berurutan naik/turun)
   * - Disimpan sebagai string (0 di depan tidak hilang), Status = Aktif, langsung dapat dipakai login
   * - Dicatat di Log Kejadian ("Tambah anggota") TANPA menulis nilai PIN
   */
  app.post('/api/admin/packers/add', async (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const existingNames = serverDaftarPacker.map((p) => p.nama);
    const nameCheck = validateServerUniqueName(req.body?.nama, existingNames, 'anggota');
    if (!nameCheck.valid) {
      return res.status(400).json({
        status: 'error',
        message: nameCheck.error,
      });
    }

    const pinCheck = validateServerPin6Digits(req.body?.pin);
    if (!pinCheck.valid) {
      return res.status(400).json({
        status: 'error',
        message: pinCheck.error,
      });
    }

    const roleNormalized = normalizeRole(req.body?.peran);
    const { waktuLogKejadian } = getWibDateAndTime();

    // Sinkronkan juga ke Google Apps Script jika terhubung agar akun baru langsung bisa login via Google Sheet
    const effectiveScriptUrl = getServerGasScriptUrl(req.body?.scriptUrl);
    if (effectiveScriptUrl) {
      const gasRes = await callGasAdminActionWithAutoReauth(
        effectiveScriptUrl,
        auth.session,
        {
          action: 'adminAddPacker',
          nama: nameCheck.cleanedName,
          pin: pinCheck.cleanedPin,
          peran: roleNormalized,
        },
        25_000
      );
      if (gasRes.kind === 'forbidden') {
        return res.status(401).json({
          status: 'forbidden',
          message:
            'Sesi admin di Google Sheet sudah berakhir. Silakan keluar lalu masuk ulang sebagai Admin agar anggota baru tersimpan ke Google Sheet.',
        });
      }
      if (gasRes.kind === 'error') {
        return res.status(400).json({
          status: 'error',
          message: gasRes.message || 'Gagal menyimpan anggota baru ke Google Sheet.',
        });
      }
      if (gasRes.kind !== 'ok') {
        return res.status(502).json({
          status: 'error',
          message:
            gasRes.message ||
            'Gagal terhubung ke Google Sheet untuk menyimpan anggota baru. Periksa koneksi lalu coba lagi.',
        });
      }
      const verifiedAdd = verifyGasAdminActionResponse('adminAddPacker', gasRes.data);
      if (!verifiedAdd.verified) {
        return res.status(502).json({
          status: 'error',
          outdatedGas: Boolean(verifiedAdd.outdatedGas),
          message: verifiedAdd.message,
        });
      }
    }

    const newPacker: ServerPackerEntry = {
      nama: nameCheck.cleanedName,
      pin: pinCheck.cleanedPin, // String 6 digit (0 di depan tetap utuh)
      peran: roleNormalized,
      status: 'Aktif',
      tanggalDitambahkan: waktuLogKejadian,
      gagalBerturut: 0,
      terkunciSampai: '',
      fotoProfilId: '',
      fotoProfilDataUrl: '',
      lockedUntilMs: 0,
    };
    serverDaftarPacker.push(newPacker);
    // Username baru wajib menampilkan panduan awal otomatis saat pertama kali login
    delete serverOnboardingCompleted[newPacker.nama.trim().toLowerCase()];
    persistDbToDisk();

    // Catat di Log Kejadian TANPA menulis nilai PIN
    const logEntry = appendServerLogKejadian(
      auth.session.nama,
      'Tambah anggota',
      '-',
      '-',
      `Anggota "${newPacker.nama}" (Peran: ${roleNormalized}, Status: Aktif) ditambahkan oleh ${auth.session.nama}`
    );

    broadcastRealtimeSync('packer_added');
    await flushPushToGoogleSheetNow();

    return res.json({
      status: 'ok',
      packer: {
        nama: newPacker.nama,
        peran: newPacker.peran,
        normalizedPeran: roleNormalized,
        status: newPacker.status,
        tanggalDitambahkan: newPacker.tanggalDitambahkan,
        gagalBerturut: 0,
        terkunciSampai: '',
        isLocked: false,
      },
      packers: getSafePackerRolesList(),
      logEntry,
      logKejadian: serverLogKejadian,
      message: `Anggota "${newPacker.nama}" berhasil ditambahkan dan langsung dapat login.`,
    });
  });

  /**
   * [BARU] Ambil PIN Anggota Saat Layar Detail Anggota Dibuka
   * - KEAMANAN WAJIB: HANYA dikirim ke HP admin yang meminta saat layar detail anggota dibuka,
   *   setelah server memverifikasi token Admin (verifyRequestToken(req, true)).
   * - Permintaan dengan token Packer atau tanpa token ditolak dengan 403 "Akses khusus admin".
   * - Tercatat di Log Kejadian ("Lihat PIN") TANPA menulis nilai PIN.
   */
  app.post('/api/admin/packer-pin', async (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const targetName = String(req.body?.nama || '').trim();
    const effectiveScriptUrl = getServerGasScriptUrl(req.body?.scriptUrl);

    // Ambil PIN aktual langsung dari Google Sheet (Daftar Packer) bila Apps Script aktif
    if (effectiveScriptUrl && targetName) {
      const gasRes = await callGasAdminActionWithAutoReauth(
        effectiveScriptUrl,
        auth.session,
        {
          action: 'adminGetPackerPin',
          nama: targetName,
        },
        20_000
      );
      if (gasRes.kind === 'forbidden') {
        return res.status(401).json({
          status: 'forbidden',
          message:
            'Sesi admin di Google Sheet sudah berakhir. Silakan keluar lalu masuk ulang sebagai Admin.',
        });
      }
      if (gasRes.kind === 'ok') {
        const verifiedPinRead = verifyGasAdminActionResponse('adminGetPackerPin', gasRes.data);
        if (!verifiedPinRead.verified) {
          return res.status(502).json({
            status: 'error',
            outdatedGas: Boolean(verifiedPinRead.outdatedGas),
            message: verifiedPinRead.message,
          });
        }
        const livePin = normalizePin6Digits(gasRes.data.pin) || String(gasRes.data.pin).trim();
        const canonicalName = String(gasRes.data.nama || targetName).trim();
        const localMatch = serverDaftarPacker.find(
          (p) => p.nama.replace(/\s+/g, ' ').trim().toLowerCase() === canonicalName.toLowerCase()
        );
        if (localMatch) {
          localMatch.pin = livePin;
          persistDbToDisk();
        }
        const logEntry = appendServerLogKejadian(
          auth.session.nama,
          'Lihat PIN',
          '-',
          '-',
          `PIN anggota "${canonicalName}" dilihat oleh admin ${auth.session.nama}`
        );
        return res.json({
          status: 'ok',
          nama: canonicalName,
          pin: livePin,
          logEntry,
          logKejadian: serverLogKejadian,
        });
      }
      if (gasRes.kind === 'error') {
        return res.status(404).json({
          status: 'error',
          message: gasRes.message || 'Nama anggota tidak ditemukan di Google Sheet.',
        });
      }
      return res.status(502).json({
        status: 'error',
        message:
          gasRes.message ||
          'Gagal membaca PIN terbaru dari Google Sheet. Periksa koneksi lalu coba lagi.',
      });
    }

    const target = serverDaftarPacker.find(
      (p) => p.nama.replace(/\s+/g, ' ').trim().toLowerCase() === targetName.toLowerCase()
    );
    if (!target) {
      return res.status(404).json({
        status: 'error',
        message: 'Nama anggota tidak ditemukan.',
      });
    }

    const logEntry = appendServerLogKejadian(
      auth.session.nama,
      'Lihat PIN',
      '-',
      '-',
      `PIN anggota "${target.nama}" dilihat oleh admin ${auth.session.nama}`
    );

    return res.json({
      status: 'ok',
      nama: target.nama,
      pin: normalizePin6Digits(target.pin) || target.pin,
      logEntry,
      logKejadian: serverLogKejadian,
    });
  });

  /**
   * [BARU] Ubah PIN Anggota dari Layar Detail Anggota
   * - Diperiksa di server: HANYA Admin dengan token valid (verifyRequestToken(req, true)).
   * - Validasi PIN 6 digit (tidak boleh angka sama semua, tidak boleh berurutan naik/turun).
   * - PIN baru langsung disinkronkan ke Google Sheet ("Daftar Packer") & membuka kunci akun jika sempat terkunci.
   * - Tercatat di Log Kejadian ("Ubah PIN") TANPA menulis nilai PIN.
   */
  app.post('/api/admin/packer-pin/update', async (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const targetName = String(req.body?.nama || '').trim();
    if (!targetName) {
      return res.status(400).json({
        status: 'error',
        message: 'Nama anggota wajib diisi.',
      });
    }

    const pinCheck = validateServerPin6Digits(req.body?.newPin ?? req.body?.pin);
    if (!pinCheck.valid) {
      return res.status(400).json({
        status: 'error',
        message: pinCheck.error,
      });
    }

    const effectiveScriptUrl = getServerGasScriptUrl(req.body?.scriptUrl);
    let canonicalName = targetName;

    // WAJIB sinkronkan PIN baru ke Google Sheet (Daftar Packer) bila Apps Script terhubung.
    // Jangan pernah mengubah memori lokal atau mengembalikan 200 OK bila penulisan ke Google Sheet gagal!
    if (effectiveScriptUrl) {
      const gasRes = await callGasAdminActionWithAutoReauth(
        effectiveScriptUrl,
        auth.session,
        {
          action: 'adminUpdatePackerPin',
          nama: targetName,
          pin: pinCheck.cleanedPin,
        },
        25_000
      );
      if (gasRes.kind === 'forbidden') {
        return res.status(401).json({
          status: 'forbidden',
          message:
            'Sesi admin di Google Sheet sudah berakhir. Silakan keluar lalu masuk ulang sebagai Admin agar PIN baru tersimpan ke Google Sheet.',
        });
      }
      if (gasRes.kind === 'error') {
        return res.status(400).json({
          status: 'error',
          message: gasRes.message || 'Gagal memperbarui PIN di Google Sheet.',
        });
      }
      if (gasRes.kind !== 'ok') {
        return res.status(502).json({
          status: 'error',
          message:
            gasRes.message ||
            'Gagal terhubung ke Google Sheet untuk memperbarui PIN. Periksa koneksi internet lalu coba lagi.',
        });
      }
      const verifiedUpdate = verifyGasAdminActionResponse(
        'adminUpdatePackerPin',
        gasRes.data,
        { pin: pinCheck.cleanedPin }
      );
      if (!verifiedUpdate.verified) {
        return res.status(502).json({
          status: 'error',
          outdatedGas: Boolean(verifiedUpdate.outdatedGas),
          message: verifiedUpdate.message,
        });
      }
      if (typeof gasRes.data.nama === 'string' && gasRes.data.nama.trim()) {
        canonicalName = gasRes.data.nama.trim();
      }
      // Sekalian buka kunci di Google Sheet (await agar Kolom F=0 & Kolom G kosong sebelum respons kembali,
      // bahkan bila GAS versi lama belum mereset kolom kunci di dalam updatePackerPinByAdmin)
      await callGasAdminActionWithAutoReauth(
        effectiveScriptUrl,
        auth.session,
        {
          action: 'adminUnlockPacker',
          nama: canonicalName,
        },
        15_000
      );
    } else if (
      serverGoogleSheetConfig.connected &&
      serverGoogleSheetConfig.spreadsheetId &&
      (!activeGoogleAccessToken || serverGoogleSheetConfig.tokenExpired)
    ) {
      return res.status(401).json({
        status: 'error',
        message:
          'Sesi Google Sheet telah berakhir. Buka Pengaturan › Google Sheet lalu masuk ulang dengan Google agar perubahan PIN tersimpan ke Google Sheet.',
      });
    }

    let target = serverDaftarPacker.find(
      (p) => p.nama.replace(/\s+/g, ' ').trim().toLowerCase() === canonicalName.toLowerCase()
    );
    const prevPinSnapshot = target ? target.pin : null;
    const prevGagalSnapshot = target ? target.gagalBerturut : 0;
    const prevTerkunciSnapshot = target ? target.terkunciSampai : '';
    const prevLockedMsSnapshot = target ? target.lockedUntilMs : 0;

    if (!target) {
      if (!effectiveScriptUrl) {
        return res.status(404).json({
          status: 'error',
          message: 'Nama anggota tidak ditemukan.',
        });
      }
      target = {
        nama: canonicalName,
        pin: pinCheck.cleanedPin,
        peran: 'Packer',
        status: 'Aktif',
        tanggalDitambahkan: getWibDateAndTime().waktuLogKejadian,
        gagalBerturut: 0,
        terkunciSampai: '',
        fotoProfilId: '',
        fotoProfilDataUrl: '',
        lockedUntilMs: 0,
      };
      serverDaftarPacker.push(target);
    } else {
      target.pin = pinCheck.cleanedPin;
      target.gagalBerturut = 0;
      target.terkunciSampai = '';
      target.lockedUntilMs = 0;
    }

    let syncedTo: 'gas' | 'google_sheet' | 'local' = effectiveScriptUrl ? 'gas' : 'local';
    if (!effectiveScriptUrl && serverGoogleSheetConfig.connected && serverGoogleSheetConfig.spreadsheetId) {
      const oauthFlush = await flushPushToGoogleSheetNow();
      if (!oauthFlush.synced) {
        // Kembalikan state lokal agar tidak berbeda dengan Google Sheet
        if (prevPinSnapshot !== null) {
          target.pin = prevPinSnapshot;
          target.gagalBerturut = prevGagalSnapshot;
          target.terkunciSampai = prevTerkunciSnapshot;
          target.lockedUntilMs = prevLockedMsSnapshot;
        }
        return res.status(oauthFlush.reason === 'token_expired' ? 401 : 502).json({
          status: 'error',
          message:
            oauthFlush.error ||
            'Gagal menulis PIN baru ke Google Sheet. Periksa koneksi Google Sheet di Pengaturan lalu coba lagi.',
        });
      }
      syncedTo = 'google_sheet';
    } else {
      void flushPushToGoogleSheetNow();
    }

    const logEntry = appendServerLogKejadian(
      auth.session.nama,
      'Ubah PIN',
      '-',
      '-',
      `PIN anggota "${target.nama}" diubah oleh admin ${auth.session.nama}`
    );

    persistDbToDisk();
    broadcastRealtimeSync('packer_pin_updated');

    return res.json({
      status: 'ok',
      nama: target.nama,
      pin: target.pin,
      syncedTo,
      logEntry,
      logKejadian: serverLogKejadian,
      message:
        syncedTo === 'local'
          ? `PIN "${target.nama}" diperbarui di server aplikasi (Google Sheet belum terhubung).`
          : `Kata sandi (PIN) untuk "${target.nama}" berhasil diperbarui dan tersinkron ke Google Sheet.`,
    });
  });

  /**
   * Ubah Peran (Admin / Packer) atau Status (Aktif / Nonaktif)
   */
  app.post('/api/admin/packer-roles', async (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const { nama, peran, status } = req.body || {};
    const targetName = String(nama || '').trim();
    const effectiveScriptUrl = getServerGasScriptUrl(req.body?.scriptUrl);

    if (effectiveScriptUrl && targetName) {
      const gasRes = await callGasAdminActionWithAutoReauth(
        effectiveScriptUrl,
        auth.session,
        {
          action: 'adminUpdatePacker',
          nama: targetName,
          peran,
          status,
        },
        25_000
      );
      if (gasRes.kind === 'forbidden') {
        return res.status(401).json({
          status: 'forbidden',
          message:
            'Sesi admin di Google Sheet sudah berakhir. Silakan keluar lalu masuk ulang sebagai Admin.',
        });
      }
      if (gasRes.kind === 'error') {
        return res.status(400).json({
          status: 'error',
          message: gasRes.message || 'Gagal memperbarui peran/status di Google Sheet.',
        });
      }
      if (gasRes.kind !== 'ok') {
        return res.status(502).json({
          status: 'error',
          message:
            gasRes.message ||
            'Gagal terhubung ke Google Sheet untuk memperbarui peran/status. Coba lagi.',
        });
      }
      const verifiedRole = verifyGasAdminActionResponse('adminUpdatePacker', gasRes.data);
      if (!verifiedRole.verified) {
        return res.status(502).json({
          status: 'error',
          outdatedGas: Boolean(verifiedRole.outdatedGas),
          message: verifiedRole.message,
        });
      }
    }

    const target = serverDaftarPacker.find(
      (p) => p.nama.replace(/\s+/g, ' ').trim().toLowerCase() === targetName.toLowerCase()
    );
    if (!target) {
      return res.status(404).json({ status: 'error', message: 'Nama packer tidak ditemukan' });
    }

    const oldRoleNormalized = normalizeRole(target.peran);
    const oldStatus = target.status;

    const nextRoleStr = peran !== undefined ? String(peran).trim() : target.peran;
    const nextRoleNormalized = normalizeRole(nextRoleStr);
    const nextStatus: 'Aktif' | 'Nonaktif' =
      status === 'Nonaktif' ? 'Nonaktif' : status === 'Aktif' ? 'Aktif' : target.status;

    const isLosingActiveAdmin =
      oldRoleNormalized === 'Admin' &&
      oldStatus === 'Aktif' &&
      (nextRoleNormalized !== 'Admin' || nextStatus !== 'Aktif');

    if (isLosingActiveAdmin) {
      const otherActiveAdmins = serverDaftarPacker.filter(
        (p) =>
          p.nama.toLowerCase() !== target.nama.toLowerCase() &&
          p.status === 'Aktif' &&
          normalizeRole(p.peran) === 'Admin'
      );
      if (otherActiveAdmins.length === 0) {
        return res.status(400).json({
          status: 'error',
          message:
            'Penolakan: Admin aktif terakhir tidak boleh diubah menjadi Packer atau dinonaktifkan.',
        });
      }
    }

    target.peran = nextRoleStr;
    target.status = nextStatus;

    const changeDetails: string[] = [];
    if (oldRoleNormalized !== nextRoleNormalized || (peran !== undefined && oldStatus === nextStatus)) {
      changeDetails.push(
        `Peran ${target.nama} diubah dari ${oldRoleNormalized} menjadi ${nextRoleNormalized}`
      );
    }
    if (oldStatus !== nextStatus) {
      changeDetails.push(`Status ${target.nama} diubah dari ${oldStatus} menjadi ${nextStatus}`);
    }

    const logJenis: ServerLogKejadianJenis =
      oldStatus !== nextStatus && oldRoleNormalized === nextRoleNormalized
        ? nextStatus === 'Aktif'
          ? 'Aktifkan anggota'
          : 'Nonaktifkan anggota'
        : 'Ubah peran';

    const logEntry = appendServerLogKejadian(
      auth.session.nama,
      logJenis,
      '-',
      '-',
      changeDetails.join('; ') ||
        `Peran ${target.nama} diperbarui menjadi ${nextRoleNormalized} oleh ${auth.session.nama}`
    );

    persistDbToDisk();
    broadcastRealtimeSync('packer_roles_updated');
    await flushPushToGoogleSheetNow();

    return res.json({
      status: 'ok',
      message: `${logEntry.keterangan} (berlaku saat login berikutnya).`,
      logEntry,
      logKejadian: serverLogKejadian,
      packers: getSafePackerRolesList(),
    });
  });

  /**
   * Buka kunci akun packer dari Pengaturan Admin
   */
  app.post('/api/admin/unlock-packer', async (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const { nama } = req.body || {};
    const targetName = String(nama || '').trim();
    const effectiveScriptUrl = getServerGasScriptUrl(req.body?.scriptUrl);

    if (effectiveScriptUrl && targetName) {
      const gasRes = await callGasAdminActionWithAutoReauth(
        effectiveScriptUrl,
        auth.session,
        {
          action: 'adminUnlockPacker',
          nama: targetName,
        },
        20_000
      );
      if (gasRes.kind === 'forbidden') {
        return res.status(401).json({
          status: 'forbidden',
          message:
            'Sesi admin di Google Sheet sudah berakhir. Silakan keluar lalu masuk ulang sebagai Admin.',
        });
      }
      if (gasRes.kind === 'error') {
        return res.status(400).json({
          status: 'error',
          message: gasRes.message || 'Gagal membuka kunci akun di Google Sheet.',
        });
      }
      if (gasRes.kind !== 'ok') {
        return res.status(502).json({
          status: 'error',
          message:
            gasRes.message ||
            'Gagal terhubung ke Google Sheet untuk membuka kunci akun. Coba lagi.',
        });
      }
      const verifiedUnlock = verifyGasAdminActionResponse('adminUnlockPacker', gasRes.data);
      if (!verifiedUnlock.verified) {
        return res.status(502).json({
          status: 'error',
          outdatedGas: Boolean(verifiedUnlock.outdatedGas),
          message: verifiedUnlock.message,
        });
      }
    }

    const target = serverDaftarPacker.find(
      (p) => p.nama.replace(/\s+/g, ' ').trim().toLowerCase() === targetName.toLowerCase()
    );
    if (!target) {
      return res.status(404).json({ status: 'error', message: 'Nama packer tidak ditemukan' });
    }

    target.gagalBerturut = 0;
    target.terkunciSampai = '';
    target.lockedUntilMs = 0;

    persistDbToDisk();
    broadcastRealtimeSync('packer_unlocked');
    await flushPushToGoogleSheetNow();

    return res.json({
      status: 'ok',
      message: `Kunci akun "${target.nama}" telah dibuka (Kolom F = 0, Kolom G dikosongkan).`,
      packers: getSafePackerRolesList(),
    });
  });

  /**
   * Hapus akun karyawan yang sudah Nonaktif TANPA menghapus riwayat data scan (Data Packing / Pickup / Retur)
   */
  app.post('/api/admin/delete-packer', async (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const rawNama = typeof req.body?.nama === 'string' ? req.body.nama.trim() : '';
    if (!rawNama || rawNama.length > 80) {
      return res.status(400).json({
        status: 'error',
        message: 'Nama karyawan tidak valid.',
      });
    }

    const targetIdx = serverDaftarPacker.findIndex(
      (p) => p.nama.toLowerCase() === rawNama.toLowerCase()
    );
    if (targetIdx === -1) {
      return res.status(404).json({
        status: 'error',
        message: 'Nama karyawan tidak ditemukan.',
      });
    }

    const target = serverDaftarPacker[targetIdx];
    if (target.nama.toLowerCase() === auth.session.nama.toLowerCase()) {
      return res.status(400).json({
        status: 'error',
        message: 'Anda tidak dapat menghapus akun Anda sendiri.',
      });
    }

    if (target.status !== 'Nonaktif') {
      return res.status(400).json({
        status: 'error',
        message:
          'Hanya akun karyawan berstatus Nonaktif yang dapat dihapus. Nonaktifkan akun terlebih dahulu.',
      });
    }

    const targetRole = normalizeRole(target.peran);
    if (targetRole === 'Admin') {
      const otherActiveAdmins = serverDaftarPacker.filter(
        (p) =>
          p.nama.toLowerCase() !== target.nama.toLowerCase() &&
          p.status === 'Aktif' &&
          normalizeRole(p.peran) === 'Admin'
      );
      if (otherActiveAdmins.length === 0) {
        return res.status(400).json({
          status: 'error',
          message: 'Penolakan: harus selalu tersisa minimal 1 akun Admin aktif.',
        });
      }
    }

    const deletedName = target.nama;
    const configuredGasUrl = getServerGasScriptUrl(req.body?.scriptUrl);
    if (configuredGasUrl) {
      const gasRes = await callGasAdminActionWithAutoReauth(
        configuredGasUrl,
        auth.session,
        {
          action: 'adminDeletePacker',
          nama: deletedName,
        },
        25_000
      );
      if (gasRes.kind === 'forbidden') {
        return res.status(401).json({
          status: 'forbidden',
          message:
            'Sesi admin di Google Sheet sudah berakhir. Silakan keluar lalu masuk ulang sebagai Admin.',
        });
      }
      if (gasRes.kind === 'error') {
        return res.status(400).json({
          status: 'error',
          message: gasRes.message || 'Gagal menghapus akun karyawan di Google Sheet.',
        });
      }
      if (gasRes.kind !== 'ok') {
        return res.status(502).json({
          status: 'error',
          message:
            gasRes.message ||
            'Gagal terhubung ke Google Sheet untuk menghapus akun karyawan. Coba lagi.',
        });
      }
      const verifiedDelete = verifyGasAdminActionResponse('adminDeletePacker', gasRes.data);
      if (!verifiedDelete.verified) {
        return res.status(502).json({
          status: 'error',
          outdatedGas: Boolean(verifiedDelete.outdatedGas),
          message: verifiedDelete.message,
        });
      }
    }

    // Hapus HANYA entri akun dari Daftar Packer; seluruh riwayat Data Packing, Pickup, & Retur tetap utuh!
    serverDaftarPacker.splice(targetIdx, 1);

    // Cabut sesi aktif jika masih tersisa untuk akun yang dihapus
    for (const [tok, sess] of serverSessionMap.entries()) {
      if (sess.nama.toLowerCase() === deletedName.toLowerCase()) {
        serverSessionMap.delete(tok);
      }
    }

    const logEntry = appendServerLogKejadian(
      auth.session.nama,
      'Hapus akun karyawan',
      '-',
      '-',
      `Akun nonaktif "${deletedName}" dihapus oleh ${auth.session.nama} (data scan tetap tersimpan)`
    );

    persistDbToDisk();
    broadcastRealtimeSync('packer_deleted');
    await flushPushToGoogleSheetNow();

    return res.json({
      status: 'ok',
      message: `Akun "${deletedName}" berhasil dihapus. Semua data yang pernah discan tetap aman tersimpan.`,
      logEntry,
      logKejadian: serverLogKejadian,
      packers: getSafePackerRolesList(),
    });
  });

  // Proxy route to test Google Apps Script Web App URL (Khusus Admin)
  app.post('/api/gas-proxy/test', async (req, res) => {
    const auth = verifyRequestToken(req, true); // WAJIB ADMIN
    if (!auth.valid) {
      return res.status(auth.status).json(auth.body);
    }

    const { scriptUrl, driveRootFolderName, driveRootFolderId } = req.body || {};
    const effectiveTestFolder = resolveEffectiveDriveFolder(
      driveRootFolderName,
      driveRootFolderId
    );
    const effectiveTestUrl = getServerGasScriptUrl(scriptUrl);

    if (!effectiveTestUrl) {
      return res.json({
        status: 'ok',
        gasSchemaStatus: {
          checked: true,
          outdated: false,
          remoteVersion: EXPECTED_GAS_SCHEMA_VERSION,
          expectedVersion: EXPECTED_GAS_SCHEMA_VERSION,
          packingColumns: 9,
          missingFeatures: [],
          summaryMessage:
            'Mode server lokal aktif dengan skema Data Packing 9 Kolom, Data Pickup, dan Data Retur.',
          lastCheckedAt: formatWibDateTimeShort(new Date()),
        },
        message:
          'Koneksi ke server PackBukti berhasil! Data Packing (9 Kolom), Data Pickup (9 Kolom), Data Retur (11 Kolom), Daftar Perangkat, Pola Nomor, & Daftar Packer siap.',
      });
    }

    try {
      const response = await fetch(effectiveTestUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'testConnection',
          token: auth.session.token,
          driveRootFolderName: effectiveTestFolder.driveRootFolderName,
          driveRootFolderId: effectiveTestFolder.driveRootFolderId,
        }),
      });
      const text = await response.text();
      const parsed = parseGasResponseJson(text, response.ok, response.status);
      if (!parsed.ok) {
        if (parsed.data?.status === 'forbidden') {
          try {
            const sep = effectiveTestUrl.includes('?') ? '&' : '?';
            const statusResp = await fetch(`${effectiveTestUrl}${sep}action=status`, {
              method: 'GET',
            });
            const statusText = await statusResp.text();
            const statusParsed = parseGasResponseJson(
              statusText,
              statusResp.ok,
              statusResp.status
            );
            if (statusParsed.ok) {
              const schemaStatus = recordGasSchemaFromResponse(statusParsed.data);
              return res.json({
                status: 'ok',
                gasSchemaStatus: schemaStatus,
                message: schemaStatus.outdated
                  ? schemaStatus.summaryMessage
                  : 'Koneksi Google Apps Script aktif & versi skema terbaru siap digunakan!',
                data: statusParsed.data,
              });
            }
          } catch {
            // Lanjutkan mengembalikan pesan error asli di bawah
          }
        }
        return res.status(502).json({
          status: 'error',
          message: parsed.errorMessage || 'Gagal menghubungi Google Apps Script.',
        });
      }
      const schemaStatus = recordGasSchemaFromResponse(parsed.data);
      return res.json({
        status: 'ok',
        gasSchemaStatus: schemaStatus,
        message: schemaStatus.outdated
          ? schemaStatus.summaryMessage
          : parsed.data?.message || 'Koneksi ke Google Sheet & Google Drive berhasil!',
        data: parsed.data,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Gagal menghubungi Google Apps Script';
      return res.status(502).json({ status: 'error', message });
    }
  });

  // [AWAL BAGIAN YANG DIGANTI DI server.ts: Upload Video Bertahap (Chunked Upload) untuk Rekaman Panjang Hingga 10 Menit di iPhone & Android]
  const UPLOAD_CHUNK_TMP_ROOT = path.join(os.tmpdir(), 'packbukti_uploads');

  function getSafeChunkDir(uploadId: string): string {
    const safeId = String(uploadId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId || safeId.length < 4 || safeId.length > 80) {
      throw new Error('ID upload bertahap tidak valid.');
    }
    return path.join(UPLOAD_CHUNK_TMP_ROOT, safeId);
  }

  function cleanupChunkDir(chunkDir: string): void {
    try {
      if (chunkDir && fs.existsSync(chunkDir)) {
        fs.rmSync(chunkDir, { recursive: true, force: true });
      }
    } catch {
      // abaikan gagal bersih-bersih folder sementara
    }
  }

  /**
   * Menerima 1 bagian (chunk) rekaman video (~1.5 MB) dan menyimpannya ke disk sementara
   * agar memori server tetap rendah saat mengunggah video 10 menit dari iPhone/Android.
   */
  app.post('/api/gas-proxy/upload-chunk', async (req, res) => {
    try {
      const { uploadId, chunkIndex, totalChunks, chunkBase64 } = req.body || {};
      const idx = Number(chunkIndex);
      const total = Number(totalChunks);

      if (
        !Number.isInteger(idx) ||
        idx < 0 ||
        !Number.isInteger(total) ||
        total < 1 ||
        idx >= total ||
        typeof chunkBase64 !== 'string' ||
        chunkBase64.length === 0
      ) {
        return res.status(400).json({
          status: 'error',
          message: 'Data bagian video (chunk) tidak lengkap atau tidak valid.',
        });
      }

      const cleanChunkBase64 = sanitizeBase64Payload(chunkBase64);
      if (!cleanChunkBase64) {
        return res.status(400).json({
          status: 'error',
          message: 'Format base64 bagian video tidak valid.',
        });
      }
      const chunkDir = getSafeChunkDir(uploadId);
      fs.mkdirSync(chunkDir, { recursive: true });
      const buffer = Buffer.from(cleanChunkBase64, 'base64');
      const chunkPath = path.join(chunkDir, `chunk_${idx}.bin`);
      await fs.promises.writeFile(chunkPath, buffer);

      return res.json({
        status: 'ok',
        chunkIndex: idx,
        totalChunks: total,
        receivedBytes: buffer.length,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Gagal menyimpan bagian video sementara.';
      return res.status(400).json({ status: 'error', message });
    }
  });

  /**
   * Upload video ke Drive & catat 1 baris ke "Data Packing" (7 Kolom).
   * Mendukung mode tunggal (`videoBase64`) maupun mode bertahap (`uploadId` + `totalChunks`).
   */
  app.post('/api/gas-proxy/upload', async (req, res) => {
    const {
      scriptUrl,
      metadata,
      videoBase64,
      mimeType,
      uploadId,
      totalChunks,
    } = req.body || {};

    const hasChunkedUpload =
      typeof uploadId === 'string' &&
      uploadId.trim().length > 0 &&
      Number.isInteger(Number(totalChunks)) &&
      Number(totalChunks) > 0;

    let chunkDir = '';
    let chunkPaths: string[] = [];
    let totalUploadedBytes = 0;

    if (hasChunkedUpload) {
      try {
        chunkDir = getSafeChunkDir(uploadId);
        const total = Number(totalChunks);
        for (let i = 0; i < total; i++) {
          const p = path.join(chunkDir, `chunk_${i}.bin`);
          if (!fs.existsSync(p)) {
            return res.status(400).json({
              status: 'error',
              message: `Bagian video ke-${i + 1} dari ${total} belum diterima server.`,
            });
          }
          const st = fs.statSync(p);
          chunkPaths.push(p);
          totalUploadedBytes += st.size;
        }
      } catch (err) {
        cleanupChunkDir(chunkDir);
        const message =
          err instanceof Error ? err.message : 'Gagal memeriksa bagian video bertahap.';
        return res.status(400).json({ status: 'error', message });
      }
    }
    const cleanInlineVideoBase64 =
      typeof videoBase64 === 'string' && videoBase64.length > 0
        ? sanitizeBase64Payload(videoBase64)
        : '';
    if (!hasChunkedUpload && cleanInlineVideoBase64.length > 0) {
      totalUploadedBytes = Buffer.byteLength(cleanInlineVideoBase64, 'base64');
    }

    const effectiveGasUrl = getServerGasScriptUrl(scriptUrl);

    if (!effectiveGasUrl) {
      try {
        return await withServerScriptLock(async () => {
          const simulatedFileId = `drive_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const fallbackDateFolder = getWibDateTimeParts(new Date()).dateFolderDDMMYYYY;
          const folderPath =
            metadata?.driveFolderPath ||
            buildDriveFolderPath(
              String(metadata?.driveRootFolderName || '').trim() || 'Rekaman_Packing_ECommerce',
              metadata?.dateFolder || fallbackDateFolder,
              metadata?.nomorOrder || '',
              metadata?.nomorResi || metadata?.scannedCode || ''
            );
          const fileUrl = `https://drive.google.com/file/d/${simulatedFileId}/view?usp=drivesdk`;

          if (metadata?.awaitingTypeSelection) {
            return res.json({
              status: 'ok',
              simulated: true,
              chunked: hasChunkedUpload,
              uploadedBytes: totalUploadedBytes,
              fileId: simulatedFileId,
              fileUrl,
              folderPath,
              updatedOrderRows: 0,
              appendedNewRow: false,
              awaitingTypeSelection: true,
              message: 'Video terunggah ke Drive. Menunggu jenis nomor dipilih untuk ditulis ke Data Packing.',
            });
          }

          const { matchedCount, appendedNewRow, oldLinksFound } = upsertServerDataPackingRow({
            nomorOrder: metadata?.nomorOrder,
            nomorResi: metadata?.nomorResi,
            scannedCode: metadata?.scannedCode,
            namaPacker: metadata?.namaPacker,
            tanggalPacking: metadata?.tanggalPackingStarted,
            jamPacking: metadata?.jamPackingStarted || metadata?.jamMulai,
            linkVideo: fileUrl,
            perangkat: metadata?.perangkat,
            product: metadata?.product,
            ceklisProduk: metadata?.ceklisProduk,
            isManualInput: Boolean(metadata?.isManualInput),
          });

          const previousVideoUrl =
            oldLinksFound.length > 0
              ? oldLinksFound.join(', ')
              : String(metadata?.previousVideoUrl || '').trim();

          broadcastRealtimeSync('recording_uploaded');

          return res.json({
            status: 'ok',
            simulated: true,
            chunked: hasChunkedUpload,
            uploadedBytes: totalUploadedBytes,
            fileId: simulatedFileId,
            fileUrl,
            folderPath,
            updatedOrderRows: matchedCount,
            appendedNewRow,
            previousVideoUrl,
            logKejadian: serverLogKejadian,
            message: 'Tersimpan di Drive & Tab Data Packing (9 Kolom)',
          });
        });
      } finally {
        if (chunkDir) cleanupChunkDir(chunkDir);
      }
    }

    const rawMeta = (metadata && typeof metadata === 'object' ? metadata : {}) as Record<string, unknown>;
    const normalizedMeta: Record<string, unknown> = { ...rawMeta };
    const metaOrderClean = cleanColumnNumber(normalizedMeta.nomorOrder);
    const metaResiClean = cleanColumnNumber(normalizedMeta.nomorResi);
    const metaScanClean = cleanColumnNumber(normalizedMeta.scannedCode);
    if (!metaOrderClean && !metaResiClean && metaScanClean) {
      const detectedType = detectNumberTypeByPola(
        metaScanClean,
        sanitizePolaNomorRows(serverPolaNomorRows)
      );
      if (detectedType === 'nomorOrder') {
        normalizedMeta.nomorOrder = metaScanClean;
        normalizedMeta.awaitingTypeSelection = false;
      } else if (detectedType === 'nomorResi') {
        normalizedMeta.nomorResi = metaScanClean;
        normalizedMeta.awaitingTypeSelection = false;
      } else if (!normalizedMeta.awaitingTypeSelection) {
        normalizedMeta.nomorResi = metaScanClean;
      }
    }
    if (!normalizedMeta.dateFolder) {
      normalizedMeta.dateFolder = getWibDateTimeParts(new Date()).dateFolderDDMMYYYY;
    }
    if (!normalizedMeta.orderFolderName) {
      normalizedMeta.orderFolderName = buildDriveOrderFolderName(
        String(normalizedMeta.nomorOrder || ''),
        String(normalizedMeta.nomorResi || normalizedMeta.scannedCode || '')
      );
    }
    const resolvedUploadDriveFolder = resolveEffectiveDriveFolder(
      normalizedMeta.driveRootFolderName,
      normalizedMeta.driveRootFolderId
    );
    normalizedMeta.driveRootFolderName = resolvedUploadDriveFolder.driveRootFolderName;
    normalizedMeta.driveRootFolderId = resolvedUploadDriveFolder.driveRootFolderId;
    if (!normalizedMeta.driveFolderPath) {
      normalizedMeta.driveFolderPath = buildDriveFolderPath(
        resolvedUploadDriveFolder.driveRootFolderName,
        String(normalizedMeta.dateFolder),
        String(normalizedMeta.nomorOrder || ''),
        String(normalizedMeta.nomorResi || normalizedMeta.scannedCode || '')
      );
    }

    const syncUploadedRowToServerCache = async (finalFileUrl: string) => {
      if (normalizedMeta.awaitingTypeSelection) return;
      await withServerScriptLock(() => {
        upsertServerDataPackingRow({
          nomorOrder: normalizedMeta.nomorOrder,
          nomorResi: normalizedMeta.nomorResi,
          scannedCode: normalizedMeta.scannedCode,
          namaPacker: normalizedMeta.namaPacker,
          tanggalPacking: normalizedMeta.tanggalPackingStarted,
          jamPacking: normalizedMeta.jamPackingStarted || normalizedMeta.jamMulai,
          linkVideo: finalFileUrl,
          perangkat: normalizedMeta.perangkat,
          product: normalizedMeta.product,
          ceklisProduk: normalizedMeta.ceklisProduk,
          isManualInput: Boolean(normalizedMeta.isManualInput),
        });
        broadcastRealtimeSync('recording_uploaded');
      });
    };

    try {
      const targetMimeType = sanitizeVideoMimeType(mimeType, normalizedMeta.fileName);
      const videoExt = targetMimeType.includes('webm') ? 'webm' : 'mp4';
      const rawRecId = String(normalizedMeta.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
      const localVideoId =
        rawRecId && rawRecId.length >= 4
          ? rawRecId.slice(0, 64)
          : `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      fs.mkdirSync(PACKING_VIDEO_TMP_ROOT, { recursive: true });
      const savedLocalVideoPath = path.join(PACKING_VIDEO_TMP_ROOT, `${localVideoId}.${videoExt}`);

      if (hasChunkedUpload && chunkPaths.length > 0) {
        const buffers = await Promise.all(chunkPaths.map((p) => fs.promises.readFile(p)));
        const mergedBuf = Buffer.concat(buffers);
        if (mergedBuf.length > 0) {
          await fs.promises.writeFile(savedLocalVideoPath, mergedBuf);
          totalUploadedBytes = mergedBuf.length;
        }
      } else if (cleanInlineVideoBase64.length > 0) {
        const vidBuf = Buffer.from(cleanInlineVideoBase64, 'base64');
        if (vidBuf.length > 0) {
          await fs.promises.writeFile(savedLocalVideoPath, vidBuf);
          totalUploadedBytes = vidBuf.length;
        }
      }

      if (chunkDir) {
        cleanupChunkDir(chunkDir);
        chunkDir = '';
      }

      pruneServerTempMediaCaches(false);

      const immediateVideoUrl = fs.existsSync(savedLocalVideoPath)
        ? `/api/recordings/video/${localVideoId}`
        : '';

      // Langsung simpan ke Data Packing server & balas cepat ke HP (<150ms) agar tidak pernah stuck di "Mengunggah"
      if (immediateVideoUrl) {
        await syncUploadedRowToServerCache(immediateVideoUrl);
      }

      // Sinkronkan video ke Google Drive & Spreadsheet di latar belakang dengan timeout ketat
      const bgFilePath = savedLocalVideoPath;
      const bgTotalBytes = totalUploadedBytes;
      const bgMeta = { ...normalizedMeta };
      const bgMime = targetMimeType;
      const bgGasUrl = effectiveGasUrl;

      void (async () => {
        try {
          if (!fs.existsSync(bgFilePath) || bgTotalBytes <= 0) return;

          const readFileRange = async (start: number, end: number): Promise<Buffer> => {
            const len = end - start + 1;
            const buf = Buffer.allocUnsafe(len);
            const fh = await fs.promises.open(bgFilePath, 'r');
            try {
              let offset = 0;
              while (offset < len) {
                const { bytesRead } = await fh.read(buf, offset, len - offset, start + offset);
                if (bytesRead <= 0) break;
                offset += bytesRead;
              }
            } finally {
              await fh.close();
            }
            return buf;
          };

          // 1) Utamakan Resumable Upload langsung ke Google Drive untuk video besar (> 3 MB)
          if (bgTotalBytes > 3 * 1024 * 1024) {
            try {
              const initResp = await fetch(bgGasUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                signal: AbortSignal.timeout(30_000),
                body: JSON.stringify({
                  action: 'initResumableDriveUpload',
                  metadata: bgMeta,
                  mimeType: bgMime,
                  totalBytes: bgTotalBytes,
                }),
              });
              const initText = await initResp.text();
              const initResult = parseGasResponseJson(initText, initResp.ok, initResp.status);
              const initParsed = initResult.data || {};
              const resumableUploadUrl =
                initResult.ok && typeof initParsed.uploadUrl === 'string'
                  ? initParsed.uploadUrl
                  : '';

              if (resumableUploadUrl) {
                const alignedRanges = buildAlignedByteRanges(
                  bgTotalBytes,
                  DEFAULT_DRIVE_RESUMABLE_CHUNK_BYTES
                );
                let driveResultData: Record<string, unknown> = {};

                for (const range of alignedRanges) {
                  const sliceBuf = await readFileRange(range.start, range.end);
                  const putResp = await fetch(resumableUploadUrl, {
                    method: 'PUT',
                    signal: AbortSignal.timeout(45_000),
                    headers: {
                      'Content-Type': bgMime,
                      'Content-Length': String(sliceBuf.length),
                      'Content-Range': `bytes ${range.start}-${range.end}/${bgTotalBytes}`,
                    },
                    body: new Uint8Array(sliceBuf),
                  });

                  if (putResp.status === 200 || putResp.status === 201) {
                    const doneText = await putResp.text();
                    try {
                      driveResultData = JSON.parse(doneText);
                    } catch {
                      driveResultData = {};
                    }
                    break;
                  } else if (putResp.status !== 308) {
                    throw new Error(`Drive PUT HTTP ${putResp.status}`);
                  }
                }

                const uploadedFileId =
                  typeof driveResultData.id === 'string' ? driveResultData.id : '';
                const uploadedFileUrl = uploadedFileId
                  ? `https://drive.google.com/file/d/${uploadedFileId}/view?usp=drivesdk`
                  : '';

                if (uploadedFileUrl) {
                  const finalizeResp = await fetch(bgGasUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    signal: AbortSignal.timeout(30_000),
                    body: JSON.stringify({
                      action: 'finalizeUploadedDriveFile',
                      metadata: bgMeta,
                      fileId: uploadedFileId,
                      fileUrl: uploadedFileUrl,
                      folderPath: initParsed.folderPath || bgMeta.driveFolderPath,
                    }),
                  });
                  const finalizeText = await finalizeResp.text();
                  let finalizeResult = parseGasResponseJson(
                    finalizeText,
                    finalizeResp.ok,
                    finalizeResp.status
                  );

                  if (!finalizeResult.ok) {
                    const sheetOnlyResp = await fetch(bgGasUrl, {
                      method: 'POST',
                      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                      signal: AbortSignal.timeout(30_000),
                      body: JSON.stringify({
                        action: 'uploadRecording',
                        metadata: { ...bgMeta, driveFileUrl: uploadedFileUrl },
                        videoBase64: '',
                        mimeType: bgMime,
                      }),
                    });
                    const sheetOnlyText = await sheetOnlyResp.text();
                    finalizeResult = parseGasResponseJson(
                      sheetOnlyText,
                      sheetOnlyResp.ok,
                      sheetOnlyResp.status
                    );
                  }

                  const finalizeParsed = finalizeResult.data || {};
                  if (finalizeResult.ok) {
                    recordGasSchemaFromResponse(finalizeParsed);
                  }
                  const resolvedDriveUrl =
                    String(finalizeParsed.fileUrl || uploadedFileUrl || '').trim();
                  if (resolvedDriveUrl) {
                    await syncUploadedRowToServerCache(resolvedDriveUrl);
                  }
                  return;
                }
              }
            } catch {
              // Jatuh ke fallback langsung Apps Script bila <= 30 MB
            }
          }

          // 2) Fallback / video kecil <= 30 MB langsung via Apps Script
          if (bgTotalBytes <= 30 * 1024 * 1024) {
            const fullBase64 = (await fs.promises.readFile(bgFilePath)).toString('base64');
            const gasResp = await fetch(bgGasUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'text/plain;charset=utf-8' },
              signal: AbortSignal.timeout(60_000),
              body: JSON.stringify({
                action: 'uploadRecording',
                metadata: bgMeta,
                videoBase64: fullBase64,
                mimeType: bgMime,
              }),
            });
            const gasText = await gasResp.text();
            const parsedRes = parseGasResponseJson(gasText, gasResp.ok, gasResp.status);
            if (parsedRes.ok && parsedRes.data) {
              recordGasSchemaFromResponse(parsedRes.data);
              const resolvedUrl = String(parsedRes.data.fileUrl || '').trim();
              if (resolvedUrl) {
                await syncUploadedRowToServerCache(resolvedUrl);
              }
            }
          }
        } catch {
          // Video tetap aman tersimpan & bisa diputar dari server lokal
        }
      })();

      return res.json({
        status: 'ok',
        chunked: hasChunkedUpload,
        uploadedBytes: totalUploadedBytes,
        fileId: localVideoId,
        fileUrl: immediateVideoUrl,
        folderPath: normalizedMeta.driveFolderPath,
        previousVideoUrl: String(normalizedMeta.previousVideoUrl || ''),
        backgroundDriveSync: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Gagal menyimpan video rekaman.';
      return res.status(502).json({ status: 'error', message });
    } finally {
      if (chunkDir) cleanupChunkDir(chunkDir);
    }
  });

  app.get('/api/recordings/video/:id', (req, res) => {
    const safeId = String(req.params.id || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) {
      return res.status(400).json({ status: 'error', message: 'ID video tidak valid.' });
    }
    const mp4Path = path.join(PACKING_VIDEO_TMP_ROOT, `${safeId}.mp4`);
    const webmPath = path.join(PACKING_VIDEO_TMP_ROOT, `${safeId}.webm`);
    if (fs.existsSync(mp4Path)) {
      res.setHeader('Content-Type', 'video/mp4');
      return res.sendFile(mp4Path);
    }
    if (fs.existsSync(webmPath)) {
      res.setHeader('Content-Type', 'video/webm');
      return res.sendFile(webmPath);
    }
    return res.status(404).json({ status: 'error', message: 'Video rekaman tidak ditemukan.' });
  });
  // [AKHIR BAGIAN YANG DIGANTI DI server.ts: Upload Video Bertahap (Chunked Upload)]

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PackBukti Server listening on http://localhost:${PORT}`);
  });
}

startServer();
// ============================================================================
// [AKHIR BAGIAN YANG DIGANTI DI server.ts]
// ============================================================================
