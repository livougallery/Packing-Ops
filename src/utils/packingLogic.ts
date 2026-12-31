// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts]
// Deteksi Otomatis Jenis Nomor (Nomor Order vs Nomor Resi) & Tab "Pola Nomor":
// 1. TAB BARU "Pola Nomor" (6 Kolom):
//    Jenis (Order / Resi) | Nama Pola | Awalan | Panjang | Format (regex, opsional) | Aktif (Ya/Tidak)
// 2. URUTAN DETEKSI SAAT PACKER SCAN BARCODE:
//    a. Jika nomor sudah ada di tab "Data Packing" (kolom Nomor Order atau Nomor Resi),
//       jenisnya mengikuti baris itu. Jika baris itu memuat pasangan nomornya, tampilkan keduanya.
//    b. Jika belum ada di "Data Packing", cocokkan dengan tab "Pola Nomor" (yang berstatus Aktif = Ya).
//    c. Jika tidak cocok dengan pola mana pun, atau cocok dengan pola Order DAN Resi sekaligus,
//       jenisnya adalah "tidak dikenal" (unknown).
// 3. REKAMAN LANGSUNG MULAI TANPA DIALOG:
//    - Kolom yang terdeteksi terisi nomor hasil scan, kolom satunya kosong ("") di data dan tampil "-" di kartu info.
//    - Selama merekam, jika packer scan kode kedua yang BERBEDA jenis dari kode pertama,
//      otomatis melengkapi kolom yang masih kosong tanpa dialog dan rekaman berlanjut.
//    - Jika scan kode yang SAMA dengan kode aktif, berarti STOP rekaman.
//    - Jika scan kode kedua yang JENISNYA SAMA dengan kolom yang sudah terisi (dan nilainya berbeda),
//      tampilkan peringatan "Sedang merekam [nomor], selesaikan dulu" dan abaikan scan itu.
// 4. KOREKSI JENIS ("Tukar jenis"):
//    - Memindahkan nomor ke kolom satunya sebelum upload selesai (saat merekam maupun di Hasil Rekaman Terakhir).
// ============================================================================

export type PackerRole = 'Admin' | 'Packer';

/**
 * Normalisasi nilai kolom Peran dari tab "Daftar Packer":
 * - "Admin" (case-insensitive) -> 'Admin'
 * - "Packer", kosong, atau nilai lain -> 'Packer'
 */
export function normalizePackerRole(rawRole?: string | null): PackerRole {
  if (!rawRole) return 'Packer';
  return rawRole.trim().toLowerCase() === 'admin' ? 'Admin' : 'Packer';
}

export interface PackerSession {
  nama: string;
  peran: PackerRole;
  token: string;
  loginAt: string;
  expiresAtMs: number;
  fotoProfilId?: string;
  fotoProfilDataUrl?: string;
  onboardingCompleted?: boolean;
}

export type OrderSource = 'Shopee' | 'TikTok' | 'Lainnya';

function detectSourceFromOrderToken(token: string): OrderSource | null {
  const clean = token.trim();
  if (!clean || clean === '-') return null;
  // Resi Instant Shopee full-angka (contoh 3410239596419072880) tidak boleh salah dianggap TikTok Order ID
  if (/^34\d{11,20}$/.test(clean)) {
    return 'Shopee';
  }
  // TikTok Shop Order ID: angka panjang sekitar 18 digit (17-19 digit)
  if (/^\d{17,19}$/.test(clean)) {
    return 'TikTok';
  }
  // Shopee Order: kode alfanumerik 14 karakter yang mengandung huruf & angka (contoh 261121U5U5B3SW)
  if (/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9]{14}$/.test(clean)) {
    return 'Shopee';
  }
  return null;
}

function detectSourceFromResiToken(token: string): OrderSource | null {
  const clean = token.trim();
  if (!clean || clean === '-') return null;
  // Shopee Xpress (SPXID / SPX), Shopee Instant full-angka (34...), & Grab Instant Shopee (IN-2-...)
  if (/^(SPX|IN-\d+-)/i.test(clean) || /^34\d{11,20}$/.test(clean)) {
    return 'Shopee';
  }
  // Pola ekspedisi TikTok Shop (JX, JT, LXAD, TTS, TT) & Grab Instant TikTok (SD-2-...)
  if (/^(JX\d|JT\d|LXAD[-A-Z0-9]*\d|TTS[-A-Z0-9]*\d|TT\d|SD-\d+-)/i.test(clean)) {
    return 'TikTok';
  }
  return null;
}

export type ResiServiceCategory = 'Instant' | 'Sameday' | 'Reguler';

export interface ResiCourierInfo {
  serviceType: ResiServiceCategory;
  courierName: string;
  marketplaceHint: OrderSource | null;
  badgeLabel: string;
  sheetJenisLabel: string;
  isVideoRequiredPickup: boolean;
}

/**
 * Deteksi kurir & jenis layanan khusus dari Nomor Resi (Instant / Sameday):
 * 1. IN-2-...      -> Resi Instant milik Grab untuk Shopee
 * 2. BEMAWB-...    -> Resi Sameday milik Blitz-ID
 * 3. TSA-...       -> Resi Sameday milik Anteraja Sameday
 * 4. SD-2-...      -> Resi Instant milik Grab untuk TikTok
 * 5. 34... (angka) / SPXINST -> Resi Instant milik Shopee
 * 6. GK-...        -> Resi Instant milik Gojek
 */
export function detectResiCourierInfo(
  nomorResi?: string,
  nomorOrder?: string
): ResiCourierInfo | null {
  const tokens = String(nomorResi || '')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => Boolean(t) && t !== '-');

  for (const tok of tokens) {
    if (/^IN-\d+-[A-Za-z0-9-]+$/i.test(tok)) {
      return {
        serviceType: 'Instant',
        courierName: 'Grab',
        marketplaceHint: 'Shopee',
        badgeLabel: 'Instant · Grab Shopee',
        sheetJenisLabel: 'Instant (Grab Shopee)',
        isVideoRequiredPickup: true,
      };
    }
    if (/^SD-\d+-[A-Za-z0-9-]+$/i.test(tok)) {
      return {
        serviceType: 'Instant',
        courierName: 'Grab',
        marketplaceHint: 'TikTok',
        badgeLabel: 'Instant · Grab TikTok',
        sheetJenisLabel: 'Instant (Grab TikTok)',
        isVideoRequiredPickup: true,
      };
    }
    if (/^BEMAWB-?[A-Za-z0-9-]*\d[A-Za-z0-9-]*$/i.test(tok)) {
      return {
        serviceType: 'Sameday',
        courierName: 'Blitz-ID',
        marketplaceHint: detectSourceFromOrderToken(String(nomorOrder || '').split(',')[0] || ''),
        badgeLabel: 'Sameday · Blitz-ID',
        sheetJenisLabel: 'Sameday (Blitz-ID)',
        isVideoRequiredPickup: true,
      };
    }
    if (/^TSA-?[A-Za-z0-9-]*\d[A-Za-z0-9-]*$/i.test(tok)) {
      return {
        serviceType: 'Sameday',
        courierName: 'Anteraja Sameday',
        marketplaceHint: detectSourceFromOrderToken(String(nomorOrder || '').split(',')[0] || ''),
        badgeLabel: 'Sameday · Anteraja Sameday',
        sheetJenisLabel: 'Sameday (Anteraja Sameday)',
        isVideoRequiredPickup: true,
      };
    }
    if (/^34\d{11,20}$/.test(tok) || /^SPXINST[A-Za-z0-9-]*$/i.test(tok)) {
      return {
        serviceType: 'Instant',
        courierName: 'Shopee Instant',
        marketplaceHint: 'Shopee',
        badgeLabel: 'Instant · Shopee',
        sheetJenisLabel: 'Instant (Shopee)',
        isVideoRequiredPickup: true,
      };
    }
    if (/^GK-?[A-Za-z0-9-]*\d[A-Za-z0-9-]*$/i.test(tok)) {
      return {
        serviceType: 'Instant',
        courierName: 'Gojek',
        marketplaceHint: detectSourceFromOrderToken(String(nomorOrder || '').split(',')[0] || ''),
        badgeLabel: 'Instant · Gojek',
        sheetJenisLabel: 'Instant (Gojek)',
        isVideoRequiredPickup: true,
      };
    }
  }
  return null;
}

/**
 * Label kolom "Jenis" yang ramah dibaca di UI & Google Sheets untuk paket pickup.
 * Paket tanpa kode khusus otomatis terbaca "Reguler · Shopee" / "Reguler · TikTok" (UI)
 * dan "Reguler Shopee" / "Reguler TikTok" (Google Sheets).
 */
export function formatPickupJenisLabel(
  nomorResi?: string,
  nomorOrder?: string,
  jenisPickup?: PickupJenis
): string {
  const info = detectResiCourierInfo(nomorResi, nomorOrder);
  if (info) {
    return info.badgeLabel;
  }
  if (jenisPickup === 'Instant') {
    return 'Instant';
  }
  const source = detectOrderSource(nomorOrder, nomorResi);
  if (source === 'Shopee') return 'Reguler · Shopee';
  if (source === 'TikTok') return 'Reguler · TikTok';
  return 'Reguler';
}

export function formatPickupJenisForSheet(
  nomorResi?: string,
  nomorOrder?: string,
  jenisPickup?: PickupJenis
): string {
  const info = detectResiCourierInfo(nomorResi, nomorOrder);
  if (info) {
    return info.sheetJenisLabel;
  }
  if (jenisPickup === 'Instant') {
    return 'Instant';
  }
  const source = detectOrderSource(nomorOrder, nomorResi);
  if (source === 'Shopee') return 'Reguler Shopee';
  if (source === 'TikTok') return 'Reguler TikTok';
  return 'Reguler';
}

/**
 * Normalisasi aman nilai jenisPickup dari server/Sheet/localStorage:
 * Menerima label detail seperti "Instant (Grab Shopee)", "Sameday (Blitz-ID)",
 * "Sameday (Anteraja Sameday)", "Instant (Grab TikTok)" maupun data lama yang
 * masih bertuliskan "Reguler" padahal resinya Instant/Sameday.
 */
export function normalizePickupJenis(
  rawJenis: unknown,
  nomorResi?: string,
  nomorOrder?: string
): PickupJenis {
  const lower = String(rawJenis || '').trim().toLowerCase();
  if (lower.includes('instant') || lower.includes('sameday')) {
    return 'Instant';
  }
  if (detectResiCourierInfo(nomorResi, nomorOrder)?.isVideoRequiredPickup) {
    return 'Instant';
  }
  const cleanResi = String(nomorResi || '').trim();
  if (!cleanResi || cleanResi === '-') {
    return lower === 'reguler' ? 'Reguler' : 'Instant';
  }
  return detectPickupPackageJenis(cleanResi, { canonicalOrder: nomorOrder });
}

/**
 * Menjaga sumber marketplace yang valid ('Shopee'/'TikTok') atau mendeteksi ulang
 * bila data lama masih tersimpan sebagai 'Lainnya' (mis. resi IN-2- atau SD-2-).
 */
export function resolveEffectiveOrderSource(
  existingSumber: unknown,
  nomorOrder?: string,
  nomorResi?: string
): OrderSource {
  if (existingSumber === 'Shopee' || existingSumber === 'TikTok') {
    return existingSumber;
  }
  return detectOrderSource(nomorOrder, nomorResi);
}

/**
 * Deteksi otomatis sumber order ('Shopee' | 'TikTok' | 'Lainnya') dari Nomor Order & Nomor Resi.
 * - Jika order dan resi memberi hasil berbeda, utamakan nomor order.
 * - Jika tidak cocok dengan pola Shopee maupun TikTok, kembalikan 'Lainnya'.
 */
export function detectOrderSource(
  nomorOrder?: string,
  nomorResi?: string
): OrderSource {
  const orderTokens = String(nomorOrder || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s !== '-');

  for (const tok of orderTokens) {
    const fromOrder = detectSourceFromOrderToken(tok);
    if (fromOrder) return fromOrder;
  }

  const resiTokens = String(nomorResi || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s !== '-');

  for (const tok of resiTokens) {
    const fromResi = detectSourceFromResiToken(tok);
    if (fromResi) return fromResi;
  }

  return 'Lainnya';
}

export function resolveOrderRowSource(
  row: Pick<OrderRow, 'nomorOrder' | 'nomorResi' | 'sumber'>
): OrderSource {
  return resolveEffectiveOrderSource(row.sumber, row.nomorOrder, row.nomorResi);
}

/**
 * Ambil 1 sampai 2 huruf inisial nama untuk ditampilkan pada avatar lingkaran jika belum ada foto profil.
 */
export function getAvatarInitials(name?: string | null): string {
  const cleaned = String(name || '').trim();
  if (!cleaned) return 'P';
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

const AVATAR_COLOR_PALETTE = [
  { bgClass: 'bg-emerald-600 text-white', hex: '#059669' },
  { bgClass: 'bg-sky-600 text-white', hex: '#0284c7' },
  { bgClass: 'bg-violet-600 text-white', hex: '#7c3aed' },
  { bgClass: 'bg-rose-600 text-white', hex: '#e11d48' },
  { bgClass: 'bg-teal-600 text-white', hex: '#0d9488' },
  { bgClass: 'bg-indigo-600 text-white', hex: '#4f46e5' },
  { bgClass: 'bg-cyan-600 text-white', hex: '#0891b2' },
  { bgClass: 'bg-fuchsia-600 text-white', hex: '#c026d3' },
] as const;

/**
 * Menghasilkan warna latar avatar yang berbeda per orang dan konsisten berdasarkan nama.
 */
export function getConsistentAvatarColor(name?: string | null): {
  bgClass: string;
  hex: string;
} {
  const cleaned = String(name || '')
    .trim()
    .toLowerCase();
  if (!cleaned) return AVATAR_COLOR_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < cleaned.length; i++) {
    hash = (hash * 31 + cleaned.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLOR_PALETTE[hash % AVATAR_COLOR_PALETTE.length];
}

/**
 * Struktur 8 Kolom Baku Tab "Daftar Packer":
 * A: Nama Packer | B: PIN | C: Peran | D: Status (Aktif/Nonaktif) | E: Tanggal Ditambahkan | F: Gagal Berturut | G: Terkunci Sampai | H: Foto Profil
 */
export interface DaftarPackerRow {
  namaPacker: string; // Kolom A
  pin: string; // Kolom B (6 digit angka - hanya di Sheet/Server, TIDAK dikirim ke browser)
  peran: PackerRole; // Kolom C (Admin / Packer)
  status: 'Aktif' | 'Nonaktif'; // Kolom D
  tanggalDitambahkan: string; // Kolom E (DD/MM/YYYY HH:mm)
  gagalBerturut: number; // Kolom F (diisi otomatis oleh aplikasi)
  terkunciSampai: string; // Kolom G (diisi otomatis oleh aplikasi, DD/MM/YYYY HH:mm)
  fotoProfil?: string; // Kolom H (ID file Google Drive di folder "Foto Profil")
}

export const DAFTAR_PACKER_HEADERS_8_COLUMNS = [
  'Nama Packer',
  'PIN',
  'Peran',
  'Status',
  'Tanggal Ditambahkan',
  'Gagal Berturut',
  'Terkunci Sampai',
  'Foto Profil',
] as const;

export const DAFTAR_PACKER_HEADERS_7_COLUMNS = DAFTAR_PACKER_HEADERS_8_COLUMNS;

export interface DaftarPackerHeaderMap {
  namaPackerIdx: number;
  pinIdx: number;
  peranIdx: number;
  statusIdx: number;
  tanggalDitambahkanIdx: number;
  gagalBerturutIdx: number;
  terkunciSampaiIdx: number;
  fotoProfilIdx: number;
}

/**
 * Membaca indeks kolom Tab "Daftar Packer" berdasarkan NAMA HEADER (bukan posisi kolom tetap)
 */
export function resolveDaftarPackerHeaderMap(
  headerRow: string[]
): DaftarPackerHeaderMap {
  const normalized = headerRow.map((h) => (h || '').trim().toLowerCase());
  const findIdx = (candidates: string[], fallback: number): number => {
    for (const c of candidates) {
      const idx = normalized.findIndex((h) => h === c || h.includes(c));
      if (idx !== -1) return idx;
    }
    return fallback;
  };

  return {
    namaPackerIdx: findIdx(['nama packer', 'nama'], 0),
    pinIdx: findIdx(['pin'], 1),
    peranIdx: findIdx(['peran', 'role'], 2),
    statusIdx: findIdx(['status'], 3),
    tanggalDitambahkanIdx: findIdx(
      ['tanggal ditambahkan', 'tgl ditambahkan', 'tanggal'],
      4
    ),
    gagalBerturutIdx: findIdx(['gagal berturut', 'gagal'], 5),
    terkunciSampaiIdx: findIdx(['terkunci sampai', 'terkunci'], 6),
    fotoProfilIdx: findIdx(['foto profil', 'foto', 'avatar'], 7),
  };
}

/**
 * Struktur 5 Kolom Baku Tab "Log Login":
 * Tanggal | Jam | Nama Packer | Peran | Hasil (Berhasil / PIN salah / Terkunci)
 */
export interface LogLoginRow {
  tanggal: string; // DD/MM/YYYY
  jam: string; // HH:mm
  namaPacker: string;
  peran: PackerRole;
  hasil: 'Berhasil' | 'PIN salah' | 'Terkunci';
}

export const LOG_LOGIN_HEADERS_5_COLUMNS = [
  'Tanggal',
  'Jam',
  'Nama Packer',
  'Peran',
  'Hasil',
] as const;

// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Struktur 7 Kolom Tab "Data Packing" dengan "Jam Packing"]
/**
 * Struktur Tab Utama "Data Packing" (9 Kolom):
 * 1. Nomor Order
 * 2. Nomor Resi
 * 3. Nama Packer (otomatis)
 * 4. Tanggal Packing (otomatis, DD/MM/YYYY)
 * 5. Jam Packing (otomatis saat scan mulai rekam, HH:mm format 24 jam WIB; kosong "" untuk data lama)
 * 6. Link Video (otomatis, tautan "Lihat video")
 * 7. Perangkat (otomatis sesuai perangkat yang terpilih di HP saat rekaman dimulai; kosong jika belum dipilih)
 * 8. Product (daftar produk/varian/qty dari POS Pancake, label pengiriman, atau Google Sheet)
 * 9. Ceklis Produk (tanda kesesuaian produk: ✓ Sesuai / ✗ Tidak Sesuai / ☐ Belum Dicek)
 */
export interface OrderRow {
  nomorOrder: string;
  nomorResi: string;
  namaPacker?: string;
  tanggalPacking?: string; // DD/MM/YYYY
  jamPacking?: string; // HH:mm (24 jam WIB saat scan mulai rekam)
  linkVideo?: string;
  perangkat?: string;
  product?: string;
  ceklisProduk?: string;
  sumber?: OrderSource;
}

export const SHEET_COLUMNS_DATA_PACKING = [
  'Nomor Order',
  'Nomor Resi',
  'Nama Packer',
  'Tanggal Packing',
  'Jam Packing',
  'Link Video',
  'Perangkat',
  'Product',
  'Ceklis Produk',
] as const;
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Struktur 9 Kolom Tab "Data Packing"]

/**
 * [BARU] Struktur 3 Kolom Baku Tab "Daftar Perangkat":
 * 1. Nama Perangkat
 * 2. Aktif ("Ya" atau "Tidak")
 * 3. Tanggal Ditambahkan (DD/MM/YYYY)
 */
export interface DaftarPerangkatRow {
  namaPerangkat: string;
  aktif: 'Ya' | 'Tidak';
  tanggalDitambahkan: string;
}

export const SHEET_COLUMNS_DAFTAR_PERANGKAT = [
  'Nama Perangkat',
  'Aktif',
  'Tanggal Ditambahkan',
] as const;

export const DEFAULT_DAFTAR_PERANGKAT_ROWS: DaftarPerangkatRow[] = [
  {
    namaPerangkat: 'HP-Gudang-01',
    aktif: 'Ya',
    tanggalDitambahkan: '01/08/2025',
  },
];

/**
 * Validasi Nama (Perangkat atau Anggota Packer):
 * - Wajib 2 sampai 30 karakter (setelah spasi di awal dan akhir dibuang)
 * - Tidak boleh sama dengan nama yang sudah ada (huruf besar/kecil dianggap sama)
 */
export function validateUniqueName(
  rawName: string,
  existingNames: string[],
  entityLabel:
    | 'Nama perangkat'
    | 'Nama anggota'
    | 'perangkat'
    | 'anggota' = 'Nama perangkat'
): { valid: boolean; cleanedName: string; message?: string; error?: string } {
  const cleanedName = String(rawName || '').trim();
  const displayLabel =
    entityLabel === 'perangkat'
      ? 'Nama perangkat'
      : entityLabel === 'anggota'
      ? 'Nama anggota'
      : entityLabel;

  if (cleanedName.length < 2 || cleanedName.length > 30) {
    const msg = `${displayLabel} harus 2 sampai 30 karakter.`;
    return {
      valid: false,
      cleanedName,
      message: msg,
      error: msg,
    };
  }
  const lower = cleanedName.toLowerCase();
  const isDuplicate = existingNames.some(
    (n) => String(n || '').trim().toLowerCase() === lower
  );
  if (isDuplicate) {
    const msg = `${displayLabel} "${cleanedName}" sudah ada. Gunakan nama lain.`;
    return {
      valid: false,
      cleanedName,
      message: msg,
      error: msg,
    };
  }
  return { valid: true, cleanedName };
}

/**
 * Validasi Kata Sandi (PIN 6 digit angka):
 * - Tepat 6 digit angka (0-9)
 * - Tidak boleh semua digit sama (misalnya 000000, 111111, ..., 999999)
 * - Tidak boleh berurutan naik atau turun (misalnya 012345, 123456, 234567, 654321, 543210)
 */
export function validatePackerPin6Digits(rawPin: string): {
  valid: boolean;
  cleanedPin: string;
  message?: string;
  error?: string;
} {
  const cleanedPin = String(rawPin || '').trim();
  if (!/^\d{6}$/.test(cleanedPin)) {
    const msg = 'PIN harus tepat 6 digit angka.';
    return {
      valid: false,
      cleanedPin,
      message: msg,
      error: msg,
    };
  }

  // Cek apakah semua digit sama (mis. 000000, 111111)
  if (/^(\d)\1{5}$/.test(cleanedPin)) {
    const msg = 'PIN tidak boleh semua digit sama (misalnya 000000).';
    return {
      valid: false,
      cleanedPin,
      message: msg,
      error: msg,
    };
  }

  // Cek apakah berurutan naik (selisih +1 tiap digit) atau turun (selisih -1 tiap digit)
  const digits = cleanedPin.split('').map(Number);
  let isAscending = true;
  let isDescending = true;
  for (let i = 1; i < digits.length; i++) {
    if (digits[i] - digits[i - 1] !== 1) {
      isAscending = false;
    }
    if (digits[i] - digits[i - 1] !== -1) {
      isDescending = false;
    }
  }
  if (isAscending || isDescending) {
    const msg = 'PIN tidak boleh berurutan (misalnya 123456 atau 654321).';
    return {
      valid: false,
      cleanedPin,
      message: msg,
      error: msg,
    };
  }

  return { valid: true, cleanedPin };
}

/**
 * Buat PIN 6 digit angka acak yang dijamin lolos validasi validatePackerPin6Digits
 */
export function generateRandomValidPin6Digits(): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    let candidate = '';
    for (let i = 0; i < 6; i++) {
      candidate += String(Math.floor(Math.random() * 10));
    }
    if (validatePackerPin6Digits(candidate).valid) {
      return candidate;
    }
  }
  return '482917';
}

/**
 * [BARU] Struktur 6 Kolom Baku Tab "Pola Nomor":
 * 1. Jenis ("Order" atau "Resi")
 * 2. Nama Pola (misalnya "Order Shopee", "Resi J&T", "Resi SPX")
 * 3. Awalan (misalnya "SPXID", "JT", "JX", "JNAP-", "SCP-", "ANTERAJA-", "GK-", boleh kosong)
 * 4. Panjang (misalnya "12", "14", atau rentang "12-16", boleh kosong)
 * 5. Format (regex, opsional, misalnya "^\d{6}(?=.*[A-Z])[A-Z0-9]{8}$")
 * 6. Aktif ("Ya" atau "Tidak")
 */
export interface PolaNomorRow {
  jenis: 'Order' | 'Resi';
  namaPola: string;
  awalan: string;
  panjang: string;
  format: string;
  aktif: 'Ya' | 'Tidak';
}

export const SHEET_COLUMNS_POLA_NOMOR = [
  'Jenis',
  'Nama Pola',
  'Awalan',
  'Panjang',
  'Format',
  'Aktif',
] as const;

/**
 * Isi awal tab "Pola Nomor" sesuai Ketentuan Label Shopee & TikTok Shop:
 * 1. Pengiriman Instant/Sameday (Order Shopee):
 *    - Tidak ada nomor resi. Barcode berisi nomor pesanan (Nomor Order).
 *    - Diawali 6 angka (tanggal YYMMDD) diikuti 6 sampai 10 huruf atau angka, dengan minimal satu huruf.
 *    - Contoh: 261119P2VNY3KV dan 240812ABCDEF.
 * 2. Label TikTok Shop Sameday (TikTok Shop Order ID):
 *    - Tidak memiliki nomor resi. Barcode di bawah tulisan "Nomor Order" berisi Order ID berupa angka 18 digit, diawali angka 5.
 *    - Contoh: 587265943645882362 dan 587246078883497576.
 *    - Jenis: Order | Nama Pola: TikTok Shop Order ID | Awalan: 5 | Panjang: 18 | Format: ^5\d{17}$ | Aktif: Ya.
 *    - Nomor angka dengan panjang selain 18 digit (misalnya 16 angka: 5779201844102918) tetap "tidak dikenal".
 * 3. Pengiriman Reguler (bukan Instant/Sameday):
 *    - Barcode berisi nomor resi.
 *    - Resi Shopee Xpress: diawali "SPX" lalu huruf kode negara (misalnya SPXID), diikuti angka, dan boleh diakhiri satu huruf.
 *      Contoh: SPXID06445395235B (berakhir 1 huruf) dan SPXID049281726.
 *    - Resi kurir reguler / diawali huruf apa pun yang bukan pola order (misalnya JP, JT, JX, JNAP-, SCP-, ANTERAJA-, GK-).
 * 4. Huruf besar/kecil tidak dibedakan (case-insensitive), dan spasi di awal/akhir dibuang (.trim()).
 */
export const DEFAULT_POLA_NOMOR_ROWS: PolaNomorRow[] = [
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

export interface PolaNomorHeaderMap {
  jenisIdx: number;
  namaPolaIdx: number;
  awalanIdx: number;
  panjangIdx: number;
  formatIdx: number;
  aktifIdx: number;
}

/**
 * Membaca indeks kolom Tab "Pola Nomor" berdasarkan NAMA HEADER
 */
export function resolvePolaNomorHeaderMap(
  headerRow: string[]
): PolaNomorHeaderMap {
  const normalized = headerRow.map((h) => (h || '').trim().toLowerCase());
  const findIdx = (candidates: string[], fallback: number): number => {
    for (const c of candidates) {
      const exactIdx = normalized.findIndex((h) => h === c);
      if (exactIdx !== -1) return exactIdx;
    }
    for (const c of candidates) {
      const subIdx = normalized.findIndex((h) => h.includes(c));
      if (subIdx !== -1) return subIdx;
    }
    return fallback;
  };

  return {
    jenisIdx: findIdx(['jenis'], 0),
    namaPolaIdx: findIdx(['nama pola', 'nama'], 1),
    awalanIdx: findIdx(['awalan', 'prefix'], 2),
    panjangIdx: findIdx(['panjang', 'length'], 3),
    formatIdx: findIdx(['format', 'regex'], 4),
    aktifIdx: findIdx(['aktif', 'status'], 5),
  };
}

/**
 * Memperbaiki baris "Pola Nomor" yang korup (misalnya ketika kolom `format`
 * secara keliru berisi `namaPola` akibat pembacaan header "pola" pada Apps Script versi lama).
 * Jika cocok dengan pola bawaan, regex aslinya dipulihkan; jika pola kustom dan `format === namaPola`,
 * kolom `format` dikosongkan agar aturan `awalan` & `panjang` tetap bekerja.
 */
export function sanitizePolaNomorRows(
  rows: PolaNomorRow[] | null | undefined
): PolaNomorRow[] {
  if (!Array.isArray(rows) || rows.length === 0) {
    return DEFAULT_POLA_NOMOR_ROWS;
  }

  const defaultByName = new Map<string, PolaNomorRow>();
  for (const def of DEFAULT_POLA_NOMOR_ROWS) {
    defaultByName.set(def.namaPola.trim().toLowerCase(), def);
  }

  const sanitized: PolaNomorRow[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const jenisRaw = String(raw.jenis || '').trim().toLowerCase();
    const jenis: 'Order' | 'Resi' =
      jenisRaw === 'order' || jenisRaw === 'nomor order' ? 'Order' : 'Resi';
    const namaPola = String(raw.namaPola || '').trim();
    const awalan = String(raw.awalan || '').trim();
    const panjang = String(raw.panjang || '').trim();
    const rawFormat = String(raw.format || '').trim();
    const aktifRaw = String(raw.aktif || 'Ya').trim().toLowerCase();
    const aktif: 'Ya' | 'Tidak' =
      aktifRaw === 'tidak' || aktifRaw === 'no' || aktifRaw === 'false'
        ? 'Tidak'
        : 'Ya';

    let format = rawFormat;
    const isCorruptedLabelFormat =
      Boolean(format) &&
      ((namaPola && format.toLowerCase() === namaPola.toLowerCase()) ||
        defaultByName.has(format.toLowerCase()));

    if (isCorruptedLabelFormat) {
      const matchedDef = defaultByName.get(namaPola.toLowerCase());
      format = matchedDef ? matchedDef.format : '';
    }

    sanitized.push({
      jenis,
      namaPola,
      awalan,
      panjang,
      format,
      aktif,
    });
  }

  return sanitized.length > 0 ? sanitized : DEFAULT_POLA_NOMOR_ROWS;
}

/**
 * Parse tabel 2D dari tab "Pola Nomor" berdasarkan nama header
 */
export function parsePolaNomorTableByHeaders(
  tableRows: string[][]
): PolaNomorRow[] {
  if (!tableRows || tableRows.length === 0) return [];
  const headerMap = resolvePolaNomorHeaderMap(tableRows[0]);
  const result: PolaNomorRow[] = [];

  for (let i = 1; i < tableRows.length; i++) {
    const row = tableRows[i];
    if (!row || row.length === 0) continue;
    const rawJenis = String(row[headerMap.jenisIdx] || '').trim();
    if (!rawJenis) continue;

    const jenisNormalized: 'Order' | 'Resi' =
      rawJenis.toLowerCase() === 'order' ||
      rawJenis.toLowerCase() === 'nomor order'
        ? 'Order'
        : 'Resi';

    const rawAktif = String(row[headerMap.aktifIdx] || 'Ya')
      .trim()
      .toLowerCase();
    const aktifNormalized: 'Ya' | 'Tidak' =
      rawAktif === 'tidak' || rawAktif === 'no' || rawAktif === 'false'
        ? 'Tidak'
        : 'Ya';

    result.push({
      jenis: jenisNormalized,
      namaPola: String(row[headerMap.namaPolaIdx] || '').trim(),
      awalan: String(row[headerMap.awalanIdx] || '').trim(),
      panjang: String(row[headerMap.panjangIdx] || '').trim(),
      format: String(row[headerMap.formatIdx] || '').trim(),
      aktif: aktifNormalized,
    });
  }

  return sanitizePolaNomorRows(result);
}

/**
 * Mengecek apakah panjang kode memenuhi aturan kolom "Panjang" pada tab Pola Nomor.
 * Mendukung angka tunggal (mis. "14"), rentang (mis. "12-16"), atau beberapa nilai dipisah koma (mis. "12,14").
 */
export function matchesPolaLengthRule(
  codeLength: number,
  panjangRuleRaw: string
): boolean {
  const rule = (panjangRuleRaw || '').trim();
  if (!rule) return true;

  const segments = rule
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return true;

  for (const seg of segments) {
    const rangeMatch = seg.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const minLen = Number(rangeMatch[1]);
      const maxLen = Number(rangeMatch[2]);
      if (codeLength >= minLen && codeLength <= maxLen) return true;
      continue;
    }
    const exactLen = Number(seg);
    if (Number.isFinite(exactLen) && codeLength === exactLen) {
      return true;
    }
  }

  return false;
}

/**
 * Mengecek apakah sebuah kode barcode cocok dengan satu baris Pola Nomor yang Aktif.
 */
export function doesCodeMatchSinglePolaRow(
  code: string,
  row: PolaNomorRow
): boolean {
  const cleanCode = (code || '').trim();
  if (!cleanCode) return false;
  if ((row.aktif || 'Ya').trim().toLowerCase() !== 'ya') return false;

  const awalanRule = (row.awalan || '').trim();
  const panjangRule = (row.panjang || '').trim();
  const formatRule = (row.format || '').trim();

  // Minimal salah satu aturan (Awalan, Panjang, atau Format) harus diisi agar pola valid
  if (!awalanRule && !panjangRule && !formatRule) {
    return false;
  }

  // 1. Cek Awalan (mendukung satu awalan atau beberapa awalan dipisah koma)
  if (awalanRule) {
    const prefixes = awalanRule
      .split(',')
      .map((p) => p.trim().toUpperCase())
      .filter(Boolean);
    const upperCode = cleanCode.toUpperCase();
    const prefixMatched = prefixes.some((pref) => upperCode.startsWith(pref));
    if (!prefixMatched) return false;
  }

  // 2. Cek Panjang
  if (panjangRule) {
    if (!matchesPolaLengthRule(cleanCode.length, panjangRule)) {
      return false;
    }
  }

  // 3. Cek Format (Regex opsional)
  if (formatRule) {
    try {
      const regex = new RegExp(formatRule, 'i');
      if (!regex.test(cleanCode)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

export type DetectedNumberCategory = 'nomorOrder' | 'nomorResi' | 'unknown';

export interface PolaDetectionDetail {
  detectedType: DetectedNumberCategory;
  matchedOrderPatterns: string[];
  matchedResiPatterns: string[];
}

/**
 * Mencocokkan nomor yang discan terhadap daftar "Pola Nomor":
 * - Jika hanya cocok dengan pola Order -> 'nomorOrder'
 * - Jika hanya cocok dengan pola Resi -> 'nomorResi'
 * - Jika tidak cocok dengan pola mana pun, ATAU cocok dengan pola Order dan Resi sekaligus -> 'unknown'
 */
export function evaluateNumberAgainstPola(
  code: string,
  polaRows: PolaNomorRow[] = DEFAULT_POLA_NOMOR_ROWS
): PolaDetectionDetail {
  const cleanCode = (code || '').trim();
  if (!cleanCode) {
    return {
      detectedType: 'unknown',
      matchedOrderPatterns: [],
      matchedResiPatterns: [],
    };
  }

  const activeRows = Array.isArray(polaRows) ? polaRows : DEFAULT_POLA_NOMOR_ROWS;
  const matchedOrderPatterns: string[] = [];
  const matchedResiPatterns: string[] = [];

  for (const row of activeRows) {
    if (!doesCodeMatchSinglePolaRow(cleanCode, row)) continue;
    if (row.jenis === 'Order') {
      matchedOrderPatterns.push(row.namaPola || 'Pola Order');
    } else {
      matchedResiPatterns.push(row.namaPola || 'Pola Resi');
    }
  }

  if (matchedOrderPatterns.length > 0 && matchedResiPatterns.length === 0) {
    return {
      detectedType: 'nomorOrder',
      matchedOrderPatterns,
      matchedResiPatterns,
    };
  }

  if (matchedResiPatterns.length > 0 && matchedOrderPatterns.length === 0) {
    return {
      detectedType: 'nomorResi',
      matchedOrderPatterns,
      matchedResiPatterns,
    };
  }

  // Fallback otomatis untuk resi Instant/Sameday khusus (IN-2-, SD-2-, BEMAWB-, TSA-)
  // agar tetap dikenali sebagai Resi meski tab Pola Nomor lama di Sheet belum diperbarui.
  if (matchedOrderPatterns.length === 0 && matchedResiPatterns.length === 0) {
    const knownInstantSameday = detectResiCourierInfo(cleanCode);
    if (knownInstantSameday) {
      return {
        detectedType: 'nomorResi',
        matchedOrderPatterns: [],
        matchedResiPatterns: [knownInstantSameday.sheetJenisLabel],
      };
    }
  }

  // Tidak cocok pola mana pun ATAU cocok dengan pola Order dan Resi sekaligus (ambigu)
  return {
    detectedType: 'unknown',
    matchedOrderPatterns,
    matchedResiPatterns,
  };
}

export function detectNumberTypeByPola(
  code: string,
  polaRows: PolaNomorRow[] = DEFAULT_POLA_NOMOR_ROWS
): DetectedNumberCategory {
  return evaluateNumberAgainstPola(code, polaRows).detectedType;
}

// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Pembacaan Kolom "Data Packing" Berdasarkan Nama Header (Mendukung 6 Kolom Lama & 7 Kolom Baru)]
/**
 * Pembacaan kolom Tab "Data Packing" berdasarkan NAMA HEADER (bukan posisi tetap).
 * Mendukung Sheet 7 kolom baru (dengan "Jam Packing" setelah "Tanggal Packing")
 * maupun Sheet 6 kolom lama (tanpa "Jam Packing", di mana jamPackingIdx = -1 dan jamPacking dibiarkan kosong "").
 */
export interface DataPackingHeaderMap {
  nomorOrderIdx: number;
  nomorResiIdx: number;
  namaPackerIdx: number;
  tanggalPackingIdx: number;
  jamPackingIdx: number;
  linkVideoIdx: number;
  perangkatIdx: number;
  productIdx: number;
  ceklisProdukIdx: number;
}

export function resolveDataPackingHeaderMap(
  headerRow: string[]
): DataPackingHeaderMap {
  const normalized = headerRow.map((h) => (h || '').trim().toLowerCase());
  const findIdx = (candidates: string[], fallback: number): number => {
    for (const c of candidates) {
      const idx = normalized.findIndex((h) => h === c || h.includes(c));
      if (idx !== -1) return idx;
    }
    return fallback;
  };

  const jamPackingIdx = findIdx(['jam packing', 'waktu packing', 'jam'], -1);
  const defaultLinkIdx = jamPackingIdx !== -1 ? 5 : 4;
  const defaultPerangkatIdx = jamPackingIdx !== -1 ? 6 : 5;

  return {
    nomorOrderIdx: findIdx(['nomor order', 'no order', 'order id'], 0),
    nomorResiIdx: findIdx(['nomor resi', 'no resi', 'resi', 'awb'], 1),
    namaPackerIdx: findIdx(['nama packer', 'packer'], 2),
    tanggalPackingIdx: findIdx(
      ['tanggal packing', 'tgl packing', 'tanggal'],
      3
    ),
    jamPackingIdx,
    linkVideoIdx: findIdx(['link video', 'video', 'link drive'], defaultLinkIdx),
    perangkatIdx: findIdx(
      ['perangkat', 'nama perangkat', 'device'],
      defaultPerangkatIdx
    ),
    productIdx: findIdx(
      ['product', 'produk', 'nama produk', 'daftar produk', 'item'],
      -1
    ),
    ceklisProdukIdx: findIdx(
      ['ceklis produk', 'ceklis', 'status produk', 'kesesuaian', 'checklist'],
      -1
    ),
  };
}

export function parseDataPackingTableByHeaders(
  tableRows: string[][]
): OrderRow[] {
  if (!tableRows || tableRows.length === 0) return [];
  const headerMap = resolveDataPackingHeaderMap(tableRows[0]);
  const result: OrderRow[] = [];

  for (let i = 1; i < tableRows.length; i++) {
    const row = tableRows[i];
    if (!row || row.length === 0) continue;
    const nomorOrder = String(row[headerMap.nomorOrderIdx] || '').trim();
    const nomorResi = String(row[headerMap.nomorResiIdx] || '').trim();
    if (!nomorOrder && !nomorResi) continue;

    const rawJam =
      headerMap.jamPackingIdx >= 0
        ? String(row[headerMap.jamPackingIdx] || '').trim()
        : '';

    result.push({
      nomorOrder,
      nomorResi,
      namaPacker: String(row[headerMap.namaPackerIdx] || '').trim(),
      tanggalPacking: String(row[headerMap.tanggalPackingIdx] || '').trim(),
      jamPacking: formatTimeStringToHHMM(rawJam),
      linkVideo: String(row[headerMap.linkVideoIdx] || '').trim(),
      perangkat:
        headerMap.perangkatIdx >= 0
          ? String(row[headerMap.perangkatIdx] || '').trim()
          : '',
      product:
        headerMap.productIdx >= 0
          ? String(row[headerMap.productIdx] || '').trim()
          : '',
      ceklisProduk:
        headerMap.ceklisProdukIdx >= 0
          ? String(row[headerMap.ceklisProdukIdx] || '').trim()
          : '',
    });
  }

  return result;
}
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Pembacaan Kolom "Data Packing" Berdasarkan Nama Header]

export interface MatchedOrder {
  scannedCode: string;
  secondScannedCode?: string;
  nomorOrder: string;
  nomorResi: string;
  isManual: boolean;
  /**
   * True HANYA jika jenis nomor "tidak dikenal" (tidak ada di Data Packing dan
   * tidak cocok pola mana pun / cocok pola Order dan Resi sekaligus),
   * serta packer belum memilih jenis nomornya.
   */
  needsTypeSelection?: boolean;
  /**
   * Jenis nomor hasil deteksi pertama ('nomorOrder' | 'nomorResi' | 'unknown')
   */
  detectedType?: DetectedNumberCategory;
  /**
   * True jika baris sudah terdaftar di tab Data Packing sebelum scan ini
   */
  fromExistingRow?: boolean;
}

export type UploadStatus = 'pending' | 'uploading' | 'uploaded' | 'failed';

/**
 * Status Rekaman sederhana (3 Status Utama + status tahanan "Menunggu jenis nomor"):
 * - Terkirim (hijau): video sudah di Drive dan baris sudah tercatat di Sheet
 * - Antrean (kuning): sedang menunggu atau sedang diunggah, atau menunggu jenis nomor dipilih
 * - Gagal (merah): gagal setelah 3 kali percobaan otomatis
 */
export type SimplifiedRecordingStatus = 'Terkirim' | 'Antrean' | 'Gagal';

export interface RecordingRecord {
  id: string;
  tanggal: string; // YYYY-MM-DD (WIB)
  tanggalPackingStarted?: string; // DD/MM/YYYY (WIB saat rekaman dimulai)
  jamPackingStarted?: string; // HH:mm (24 jam WIB saat packer scan untuk mulai merekam)
  jamMulai: string; // HH:mm:ss
  jamSelesai: string; // HH:mm:ss
  durasiDetik: number;
  durasiFormatted: string; // MM:SS
  namaPacker: string; // Nama Packer saat rekaman dimulai
  nomorOrder: string;
  nomorResi: string;
  scannedCode: string;
  uploadStatus: UploadStatus;
  /**
   * True jika jenis nomor "tidak dikenal" dan rekaman sudah dihentikan sebelum packer memilih
   * "Nomor Order" atau "Nomor Resi". Video tetap diunggah ke Drive, dan baris Data Packing
   * ditahan dengan status "Menunggu jenis nomor" sampai packer memilih.
   */
  awaitingTypeSelection?: boolean;
  driveFileUrl: string;
  driveFolderPath: string;
  dateFolder?: string;
  orderFolderName?: string;
  fileName: string;
  perangkat: string;
  version: number; // 1 = normal, 2+ = _v2, _v3
  isManualInput: boolean;
  errorMessage?: string;
  retryCount: number;
  localVideoUrl?: string;
  previousVideoUrl?: string; // Menyimpan link video lama jika ini adalah rekam ulang
  product?: string;
  ceklisProduk?: string;
  sumber?: OrderSource;
}

/**
 * Entri Tab ke-4 "Log Kejadian"
 * Mencatat: Batal rekaman, Ubah peran, Tambah perangkat, Nonaktifkan perangkat,
 * Tambah anggota, Lihat PIN, Ubah PIN, Aktifkan anggota, Nonaktifkan anggota (TANPA menuliskan isi PIN-nya).
 * (Jenis kejadian "Rekam ulang" sudah dihapus karena satu paket hanya punya satu rekaman).
 */
export type LogKejadianJenis =
  | 'Batal rekaman'
  | 'Ubah peran'
  | 'Tambah perangkat'
  | 'Nonaktifkan perangkat'
  | 'Tambah anggota'
  | 'Lihat PIN'
  | 'Ubah PIN'
  | 'Aktifkan anggota'
  | 'Nonaktifkan anggota'
  | string;

export interface LogKejadianEntry {
  id: string;
  waktu: string; // DD/MM/YYYY HH:mm (WIB)
  namaPacker: string;
  jenis: LogKejadianJenis;
  nomorOrder: string;
  nomorResi: string;
  keterangan: string; // durasi saat dibatalkan / rincian tindakan (TANPA isi PIN)
}

export const SHEET_COLUMNS_LOG_KEJADIAN = [
  'Waktu',
  'Nama Packer',
  'Jenis',
  'Nomor Order',
  'Nomor Resi',
  'Keterangan',
] as const;

export type VideoResolutionOption = '480p' | '720p' | '1080p';

export interface AppSettings {
  packerName: string;
  deviceName: string;
  maxDurationMinutes: number;
  scanCooldownSeconds: number;
  enableSound: boolean;
  stopByScanEnabled?: boolean;
  driveRootFolderName: string;
  driveRootFolderId?: string;
  videoResolution: VideoResolutionOption;
}

export const DEFAULT_ORDER_ROWS: OrderRow[] = [
  {
    nomorOrder: '240812ABCDEF',
    nomorResi: 'SPXID049281726',
    namaPacker: 'Budi',
    tanggalPacking: '12/08/2025',
    jamPacking: '09:15',
    linkVideo: 'https://drive.google.com/file/d/1PackBuktiSampleVideo01/view',
    perangkat: 'HP-Gudang-01',
  },
  {
    nomorOrder: '240812GHIJKL',
    nomorResi: 'JNAP-99283711',
    namaPacker: 'Siti',
    tanggalPacking: '12/08/2025',
    jamPacking: '10:42',
    linkVideo: 'https://drive.google.com/file/d/1PackBuktiSampleVideo02/view',
    perangkat: 'HP-Gudang-01',
  },
];

export const DEFAULT_PACKER_NAMES: string[] = [
  'Andi',
  'Budi',
  'Dewi',
  'Rizky',
  'Siti',
];

/**
 * Konversi Rekaman ke 3 Status Sederhana: Terkirim (hijau), Antrean (kuning), Gagal (merah)
 */
export function getRecordingStatusBadgeType(
  rec: Pick<RecordingRecord, 'uploadStatus' | 'awaitingTypeSelection'>
): SimplifiedRecordingStatus {
  if (rec.uploadStatus === 'failed') {
    return 'Gagal';
  }
  if (rec.uploadStatus === 'uploaded' && !rec.awaitingTypeSelection) {
    return 'Terkirim';
  }
  return 'Antrean';
}

/**
 * Format tanggal dan waktu selalu dalam zona waktu Asia/Jakarta (WIB)
 */
export function getWibDateTimeParts(date: Date = new Date()): {
  tanggal: string; // YYYY-MM-DD
  tanggalDDMMYYYY: string; // DD/MM/YYYY
  dateFolderDDMMYYYY: string; // DD-MM-YYYY
  jam: string; // HH:mm:ss
  jamMenit: string; // HH:mm
  waktuLogKejadian: string; // DD/MM/YYYY HH:mm
  dateCompactFolder: string; // DD-MM-YYYY
  dateCompactFile: string; // YYYYMMDD
  timeCompactFile: string; // HHmmss
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  const year = map.year || '2025';
  const month = map.month || '01';
  const day = map.day || '01';
  const hour = map.hour === '24' ? '00' : map.hour || '00';
  const minute = map.minute || '00';
  const second = map.second || '00';

  const tanggal = `${year}-${month}-${day}`;
  const tanggalDDMMYYYY = `${day}/${month}/${year}`;
  const dateFolderDDMMYYYY = `${day}/${month}/${year}`;
  const jam = `${hour}:${minute}:${second}`;
  const jamMenit = `${hour}:${minute}`;

  return {
    tanggal,
    tanggalDDMMYYYY,
    dateFolderDDMMYYYY,
    jam,
    jamMenit,
    waktuLogKejadian: `${tanggalDDMMYYYY} ${jamMenit}`,
    dateCompactFolder: dateFolderDDMMYYYY,
    dateCompactFile: `${year}${month}${day}`,
    timeCompactFile: `${hour}${minute}${second}`,
  };
}

/**
 * Konversi string tanggal YYYY-MM-DD atau DD/MM/YYYY menjadi DD/MM/YYYY
 */
export function formatDateStringToDDMMYYYY(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    return trimmed;
  }
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  return trimmed;
}

/**
 * Konversi string tanggal DD/MM/YYYY atau YYYY-MM-DD menjadi YYYY-MM-DD untuk perbandingan filter rentang tanggal
 */
export function normalizeDateToYMD(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymdMatch) {
    return `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}`;
  }
  const dmyMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  }
  return trimmed;
}

// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Format Jam Packing (HH:mm) & Pengurutan "Terbaru di Atas" Berdasarkan Tanggal dan Jam]
/**
 * Normalisasi string jam menjadi format 24 jam "HH:mm" (misalnya "9:05" -> "09:05", "14:30:59" -> "14:30").
 * Mengembalikan "" jika kosong atau bukan format jam yang valid.
 */
export function formatTimeStringToHHMM(raw?: string): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === '-') return '';
  const match = trimmed.match(/^(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?$/);
  if (!match) return '';
  const hourNum = Number(match[1]);
  const minNum = Number(match[2]);
  if (
    !Number.isFinite(hourNum) ||
    !Number.isFinite(minNum) ||
    hourNum < 0 ||
    hourNum > 23 ||
    minNum < 0 ||
    minNum > 59
  ) {
    return '';
  }
  return `${String(hourNum).padStart(2, '0')}:${String(minNum).padStart(2, '0')}`;
}

/**
 * Mengurutkan daftar baris "Data Packing":
 * - Jika `newestFirst === false` ("Urutan Asli"): mempertahankan urutan asli baris di Sheet.
 * - Jika `newestFirst === true` ("Terbaru di Atas"): mengurutkan berdasarkan Tanggal DAN Jam Packing (terbaru di atas).
 *   Catatan lama yang tidak punya jam (jamPacking kosong "") diurutkan SETELAH catatan yang punya jam pada tanggal yang sama.
 */
export function sortOrderRowsByDateAndTime(
  rows: OrderRow[],
  newestFirst: boolean
): OrderRow[] {
  if (!newestFirst) {
    return [...rows];
  }

  return rows
    .map((row, idx) => ({ row, idx }))
    .sort((a, b) => {
      const dateA = normalizeDateToYMD(a.row.tanggalPacking);
      const dateB = normalizeDateToYMD(b.row.tanggalPacking);

      if (dateA && dateB && dateA !== dateB) {
        return dateB.localeCompare(dateA);
      }
      if (dateA && !dateB) return -1;
      if (!dateA && dateB) return 1;

      // Pada tanggal yang sama: urutkan berdasarkan Jam Packing (HH:mm)
      // Catatan lama yang tidak punya jam diurutkan SETELAH catatan yang punya jam pada tanggal yang sama
      const timeA = formatTimeStringToHHMM(a.row.jamPacking);
      const timeB = formatTimeStringToHHMM(b.row.jamPacking);

      if (timeA && !timeB) return -1;
      if (!timeA && timeB) return 1;
      if (timeA && timeB && timeA !== timeB) {
        return timeB.localeCompare(timeA);
      }

      return b.idx - a.idx;
    })
    .map((item) => item.row);
}
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Format Jam Packing (HH:mm) & Pengurutan "Terbaru di Atas"]

/**
 * Format detik ke MM:SS (contoh: 65 -> "01:05")
 */
export function formatDurationMMSS(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Pencocokan & Deteksi Otomatis Jenis Nomor saat Packer Scan Barcode:
 * 1. a) Jika nomor sudah ada di tab "Data Packing" (kolom Nomor Order atau Nomor Resi),
 *       jenisnya mengikuti baris itu. Jika baris itu memuat pasangan nomornya, tampilkan keduanya.
 *    b) Jika belum ada di "Data Packing", cocokkan dengan tab "Pola Nomor".
 *    c) Jika tidak cocok dengan pola mana pun, atau cocok dengan pola Order dan Resi sekaligus,
 *       jenisnya adalah "tidak dikenal" (needsTypeSelection: true).
 * 2. Rekaman langsung mulai tanpa dialog. Kolom yang tidak diketahui tetap kosong ("") di data.
 */
export function matchOrderByBarcode(
  scannedCode: string,
  orderRows: OrderRow[],
  polaRows: PolaNomorRow[] = DEFAULT_POLA_NOMOR_ROWS
): MatchedOrder {
  const cleanCode = scannedCode.trim();
  const lower = cleanCode.toLowerCase();

  // 1a. Cek apakah nomor sudah ada di tab "Data Packing"
  const matchedRows = orderRows.filter(
    (row) =>
      (row.nomorOrder && row.nomorOrder.trim().toLowerCase() === lower) ||
      (row.nomorResi && row.nomorResi.trim().toLowerCase() === lower)
  );

  if (matchedRows.length > 0) {
    const first = matchedRows[0];
    const matchedAsOrder = matchedRows.some(
      (r) => r.nomorOrder && r.nomorOrder.trim().toLowerCase() === lower
    );
    const uniqueOrders = Array.from(
      new Set(matchedRows.map((r) => (r.nomorOrder || '').trim()).filter(Boolean))
    );
    const combinedNomorOrder =
      uniqueOrders.length > 0 ? uniqueOrders.join(', ') : '';
    const pairedResi = (first.nomorResi || '').trim();

    return {
      scannedCode: cleanCode,
      nomorOrder: combinedNomorOrder,
      nomorResi: pairedResi,
      isManual: false,
      needsTypeSelection: false,
      detectedType: matchedAsOrder ? 'nomorOrder' : 'nomorResi',
      fromExistingRow: true,
    };
  }

  // 1b & 1c. Belum ada di Data Packing -> cocokkan dengan tab "Pola Nomor"
  const detectedType = detectNumberTypeByPola(cleanCode, polaRows);

  if (detectedType === 'nomorOrder') {
    return {
      scannedCode: cleanCode,
      nomorOrder: cleanCode,
      nomorResi: '',
      isManual: true,
      needsTypeSelection: false,
      detectedType: 'nomorOrder',
      fromExistingRow: false,
    };
  }

  if (detectedType === 'nomorResi') {
    return {
      scannedCode: cleanCode,
      nomorOrder: '',
      nomorResi: cleanCode,
      isManual: true,
      needsTypeSelection: false,
      detectedType: 'nomorResi',
      fromExistingRow: false,
    };
  }

  // Jenis "tidak dikenal"
  return {
    scannedCode: cleanCode,
    nomorOrder: '',
    nomorResi: '',
    isManual: true,
    needsTypeSelection: true,
    detectedType: 'unknown',
    fromExistingRow: false,
  };
}

/**
 * Evaluasi scan barcode KEDUA (atau berikutnya) saat rekaman sedang berlangsung:
 * - Jika kode yang discan SAMA dengan kode yang sedang direkam (scannedCode, secondScannedCode,
 *   nomorOrder, atau nomorResi) -> berarti STOP rekaman ('stop_recording').
 * - Jika selama merekam packer scan kode kedua pada label dan jenisnya BERBEDA dari kode pertama
 *   (misalnya pertama Resi, kedua Order), otomatis lengkapi kolom yang masih kosong tanpa dialog
 *   dan lanjutkan rekaman ('complete_second_number').
 * - Jika kode kedua jenisnya SAMA dengan kolom yang sudah terisi dan nilainya berbeda
 *   (atau kedua kolom sudah terisi, atau jenis belum jelas), tampilkan peringatan
 *   "Sedang merekam [nomor], selesaikan dulu" dan abaikan scan itu ('reject_same_type_or_busy').
 */
export type SecondScanWhileRecordingResult =
  | {
      outcome: 'stop_recording';
    }
  | {
      outcome: 'ignore_same_label';
    }
  | {
      outcome: 'complete_second_number';
      updatedOrder: MatchedOrder;
      completedColumn: 'nomorOrder' | 'nomorResi';
    }
  | {
      outcome: 'reject_same_type_or_busy';
      warningMessage: string;
    };

export function evaluateSecondScanWhileRecording(
  scannedCodeRaw: string,
  activeOrder: MatchedOrder,
  orderRows: OrderRow[],
  polaRows: PolaNomorRow[] = DEFAULT_POLA_NOMOR_ROWS,
  options?: { stopByScanEnabled?: boolean }
): SecondScanWhileRecordingResult {
  const cleanCode = (scannedCodeRaw || '').trim();
  const lower = cleanCode.toLowerCase();
  const stopByScanEnabled = options?.stopByScanEnabled !== false;

  const activeOrderCodes = [
    activeOrder.scannedCode,
    activeOrder.secondScannedCode || '',
    activeOrder.nomorOrder,
    activeOrder.nomorResi,
  ]
    .flatMap((val) =>
      String(val || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
    )
    .filter(Boolean);

  // 1. Jika kode sama dengan kode pertama / kode yang sudah tercatat pada rekaman aktif:
  //    - Jika stopByScanEnabled === false (default aman untuk bukti klaim): abaikan diam-diam
  //      agar label resi boleh tetap tampil full di layar tanpa menghentikan video mendadak.
  //    - Jika stopByScanEnabled === true: hentikan rekaman via scan ulang.
  if (activeOrderCodes.includes(lower)) {
    return stopByScanEnabled
      ? { outcome: 'stop_recording' }
      : { outcome: 'ignore_same_label' };
  }

  const currentPrimaryNumber =
    activeOrder.nomorOrder ||
    activeOrder.nomorResi ||
    activeOrder.scannedCode;
  const busyWarningMessage = `Sedang merekam ${currentPrimaryNumber}, selesaikan dulu`;

  // Jika kode pertama masih "tidak dikenal" (belum dipilih jenisnya) atau kedua kolom sudah terisi,
  // tolak kode baru yang berbeda dengan peringatan "Sedang merekam [nomor], selesaikan dulu"
  const hasOrderFilled = Boolean(
    activeOrder.nomorOrder && activeOrder.nomorOrder.trim()
  );
  const hasResiFilled = Boolean(
    activeOrder.nomorResi && activeOrder.nomorResi.trim()
  );

  if (
    activeOrder.needsTypeSelection ||
    (hasOrderFilled && hasResiFilled) ||
    (!hasOrderFilled && !hasResiFilled)
  ) {
    return {
      outcome: 'reject_same_type_or_busy',
      warningMessage: busyWarningMessage,
    };
  }

  // Tentukan jenis kode kedua (cek di Data Packing terlebih dahulu, lalu Pola Nomor)
  let secondType: DetectedNumberCategory = 'unknown';
  const existingMatch = orderRows.find(
    (r) =>
      (r.nomorOrder && r.nomorOrder.trim().toLowerCase() === lower) ||
      (r.nomorResi && r.nomorResi.trim().toLowerCase() === lower)
  );

  if (existingMatch) {
    if (
      existingMatch.nomorOrder &&
      existingMatch.nomorOrder.trim().toLowerCase() === lower
    ) {
      secondType = 'nomorOrder';
    } else if (
      existingMatch.nomorResi &&
      existingMatch.nomorResi.trim().toLowerCase() === lower
    ) {
      secondType = 'nomorResi';
    }
  } else {
    secondType = detectNumberTypeByPola(cleanCode, polaRows);
  }

  // Jika kolom Nomor Resi sudah terisi (dan Nomor Order masih kosong), lalu scan kedua adalah Nomor Order:
  if (!hasOrderFilled && hasResiFilled && secondType === 'nomorOrder') {
    return {
      outcome: 'complete_second_number',
      completedColumn: 'nomorOrder',
      updatedOrder: {
        ...activeOrder,
        nomorOrder: cleanCode,
        secondScannedCode: cleanCode,
        needsTypeSelection: false,
      },
    };
  }

  // Jika kolom Nomor Order sudah terisi (dan Nomor Resi masih kosong), lalu scan kedua adalah Nomor Resi:
  if (hasOrderFilled && !hasResiFilled && secondType === 'nomorResi') {
    return {
      outcome: 'complete_second_number',
      completedColumn: 'nomorResi',
      updatedOrder: {
        ...activeOrder,
        nomorResi: cleanCode,
        secondScannedCode: cleanCode,
        needsTypeSelection: false,
      },
    };
  }

  // Jika jenisnya SAMA dengan kolom yang sudah terisi (atau tidak dikenal) dan nilainya berbeda:
  return {
    outcome: 'reject_same_type_or_busy',
    warningMessage: busyWarningMessage,
  };
}

/**
 * Koreksi Jenis ("Tukar jenis") pada MatchedOrder yang sedang direkam:
 * Memindahkan nomor dari Nomor Order ke Nomor Resi (atau sebaliknya) jika salah satu kosong.
 */
export function swapMatchedOrderType(order: MatchedOrder): MatchedOrder {
  const hasOrder = Boolean(order.nomorOrder && order.nomorOrder.trim());
  const hasResi = Boolean(order.nomorResi && order.nomorResi.trim());
  // Hanya bisa ditukar jika tepat satu kolom terisi dan satunya kosong
  if (hasOrder === hasResi) {
    return order;
  }

  if (hasOrder) {
    return {
      ...order,
      nomorOrder: '',
      nomorResi: order.nomorOrder.trim(),
      detectedType: 'nomorResi',
      needsTypeSelection: false,
    };
  }

  return {
    ...order,
    nomorOrder: order.nomorResi.trim(),
    nomorResi: '',
    detectedType: 'nomorOrder',
    needsTypeSelection: false,
  };
}

/**
 * Koreksi Jenis ("Tukar jenis") pada RecordingRecord (Hasil Rekaman Terakhir sebelum upload selesai):
 * Memindahkan nomor dari Nomor Order ke Nomor Resi (atau sebaliknya).
 */
export function swapRecordingRecordType(rec: RecordingRecord): RecordingRecord {
  if (rec.uploadStatus === 'uploaded') {
    return rec;
  }
  const hasOrder = Boolean(rec.nomorOrder && rec.nomorOrder.trim());
  const hasResi = Boolean(rec.nomorResi && rec.nomorResi.trim());
  if (hasOrder === hasResi) {
    return rec;
  }

  if (hasOrder) {
    return {
      ...rec,
      nomorOrder: '',
      nomorResi: rec.nomorOrder.trim(),
      awaitingTypeSelection: false,
    };
  }

  return {
    ...rec,
    nomorOrder: rec.nomorResi.trim(),
    nomorResi: '',
    awaitingTypeSelection: false,
  };
}

// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Evaluasi Peringatan Scan Ganda (Hanya Jika Kolom Link Video Terisi, dengan Jam Packing & Jeda 10 Detik Anti-Kedip)]
export interface ScanStartSafetyEvaluation {
  warningType: 'NONE' | 'ALREADY_RECORDED' | 'SHARED_RESI_MULTIPLE_ORDERS';
  matchedOrder: MatchedOrder;
  alreadyRecordedInfo?: {
    nomorOrder: string;
    nomorResi: string;
    namaPacker: string;
    tanggalPacking: string;
    jamPacking?: string;
    linkVideo: string;
  };
  sharedResiInfo?: {
    nomorResi: string;
    orders: Array<{
      nomorOrder: string;
      sudahDirekam: boolean;
      namaPacker?: string;
      tanggalPacking?: string;
      jamPacking?: string;
      linkVideo?: string;
    }>;
  };
}

/**
 * Evaluasi Pengaman Scan Ganda & Resi Ganda Lintas Order sebelum mulai merekam:
 * 1. Sebuah baris di Data Packing dianggap "sudah direkam" jika kolom Link Video-nya terisi.
 *    (Jika admin mengosongkan kolom Nama Packer, Tanggal Packing, Jam Packing, dan Link Video
 *    pada barisnya di tab "Data Packing", paket diperlakukan sebagai belum direkam dan bisa discan lagi).
 * 2. Jika 1 Nomor Resi terdaftar untuk beberapa Nomor Order berbeda di "Data Packing":
 *    - Jika SEMUA baris order pada resi tersebut sudah memiliki Link Video terisi, maka diperlakukan sebagai ALREADY_RECORDED.
 *    - Jika masih ada yang belum direkam, tampilkan peringatan kuning resi untuk beberapa order:
 *      "Resi ini terdaftar untuk N order: [daftar Nomor Order]. Satu video akan dicatat untuk semua order ini."
 * 3. Jika nomor (order atau resi) yang discan sudah direkam (kolom Link Video terisi, atau baru saja selesai direkam
 *    dan sedang dalam antrean upload untuk baris yang belum ada di Data Packing), kembalikan warningType: 'ALREADY_RECORDED'
 *    beserta Nomor Order, Nomor Resi ("-" jika kosong), Nama Packer, Tanggal Packing (DD/MM/YYYY), dan Jam Packing (HH:mm jika ada).
 */
export function evaluateScanStartSafety(
  scannedCode: string,
  orderRows: OrderRow[],
  recordings: RecordingRecord[],
  polaRows: PolaNomorRow[] = DEFAULT_POLA_NOMOR_ROWS
): ScanStartSafetyEvaluation {
  const cleanCode = scannedCode.trim();
  const lower = cleanCode.toLowerCase();
  const matchedOrder = matchOrderByBarcode(cleanCode, orderRows, polaRows);

  // Cari semua baris di Data Packing yang cocok dengan kode ini
  const directMatches = orderRows.filter(
    (r) =>
      (r.nomorOrder && r.nomorOrder.trim().toLowerCase() === lower) ||
      (r.nomorResi && r.nomorResi.trim().toLowerCase() === lower)
  );

  // Cek apakah Resi dari baris yang cocok dipakai oleh lebih dari 1 Nomor Order berbeda
  const targetResi =
    directMatches.length > 0
      ? (directMatches[0].nomorResi || '').trim()
      : matchedOrder.nomorResi;
  const rowsSharingResi =
    targetResi && targetResi !== '-'
      ? orderRows.filter(
          (r) =>
            r.nomorResi &&
            r.nomorResi.trim().toLowerCase() === targetResi.toLowerCase()
        )
      : [];

  const distinctOrdersForResi = Array.from(
    new Set(
      rowsSharingResi.map((r) => (r.nomorOrder || '').trim()).filter(Boolean)
    )
  );

  if (distinctOrdersForResi.length > 1) {
    const ordersDetail = distinctOrdersForResi.map((ordNo) => {
      const rowObj = rowsSharingResi.find(
        (r) => (r.nomorOrder || '').trim().toLowerCase() === ordNo.toLowerCase()
      );
      const linkVideo = String(rowObj?.linkVideo || '').trim();
      const namaPacker = String(rowObj?.namaPacker || '').trim();
      const tanggalPacking = formatDateStringToDDMMYYYY(
        rowObj?.tanggalPacking || ''
      );
      const jamPacking = formatTimeStringToHHMM(rowObj?.jamPacking || '');

      return {
        nomorOrder: ordNo,
        sudahDirekam: Boolean(linkVideo !== ''),
        namaPacker,
        tanggalPacking,
        jamPacking,
        linkVideo,
      };
    });

    const allOrdersAlreadyRecorded = ordersDetail.every((o) => o.sudahDirekam);
    if (!allOrdersAlreadyRecorded) {
      return {
        warningType: 'SHARED_RESI_MULTIPLE_ORDERS',
        matchedOrder: {
          scannedCode: cleanCode,
          nomorOrder: distinctOrdersForResi.join(', '),
          nomorResi: targetResi,
          isManual: false,
          needsTypeSelection: false,
          detectedType: 'nomorResi',
          fromExistingRow: true,
        },
        sharedResiInfo: {
          nomorResi: targetResi,
          orders: ordersDetail,
        },
      };
    }
  }

  // Aturan 1: Sebuah baris di Data Packing dianggap "sudah direkam" jika kolom Link Video-nya terisi.
  // Jika baris tersebut ADA di Data Packing dan kolom Link Video-nya KOSONG (mis. dikosongkan oleh Admin),
  // maka paket diperlakukan sebagai BELUM direkam dan bisa discan lagi untuk mengisi baris yang sama!
  const recordedSheetRow = directMatches.find(
    (r) => Boolean(r.linkVideo && r.linkVideo.trim() !== '')
  );

  // Untuk paket yang belum punya baris di Data Packing tetapi baru saja selesai direkam dan masih sedang
  // dalam antrean upload lokal ('pending' / 'uploading'), cegah scan ganda.
  const pendingLocalUnlisted =
    directMatches.length === 0
      ? recordings.find((rec) => {
          if (rec.awaitingTypeSelection) return false;
          if (
            rec.uploadStatus !== 'pending' &&
            rec.uploadStatus !== 'uploading'
          ) {
            return false;
          }
          const recOrders = rec.nomorOrder
            .toLowerCase()
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const matchOrd =
            matchedOrder.nomorOrder &&
            recOrders.includes(matchedOrder.nomorOrder.toLowerCase());
          const matchResi =
            matchedOrder.nomorResi &&
            rec.nomorResi &&
            rec.nomorResi.toLowerCase() === matchedOrder.nomorResi.toLowerCase();
          const matchScan = rec.scannedCode.toLowerCase() === lower;
          return Boolean(matchOrd || matchResi || matchScan);
        })
      : undefined;

  if (recordedSheetRow || pendingLocalUnlisted) {
    const namaPacker =
      recordedSheetRow?.namaPacker ||
      pendingLocalUnlisted?.namaPacker ||
      'Packer';
    const rawTanggal =
      recordedSheetRow?.tanggalPacking ||
      pendingLocalUnlisted?.tanggalPackingStarted ||
      pendingLocalUnlisted?.tanggal ||
      getWibDateTimeParts().tanggalDDMMYYYY;
    const rawJam =
      recordedSheetRow?.jamPacking ||
      pendingLocalUnlisted?.jamPackingStarted ||
      pendingLocalUnlisted?.jamMulai ||
      '';
    const linkVideo =
      recordedSheetRow?.linkVideo ||
      pendingLocalUnlisted?.driveFileUrl ||
      pendingLocalUnlisted?.localVideoUrl ||
      'https://drive.google.com/drive/my-drive';

    const resolvedOrder = String(
      recordedSheetRow?.nomorOrder ||
        pendingLocalUnlisted?.nomorOrder ||
        matchedOrder.nomorOrder ||
        ''
    ).trim();
    const resolvedResi = String(
      recordedSheetRow?.nomorResi ||
        pendingLocalUnlisted?.nomorResi ||
        matchedOrder.nomorResi ||
        ''
    ).trim();

    return {
      warningType: 'ALREADY_RECORDED',
      matchedOrder,
      alreadyRecordedInfo: {
        nomorOrder: resolvedOrder || '-',
        nomorResi: resolvedResi || '-',
        namaPacker: String(namaPacker).trim() || '-',
        tanggalPacking: formatDateStringToDDMMYYYY(rawTanggal),
        jamPacking: formatTimeStringToHHMM(rawJam),
        linkVideo,
      },
    };
  }

  return {
    warningType: 'NONE',
    matchedOrder,
  };
}
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Evaluasi Peringatan Scan Ganda]

/**
 * Membersihkan nomor order / kode menjadi token aman untuk nama file & folder Drive.
 */
export function sanitizeDriveOrderCode(
  rawCode?: string,
  fallback: string = 'TANPA-ORDER'
): string {
  const firstToken =
    String(rawCode || '')
      .split(',')
      .map((s) => s.trim())
      .find((s) => Boolean(s) && s !== '-') || '';
  const strippedHash = firstToken.replace(/^#+/, '').trim();
  const safe = strippedHash
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return safe || fallback;
}

/**
 * Membersihkan nama PIC (Packer / Petugas) untuk dipakai pada nama file Drive.
 */
export function sanitizeDrivePicName(
  picName?: string,
  fallback: string = 'Packer'
): string {
  const safe = String(picName || '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40);
  return safe || fallback;
}

/**
 * Format folder order di Google Drive: "#xxxx"
 */
export function buildDriveOrderFolderName(
  nomorOrder?: string,
  fallbackCode?: string
): string {
  const cleanOrder = sanitizeDriveOrderCode(nomorOrder, '');
  const cleanFallback = sanitizeDriveOrderCode(fallbackCode, '');
  const resolvedId = cleanOrder || cleanFallback || 'TANPA-ORDER';
  return `#${resolvedId}`;
}

/**
 * Buat nama file video packing:
 * [No_Order]_PACKING_[PIC].mp4 (atau _v2.mp4 jika versi > 1)
 */
export function buildVideoFileName(
  _date: Date,
  nomorOrder: string,
  nomorResi: string,
  version: number,
  mimeType: string = 'video/mp4',
  picName: string = 'Packer'
): string {
  const safeOrder = sanitizeDriveOrderCode(nomorOrder || nomorResi, 'TANPA-ORDER');
  const safePic = sanitizeDrivePicName(picName, 'Packer');
  const versionSuffix = version > 1 ? `_v${version}` : '';
  const lowerMime = String(mimeType || '').toLowerCase();
  const ext =
    lowerMime.includes('mp4') || lowerMime.includes('quicktime')
      ? 'mp4'
      : 'webm';

  return `${safeOrder}_PACKING_${safePic}${versionSuffix}.${ext}`;
}

/**
 * Buat struktur folder Google Drive otomatis:
 * - Packing & Penyerahan: /Rekaman_Packing_ECommerce/DD/MM/YYYY/Proses Kirim/#xxxx/
 * - Retur:                /Rekaman_Packing_ECommerce/DD/MM/YYYY/Retur/#xxxx/
 */
export function buildDriveFolderPath(
  rootFolderName: string,
  tanggalDDMMYYYY: string,
  nomorOrderOrCode: string,
  fallbackCode?: string,
  category: 'Proses Kirim' | 'Retur' = 'Proses Kirim'
): string {
  const cleanRoot =
    (rootFolderName || 'Rekaman_Packing_ECommerce')
      .trim()
      .replace(/^\/+|\/+$/g, '') || 'Rekaman_Packing_ECommerce';
  const cleanDate =
    (tanggalDDMMYYYY || '').trim().replace(/^\/+|\/+$/g, '') ||
    getWibDateTimeParts(new Date()).dateFolderDDMMYYYY;
  const cleanCategory = category === 'Retur' ? 'Retur' : 'Proses Kirim';
  const orderFolder = buildDriveOrderFolderName(nomorOrderOrCode, fallbackCode);
  return `/${cleanRoot}/${cleanDate}/${cleanCategory}/${orderFolder}/`;
}

// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: enrichOrderRowsWithRecordings Menghormati Pengosongan Kolom oleh Admin]
/**
 * Mengembalikan daftar baris "Data Packing" apa adanya sesuai yang tersimpan di Google Sheet / server.
 * Catatan: Jika admin mengosongkan kolom Nama Packer, Tanggal Packing, Jam Packing, dan Link Video
 * pada sebuah baris di tab "Data Packing" agar paket bisa direkam ulang, baris tersebut TIDAK boleh
 * ditimpa lagi oleh riwayat rekaman lokal lama. Pengisian baris setelah upload baru ditangani oleh
 * `upsertDataPackingRowAfterUpload`.
 */
export function enrichOrderRowsWithRecordings(
  orderRows: OrderRow[],
  _recordings: RecordingRecord[]
): OrderRow[] {
  return orderRows.map((row) => ({
    ...row,
    tanggalPacking: row.tanggalPacking
      ? formatDateStringToDDMMYYYY(row.tanggalPacking)
      : '',
    jamPacking: row.jamPacking ? formatTimeStringToHHMM(row.jamPacking) : '',
  }));
}

/**
 * Memperbarui atau menambahkan 1 baris ke "Data Packing" (7 kolom) setelah upload selesai:
 * - Jika rec.awaitingTypeSelection === true (jenis nomor "tidak dikenal" dan belum dipilih),
 *   JANGAN tulis ke Data Packing sampai packer memilih "Nomor Order" atau "Nomor Resi".
 * - Jika sudah ada di Data Packing (termasuk jika 1 resi dipakai beberapa Nomor Order, atau baris yang
 *   keempat kolomnya telah dikosongkan oleh Admin untuk direkam ulang), perbarui baris yang sama
 *   dengan Nama Packer, Tanggal Packing, Jam Packing (waktu saat scan mulai rekam), Link Video, dan Perangkat.
 * - Jika belum ada di Data Packing, tambahkan 1 baris baru di bawah.
 *   Kolom yang terdeteksi terisi, kolom satunya hanya terisi jika kode kedua ikut discan;
 *   kolom yang tidak diketahui dibiarkan KOSONG ("") — tidak pernah diisi "-" atau "N/A".
 *   Kolom Jam Packing selalu memakai waktu saat scan mulai rekam (bukan waktu selesai upload).
 */
export function upsertDataPackingRowAfterUpload(
  orderRows: OrderRow[],
  rec: RecordingRecord
): OrderRow[] {
  if (rec.awaitingTypeSelection) {
    return orderRows;
  }

  const targetOrders = (rec.nomorOrder || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => Boolean(s) && s !== '-');

  const rawResi = (rec.nomorResi || '').trim();
  const targetResi = rawResi === '-' ? '' : rawResi.toLowerCase();
  const targetScan = (rec.scannedCode || '').trim().toLowerCase();
  const formattedDate = formatDateStringToDDMMYYYY(
    rec.tanggalPackingStarted || rec.tanggal
  );
  const formattedJam = formatTimeStringToHHMM(
    rec.jamPackingStarted || rec.jamMulai
  );
  const videoUrl =
    rec.driveFileUrl ||
    `https://drive.google.com/drive/search?q=${encodeURIComponent(
      rec.fileName
    )}`;
  const cleanPerangkat = (rec.perangkat || '').trim();

  let matchedAny = false;
  const updatedRows = orderRows.map((row) => {
    const rowOrd = (row.nomorOrder || '').trim().toLowerCase();
    const rowResi = (row.nomorResi || '').trim().toLowerCase();

    const isMatch =
      (targetOrders.length > 0 &&
        (targetOrders.includes(rowOrd) || targetOrders.includes(rowResi))) ||
      (targetResi && (rowResi === targetResi || rowOrd === targetResi)) ||
      (!rec.isManualInput &&
        targetScan &&
        (rowOrd === targetScan || rowResi === targetScan));

    if (!isMatch) return row;

    matchedAny = true;
    const cleanRecOrder =
      rec.nomorOrder && rec.nomorOrder.trim() !== '-'
        ? rec.nomorOrder.trim()
        : '';
    const cleanRecResi =
      rec.nomorResi && rec.nomorResi.trim() !== '-'
        ? rec.nomorResi.trim()
        : '';

    const mergedOrder =
      row.nomorOrder || (targetOrders.length === 1 ? cleanRecOrder : '');
    const mergedResi = row.nomorResi || cleanRecResi;

    return {
      ...row,
      nomorOrder: mergedOrder,
      nomorResi: mergedResi,
      namaPacker: rec.namaPacker,
      tanggalPacking: formattedDate,
      jamPacking: formattedJam,
      linkVideo: videoUrl,
      perangkat: cleanPerangkat,
      product: (rec.product || '').trim() || row.product || '',
      ceklisProduk: (rec.ceklisProduk || '').trim() || row.ceklisProduk || '',
      sumber: detectOrderSource(mergedOrder, mergedResi),
    };
  });

  if (matchedAny) {
    return updatedRows;
  }

  const finalOrder =
    rec.nomorOrder && rec.nomorOrder.trim() !== '-'
      ? rec.nomorOrder.trim()
      : '';
  const finalResi =
    rec.nomorResi && rec.nomorResi.trim() !== '-'
      ? rec.nomorResi.trim()
      : '';

  // Jangan tambahkan baris kosong jika baik Nomor Order maupun Nomor Resi belum ada
  if (!finalOrder && !finalResi) {
    return orderRows;
  }

  const newRow: OrderRow = {
    nomorOrder: finalOrder,
    nomorResi: finalResi,
    namaPacker: rec.namaPacker,
    tanggalPacking: formattedDate,
    jamPacking: formattedJam,
    linkVideo: videoUrl,
    perangkat: cleanPerangkat,
    product: (rec.product || '').trim(),
    ceklisProduk: (rec.ceklisProduk || '').trim(),
    sumber: detectOrderSource(finalOrder, finalResi),
  };

  return [...updatedRows, newRow];
}
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: enrichOrderRowsWithRecordings & upsertDataPackingRowAfterUpload]

export interface ScanCooldownEntry {
  code: string;
  timestamp: number;
}

/**
 * Cek apakah barcode masih dalam masa cooldown anti-double-scan (jeda 3 detik setelah scan start / scan stop)
 */
export function isWithinScanCooldown(
  scannedCode: string,
  lastScan: ScanCooldownEntry | null,
  nowMs: number,
  cooldownSeconds: number
): boolean {
  if (!lastScan) return false;
  if (lastScan.code.trim().toLowerCase() !== scannedCode.trim().toLowerCase()) {
    return false;
  }
  const elapsedMs = nowMs - lastScan.timestamp;
  return elapsedMs >= 0 && elapsedMs < cooldownSeconds * 1000;
}

// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Jeda 10 Detik Anti-Kedip Pemberitahuan Scan Ganda]
export const DUPLICATE_SCAN_BANNER_DURATION_MS = 4000; // Sekitar 4 detik lalu hilang sendiri
export const DUPLICATE_SCAN_SUPPRESS_SECONDS = 10; // Nomor yang sama tidak memicu pemberitahuan baru selama 10 detik

/**
 * Mengecek apakah nomor yang sama masih berada dalam jeda 10 detik sejak pemberitahuan
 * PERINGATAN SCAN GANDA pertama kali ditampilkan, supaya banner tidak berkedip berulang
 * jika labelnya masih berada di depan kamera.
 */
export function isWithinDuplicateScanCooldown(
  scannedCode: string,
  duplicateScanCooldownMap: Record<string, number>,
  nowMs: number,
  suppressSeconds: number = DUPLICATE_SCAN_SUPPRESS_SECONDS
): boolean {
  const key = (scannedCode || '').trim().toLowerCase();
  if (!key) return false;
  const firstShownAt = duplicateScanCooldownMap[key];
  if (typeof firstShownAt !== 'number') return false;
  const elapsedMs = nowMs - firstShownAt;
  return elapsedMs >= 0 && elapsedMs < suppressSeconds * 1000;
}
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Jeda 10 Detik Anti-Kedip Pemberitahuan Scan Ganda]
// ============================================================================
// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Helper Pemindai Safari/iPhone, Stabilisasi 2x Baca, MIME Video, & Panduan Kamera]
// ============================================================================

export const REQUIRED_BARCODE_FORMATS = [
  'code_128',
  'code_39',
  'code_93',
  'codabar',
  'itf',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'qr_code',
  'data_matrix',
  'pdf417',
] as const;

/**
 * Memeriksa apakah BarcodeDetector bawaan browser benar-benar mendukung semua format
 * yang dibutuhkan gudang (Code 128, Code 39, Code 93, Codabar, ITF, EAN, UPC, QR, Data Matrix, PDF417).
 * Jika tidak lengkap (atau BarcodeDetector tidak ada seperti di Safari iPhone), gunakan jalur library (ZXing WASM).
 */
export function hasRequiredNativeBarcodeFormats(
  supportedFormats: readonly string[] | null | undefined
): boolean {
  if (!Array.isArray(supportedFormats) || supportedFormats.length === 0) {
    return false;
  }
  const normalized = new Set(
    supportedFormats.map((f) => String(f || '').trim().toLowerCase())
  );
  return REQUIRED_BARCODE_FORMATS.every((fmt) => normalized.has(fmt));
}

export interface ConsecutiveReadState {
  code: string;
  timestampMs: number;
}

export interface ConsecutiveReadEvaluation {
  confirmedCode: string | null;
  nextState: ConsecutiveReadState | null;
}

/**
 * Stabilisasi pembacaan barcode dari kamera:
 * Sebuah nomor HANYA dianggap terbaca bila dua kali pembacaan berturut-turut
 * dalam rentang waktu wajar (default <= 1500 ms) menghasilkan nilai yang sama persis.
 * Mencegah salah baca 1 digit pada nomor panjang 15-18 karakter.
 */
export function evaluateConsecutiveBarcodeRead(
  rawCode: string,
  prevState: ConsecutiveReadState | null,
  nowMs: number,
  maxGapMs: number = 1500
): ConsecutiveReadEvaluation {
  const code = String(rawCode || '').trim();
  if (!code) {
    return { confirmedCode: null, nextState: prevState };
  }

  if (
    prevState &&
    prevState.code === code &&
    nowMs >= prevState.timestampMs &&
    nowMs - prevState.timestampMs <= maxGapMs
  ) {
    return {
      confirmedCode: code,
      nextState: null,
    };
  }

  return {
    confirmedCode: null,
    nextState: {
      code,
      timestampMs: nowMs,
    },
  };
}

/**
 * Mengembalikan true jika barcode yang terbaca jelas merupakan nomor resi/order e-commerce
 * berkeyakinan tinggi (panjang >= 10 karakter valid, bukan URL/noise pendek), sehingga kamera
 * dapat langsung mengunci tanpa menunggu 2 frame berturut-turut (scan terasa instan).
 */
export function isHighConfidenceShippingBarcode(rawCode: string): boolean {
  const code = String(rawCode || '').trim();
  if (!code || code.length < 10 || code.length > 36) return false;
  if (/^https?:\/\//i.test(code) || /\s/.test(code)) return false;
  if (!/^[A-Za-z0-9._#-]+$/.test(code)) return false;
  // Resi reguler (SPXID, JX, JN, ID, JP, JT, TKP, SCP, RTN, dll), Instant/Sameday (IN-, SD-, BEMAWB, TSA, GK, 34...), Order Shopee (26...), TikTok (5...), atau ID Instant full angka
  return (
    /^(SPXID|SPX|JX|JP|JT|JN|ID|TKP|SCP|CM|AN|GK|RTN|RET)[A-Z0-9-]{6,}$/i.test(code) ||
    /^(IN-\d+-|SD-\d+-|BEMAWB-?|TSA-?)[A-Z0-9-]{5,}$/i.test(code) ||
    /^2[0-9]{5}[A-Z0-9]{6,}$/i.test(code) ||
    /^[0-9]{10,24}$/.test(code)
  );
}

export const SAFARI_VIDEO_MIME_PRIORITY = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp8,opus',
  'video/webm',
] as const;

export const ANDROID_VIDEO_MIME_PRIORITY = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1',
  'video/mp4',
] as const;

/**
 * Memilih format perekaman MediaRecorder menggunakan `isTypeSupported`:
 * - Di Safari / iPhone: prioritaskan `video/mp4` (H.264 / avc1) terlebih dahulu.
 * - Di Chrome Android / lainnya: pertahankan prioritas `video/webm` seperti sebelumnya.
 */
export function selectPreferredVideoMimeType(
  isTypeSupported: (mime: string) => boolean,
  preferMp4ForSafariOrIOS: boolean
): string {
  const candidates = preferMp4ForSafariOrIOS
    ? SAFARI_VIDEO_MIME_PRIORITY
    : ANDROID_VIDEO_MIME_PRIORITY;
  for (const candidate of candidates) {
    try {
      if (isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // abaikan jika browser melempar error untuk string codec tertentu
    }
  }
  return '';
}

export interface CameraEnvironmentInfo {
  isIOS: boolean;
  isInAppBrowser: boolean;
  isStandalonePwa: boolean;
  inAppName?: string;
}

export interface CameraErrorGuidance {
  kind:
    | 'in_app_browser'
    | 'permission_denied_ios'
    | 'permission_denied_generic'
    | 'camera_busy'
    | 'device_not_found'
    | 'generic';
  title: string;
  message: string;
  steps: string[];
  showOpenInSafariBanner: boolean;
}

/**
 * Menghasilkan panduan bahasa Indonesia yang jelas saat kamera gagal dibuka:
 * - Di browser dalam aplikasi (WhatsApp/Instagram/Facebook/Line/TikTok): tampilkan ajakan "Buka di Safari".
 * - Izin kamera ditolak di iPhone: langkah-langkah buka izin kamera di Pengaturan iPhone.
 * - Kondisi lain: pesan ringkas dan dapat dicoba ulang dengan tombol "Coba lagi".
 */
export function classifyCameraStartupError(
  errNameRaw: string,
  errMessageRaw: string,
  env: CameraEnvironmentInfo
): CameraErrorGuidance {
  const errName = String(errNameRaw || '').trim().toLowerCase();
  const errMsg = String(errMessageRaw || '').trim().toLowerCase();

  const isPermissionDenied =
    errName === 'notallowederror' ||
    errName === 'permissiondeniederror' ||
    errMsg.includes('permission') ||
    errMsg.includes('notallowed') ||
    errMsg.includes('denied') ||
    errMsg.includes('not allowed');

  const isBusy =
    errName === 'notreadableerror' ||
    errName === 'trackstarterror' ||
    errName === 'aborterror' ||
    errMsg.includes('in use') ||
    errMsg.includes('could not start video source');

  const isNotFound =
    errName === 'notfounderror' ||
    errName === 'devicesnotfounderror' ||
    errMsg.includes('not found') ||
    errMsg.includes('no camera');

  if (env.isInAppBrowser) {
    const appLabel = env.inAppName ? ` (${env.inAppName})` : '';
    return {
      kind: 'in_app_browser',
      title: 'Buka di Safari untuk Menggunakan Kamera',
      message: `Aplikasi dibuka di browser dalam aplikasi${appLabel} yang membatasi akses kamera & rekaman video.`,
      steps: [
        'Ketuk ikon menu (⋯) atau tombol Bagikan (Share) di pojok layar.',
        'Pilih "Buka di Safari" (Open in Safari / Open in Browser).',
        'Setelah terbuka di Safari, izinkan akses kamera lalu tekan "Coba lagi".',
      ],
      showOpenInSafariBanner: true,
    };
  }

  if (isPermissionDenied) {
    if (env.isIOS) {
      const steps = env.isStandalonePwa
        ? [
            'Saat muncul permintaan izin kamera, pilih "Izinkan" (Allow).',
            'Jika sebelumnya ditolak, buka Pengaturan iPhone › Safari › Kamera › pilih "Izinkan".',
            'Atau buka Pengaturan iPhone › Privasi & Keamanan › Kamera, pastikan Safari aktif.',
            'Kembali ke PackBukti lalu tekan tombol "Coba lagi" di bawah.',
          ]
        : [
            'Ketuk ikon "AA" atau ikon gembok di bilah alamat Safari › Pengaturan Situs Web › Kamera › pilih "Izinkan".',
            'Atau buka Pengaturan iPhone › Safari › Kamera › pilih "Izinkan".',
            'Kembali ke halaman ini lalu tekan tombol "Coba lagi" di bawah.',
          ];
      return {
        kind: 'permission_denied_ios',
        title: 'Izin Kamera Diperlukan di iPhone',
        message:
          'Akses kamera belum diizinkan. Aktifkan izin kamera agar scan barcode dan rekam bukti packing bisa berjalan.',
        steps,
        showOpenInSafariBanner: false,
      };
    }

    return {
      kind: 'permission_denied_generic',
      title: 'Izin Kamera Ditolak',
      message:
        'Akses kamera belum diizinkan di browser. Aktifkan izin kamera pada pengaturan situs lalu tekan "Coba lagi".',
      steps: [
        'Ketuk ikon gembok / pengaturan situs di sebelah alamat web.',
        'Ubah izin Kamera menjadi "Izinkan" (Allow).',
        'Tekan tombol "Coba lagi" di bawah.',
      ],
      showOpenInSafariBanner: false,
    };
  }

  if (isBusy) {
    return {
      kind: 'camera_busy',
      title: 'Kamera Sedang Dipakai Aplikasi Lain',
      message:
        'Kamera gagal dibuka karena sedang digunakan tab atau aplikasi lain.',
      steps: [
        'Tutup aplikasi kamera atau tab browser lain yang memakai kamera.',
        'Tekan tombol "Coba lagi" di bawah.',
      ],
      showOpenInSafariBanner: false,
    };
  }

  if (isNotFound) {
    return {
      kind: 'device_not_found',
      title: 'Kamera Belakang Tidak Ditemukan',
      message:
        'Perangkat tidak melaporkan kamera yang aktif atau browser memblokir perangkat kamera.',
      steps: [
        'Pastikan halaman dibuka melalui koneksi aman (HTTPS).',
        'Periksa izin kamera di pengaturan perangkat lalu tekan "Coba lagi".',
      ],
      showOpenInSafariBanner: false,
    };
  }

  return {
    kind: 'generic',
    title: 'Kamera Gagal Dibuka',
    message:
      errMessageRaw ||
      'Terjadi kendala saat membuka kamera. Silakan coba muat ulang akses kamera.',
    steps: [
      'Pastikan izin kamera sudah diizinkan untuk situs ini.',
      'Tekan tombol "Coba lagi" di bawah.',
    ],
    showOpenInSafariBanner: false,
  };
}

export const DEFAULT_UPLOAD_CHUNK_BYTES = 6 * 256 * 1024; // 1.5 MiB (1,572,864 byte) — kelipatan pas 256 KiB sesuai syarat Google Drive Resumable Upload

/**
 * Menghitung jumlah bagian (chunk) untuk upload video panjang secara bertahap.
 */
export function computeUploadChunksCount(
  totalBytes: number,
  chunkSizeBytes: number = DEFAULT_UPLOAD_CHUNK_BYTES
): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  const safeChunk = Math.max(256 * 1024, Math.floor(chunkSizeBytes));
  return Math.ceil(totalBytes / safeChunk);
}

export interface SuccessfulPackageItem {
  id: string;
  nomorOrder: string;
  nomorResi: string;
  product?: string;
  ceklisProduk?: string;
  namaPacker: string;
  tanggalPacking: string; // DD/MM/YYYY
  jamPacking: string; // HH:mm
  linkVideo: string;
  sumber: OrderSource;
  uploadStatus?: RecordingRecord['uploadStatus'];
  awaitingTypeSelection?: boolean;
  recordingRecord?: RecordingRecord;
}

/**
 * Membangun daftar "List paket berhasil" yang menggabungkan:
 * - Rekaman aktif/baru selesai di sesi saat ini (`recordings`, kecuali yang gagal),
 * - Baris `Data Packing` (`orderRows`) yang sudah memiliki `linkVideo`.
 * Menghormati peran (`Packer` hanya melihat miliknya sendiri; `Admin` melihat semua),
 * menghindari duplikasi antara `recordings` dan `orderRows`, dan mengurutkan terbaru di atas.
 */
export function buildSuccessfulPackagesList(
  orderRows: OrderRow[],
  recordings: RecordingRecord[],
  activePackerName: string,
  activePackerRole: PackerRole
): SuccessfulPackageItem[] {
  const isAdmin = activePackerRole === 'Admin';
  const cleanActiveName = (activePackerName || '').trim().toLowerCase();

  const matchesRole = (packerName?: string): boolean => {
    if (isAdmin) return true;
    const cleaned = String(packerName || '').trim().toLowerCase();
    return Boolean(cleaned && cleaned === cleanActiveName);
  };

  const itemsWithSortMeta: Array<{
    item: SuccessfulPackageItem;
    ymd: string;
    hhmm: string;
    orderWeight: number;
  }> = [];

  const seenRowFingerprints = new Set<string>();
  const seenDriveUrls = new Set<string>();

  const makeFingerprint = (
    ord: string,
    resi: string,
    tgl: string,
    jam: string
  ): string => {
    return [
      ord.trim().toLowerCase(),
      resi.trim().toLowerCase(),
      formatDateStringToDDMMYYYY(tgl),
      formatTimeStringToHHMM(jam),
    ].join('|');
  };

  // Indeks cepat OrderRow berdasarkan Nomor Order / Nomor Resi agar field `product` & `ceklisProduk` selalu terisi
  const orderRowByCode = new Map<string, OrderRow>();
  for (const row of orderRows) {
    const oKey = (row.nomorOrder || '').trim().toLowerCase();
    const rKey = (row.nomorResi || '').trim().toLowerCase();
    if (oKey && oKey !== '-' && !orderRowByCode.has(`o:${oKey}`)) {
      orderRowByCode.set(`o:${oKey}`, row);
    }
    if (rKey && rKey !== '-' && !orderRowByCode.has(`r:${rKey}`)) {
      orderRowByCode.set(`r:${rKey}`, row);
    }
  }

  // 1. Masukkan rekaman lokal (kecuali failed) agar paket yang baru selesai direkam
  // langsung muncul di urutan teratas "List paket berhasil"
  recordings.forEach((rec, idx) => {
    if (rec.uploadStatus === 'failed') return;
    if (!matchesRole(rec.namaPacker)) return;

    const cleanOrder =
      rec.nomorOrder && rec.nomorOrder.trim() !== '-'
        ? rec.nomorOrder.trim()
        : '';
    const cleanResi =
      rec.nomorResi && rec.nomorResi.trim() !== '-'
        ? rec.nomorResi.trim()
        : '';
    if (!cleanOrder && !cleanResi && !rec.scannedCode) return;

    const matchedRow =
      (cleanOrder ? orderRowByCode.get(`o:${cleanOrder.toLowerCase()}`) : undefined) ||
      (cleanResi ? orderRowByCode.get(`r:${cleanResi.toLowerCase()}`) : undefined);
    const resolvedProduct = (rec.product || matchedRow?.product || '').trim();
    const resolvedCeklis = (rec.ceklisProduk || matchedRow?.ceklisProduk || '').trim();

    const tgl = formatDateStringToDDMMYYYY(
      rec.tanggalPackingStarted || rec.tanggal
    );
    const jam = formatTimeStringToHHMM(rec.jamPackingStarted || rec.jamMulai);
    const fp = makeFingerprint(cleanOrder, cleanResi, tgl, jam);
    seenRowFingerprints.add(fp);
    if (rec.driveFileUrl && rec.driveFileUrl.trim()) {
      seenDriveUrls.add(rec.driveFileUrl.trim());
    }

    itemsWithSortMeta.push({
      item: {
        id: `rec-${rec.id}`,
        nomorOrder: cleanOrder,
        nomorResi: cleanResi,
        product: resolvedProduct,
        ceklisProduk: resolvedCeklis,
        namaPacker: rec.namaPacker || activePackerName,
        tanggalPacking: tgl,
        jamPacking: jam,
        linkVideo: rec.driveFileUrl || '',
        sumber: rec.sumber || detectOrderSource(cleanOrder, cleanResi),
        uploadStatus: rec.uploadStatus,
        awaitingTypeSelection: rec.awaitingTypeSelection,
        recordingRecord: rec,
      },
      ymd: normalizeDateToYMD(tgl),
      hhmm: jam,
      orderWeight: 1_000_000 - idx,
    });
  });

  // 2. Masukkan baris Data Packing yang sudah punya linkVideo (yang belum terwakili dari recordings)
  orderRows.forEach((row, idx) => {
    const link = (row.linkVideo || '').trim();
    if (!link) return;
    if (!matchesRole(row.namaPacker)) return;

    const cleanOrder = (row.nomorOrder || '').trim();
    const cleanResi = (row.nomorResi || '').trim();
    const tgl = formatDateStringToDDMMYYYY(row.tanggalPacking || '');
    const jam = formatTimeStringToHHMM(row.jamPacking || '');
    const fp = makeFingerprint(cleanOrder, cleanResi, tgl, jam);

    if (seenDriveUrls.has(link) || seenRowFingerprints.has(fp)) {
      return;
    }

    itemsWithSortMeta.push({
      item: {
        id: `row-${idx}-${cleanOrder || cleanResi}`,
        nomorOrder: cleanOrder,
        nomorResi: cleanResi,
        product: (row.product || '').trim(),
        ceklisProduk: (row.ceklisProduk || '').trim(),
        namaPacker: (row.namaPacker || '').trim() || '-',
        tanggalPacking: tgl,
        jamPacking: jam,
        linkVideo: link,
        sumber: resolveOrderRowSource(row),
        uploadStatus: 'uploaded',
      },
      ymd: normalizeDateToYMD(tgl),
      hhmm: jam,
      orderWeight: idx,
    });
  });

  itemsWithSortMeta.sort((a, b) => {
    if (a.ymd && b.ymd && a.ymd !== b.ymd) {
      return b.ymd.localeCompare(a.ymd);
    }
    if (a.ymd && !b.ymd) return -1;
    if (!a.ymd && b.ymd) return 1;

    if (a.hhmm && !b.hhmm) return -1;
    if (!a.hhmm && b.hhmm) return 1;
    if (a.hhmm && b.hhmm && a.hhmm !== b.hhmm) {
      return b.hhmm.localeCompare(a.hhmm);
    }

    return b.orderWeight - a.orderWeight;
  });

  return itemsWithSortMeta.map((entry) => entry.item);
}

/**
 * Mengembalikan hanya "List paket berhasil" HARI INI (WIB), diurutkan terbaru di atas.
 * Riwayat paket kemarin dan sebelumnya tetap aman tersimpan di Google Sheet & tab Data.
 */
export function buildTodaysSuccessfulPackagesList(
  orderRows: OrderRow[],
  recordings: RecordingRecord[],
  activePackerName: string,
  activePackerRole: PackerRole,
  nowDate: Date = new Date()
): SuccessfulPackageItem[] {
  const todayDDMMYYYY = getWibDateTimeParts(nowDate).tanggalDDMMYYYY;
  return buildSuccessfulPackagesList(
    orderRows,
    recordings,
    activePackerName,
    activePackerRole
  ).filter(
    (item) => formatDateStringToDDMMYYYY(item.tanggalPacking) === todayDDMMYYYY
  );
}

// [AWAL BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Dua Jalur Pickup (Jalur A Reguler Tanpa Video & Jalur B Instant Dengan Video + STOP Manual)]
// ============================================================================
// Fitur Scan Penyerahan Paket (Pickup) & Status Pickup di Tab Data
// - Jalur A (Reguler / nomor resi ekspedisi): langsung simpan tanpa video
// - Jalur B (Instant / bukan nomor resi ekspedisi): rekam video otomatis, berhenti manual tombol STOP
// ============================================================================

export const PICKUP_SCAN_COOLDOWN_SECONDS = 2;
export const PICKUP_INSTANT_MAX_DURATION_SECONDS = 10 * 60;
export const PICKUP_INSTANT_REMINDER_INTERVAL_SECONDS = 2 * 60;

export type PickupStatusFilter = 'all' | 'picked_up' | 'not_picked_up';
export type PickupDetectedType = 'nomorOrder' | 'nomorResi';
export type PickupJenis = 'Reguler' | 'Instant';

export interface PickupRecord {
  id: string;
  nomorResi: string;
  nomorOrder: string;
  waktuPickup: string; // DD/MM/YYYY HH:mm (WIB)
  tanggalPickup: string; // DD/MM/YYYY (WIB)
  jamPickup: string; // HH:mm (WIB)
  timestampMs: number;
  namaPetugas: string;
  perangkat: string;
  jenisPickup: PickupJenis;
  sumber?: OrderSource;
  fileName?: string;
  dateFolder?: string;
  orderFolderName?: string;
  videoUrl?: string;
  localVideoUrl?: string;
  durasiDetik?: number;
  durasiFormatted?: string;
  uploadStatus?: 'uploading' | 'synced' | 'offline';
  uploadProgressPct?: number;
}

export type PickupScanEvaluation =
  | {
      outcome: 'success';
      message: 'Berhasil';
      scannedCode: string;
      detectedType: PickupDetectedType;
      jenisPickup: 'Reguler';
      nomorOrder: string;
      nomorResi: string;
      pickupRecord: PickupRecord;
    }
  | {
      outcome: 'ready_for_instant_recording';
      message: 'Siap rekam pickup Instant';
      scannedCode: string;
      detectedType: PickupDetectedType;
      jenisPickup: 'Instant';
      nomorOrder: string;
      nomorResi: string;
    }
  | {
      outcome: 'not_found';
      message: 'Data packing tidak ditemukan';
      scannedCode: string;
      detectedType: PickupDetectedType;
      nomorOrder: string;
      nomorResi: string;
    }
  | {
      outcome: 'already_picked_up';
      message: 'Sudah di-pickup';
      scannedCode: string;
      detectedType: PickupDetectedType;
      nomorOrder: string;
      nomorResi: string;
      existingPickup: PickupRecord;
    };

/**
 * Memecah nilai sel Nomor Order / Nomor Resi (yang mungkin dipisah koma) menjadi token bersih tanpa "-".
 */
export function extractNormalizedCodeTokens(rawValue?: string): string[] {
  return String(rawValue || '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => Boolean(part) && part !== '-');
}

function doesFieldMatchCode(
  rawFieldValue: string | undefined,
  lowerCode: string
): boolean {
  if (!lowerCode || lowerCode === '-') return false;
  return extractNormalizedCodeTokens(rawFieldValue).some(
    (token) => token.toLowerCase() === lowerCode
  );
}

function findMatchingTokenWithCanonicalCase(
  rawFieldValue: string | undefined,
  lowerCode: string
): string {
  const matched = extractNormalizedCodeTokens(rawFieldValue).find(
    (token) => token.toLowerCase() === lowerCode
  );
  return matched || '';
}

/**
 * Deteksi jenis nomor untuk tab Pickup saat nomor belum ada di Data Packing:
 * 1. Memakai aturan "Pola Nomor" yang sama persis dengan tab "Rekam" (detectNumberTypeByPola).
 * 2. Jika masih 'unknown', gunakan aturan fallback:
 *    - Diawali "SPX" atau huruf apa saja -> 'nomorResi'
 *    - Diawali angka (baik angka saja maupun angka+huruf seperti nomor pesanan Shopee) -> 'nomorOrder'
 */
export function detectPickupFallbackCategory(
  rawCode: string,
  polaRows: PolaNomorRow[] = DEFAULT_POLA_NOMOR_ROWS
): PickupDetectedType {
  const cleanCode = String(rawCode || '').trim();
  if (!cleanCode) return 'nomorResi';

  const fromPola = detectNumberTypeByPola(cleanCode, polaRows);
  if (fromPola === 'nomorOrder' || fromPola === 'nomorResi') {
    return fromPola;
  }

  if (/^spx/i.test(cleanCode) || /^[A-Za-z]/.test(cleanCode)) {
    return 'nomorResi';
  }
  if (/^\d/.test(cleanCode)) {
    return 'nomorOrder';
  }
  return 'nomorResi';
}

export interface DetectPickupJenisOptions {
  detectedType?: PickupDetectedType;
  scannedCode?: string;
  canonicalOrder?: string;
  courierHint?: string;
}

const INSTANT_COURIER_PATTERN =
  /\b(instant|instan|sameday|same\s*day|gosend|go-?send|gojek|grab|grabexpress|lalamove|spx\s*instant|paxel\s*instant|blitz-?id|anteraja\s*sameday)\b/i;

const INSTANT_RESI_PREFIX_PATTERN =
  /^(GK-?\d|GK-|GRAB|GOSEND|GOJEK|LALA|INSTANT|SAMEDAY|SPXINST|IN-\d+-|SD-\d+-|BEMAWB-?|TSA-?\d|TSA-|34\d{11,20}$)/i;

const REGULER_RESI_PREFIX_PATTERN =
  /^(SPXID|JX|JP|JT|JNAP|JNE|JN|SCP|ID\d|ANT|ANTERAJA|TIKI|POS|LZD|NINJA|NVID|LXAD|CM\d|TL\d|1000|00)/i;

/**
 * Menentukan jenis jalur pickup berdasarkan paket:
 * - 'Instant' (Jalur B, wajib video saat penyerahan) jika:
 *   1. Tidak memiliki Nomor Resi ekspedisi (kosong / '-'), ATAU
 *   2. Nomor Resi berupa FULL ANGKA murni (mis. 340354865998080088 / 3403548659980), ATAU
 *   3. Nomor Resi / keterangan kurir merupakan Instant/Sameday:
 *      - IN-2-... (Instant Grab Shopee)
 *      - SD-2-... (Instant Grab TikTok)
 *      - BEMAWB-... (Sameday Blitz-ID)
 *      - TSA-... (Sameday Anteraja Sameday)
 *      - GK-, GRAB, GOSEND, LALA, INSTANT, SAMEDAY, SPXINST.
 * - 'Reguler' (Jalur A, scan biasa tanpa video) jika Nomor Resi berawalan huruf abjad
 *   kurir reguler seperti SPX/SPXID, JX, JNAP, ID, J&T, JNE, SiCepat, AnterAja Reguler, dll.
 */
export function detectPickupPackageJenis(
  canonicalResi: string,
  options?: DetectPickupJenisOptions
): PickupJenis {
  const clean = String(canonicalResi || '').trim();
  const scannedToken = String(options?.scannedCode || '').trim();

  if (
    scannedToken &&
    (INSTANT_RESI_PREFIX_PATTERN.test(scannedToken) ||
      INSTANT_COURIER_PATTERN.test(scannedToken))
  ) {
    return 'Instant';
  }

  if (!clean || clean === '-') {
    return 'Instant';
  }

  if (options?.courierHint && INSTANT_COURIER_PATTERN.test(options.courierHint)) {
    return 'Instant';
  }

  const tokens = clean
    .split(',')
    .map((t) => t.trim())
    .filter((t) => Boolean(t) && t !== '-');

  if (tokens.length === 0) {
    return 'Instant';
  }

  // Jika ada token yang jelas merupakan kode Instant/Sameday (IN-2-, SD-2-, BEMAWB-, TSA-, GK-, GRAB, GOSEND, LALA, INSTANT, SAMEDAY)
  if (tokens.some((t) => INSTANT_RESI_PREFIX_PATTERN.test(t) || INSTANT_COURIER_PATTERN.test(t))) {
    return 'Instant';
  }

  // Aturan tegas gudang: jika resi yang terbaca adalah FULL ANGKA -> Instant!
  if (tokens.every((t) => /^\d+$/.test(t))) {
    return 'Instant';
  }

  // Jika resi diawali huruf abjad reguler (mis. SPX / SPXID / JX / JNAP / ID / TKP) -> Reguler!
  if (tokens.some((t) => /^[A-Za-z]/.test(t))) {
    return 'Reguler';
  }

  // Jika packer menscan barcode Nomor Order (bukan resi berawalan huruf) -> Instant
  if (options?.detectedType === 'nomorOrder') {
    return 'Instant';
  }

  return 'Reguler';
}

/**
 * Membuat nama file video pickup / penyerahan: [No_Order]_PICKUP_[PIC].mp4/.webm
 */
export function buildPickupVideoFileName(
  _startedDate: Date,
  primaryCode: string,
  mimeType: string = 'video/mp4',
  picName: string = 'Petugas'
): string {
  const safeOrder = sanitizeDriveOrderCode(primaryCode, 'INSTANT');
  const safePic = sanitizeDrivePicName(picName, 'Petugas');
  const lowerMime = String(mimeType || '').toLowerCase();
  const ext =
    lowerMime.includes('mp4') || lowerMime.includes('quicktime')
      ? 'mp4'
      : 'webm';
  return `${safeOrder}_PICKUP_${safePic}.${ext}`;
}

/**
 * Membangun objek PickupRecord untuk Jalur B (Paket Instant dengan video).
 */
export function buildInstantPickupRecord(params: {
  id?: string;
  nomorOrder: string;
  nomorResi: string;
  namaPetugas: string;
  perangkat: string;
  nowDate?: Date;
  durasiDetik: number;
  fileName?: string;
  videoUrl?: string;
  localVideoUrl?: string;
}): PickupRecord {
  const nowDate = params.nowDate || new Date();
  const wib = getWibDateTimeParts(nowDate);
  const safeDuration = Math.max(1, Math.floor(params.durasiDetik || 1));
  const cleanResi = String(params.nomorResi || '').trim();
  const cleanOrder = String(params.nomorOrder || '').trim();
  const record: PickupRecord = {
    id:
      params.id ||
      `pkp_${nowDate.getTime()}_${Math.random().toString(36).slice(2, 6)}`,
    nomorResi: cleanResi,
    nomorOrder: cleanOrder,
    waktuPickup: wib.waktuLogKejadian,
    tanggalPickup: wib.tanggalDDMMYYYY,
    jamPickup: wib.jamMenit,
    timestampMs: nowDate.getTime(),
    namaPetugas: String(params.namaPetugas || '').trim() || '-',
    perangkat: String(params.perangkat || '').trim() || '-',
    jenisPickup: 'Instant',
    sumber: detectOrderSource(cleanOrder, cleanResi),
    durasiDetik: safeDuration,
    durasiFormatted: formatDurationMMSS(safeDuration),
  };

  if (params.fileName) record.fileName = params.fileName;
  if (params.videoUrl) record.videoUrl = params.videoUrl;
  if (params.localVideoUrl) record.localVideoUrl = params.localVideoUrl;
  return record;
}

/**
 * Mencatat / memvalidasi scan pickup:
 * - Cari nomor yang discan (trim, case-insensitive) di kolom Nomor Order DAN kolom Nomor Resi pada Data Packing yang sudah punya Link Video (plus rekaman lokal valid).
 * - Jika tidak ditemukan (atau Link Video kosong): 'not_found' ("Data packing tidak ditemukan").
 * - Jika sudah pernah di-pickup: 'already_picked_up' ("Sudah di-pickup" + waktuPickup sebelumnya).
 * - Jika paket Reguler (Jalur A): langsung kembalikan 'success' dengan PickupRecord tanpa video.
 * - Jika paket Instant (Jalur B): kembalikan 'ready_for_instant_recording' agar kamera langsung mulai merekam video pickup.
 */
export function evaluatePickupScan(
  rawCode: string,
  orderRows: OrderRow[],
  recordings: RecordingRecord[],
  existingPickups: PickupRecord[],
  namaPetugas: string,
  perangkat: string,
  nowDate: Date = new Date(),
  polaRows: PolaNomorRow[] = DEFAULT_POLA_NOMOR_ROWS
): PickupScanEvaluation {
  const cleanCode = String(rawCode || '').trim();
  const lowerCode = cleanCode.toLowerCase();

  if (!cleanCode || cleanCode === '-') {
    return {
      outcome: 'not_found',
      message: 'Data packing tidak ditemukan',
      scannedCode: cleanCode,
      detectedType: 'nomorResi',
      nomorOrder: '',
      nomorResi: '',
    };
  }

  const packedRows = (orderRows || []).filter((row) => {
    const link = String(row.linkVideo || '').trim();
    return Boolean(link) && link !== '-';
  });
  const unpackedRows = (orderRows || []).filter((row) => {
    const link = String(row.linkVideo || '').trim();
    return !link || link === '-';
  });
  const validRecordings = (recordings || []).filter(
    (rec) => rec.uploadStatus !== 'failed' && !rec.awaitingTypeSelection
  );

  const matchedPackedByResi = packedRows.filter((row) =>
    doesFieldMatchCode(row.nomorResi, lowerCode)
  );
  const matchedPackedByOrder = packedRows.filter((row) =>
    doesFieldMatchCode(row.nomorOrder, lowerCode)
  );
  const matchedPackedRows = Array.from(
    new Set([...matchedPackedByResi, ...matchedPackedByOrder])
  );

  const matchedRecByResi = validRecordings.filter((rec) =>
    doesFieldMatchCode(rec.nomorResi, lowerCode)
  );
  const matchedRecByOrder = validRecordings.filter((rec) =>
    doesFieldMatchCode(rec.nomorOrder, lowerCode)
  );
  const matchedRecordings = Array.from(
    new Set([...matchedRecByResi, ...matchedRecByOrder])
  );

  if (matchedPackedRows.length === 0 && matchedRecordings.length === 0) {
    const matchedUnpackedByResi = unpackedRows.filter((row) =>
      doesFieldMatchCode(row.nomorResi, lowerCode)
    );
    const matchedUnpackedByOrder = unpackedRows.filter((row) =>
      doesFieldMatchCode(row.nomorOrder, lowerCode)
    );
    const matchedUnpackedRows = Array.from(
      new Set([...matchedUnpackedByResi, ...matchedUnpackedByOrder])
    );

    if (matchedUnpackedRows.length > 0) {
      const asResi = matchedUnpackedByResi.length > 0;
      const asOrder = matchedUnpackedByOrder.length > 0;
      const rowDetectedType: PickupDetectedType =
        asResi && !asOrder
          ? 'nomorResi'
          : asOrder && !asResi
          ? 'nomorOrder'
          : detectPickupFallbackCategory(cleanCode, polaRows);

      const firstUnpacked = matchedUnpackedRows[0];
      const rowOrder = (firstUnpacked.nomorOrder || '').trim();
      const rowResi = (firstUnpacked.nomorResi || '').trim();
      const canonicalFromUnpacked =
        rowDetectedType === 'nomorOrder'
          ? findMatchingTokenWithCanonicalCase(rowOrder, lowerCode) || cleanCode
          : findMatchingTokenWithCanonicalCase(rowResi, lowerCode) || cleanCode;

      return {
        outcome: 'not_found',
        message: 'Data packing tidak ditemukan',
        scannedCode: canonicalFromUnpacked,
        detectedType: rowDetectedType,
        nomorOrder:
          rowOrder && rowOrder !== '-'
            ? rowOrder
            : rowDetectedType === 'nomorOrder'
            ? canonicalFromUnpacked
            : '',
        nomorResi:
          rowResi && rowResi !== '-'
            ? rowResi
            : rowDetectedType === 'nomorResi'
            ? canonicalFromUnpacked
            : '',
      };
    }

    const fallbackType = detectPickupFallbackCategory(cleanCode, polaRows);
    return {
      outcome: 'not_found',
      message: 'Data packing tidak ditemukan',
      scannedCode: cleanCode,
      detectedType: fallbackType,
      nomorOrder: fallbackType === 'nomorOrder' ? cleanCode : '',
      nomorResi: fallbackType === 'nomorResi' ? cleanCode : '',
    };
  }

  const matchedAsResi =
    matchedPackedByResi.length > 0 || matchedRecByResi.length > 0;
  const matchedAsOrder =
    matchedPackedByOrder.length > 0 || matchedRecByOrder.length > 0;
  const detectedType: PickupDetectedType =
    matchedAsResi && !matchedAsOrder
      ? 'nomorResi'
      : matchedAsOrder && !matchedAsResi
      ? 'nomorOrder'
      : detectPickupFallbackCategory(cleanCode, polaRows);

  const uniqueOrders = Array.from(
    new Set(
      [
        ...matchedPackedRows.map((r) => (r.nomorOrder || '').trim()),
        ...matchedRecordings.map((r) => (r.nomorOrder || '').trim()),
      ].filter((val) => Boolean(val) && val !== '-')
    )
  );
  const uniqueResis = Array.from(
    new Set(
      [
        ...matchedPackedRows.map((r) => (r.nomorResi || '').trim()),
        ...matchedRecordings.map((r) => (r.nomorResi || '').trim()),
      ].filter((val) => Boolean(val) && val !== '-')
    )
  );

  const canonicalOrder = uniqueOrders.join(', ');
  const canonicalResi = uniqueResis.join(', ');
  const displayScannedCode =
    detectedType === 'nomorOrder'
      ? findMatchingTokenWithCanonicalCase(canonicalOrder, lowerCode) || cleanCode
      : findMatchingTokenWithCanonicalCase(canonicalResi, lowerCode) || cleanCode;

  const canonicalOrderTokensLower = extractNormalizedCodeTokens(canonicalOrder).map(
    (t) => t.toLowerCase()
  );
  const canonicalResiTokensLower = extractNormalizedCodeTokens(canonicalResi).map(
    (t) => t.toLowerCase()
  );

  const existingPickup = (existingPickups || []).find((p) => {
    const pResiTokens = extractNormalizedCodeTokens(p.nomorResi).map((t) =>
      t.toLowerCase()
    );
    const pOrderTokens = extractNormalizedCodeTokens(p.nomorOrder).map((t) =>
      t.toLowerCase()
    );

    if (
      pResiTokens.some(
        (t) => t === lowerCode || canonicalResiTokensLower.includes(t)
      )
    ) {
      return true;
    }

    const resiConflicts =
      pResiTokens.length > 0 &&
      canonicalResiTokensLower.length > 0 &&
      !pResiTokens.some((t) => canonicalResiTokensLower.includes(t));

    if (
      !resiConflicts &&
      pOrderTokens.some(
        (t) => t === lowerCode || canonicalOrderTokensLower.includes(t)
      )
    ) {
      return true;
    }

    return false;
  });

  if (existingPickup) {
    return {
      outcome: 'already_picked_up',
      message: 'Sudah di-pickup',
      scannedCode: displayScannedCode,
      detectedType,
      nomorOrder: canonicalOrder,
      nomorResi: canonicalResi,
      existingPickup,
    };
  }

  const jenisPickup = detectPickupPackageJenis(canonicalResi, {
    detectedType,
    scannedCode: displayScannedCode,
    canonicalOrder,
  });
  if (jenisPickup === 'Instant') {
    return {
      outcome: 'ready_for_instant_recording',
      message: 'Siap rekam pickup Instant',
      scannedCode: displayScannedCode,
      detectedType,
      jenisPickup: 'Instant',
      nomorOrder: canonicalOrder,
      nomorResi: canonicalResi,
    };
  }

  const wib = getWibDateTimeParts(nowDate);
  const pickupRecord: PickupRecord = {
    id: `pkp_${nowDate.getTime()}_${Math.random().toString(36).slice(2, 6)}`,
    nomorResi: canonicalResi,
    nomorOrder: canonicalOrder,
    waktuPickup: wib.waktuLogKejadian,
    tanggalPickup: wib.tanggalDDMMYYYY,
    jamPickup: wib.jamMenit,
    timestampMs: nowDate.getTime(),
    namaPetugas: String(namaPetugas || '').trim() || '-',
    perangkat: String(perangkat || '').trim() || '-',
    jenisPickup: 'Reguler',
    sumber: detectOrderSource(canonicalOrder, canonicalResi),
  };

  return {
    outcome: 'success',
    message: 'Berhasil',
    scannedCode: displayScannedCode,
    detectedType,
    jenisPickup: 'Reguler',
    nomorOrder: canonicalOrder,
    nomorResi: canonicalResi,
    pickupRecord,
  };
}

/**
 * Mengembalikan seluruh daftar pickup yang berhasil, diurutkan terbaru di atas.
 */
export function getSuccessfulPickupsList(
  pickups: PickupRecord[]
): PickupRecord[] {
  return [...(pickups || [])].sort((a, b) => {
    const tsDiff = (b.timestampMs || 0) - (a.timestampMs || 0);
    if (tsDiff !== 0) return tsDiff;
    const jamA = formatTimeStringToHHMM(a.jamPickup);
    const jamB = formatTimeStringToHHMM(b.jamPickup);
    return jamB.localeCompare(jamA);
  });
}

/**
 * Mengembalikan daftar pickup HARI INI (WIB), diurutkan terbaru di atas.
 */
export function getTodaysPickupsList(
  pickups: PickupRecord[],
  nowDate: Date = new Date()
): PickupRecord[] {
  const todayDDMMYYYY = getWibDateTimeParts(nowDate).tanggalDDMMYYYY;
  return getSuccessfulPickupsList(
    (pickups || []).filter((p) => {
      const formatted = formatDateStringToDDMMYYYY(p.tanggalPickup || '');
      if (formatted) {
        return formatted === todayDDMMYYYY;
      }
      if (p.timestampMs && Number.isFinite(p.timestampMs)) {
        return (
          getWibDateTimeParts(new Date(p.timestampMs)).tanggalDDMMYYYY ===
          todayDDMMYYYY
        );
      }
      return false;
    })
  );
}

/**
 * Mencari data pickup untuk sebuah baris Data Packing berdasarkan Nomor Resi atau Nomor Order (untuk paket Instant/Sameday tanpa resi).
 */
export function findPickupForOrderRow(
  row: Pick<OrderRow, 'nomorResi' | 'nomorOrder'>,
  pickupRecords: PickupRecord[]
): PickupRecord | null {
  const rowResiTokens = extractNormalizedCodeTokens(row.nomorResi).map((t) =>
    t.toLowerCase()
  );
  const rowOrderTokens = extractNormalizedCodeTokens(row.nomorOrder).map((t) =>
    t.toLowerCase()
  );

  if (rowResiTokens.length === 0 && rowOrderTokens.length === 0) {
    return null;
  }

  return (
    (pickupRecords || []).find((p) => {
      const pResiTokens = extractNormalizedCodeTokens(p.nomorResi).map((t) =>
        t.toLowerCase()
      );
      if (
        rowResiTokens.length > 0 &&
        pResiTokens.some((t) => rowResiTokens.includes(t))
      ) {
        return true;
      }

      const resiConflicts =
        rowResiTokens.length > 0 &&
        pResiTokens.length > 0 &&
        !pResiTokens.some((t) => rowResiTokens.includes(t));
      if (resiConflicts) return false;

      const pOrderTokens = extractNormalizedCodeTokens(p.nomorOrder).map((t) =>
        t.toLowerCase()
      );
      return (
        rowOrderTokens.length > 0 &&
        pOrderTokens.some((t) => rowOrderTokens.includes(t))
      );
    }) || null
  );
}

/**
 * Filter baris Data Packing berdasarkan status pickup:
 * - 'all' (Semua)
 * - 'picked_up' (Sudah di-pickup)
 * - 'not_picked_up' (Belum di-pickup)
 */
export function filterOrderRowsByPickupStatus(
  rows: OrderRow[],
  pickupRecords: PickupRecord[],
  filter: PickupStatusFilter
): OrderRow[] {
  if (filter === 'all') return rows;
  return rows.filter((row) => {
    const picked = findPickupForOrderRow(row, pickupRecords) !== null;
    return filter === 'picked_up' ? picked : !picked;
  });
}

export interface DataFilterCriteria {
  searchTerm: string;
  packer: string;
  dateFrom: string; // YYYY-MM-DD
  dateTo: string; // YYYY-MM-DD
  nomorResi: string;
  nomorOrder: string;
  sumber: 'all' | OrderSource;
  pickupStatus: PickupStatusFilter;
}

export const EMPTY_DATA_FILTER_CRITERIA: DataFilterCriteria = {
  searchTerm: '',
  packer: '',
  dateFrom: '',
  dateTo: '',
  nomorResi: '',
  nomorOrder: '',
  sumber: 'all',
  pickupStatus: 'all',
};

/**
 * Filter multi-kriteria untuk tab Data: menggabungkan pencarian teks bebas,
 * status pickup, nama packer, tanggal tunggal/rentang, nomor resi, nomor order, dan sumber.
 */
export function filterOrderRowsAdvanced(
  rows: OrderRow[],
  pickupRecords: PickupRecord[],
  criteria: DataFilterCriteria
): OrderRow[] {
  const q = (criteria.searchTerm || '').trim().toLowerCase();
  const packerFilter = (criteria.packer || '').trim().toLowerCase();
  const dateFrom = (criteria.dateFrom || '').trim();
  const dateTo = (criteria.dateTo || '').trim();
  const resiFilter = (criteria.nomorResi || '').trim().toLowerCase();
  const orderFilter = (criteria.nomorOrder || '').trim().toLowerCase();
  const sumberFilter = criteria.sumber || 'all';
  const pickupStatus = criteria.pickupStatus || 'all';

  return (rows || []).filter((row) => {
    const pickup = findPickupForOrderRow(row, pickupRecords);
    const isPicked = pickup !== null;
    if (pickupStatus === 'picked_up' && !isPicked) return false;
    if (pickupStatus === 'not_picked_up' && isPicked) return false;

    const rowSource = resolveOrderRowSource(row);
    if (sumberFilter !== 'all' && rowSource !== sumberFilter) return false;

    if (packerFilter) {
      const rowPacker = String(row.namaPacker || '').trim().toLowerCase();
      if (rowPacker !== packerFilter) return false;
    }

    if (dateFrom || dateTo) {
      const rowYmd = normalizeDateToYMD(row.tanggalPacking || '');
      if (!rowYmd) return false;
      if (dateFrom && dateTo) {
        const minDate = dateFrom <= dateTo ? dateFrom : dateTo;
        const maxDate = dateFrom <= dateTo ? dateTo : dateFrom;
        if (rowYmd < minDate || rowYmd > maxDate) return false;
      } else if (dateFrom) {
        if (rowYmd < dateFrom) return false;
      } else if (dateTo) {
        if (rowYmd > dateTo) return false;
      }
    }

    if (resiFilter) {
      if (!String(row.nomorResi || '').toLowerCase().includes(resiFilter)) {
        return false;
      }
    }

    if (orderFilter) {
      if (!String(row.nomorOrder || '').toLowerCase().includes(orderFilter)) {
        return false;
      }
    }

    if (q) {
      const pickupStatusLabel = isPicked
        ? 'sudah di-pickup'
        : 'belum di-pickup';
      const formattedDate = formatDateStringToDDMMYYYY(row.tanggalPacking);
      const formattedJam = formatTimeStringToHHMM(row.jamPacking);
      const courierInfo = detectResiCourierInfo(row.nomorResi, row.nomorOrder);
      const effectiveJenis =
        pickup?.jenisPickup ||
        detectPickupPackageJenis(row.nomorResi, { canonicalOrder: row.nomorOrder });
      const pickupJenisDisplay = formatPickupJenisLabel(
        pickup?.nomorResi || row.nomorResi,
        pickup?.nomorOrder || row.nomorOrder,
        effectiveJenis
      ).toLowerCase();
      const pickupJenisSheetDisplay = formatPickupJenisForSheet(
        pickup?.nomorResi || row.nomorResi,
        pickup?.nomorOrder || row.nomorOrder,
        effectiveJenis
      ).toLowerCase();
      const matchesQuery =
        (row.nomorOrder || '').toLowerCase().includes(q) ||
        (row.nomorResi || '').toLowerCase().includes(q) ||
        (row.namaPacker || '').toLowerCase().includes(q) ||
        (row.product || '').toLowerCase().includes(q) ||
        (row.tanggalPacking || '').toLowerCase().includes(q) ||
        formattedDate.toLowerCase().includes(q) ||
        formattedJam.toLowerCase().includes(q) ||
        (row.perangkat || '').toLowerCase().includes(q) ||
        rowSource.toLowerCase().includes(q) ||
        pickupStatusLabel.includes(q) ||
        (pickup?.waktuPickup || '').toLowerCase().includes(q) ||
        (pickup?.jenisPickup || '').toLowerCase().includes(q) ||
        pickupJenisDisplay.includes(q) ||
        pickupJenisSheetDisplay.includes(q) ||
        (courierInfo?.courierName || '').toLowerCase().includes(q) ||
        (courierInfo?.serviceType || '').toLowerCase().includes(q) ||
        (courierInfo?.badgeLabel || '').toLowerCase().includes(q) ||
        (courierInfo?.sheetJenisLabel || '').toLowerCase().includes(q);
      if (!matchesQuery) return false;
    }

    return true;
  });
}

/**
 * Kunci stabil per baris Data Packing untuk identifikasi baris baru / pembaruan realtime.
 */
export function getOrderRowStableKey(
  row: Pick<
    OrderRow,
    'nomorOrder' | 'nomorResi' | 'tanggalPacking' | 'jamPacking'
  >
): string {
  const ord = String(row.nomorOrder || '').trim().toLowerCase();
  const resi = String(row.nomorResi || '').trim().toLowerCase();
  if (ord || resi) {
    return `${ord}|${resi}`;
  }
  const tgl = String(row.tanggalPacking || '').trim().toLowerCase();
  const jam = String(row.jamPacking || '').trim().toLowerCase();
  return `row:${tgl}|${jam}`;
}

/**
 * Membandingkan snapshot Data Packing & Pickup sebelumnya dengan snapshot realtime terbaru.
 * Mengembalikan daftar kunci baris yang baru masuk atau status pickup-nya baru berubah,
 * agar tabel Data dapat menyorot baris tersebut secara singkat.
 */
export function findRealtimeChangedOrderKeys(
  prevRows: OrderRow[],
  nextRows: OrderRow[],
  prevPickups: PickupRecord[],
  nextPickups: PickupRecord[]
): string[] {
  if (!Array.isArray(nextRows) || nextRows.length === 0) return [];
  if (!Array.isArray(prevRows) || prevRows.length === 0) return [];

  const prevRowKeys = new Set(prevRows.map((r) => getOrderRowStableKey(r)));
  const prevPickedKeys = new Set<string>();
  for (const r of prevRows) {
    if (findPickupForOrderRow(r, prevPickups)) {
      prevPickedKeys.add(getOrderRowStableKey(r));
    }
  }

  const changed: string[] = [];
  for (const row of nextRows) {
    const key = getOrderRowStableKey(row);
    const isBrandNewRow = !prevRowKeys.has(key);
    const isNewlyPickedUp =
      !isBrandNewRow &&
      !prevPickedKeys.has(key) &&
      findPickupForOrderRow(row, nextPickups) !== null;

    if (isBrandNewRow || isNewlyPickedUp) {
      changed.push(key);
    }
  }
  return changed;
}

/**
 * Mengembalikan daftar ID pickup baru dari snapshot realtime terbaru dibandingkan snapshot sebelumnya,
 * agar kartu baru di "List pickup berhasil" dapat disorot singkat.
 */
export function findRealtimeNewPickupIds(
  prevPickups: PickupRecord[],
  nextPickups: PickupRecord[],
  allowFromEmpty = false
): string[] {
  if (!Array.isArray(nextPickups) || nextPickups.length === 0) return [];
  if (!Array.isArray(prevPickups)) return [];
  if (!allowFromEmpty && prevPickups.length === 0) return [];

  const prevIds = new Set(prevPickups.map((p) => p.id));
  const added: string[] = [];
  for (const item of nextPickups) {
    if (item.id && !prevIds.has(item.id)) {
      added.push(item.id);
    }
  }
  return added;
}

/**
 * Mengecek apakah URL video dapat langsung diputar di elemen <video> dalam aplikasi
 * (mis. blob:, data:video, /uploads/..., atau file .webm/.mp4/.mov/.m4v/.ogg).
 */
export function isDirectPlayableVideoUrl(rawUrl?: string): boolean {
  const url = String(rawUrl || '').trim();
  if (!url) return false;
  if (
    url.startsWith('blob:') ||
    url.startsWith('data:video') ||
    url.startsWith('/uploads/')
  ) {
    return true;
  }
  const cleanPath = url.split(/[?#]/)[0].toLowerCase();
  return /\.(webm|mp4|mov|m4v|ogg)$/.test(cleanPath);
}

/**
 * Daftar akun bawaan yang sudah ada sebelumnya: dianggap sudah menyelesaikan panduan awal
 * sehingga tur interaktif TIDAK pernah muncul untuk akun-akun ini.
 */
export const PRE_EXISTING_ONBOARDED_ACCOUNTS: readonly string[] = [
  'andi',
  'budi',
  'dewi',
  'rizky',
  'siti',
  'hendra',
];

const PRE_EXISTING_ONBOARDED_SET = new Set(PRE_EXISTING_ONBOARDED_ACCOUNTS);

export function isPreExistingOnboardedAccount(name?: string | null): boolean {
  const key = String(name || '').trim().toLowerCase();
  return Boolean(key && PRE_EXISTING_ONBOARDED_SET.has(key));
}

/**
 * Menentukan apakah tur interaktif panduan awal harus muncul otomatis.
 * Hanya muncul untuk username BARU yang belum menyelesaikan/melewati tur di database maupun cache lokal.
 */
export function shouldShowOnboardingTour(
  accountName: string | null | undefined,
  serverCompleted: boolean,
  localCompleted: boolean
): boolean {
  const clean = String(accountName || '').trim();
  if (!clean) return false;
  if (isPreExistingOnboardedAccount(clean)) return false;
  return !serverCompleted && !localCompleted;
}

export interface ActiveScanIdentifierDisplay {
  label: 'Nomor Order' | 'Nomor Resi';
  value: string;
  colorTone: 'order' | 'resi';
}

/**
 * Memilih satu nomor utama yang terisi ('Nomor Resi' atau 'Nomor Order') untuk ditampilkan pada kartu overlay rekaman
 * agar langsung menampilkan jenis sesuai hasil baca scanner tanpa label generik "Kode".
 */
export function getPrimaryRecordingIdentifier(input: {
  nomorOrder?: string | null;
  nomorResi?: string | null;
  scannedCode?: string | null;
  polaRows?: PolaNomorRow[];
}): ActiveScanIdentifierDisplay | null {
  const clean = (val?: string | null): string => {
    const s = String(val || '').trim();
    return s && s !== '-' ? s : '';
  };

  const order = clean(input.nomorOrder);
  const resi = clean(input.nomorResi);
  const scanned = clean(input.scannedCode);

  if (resi && !order) {
    return { label: 'Nomor Resi', value: resi, colorTone: 'resi' };
  }
  if (order && !resi) {
    return { label: 'Nomor Order', value: order, colorTone: 'order' };
  }
  if (order && resi) {
    if (scanned && scanned.toLowerCase() === resi.toLowerCase()) {
      return { label: 'Nomor Resi', value: resi, colorTone: 'resi' };
    }
    return { label: 'Nomor Order', value: order, colorTone: 'order' };
  }
  if (scanned) {
    const detected = detectNumberTypeByPola(
      scanned,
      sanitizePolaNomorRows(input.polaRows)
    );
    if (detected === 'nomorOrder') {
      return { label: 'Nomor Order', value: scanned, colorTone: 'order' };
    }
    if (detected === 'nomorResi') {
      return { label: 'Nomor Resi', value: scanned, colorTone: 'resi' };
    }
    if (/^\d{10,}$/.test(scanned)) {
      return { label: 'Nomor Order', value: scanned, colorTone: 'order' };
    }
    return { label: 'Nomor Resi', value: scanned, colorTone: 'resi' };
  }
  return null;
}

// [AKHIR BAGIAN YANG DIGANTI DI src/utils/packingLogic.ts: Dua Jalur Pickup (Jalur A Reguler Tanpa Video & Jalur B Instant Dengan Video + STOP Manual)]
// ============================================================================





