import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_POLA_NOMOR_ROWS,
  SHEET_COLUMNS_DATA_PACKING,
  SHEET_COLUMNS_DAFTAR_PERANGKAT,
  PolaNomorRow,
  OrderRow,
  MatchedOrder,
  RecordingRecord,
  detectNumberTypeByPola,
  evaluateNumberAgainstPola,
  parsePolaNomorTableByHeaders,
  matchOrderByBarcode,
  evaluateSecondScanWhileRecording,
  swapMatchedOrderType,
  swapRecordingRecordType,
  evaluateScanStartSafety,
  upsertDataPackingRowAfterUpload,
  formatDateStringToDDMMYYYY,
  validateUniqueName,
  validatePackerPin6Digits,
  generateRandomValidPin6Digits,
  getAvatarInitials,
  getConsistentAvatarColor,
  DAFTAR_PACKER_HEADERS_8_COLUMNS,
  resolveDaftarPackerHeaderMap,
  formatTimeStringToHHMM,
  sortOrderRowsByDateAndTime,
  parseDataPackingTableByHeaders,
  buildSuccessfulPackagesList,
  PICKUP_SCAN_COOLDOWN_SECONDS,
  PICKUP_INSTANT_MAX_DURATION_SECONDS,
  PICKUP_INSTANT_REMINDER_INTERVAL_SECONDS,
  PickupRecord,
  evaluatePickupScan,
  detectPickupFallbackCategory,
  detectPickupPackageJenis,
  buildPickupVideoFileName,
  buildInstantPickupRecord,
  getSuccessfulPickupsList,
  getTodaysPickupsList,
  findPickupForOrderRow,
  filterOrderRowsByPickupStatus,
  isWithinScanCooldown,
  detectOrderSource,
  resolveOrderRowSource,
  filterOrderRowsAdvanced,
  EMPTY_DATA_FILTER_CRITERIA,
  getOrderRowStableKey,
  findRealtimeChangedOrderKeys,
  findRealtimeNewPickupIds,
  isDirectPlayableVideoUrl,
  isPreExistingOnboardedAccount,
  shouldShowOnboardingTour,
  getPrimaryRecordingIdentifier,
} from './packingLogic';

describe('PackBukti - Ketentuan Label Shopee & Deteksi Otomatis Pola Nomor', () => {
  it('Kriteria 1, 2, 3, 4: Menguji semua contoh uji label Shopee reguler, Instant/Sameday, kurir lain, dan angka saja', () => {
    // 1. SPXID06445395235B (berakhir 1 huruf) -> menghasilkan Resi
    assert.equal(detectNumberTypeByPola('SPXID06445395235B'), 'nomorResi');
    // 2. SPXID049281726 -> menghasilkan Resi
    assert.equal(detectNumberTypeByPola('SPXID049281726'), 'nomorResi');
    // 3. JX5910284912 -> menghasilkan Resi
    assert.equal(detectNumberTypeByPola('JX5910284912'), 'nomorResi');
    // 4. GK-110492817 -> menghasilkan Resi
    assert.equal(detectNumberTypeByPola('GK-110492817'), 'nomorResi');
    // 5. 261119P2VNY3KV (Instant/Sameday Shopee) -> menghasilkan Order
    assert.equal(detectNumberTypeByPola('261119P2VNY3KV'), 'nomorOrder');
    // 6. 240812ABCDEF -> menghasilkan Order
    assert.equal(detectNumberTypeByPola('240812ABCDEF'), 'nomorOrder');
    // 7. 5779201844102918 (16 angka) -> menghasilkan tidak dikenal (unknown)
    assert.equal(detectNumberTypeByPola('5779201844102918'), 'unknown');

    // 8. Label TikTok Shop Sameday (Order ID 18 angka diawali 5):
    // - 587265943645882362 menghasilkan Order
    assert.equal(detectNumberTypeByPola('587265943645882362'), 'nomorOrder');
    // - 587246078883497576 menghasilkan Order
    assert.equal(detectNumberTypeByPola('587246078883497576'), 'nomorOrder');
    // - 18 angka tetapi tidak diawali 5 -> tidak dikenal
    assert.equal(detectNumberTypeByPola('487265943645882362'), 'unknown');
    // - 17 angka atau 19 angka diawali 5 -> tidak dikenal
    assert.equal(detectNumberTypeByPola('58726594364588236'), 'unknown');
    assert.equal(detectNumberTypeByPola('5872659436458823629'), 'unknown');

    // Tambahan: Resi diawali huruf lain (JP, JT, JNAP-, SCP-, ANTERAJA-) serta huruf besar/kecil & spasi di awal/akhir
    assert.equal(detectNumberTypeByPola('  spxid06445395235b  '), 'nomorResi');
    assert.equal(detectNumberTypeByPola('  261119p2vny3kv '), 'nomorOrder');
    assert.equal(detectNumberTypeByPola('  587265943645882362  '), 'nomorOrder');
    assert.equal(detectNumberTypeByPola('JP9988776655'), 'nomorResi');
    assert.equal(detectNumberTypeByPola('JT8827162514'), 'nomorResi');
    assert.equal(detectNumberTypeByPola('JNAP-99283711'), 'nomorResi');
    assert.equal(detectNumberTypeByPola('SCP-77162534'), 'nomorResi');
    assert.equal(detectNumberTypeByPola('ANTERAJA-554433'), 'nomorResi');
  });

  it('Kriteria 1 & 2: Scan label Instant/Sameday Shopee, TikTok Sameday, vs Reguler mengisi kolom yang benar dan mengosongkan kolom satunya ("")', () => {
    const emptyOrders: OrderRow[] = [];

    // Instant/Sameday Shopee: 261119P2VNY3KV -> Nomor Order terisi, Nomor Resi kosong
    const matchedInstant = matchOrderByBarcode('261119P2VNY3KV', emptyOrders);
    assert.equal(matchedInstant.nomorOrder, '261119P2VNY3KV');
    assert.equal(matchedInstant.nomorResi, '');
    assert.equal(matchedInstant.needsTypeSelection, false);
    assert.equal(matchedInstant.detectedType, 'nomorOrder');

    // TikTok Shop Sameday: 587265943645882362 & 587246078883497576 -> Nomor Order terisi persis, Nomor Resi kosong, tanpa dialog
    const matchedTikTok1 = matchOrderByBarcode('587265943645882362', emptyOrders);
    assert.equal(matchedTikTok1.nomorOrder, '587265943645882362');
    assert.equal(matchedTikTok1.nomorResi, '');
    assert.equal(matchedTikTok1.needsTypeSelection, false);
    assert.equal(matchedTikTok1.detectedType, 'nomorOrder');
    assert.equal(matchedTikTok1.scannedCode, '587265943645882362');

    const matchedTikTok2 = matchOrderByBarcode('587246078883497576', emptyOrders);
    assert.equal(matchedTikTok2.nomorOrder, '587246078883497576');
    assert.equal(matchedTikTok2.nomorResi, '');
    assert.equal(matchedTikTok2.needsTypeSelection, false);
    assert.equal(matchedTikTok2.detectedType, 'nomorOrder');
    assert.equal(matchedTikTok2.scannedCode, '587246078883497576');

    // Reguler Shopee: SPXID06445395235B -> Nomor Resi terisi, Nomor Order kosong
    const matchedReguler = matchOrderByBarcode(
      'SPXID06445395235B',
      emptyOrders
    );
    assert.equal(matchedReguler.nomorOrder, '');
    assert.equal(matchedReguler.nomorResi, 'SPXID06445395235B');
    assert.equal(matchedReguler.needsTypeSelection, false);
    assert.equal(matchedReguler.detectedType, 'nomorResi');
  });

  it('Kriteria 1 & 2: Setelah upload label Instant/Sameday Shopee & TikTok Sameday, baris Data Packing hanya berisi kolom Nomor Order (kolom Nomor Resi kosong "") dan Jam Packing sesuai waktu scan mulai rekam', () => {
    const initialRows: OrderRow[] = [];
    const recOnlyOrder: RecordingRecord = {
      id: 'rec-instant-1',
      tanggal: '2026-11-19',
      tanggalPackingStarted: '19/11/2026',
      jamPackingStarted: '09:00',
      jamMulai: '09:00:00',
      jamSelesai: '09:00:15',
      durasiDetik: 15,
      durasiFormatted: '00:15',
      namaPacker: 'Budi',
      nomorOrder: '261119P2VNY3KV',
      nomorResi: '',
      scannedCode: '261119P2VNY3KV',
      uploadStatus: 'uploaded',
      awaitingTypeSelection: false,
      driveFileUrl: 'https://drive.google.com/file/d/vid1/view',
      driveFolderPath: '/Rekaman_Packing_ECommerce/2026-11-19/Budi/',
      fileName: '20261119_090000_261119P2VNY3KV_TANPA-RESI.webm',
      perangkat: 'HP-Gudang-01',
      version: 1,
      isManualInput: true,
      retryCount: 0,
    };

    const afterOrderUpload = upsertDataPackingRowAfterUpload(
      initialRows,
      recOnlyOrder
    );
    assert.equal(afterOrderUpload.length, 1);
    assert.equal(afterOrderUpload[0].nomorOrder, '261119P2VNY3KV');
    assert.equal(afterOrderUpload[0].nomorResi, '');
    assert.equal(afterOrderUpload[0].namaPacker, 'Budi');
    assert.equal(afterOrderUpload[0].jamPacking, '09:00');
    assert.equal(afterOrderUpload[0].perangkat, 'HP-Gudang-01');
    assert.equal(
      formatDateStringToDDMMYYYY(afterOrderUpload[0].tanggalPacking),
      '19/11/2026'
    );

    // Uji upload TikTok Shop Sameday dari antrean tertunda: Jam Packing tetap memakai waktu saat scan dimulai (09:05), bukan waktu selesai upload
    const recTikTokOrder: RecordingRecord = {
      ...recOnlyOrder,
      id: 'rec-tiktok-1',
      jamPackingStarted: '09:05',
      jamMulai: '09:05:12',
      jamSelesai: '09:06:00',
      nomorOrder: '587265943645882362',
      nomorResi: '',
      scannedCode: '587265943645882362',
      driveFileUrl: 'https://drive.google.com/file/d/vid-tiktok-1/view',
      fileName: '20261119_090512_587265943645882362_TANPA-RESI.webm',
    };
    const afterTikTokUpload = upsertDataPackingRowAfterUpload(
      afterOrderUpload,
      recTikTokOrder
    );
    assert.equal(afterTikTokUpload.length, 2);
    const tikTokRow = afterTikTokUpload.find(
      (r) => r.nomorOrder === '587265943645882362'
    );
    assert.ok(tikTokRow);
    assert.equal(tikTokRow.nomorOrder, '587265943645882362');
    assert.equal(tikTokRow.nomorResi, '');
    assert.equal(tikTokRow.namaPacker, 'Budi');
    assert.equal(tikTokRow.jamPacking, '09:05');
    assert.equal(tikTokRow.linkVideo, 'https://drive.google.com/file/d/vid-tiktok-1/view');
  });

  it('Kriteria 3: Nomor 16 angka (5779201844102918) menghasilkan tidak dikenal (memunculkan pilihan jenis tanpa menahan rekaman)', () => {
    const emptyOrders: OrderRow[] = [];
    const unknownDigit = matchOrderByBarcode('5779201844102918', emptyOrders);
    assert.equal(unknownDigit.needsTypeSelection, true);
    assert.equal(unknownDigit.detectedType, 'unknown');
    assert.equal(unknownDigit.nomorOrder, '');
    assert.equal(unknownDigit.nomorResi, '');
  });

  it('Scan kode kedua berbeda jenis melengkapi kolom kosong; scan kode sama berarti STOP; scan jenis sama ditolak dengan peringatan', () => {
    const emptyOrders: OrderRow[] = [];
    const firstScanResi = matchOrderByBarcode('SPXID06445395235B', emptyOrders);
    assert.equal(firstScanResi.nomorOrder, '');
    assert.equal(firstScanResi.nomorResi, 'SPXID06445395235B');

    // Scan nomor lain yang jenisnya SAMA (Resi lain) saat sedang merekam -> muncul peringatan & diabaikan
    const sameTypeEval = evaluateSecondScanWhileRecording(
      'GK-110492817',
      firstScanResi,
      emptyOrders
    );
    assert.equal(sameTypeEval.outcome, 'reject_same_type_or_busy');
    if (sameTypeEval.outcome === 'reject_same_type_or_busy') {
      assert.equal(
        sameTypeEval.warningMessage,
        'Sedang merekam SPXID06445395235B, selesaikan dulu'
      );
    }

    // Scan kode kedua yang BERBEDA jenis (Order Shopee: 261119P2VNY3KV) saat merekam -> melengkapi kolom Nomor Order
    const diffTypeEval = evaluateSecondScanWhileRecording(
      '261119P2VNY3KV',
      firstScanResi,
      emptyOrders
    );
    assert.equal(diffTypeEval.outcome, 'complete_second_number');
    if (diffTypeEval.outcome === 'complete_second_number') {
      assert.equal(diffTypeEval.updatedOrder.nomorOrder, '261119P2VNY3KV');
      assert.equal(diffTypeEval.updatedOrder.nomorResi, 'SPXID06445395235B');

      // Scan kode yang sama dengan scan pertama -> rekaman berhenti
      const stopEval1 = evaluateSecondScanWhileRecording(
        'SPXID06445395235B',
        diffTypeEval.updatedOrder,
        emptyOrders
      );
      assert.equal(stopEval1.outcome, 'stop_recording');
    }
  });

  it('Nomor yang cocok dengan pola Order dan Resi sekaligus tetap diperlakukan sebagai tidak dikenal', () => {
    const ambiguousPola: PolaNomorRow[] = [
      ...DEFAULT_POLA_NOMOR_ROWS,
      {
        jenis: 'Order',
        namaPola: 'Pola Bentrok Order',
        awalan: 'AMB-',
        panjang: '10',
        format: '^AMB-\\d{6}$',
        aktif: 'Ya',
      },
      {
        jenis: 'Resi',
        namaPola: 'Pola Bentrok Resi',
        awalan: 'AMB-',
        panjang: '10',
        format: '^AMB-\\d{6}$',
        aktif: 'Ya',
      },
    ];

    const evalAmbiguous = evaluateNumberAgainstPola(
      'AMB-123456',
      ambiguousPola
    );
    assert.equal(evalAmbiguous.detectedType, 'unknown');
  });

  it('Tombol "Tukar jenis" dan prioritas baris yang sudah ada di Data Packing berjalan baik', () => {
    const active = matchOrderByBarcode('261119P2VNY3KV', []);
    const swappedActive = swapMatchedOrderType(active);
    assert.equal(swappedActive.nomorOrder, '');
    assert.equal(swappedActive.nomorResi, '261119P2VNY3KV');

    const pendingRec: RecordingRecord = {
      id: 'rec-swap',
      tanggal: '2026-11-19',
      tanggalPackingStarted: '19/11/2026',
      jamMulai: '10:00:00',
      jamSelesai: '10:00:10',
      durasiDetik: 10,
      durasiFormatted: '00:10',
      namaPacker: 'Budi',
      nomorOrder: '',
      nomorResi: 'SPXID06445395235B',
      scannedCode: 'SPXID06445395235B',
      uploadStatus: 'pending',
      awaitingTypeSelection: false,
      driveFileUrl: '',
      driveFolderPath: '/Rekaman/2026-11-19/Budi/',
      fileName: 'video.webm',
      perangkat: 'HP-Gudang-01',
      version: 1,
      isManualInput: true,
      retryCount: 0,
    };

    const swappedRec = swapRecordingRecordType(pendingRec);
    assert.equal(swappedRec.nomorOrder, 'SPXID06445395235B');
    assert.equal(swappedRec.nomorResi, '');

    const tableFromSheet = [
      ['Jenis', 'Nama Pola', 'Awalan', 'Panjang', 'Format', 'Aktif'],
      ['Order', 'Order Khusus 16 Digit', '5779', '16', '^5779\\d{12}$', 'Ya'],
    ];
    const parsedPola = parsePolaNomorTableByHeaders(tableFromSheet);
    assert.equal(
      detectNumberTypeByPola('5779201844102918', parsedPola),
      'nomorOrder'
    );

    const existingRows: OrderRow[] = [
      {
        nomorOrder: '240812ABCDEF',
        nomorResi: 'SPXID049281726',
        namaPacker: 'Budi',
        tanggalPacking: '18/11/2026',
        linkVideo: 'https://drive.google.com/file/d/old1/view',
      },
    ];
    const safety = evaluateScanStartSafety(
      'SPXID049281726',
      existingRows,
      [],
      DEFAULT_POLA_NOMOR_ROWS
    );
    assert.equal(safety.warningType, 'ALREADY_RECORDED');
  });

  it('Validasi Nama Perangkat & Anggota (2-30 karakter, anti-duplikat case-insensitive), PIN 6 Digit, Avatar Inisial/Warna, Daftar Packer 8 Kolom, & Data Packing 7 Kolom (Jam Packing)', () => {
    // Validasi nama perangkat
    assert.equal(
      validateUniqueName('A', ['HP-Gudang-01'], 'perangkat').valid,
      false
    );
    assert.equal(
      validateUniqueName('  hp-gudang-01 ', ['HP-Gudang-01'], 'perangkat')
        .valid,
      false
    );
    const validDev = validateUniqueName(
      '  HP-Gudang-02  ',
      ['HP-Gudang-01'],
      'perangkat'
    );
    assert.equal(validDev.valid, true);
    assert.equal(validDev.cleanedName, 'HP-Gudang-02');

    // Validasi PIN 6 digit
    assert.equal(validatePackerPin6Digits('12345').valid, false);
    assert.equal(validatePackerPin6Digits('000000').valid, false);
    assert.equal(validatePackerPin6Digits('999999').valid, false);
    assert.equal(validatePackerPin6Digits('123456').valid, false);
    assert.equal(validatePackerPin6Digits('654321').valid, false);
    assert.equal(validatePackerPin6Digits('012345').valid, false);

    // PIN diawali 0 (bukan berurutan) valid dan 0 di depan terjaga
    const pinWithLeadingZero = validatePackerPin6Digits('058291');
    assert.equal(pinWithLeadingZero.valid, true);
    assert.equal(pinWithLeadingZero.cleanedPin, '058291');

    // Generator acak selalu menghasilkan PIN 6 digit yang lolos validasi
    for (let i = 0; i < 15; i++) {
      const randPin = generateRandomValidPin6Digits();
      assert.equal(validatePackerPin6Digits(randPin).valid, true);
    }

    // Struktur kolom Data Packing (9 kolom: termasuk Product & Ceklis Produk), Daftar Perangkat (3 kolom), & Daftar Packer (8 kolom)
    assert.equal(SHEET_COLUMNS_DATA_PACKING.length, 9);
    assert.equal(SHEET_COLUMNS_DATA_PACKING[3], 'Tanggal Packing');
    assert.equal(SHEET_COLUMNS_DATA_PACKING[4], 'Jam Packing');
    assert.equal(SHEET_COLUMNS_DATA_PACKING[5], 'Link Video');
    assert.equal(SHEET_COLUMNS_DATA_PACKING[6], 'Perangkat');
    assert.equal(SHEET_COLUMNS_DATA_PACKING[7], 'Product');
    assert.equal(SHEET_COLUMNS_DATA_PACKING[8], 'Ceklis Produk');
    assert.equal(SHEET_COLUMNS_DAFTAR_PERANGKAT.length, 3);
    assert.equal(DAFTAR_PACKER_HEADERS_8_COLUMNS.length, 8);
    assert.equal(DAFTAR_PACKER_HEADERS_8_COLUMNS[7], 'Foto Profil');

    const packerMap = resolveDaftarPackerHeaderMap([
      ...DAFTAR_PACKER_HEADERS_8_COLUMNS,
    ]);
    assert.equal(packerMap.fotoProfilIdx, 7);

    // Avatar inisial (1-2 huruf) & warna konsisten per orang
    assert.equal(getAvatarInitials('Andi'), 'AN');
    assert.equal(getAvatarInitials('A'), 'A');
    assert.equal(getAvatarInitials('Budi Santoso'), 'BS');
    assert.equal(
      getConsistentAvatarColor('Andi'),
      getConsistentAvatarColor('  andi  ')
    );
    assert.notEqual(
      getConsistentAvatarColor('Andi'),
      getConsistentAvatarColor('Budi')
    );
  });

  it('Pembacaan Data Packing Berdasarkan Nama Header (6 Kolom Lama vs 7 Kolom Baru) & Pengurutan "Terbaru di Atas" Berdasarkan Tanggal dan Jam Packing', () => {
    assert.equal(formatTimeStringToHHMM('9:05'), '09:05');
    assert.equal(formatTimeStringToHHMM('14:30:59'), '14:30');
    assert.equal(formatTimeStringToHHMM(''), '');
    assert.equal(formatTimeStringToHHMM('-'), '');

    // 1. Sheet lama 6 kolom (tanpa Jam Packing) -> jamPacking dibiarkan kosong ("") dan Link Video / Perangkat tetap terbaca berdasarkan nama header
    const old6ColTable = [
      ['Nomor Order', 'Nomor Resi', 'Nama Packer', 'Tanggal Packing', 'Link Video', 'Perangkat'],
      ['240812OLD01', 'SPXID049281726', 'Budi', '19/11/2026', 'https://drive.google.com/old1', 'HP-Gudang-01'],
    ];
    const parsedOld = parseDataPackingTableByHeaders(old6ColTable);
    assert.equal(parsedOld.length, 1);
    assert.equal(parsedOld[0].nomorOrder, '240812OLD01');
    assert.equal(parsedOld[0].jamPacking, '');
    assert.equal(parsedOld[0].linkVideo, 'https://drive.google.com/old1');
    assert.equal(parsedOld[0].perangkat, 'HP-Gudang-01');

    // 2. Sheet 7 kolom lama + Sheet 9 kolom baru (dengan Product & Ceklis Produk)
    const new9ColTable = [
      ['Nomor Order', 'Nomor Resi', 'Nama Packer', 'Tanggal Packing', 'Jam Packing', 'Link Video', 'Perangkat', 'Product', 'Ceklis Produk'],
      ['587265943645882362', 'SPXID06445395235B', 'Siti', '20/11/2026', '14:25', 'https://drive.google.com/new1', 'HP-Gudang-01', 'Gena Pants (Hitam) ×1', '✓ Sesuai'],
    ];
    const parsedNew = parseDataPackingTableByHeaders(new9ColTable);
    assert.equal(parsedNew.length, 1);
    assert.equal(parsedNew[0].nomorOrder, '587265943645882362');
    assert.equal(parsedNew[0].nomorResi, 'SPXID06445395235B');
    assert.equal(parsedNew[0].tanggalPacking, '20/11/2026');
    assert.equal(parsedNew[0].jamPacking, '14:25');
    assert.equal(parsedNew[0].linkVideo, 'https://drive.google.com/new1');
    assert.equal(parsedNew[0].perangkat, 'HP-Gudang-01');
    assert.equal(parsedNew[0].product, 'Gena Pants (Hitam) ×1');
    assert.equal(parsedNew[0].ceklisProduk, '✓ Sesuai');

    // 3. Pengurutan "Terbaru di Atas":
    // - Mengurutkan berdasarkan tanggal DAN jam (terbaru di atas).
    // - Catatan lama yang tidak punya jam (jamPacking = "") diurutkan SETELAH catatan yang punya jam pada tanggal yang sama.
    const mixedRows: OrderRow[] = [
      {
        nomorOrder: 'ORD-19-PAGI',
        nomorResi: 'RESI-1',
        namaPacker: 'Budi',
        tanggalPacking: '19/11/2026',
        jamPacking: '08:30',
      },
      {
        nomorOrder: 'ORD-20-TANPA-JAM',
        nomorResi: 'RESI-2',
        namaPacker: 'Budi',
        tanggalPacking: '20/11/2026',
        jamPacking: '',
      },
      {
        nomorOrder: 'ORD-20-PAGI',
        nomorResi: 'RESI-3',
        namaPacker: 'Siti',
        tanggalPacking: '20/11/2026',
        jamPacking: '09:10',
      },
      {
        nomorOrder: 'ORD-20-SIANG',
        nomorResi: 'RESI-4',
        namaPacker: 'Andi',
        tanggalPacking: '20/11/2026',
        jamPacking: '14:45',
      },
    ];

    const sortedNewest = sortOrderRowsByDateAndTime(mixedRows, true);
    assert.deepEqual(
      sortedNewest.map((r) => r.nomorOrder),
      [
        'ORD-20-SIANG', // 20/11/2026 14:45
        'ORD-20-PAGI', // 20/11/2026 09:10
        'ORD-20-TANPA-JAM', // 20/11/2026 tanpa jam (setelah yang punya jam di tanggal yang sama)
        'ORD-19-PAGI', // 19/11/2026 08:30
      ]
    );

    const originalOrder = sortOrderRowsByDateAndTime(mixedRows, false);
    assert.deepEqual(
      originalOrder.map((r) => r.nomorOrder),
      ['ORD-19-PAGI', 'ORD-20-TANPA-JAM', 'ORD-20-PAGI', 'ORD-20-SIANG']
    );
  });

  it('Peringatan Scan Ganda (Banner ~4 Detik Tanpa Tombol), Redam 10 Detik, & Perekaman Ulang oleh Admin (Mengosongkan 4 Kolom di Data Packing)', async () => {
    const {
      DUPLICATE_SCAN_BANNER_DURATION_MS,
      DUPLICATE_SCAN_SUPPRESS_SECONDS,
      isWithinDuplicateScanCooldown,
      isWithinScanCooldown,
      enrichOrderRowsWithRecordings,
    } = await import('./packingLogic');

    assert.equal(DUPLICATE_SCAN_BANNER_DURATION_MS, 4000);
    assert.equal(DUPLICATE_SCAN_SUPPRESS_SECONDS, 10);

    // 1. Baris dianggap "sudah direkam" jika kolom Link Video-nya terisi
    const rowsWithRecorded: OrderRow[] = [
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
        nomorOrder: '261119P2VNY3KV',
        nomorResi: '',
        namaPacker: 'Siti',
        tanggalPacking: '19/11/2026',
        jamPacking: '',
        linkVideo: 'https://drive.google.com/file/d/1InstantOnlyOrder/view',
        perangkat: 'HP-Gudang-01',
      },
    ];

    // Scan nomor resi yang sudah direkam -> ALREADY_RECORDED dengan data akurat (termasuk jamPacking)
    const evalResi = evaluateScanStartSafety('SPXID049281726', rowsWithRecorded, []);
    assert.equal(evalResi.warningType, 'ALREADY_RECORDED');
    assert.ok(evalResi.alreadyRecordedInfo);
    assert.equal(evalResi.alreadyRecordedInfo.nomorOrder, '240812ABCDEF');
    assert.equal(evalResi.alreadyRecordedInfo.nomorResi, 'SPXID049281726');
    assert.equal(evalResi.alreadyRecordedInfo.namaPacker, 'Budi');
    assert.equal(evalResi.alreadyRecordedInfo.tanggalPacking, '12/08/2025');
    assert.equal(evalResi.alreadyRecordedInfo.jamPacking, '09:15');

    // Scan nomor order Instant/Sameday yang sudah direkam (tanpa resi) -> Nomor Resi menampilkan "-"
    const evalInstantOrder = evaluateScanStartSafety(
      '261119P2VNY3KV',
      rowsWithRecorded,
      []
    );
    assert.equal(evalInstantOrder.warningType, 'ALREADY_RECORDED');
    assert.ok(evalInstantOrder.alreadyRecordedInfo);
    assert.equal(evalInstantOrder.alreadyRecordedInfo.nomorOrder, '261119P2VNY3KV');
    assert.equal(evalInstantOrder.alreadyRecordedInfo.nomorResi, '-');
    assert.equal(evalInstantOrder.alreadyRecordedInfo.namaPacker, 'Siti');
    assert.equal(evalInstantOrder.alreadyRecordedInfo.tanggalPacking, '19/11/2026');
    assert.equal(evalInstantOrder.alreadyRecordedInfo.jamPacking, '');

    // 2. Redam 10 detik untuk nomor yang sama agar banner tidak berkedip berulang
    const cooldownMap: Record<string, number> = {
      spxid049281726: 100_000,
    };
    // Pada detik ke-2 (102_000 ms) dan ke-9 (109_000 ms) -> masih diredam (true)
    assert.equal(
      isWithinDuplicateScanCooldown('SPXID049281726', cooldownMap, 102_000, 10),
      true
    );
    assert.equal(
      isWithinDuplicateScanCooldown('spxid049281726', cooldownMap, 109_500, 10),
      true
    );
    // Kode lain pada saat yang sama -> TIDAK diredam (false), langsung diproses!
    assert.equal(
      isWithinDuplicateScanCooldown('261119P2VNY3KV', cooldownMap, 101_500, 10),
      false
    );
    // Setelah 10 detik (110_001 ms) -> tidak lagi diredam (false)
    assert.equal(
      isWithinDuplicateScanCooldown('SPXID049281726', cooldownMap, 110_001, 10),
      false
    );

    // 3. Jeda 3 detik setelah scan stop: nomor yang sama tidak memicu peringatan dalam 3 detik setelah stop
    const stopScanEntry = { code: '240812ABCDEF', timestamp: 200_000 };
    assert.equal(
      isWithinScanCooldown('240812ABCDEF', stopScanEntry, 201_500, 3),
      true
    );
    assert.equal(
      isWithinScanCooldown('240812ABCDEF', stopScanEntry, 203_100, 3),
      false
    );

    // 4. Perekaman ulang oleh Admin:
    // Admin mengosongkan kolom Nama Packer, Tanggal Packing, Jam Packing, dan Link Video pada baris paket itu di tab "Data Packing".
    // Walaupun masih ada riwayat rekaman lokal lama di memori, baris tersebut diperlakukan sebagai BELUM DIREKAM (warningType === 'NONE')
    // dan dapat discan kembali untuk mengisi baris yang sama!
    const oldLocalRecording: RecordingRecord = {
      id: 'rec-old-1',
      tanggal: '2025-08-12',
      tanggalPackingStarted: '12/08/2025',
      jamPackingStarted: '09:15',
      jamMulai: '09:15:00',
      jamSelesai: '09:15:20',
      durasiDetik: 20,
      durasiFormatted: '00:20',
      namaPacker: 'Budi',
      nomorOrder: '240812ABCDEF',
      nomorResi: 'SPXID049281726',
      scannedCode: 'SPXID049281726',
      uploadStatus: 'uploaded',
      driveFileUrl: 'https://drive.google.com/file/d/1PackBuktiSampleVideo01/view',
      driveFolderPath: '/Rekaman/2025-08-12/Budi/',
      fileName: 'old.webm',
      perangkat: 'HP-Gudang-01',
      version: 1,
      isManualInput: false,
      retryCount: 0,
    };

    const rowsClearedByAdmin: OrderRow[] = [
      {
        nomorOrder: '240812ABCDEF',
        nomorResi: 'SPXID049281726',
        namaPacker: '',
        tanggalPacking: '',
        jamPacking: '',
        linkVideo: '',
        perangkat: 'HP-Gudang-01',
      },
    ];

    // enrichOrderRowsWithRecordings tidak boleh menimpa kembali baris yang sudah dikosongkan Admin
    const enrichedAfterClear = enrichOrderRowsWithRecordings(rowsClearedByAdmin, [
      oldLocalRecording,
    ]);
    assert.equal(enrichedAfterClear[0].linkVideo, '');
    assert.equal(enrichedAfterClear[0].namaPacker, '');

    // Saat discan kembali, paket diperlakukan sebagai belum direkam (NONE)
    const evalAfterAdminClear = evaluateScanStartSafety(
      'SPXID049281726',
      enrichedAfterClear,
      [oldLocalRecording]
    );
    assert.equal(evalAfterAdminClear.warningType, 'NONE');
    assert.equal(evalAfterAdminClear.matchedOrder.nomorOrder, '240812ABCDEF');
    assert.equal(evalAfterAdminClear.matchedOrder.nomorResi, 'SPXID049281726');

    // Saat rekaman baru selesai diunggah, mengisi baris yang sama (tidak menambah baris duplikat)
    const newRecordingForClearedRow: RecordingRecord = {
      ...oldLocalRecording,
      id: 'rec-new-2',
      tanggal: '2026-11-20',
      tanggalPackingStarted: '20/11/2026',
      jamPackingStarted: '11:30',
      namaPacker: 'Dewi',
      driveFileUrl: 'https://drive.google.com/file/d/1PackBuktiNewVideo02/view',
    };
    const rowsAfterReRecord = upsertDataPackingRowAfterUpload(
      enrichedAfterClear,
      newRecordingForClearedRow
    );
    assert.equal(rowsAfterReRecord.length, 1);
    assert.equal(rowsAfterReRecord[0].nomorOrder, '240812ABCDEF');
    assert.equal(rowsAfterReRecord[0].nomorResi, 'SPXID049281726');
    assert.equal(rowsAfterReRecord[0].namaPacker, 'Dewi');
    assert.equal(rowsAfterReRecord[0].tanggalPacking, '20/11/2026');
    assert.equal(rowsAfterReRecord[0].jamPacking, '11:30');
    assert.equal(
      rowsAfterReRecord[0].linkVideo,
      'https://drive.google.com/file/d/1PackBuktiNewVideo02/view'
    );
  });

  it('Dukungan iPhone (Safari & Layar Utama PWA): Deteksi Format BarcodeDetector, Stabilisasi 2x Baca Berturut-turut, Prioritas MP4/WebM, Panduan Izin Kamera & In-App Browser, serta Upload Bertahap 10 Menit', async () => {
    const {
      REQUIRED_BARCODE_FORMATS,
      hasRequiredNativeBarcodeFormats,
      evaluateConsecutiveBarcodeRead,
      selectPreferredVideoMimeType,
      buildVideoFileName,
      classifyCameraStartupError,
      DEFAULT_UPLOAD_CHUNK_BYTES,
      computeUploadChunksCount,
    } = await import('./packingLogic');

    // 1. Feature detection BarcodeDetector: harus lengkap 12 format baru pakai jalur cepat native
    assert.equal(REQUIRED_BARCODE_FORMATS.length, 12);
    assert.equal(hasRequiredNativeBarcodeFormats(REQUIRED_BARCODE_FORMATS), true);
    // Hanya QR / subset -> ditolak, otomatis pakai library (ZXing WASM)
    assert.equal(hasRequiredNativeBarcodeFormats(['qr_code', 'ean_13']), false);
    assert.equal(hasRequiredNativeBarcodeFormats([]), false);
    assert.equal(hasRequiredNativeBarcodeFormats(null), false);

    // 2. Stabilisasi 2x pembacaan berturut-turut yang identik (termasuk nomor panjang 18 digit TikTok/SPX)
    const step1 = evaluateConsecutiveBarcodeRead('587265943645882362', null, 1000);
    assert.equal(step1.confirmedCode, null);
    assert.deepEqual(step1.nextState, { code: '587265943645882362', timestampMs: 1000 });

    // Jika frame ke-2 salah baca 1 digit -> tidak dikonfirmasi, reset ke kandidat terbaru
    const stepMisread = evaluateConsecutiveBarcodeRead('587265943645882369', step1.nextState, 1120);
    assert.equal(stepMisread.confirmedCode, null);
    assert.deepEqual(stepMisread.nextState, { code: '587265943645882369', timestampMs: 1120 });

    // Jika frame ke-2 dan ke-3 terbaca identik dalam <= 1500 ms -> dikonfirmasi!
    const spx1 = evaluateConsecutiveBarcodeRead('SPXID06445395235B', stepMisread.nextState, 1250);
    assert.equal(spx1.confirmedCode, null);
    const spx2 = evaluateConsecutiveBarcodeRead('SPXID06445395235B', spx1.nextState, 1380);
    assert.equal(spx2.confirmedCode, 'SPXID06445395235B');
    assert.equal(spx2.nextState, null);

    // Jika jeda terlalu lama (> 1500 ms) -> anggap bacaan baru, butuh 1 bacaan identik lagi
    const stale1 = evaluateConsecutiveBarcodeRead('587246078883497576', null, 5000);
    const stale2 = evaluateConsecutiveBarcodeRead('587246078883497576', stale1.nextState, 7000);
    assert.equal(stale2.confirmedCode, null);
    const stale3 = evaluateConsecutiveBarcodeRead('587246078883497576', stale2.nextState, 7120);
    assert.equal(stale3.confirmedCode, '587246078883497576');

    // 3. Prioritas MIME MediaRecorder & Ekstensi File:
    // Safari / iPhone wajib memilih MP4/H.264 lebih dulu meski browser melaporkan WebM juga ada
    const bothSupported = (mime: string) =>
      mime === 'video/webm;codecs=vp8,opus' ||
      mime === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' ||
      mime === 'video/mp4';
    const safariMime = selectPreferredVideoMimeType(bothSupported, true);
    assert.equal(safariMime, 'video/mp4;codecs=avc1.42E01E,mp4a.40.2');
    assert.equal(
      buildVideoFileName(new Date('2026-11-20T03:00:00Z'), '261119P2VNY3KV', '', 1, safariMime).endsWith('.mp4'),
      true
    );

    // Chrome Android tetap memprioritaskan WebM seperti semula
    const androidMime = selectPreferredVideoMimeType(bothSupported, false);
    assert.equal(androidMime, 'video/webm;codecs=vp8,opus');
    assert.equal(
      buildVideoFileName(new Date('2026-11-20T03:00:00Z'), '240812ABCDEF', 'SPXID049281726', 1, androidMime).endsWith('.webm'),
      true
    );

    // 4. Klasifikasi Error Kamera: iPhone Safari denied, PWA denied, & In-App Browser ("Buka di Safari")
    const iosDenied = classifyCameraStartupError('NotAllowedError', 'Permission denied', {
      isIOS: true,
      isInAppBrowser: false,
      isStandalonePwa: false,
    });
    assert.equal(iosDenied.kind, 'permission_denied_ios');
    assert.equal(iosDenied.showOpenInSafariBanner, false);
    assert.ok(iosDenied.steps.some((s) => s.includes('Pengaturan iPhone')));

    const pwaDenied = classifyCameraStartupError('NotAllowedError', 'Permission denied', {
      isIOS: true,
      isInAppBrowser: false,
      isStandalonePwa: true,
    });
    assert.equal(pwaDenied.kind, 'permission_denied_ios');
    assert.ok(pwaDenied.steps.some((s) => s.includes('Coba lagi')));

    const inAppErr = classifyCameraStartupError('NotAllowedError', 'Denied', {
      isIOS: true,
      isInAppBrowser: true,
      isStandalonePwa: false,
      inAppName: 'WhatsApp',
    });
    assert.equal(inAppErr.kind, 'in_app_browser');
    assert.equal(inAppErr.showOpenInSafariBanner, true);
    assert.ok(inAppErr.title.includes('Buka di Safari'));

    // 5. Perhitungan jumlah bagian (chunk) upload untuk rekaman 10 menit (~135 MB)
    assert.equal(DEFAULT_UPLOAD_CHUNK_BYTES % (256 * 1024), 0);
    assert.equal(computeUploadChunksCount(0, DEFAULT_UPLOAD_CHUNK_BYTES), 0);
    assert.equal(computeUploadChunksCount(1_500_000, DEFAULT_UPLOAD_CHUNK_BYTES), 1);
    assert.equal(computeUploadChunksCount(135_000_000, DEFAULT_UPLOAD_CHUNK_BYTES), Math.ceil(135_000_000 / DEFAULT_UPLOAD_CHUNK_BYTES));
  });

  it('List paket berhasil menggabungkan recordings & Data Packing, bebas duplikat, menghormati peran Admin vs Packer, dan urut terbaru di atas', () => {
    const rows: OrderRow[] = [
      {
        nomorOrder: '261120OLD01',
        nomorResi: '',
        namaPacker: 'Budi',
        tanggalPacking: '20/11/2026',
        jamPacking: '08:30',
        linkVideo: 'https://drive.google.com/v1',
      },
      {
        nomorOrder: '',
        nomorResi: 'SPXID049281726',
        namaPacker: 'Andi',
        tanggalPacking: '21/11/2026',
        jamPacking: '09:05',
        linkVideo: 'https://drive.google.com/v2',
      },
      {
        nomorOrder: '261121BELUM',
        nomorResi: '',
        namaPacker: 'Andi',
        tanggalPacking: '21/11/2026',
        jamPacking: '09:10',
        linkVideo: '', // Belum ada video -> jangan tampil di List paket berhasil
      },
    ];

    const recs: RecordingRecord[] = [
      {
        id: 'rec-new',
        tanggal: '2026-11-21',
        tanggalPackingStarted: '21/11/2026',
        jamPackingStarted: '09:15',
        jamMulai: '09:15:00',
        jamSelesai: '09:15:20',
        durasiDetik: 20,
        durasiFormatted: '00:20',
        namaPacker: 'Andi',
        nomorOrder: '261119P2VNY3KV',
        nomorResi: '',
        scannedCode: '261119P2VNY3KV',
        uploadStatus: 'uploading',
        awaitingTypeSelection: false,
        driveFileUrl: '',
        driveFolderPath: '/Rekaman/Andi',
        fileName: 'vid.mp4',
        perangkat: 'HP-01',
        version: 1,
        isManualInput: false,
        retryCount: 0,
      },
      {
        id: 'rec-dup-uploaded',
        tanggal: '2026-11-21',
        tanggalPackingStarted: '21/11/2026',
        jamPackingStarted: '09:05',
        jamMulai: '09:05:00',
        jamSelesai: '09:05:10',
        durasiDetik: 10,
        durasiFormatted: '00:10',
        namaPacker: 'Andi',
        nomorOrder: '',
        nomorResi: 'SPXID049281726',
        scannedCode: 'SPXID049281726',
        uploadStatus: 'uploaded',
        awaitingTypeSelection: false,
        driveFileUrl: 'https://drive.google.com/v2',
        driveFolderPath: '/Rekaman/Andi',
        fileName: 'vid2.mp4',
        perangkat: 'HP-01',
        version: 1,
        isManualInput: false,
        retryCount: 0,
      },
      {
        id: 'rec-failed',
        tanggal: '2026-11-21',
        tanggalPackingStarted: '21/11/2026',
        jamPackingStarted: '09:18',
        jamMulai: '09:18:00',
        jamSelesai: '09:18:10',
        durasiDetik: 10,
        durasiFormatted: '00:10',
        namaPacker: 'Andi',
        nomorOrder: '261121FAIL',
        nomorResi: '',
        scannedCode: '261121FAIL',
        uploadStatus: 'failed',
        awaitingTypeSelection: false,
        driveFileUrl: '',
        driveFolderPath: '/Rekaman/Andi',
        fileName: 'vid3.mp4',
        perangkat: 'HP-01',
        version: 1,
        isManualInput: false,
        retryCount: 0,
      },
    ];

    // Untuk Packer "Andi": hanya 2 item (rec-new 09:15 dan SPXID049281726 09:05 tanpa duplikat), Budi tidak ikut, failed & tanpa video tidak ikut
    const listAndi = buildSuccessfulPackagesList(rows, recs, 'Andi', 'Packer');
    assert.equal(listAndi.length, 2);
    assert.equal(listAndi[0].nomorOrder, '261119P2VNY3KV');
    assert.equal(listAndi[0].jamPacking, '09:15');
    assert.equal(listAndi[1].nomorResi, 'SPXID049281726');
    assert.equal(listAndi[1].jamPacking, '09:05');

    // Untuk Admin: melihat semua 3 item terurut terbaru di atas
    const listAdmin = buildSuccessfulPackagesList(rows, recs, 'Admin', 'Admin');
    assert.equal(listAdmin.length, 3);
    assert.equal(listAdmin[0].nomorOrder, '261119P2VNY3KV');
    assert.equal(listAdmin[1].nomorResi, 'SPXID049281726');
    assert.equal(listAdmin[2].nomorOrder, '261120OLD01');
  });

  it('Fitur Dua Jalur Pickup (Jalur A Reguler Tanpa Video & Jalur B Instant Dengan Video): cari bukti di Order & Resi, deteksi jalur, & status/filter Tab Data', () => {
    const orderRows: OrderRow[] = [
      {
        nomorOrder: '240812ABCDEF',
        nomorResi: 'SPXID049281726',
        namaPacker: 'Budi',
        tanggalPacking: '12/08/2025',
        jamPacking: '09:15',
        linkVideo: 'https://drive.google.com/v1',
        perangkat: 'HP-Gudang-01',
      },
      {
        nomorOrder: '240812GHIJKL',
        nomorResi: 'JNAP-99283711',
        namaPacker: 'Siti',
        tanggalPacking: '12/08/2025',
        jamPacking: '10:30',
        linkVideo: 'https://drive.google.com/v2',
        perangkat: 'HP-Gudang-02',
      },
      {
        nomorOrder: '240812BELUM',
        nomorResi: 'JNAP-00000000',
        namaPacker: '',
        tanggalPacking: '',
        jamPacking: '',
        linkVideo: '', // Belum ada video bukti packing
      },
      {
        nomorOrder: '261126AN0XTT7G',
        nomorResi: '', // Shopee Instant/Sameday tanpa resi, sudah direkam
        namaPacker: 'Andi',
        tanggalPacking: '26/11/2026',
        jamPacking: '11:00',
        linkVideo: 'https://drive.google.com/instant01',
        perangkat: 'HP-Gudang-01',
      },
      {
        nomorOrder: '587265943645882362',
        nomorResi: '', // TikTok Sameday 18 digit tanpa resi, sudah direkam
        namaPacker: 'Andi',
        tanggalPacking: '26/11/2026',
        jamPacking: '11:05',
        linkVideo: 'https://drive.google.com/tiktok01',
        perangkat: 'HP-Gudang-01',
      },
    ];

    const recordings: RecordingRecord[] = [
      {
        id: 'rec-local-1',
        tanggal: '2026-11-22',
        tanggalPackingStarted: '22/11/2026',
        jamPackingStarted: '14:10',
        jamMulai: '14:10:00',
        jamSelesai: '14:10:25',
        durasiDetik: 25,
        durasiFormatted: '00:25',
        namaPacker: 'Siti',
        nomorOrder: '261122LOCAL01',
        nomorResi: 'JT9988776655',
        scannedCode: 'JT9988776655',
        uploadStatus: 'pending',
        awaitingTypeSelection: false,
        driveFileUrl: '',
        driveFolderPath: '/Rekaman/Siti',
        fileName: 'vid.mp4',
        perangkat: 'HP-Gudang-01',
        version: 1,
        isManualInput: false,
        retryCount: 0,
      },
    ];

    const now1 = new Date('2026-11-22T08:00:00.000Z'); // 15:00 WIB

    assert.equal(PICKUP_INSTANT_MAX_DURATION_SECONDS, 600);
    assert.equal(PICKUP_INSTANT_REMINDER_INTERVAL_SECONDS, 120);
    assert.equal(detectPickupPackageJenis('SPXID049281726'), 'Reguler');
    assert.equal(detectPickupPackageJenis(''), 'Instant');

    // 0. Uji helper detectPickupFallbackCategory (Pola Nomor + aturan fallback digit vs huruf)
    assert.equal(detectPickupFallbackCategory('261126AN0XTT7G'), 'nomorOrder');
    assert.equal(detectPickupFallbackCategory('587265943645882362'), 'nomorOrder');
    assert.equal(detectPickupFallbackCategory('SPXID06107936000B'), 'nomorResi');
    assert.equal(detectPickupFallbackCategory('JX5910284912'), 'nomorResi');
    assert.equal(detectPickupFallbackCategory('5779201844102918'), 'nomorOrder');
    assert.equal(detectPickupFallbackCategory('SPX123'), 'nomorResi');
    assert.equal(detectPickupFallbackCategory('XYZABC'), 'nomorResi');

    // 1. Belum ada bukti packing (tidak ada di Data Packing maupun linkVideo kosong) -> "Data packing tidak ditemukan"
    const resNotFoundResi = evaluatePickupScan(
      'SPXID06107936000B',
      orderRows,
      recordings,
      [],
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(resNotFoundResi.outcome, 'not_found');
    assert.equal(resNotFoundResi.message, 'Data packing tidak ditemukan');
    assert.equal(resNotFoundResi.detectedType, 'nomorResi');
    assert.equal(resNotFoundResi.nomorResi, 'SPXID06107936000B');
    assert.equal(resNotFoundResi.nomorOrder, '');

    const resNotFoundJtResi = evaluatePickupScan(
      'JX5910284912',
      orderRows,
      recordings,
      [],
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(resNotFoundJtResi.outcome, 'not_found');
    assert.equal(resNotFoundJtResi.message, 'Data packing tidak ditemukan');
    assert.equal(resNotFoundJtResi.detectedType, 'nomorResi');

    const resNotFoundShopeeOrder = evaluatePickupScan(
      '  261126BELUMADA  ',
      orderRows,
      recordings,
      [],
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(resNotFoundShopeeOrder.outcome, 'not_found');
    assert.equal(resNotFoundShopeeOrder.message, 'Data packing tidak ditemukan');
    assert.equal(resNotFoundShopeeOrder.detectedType, 'nomorOrder');
    assert.equal(resNotFoundShopeeOrder.scannedCode, '261126BELUMADA');
    assert.equal(resNotFoundShopeeOrder.nomorOrder, '261126BELUMADA');
    assert.equal(resNotFoundShopeeOrder.nomorResi, '');

    // Baris ada di Data Packing tapi linkVideo kosong -> "Data packing tidak ditemukan", jenis mengikuti baris
    const resUnrecordedRow = evaluatePickupScan(
      '240812BELUM',
      orderRows,
      recordings,
      [],
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(resUnrecordedRow.outcome, 'not_found');
    assert.equal(resUnrecordedRow.message, 'Data packing tidak ditemukan');
    assert.equal(resUnrecordedRow.detectedType, 'nomorOrder');
    assert.equal(resUnrecordedRow.nomorOrder, '240812BELUM');
    assert.equal(resUnrecordedRow.nomorResi, 'JNAP-00000000');

    // 2a. Jalur A: Scan resi reguler yang ada bukti packing -> langsung success tanpa video (jenisPickup = 'Reguler')
    const resOk1 = evaluatePickupScan(
      '  spxid049281726 ',
      orderRows,
      recordings,
      [],
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(resOk1.outcome, 'success');
    assert.equal(resOk1.message, 'Berhasil');
    assert.equal(resOk1.detectedType, 'nomorResi');
    if (resOk1.outcome === 'success') {
      assert.equal(resOk1.jenisPickup, 'Reguler');
      assert.equal(resOk1.pickupRecord.jenisPickup, 'Reguler');
      assert.equal(resOk1.pickupRecord.nomorResi, 'SPXID049281726');
      assert.equal(resOk1.pickupRecord.nomorOrder, '240812ABCDEF');
      assert.equal(resOk1.pickupRecord.namaPetugas, 'Andi');
      assert.equal(resOk1.pickupRecord.perangkat, 'HP-Gudang-01');
      assert.equal(resOk1.pickupRecord.tanggalPickup, '22/11/2026');
      assert.equal(resOk1.pickupRecord.jamPickup, '15:00');
      assert.equal(resOk1.pickupRecord.waktuPickup, '22/11/2026 15:00');
      assert.equal('fileName' in resOk1.pickupRecord, false);
      assert.equal('videoUrl' in resOk1.pickupRecord, false);
    }

    const pickups: PickupRecord[] =
      resOk1.outcome === 'success' ? [resOk1.pickupRecord] : [];

    // 2b. Jalur B: Scan Order Shopee Instant/Sameday yang sudah direkam (tanpa Resi) -> ready_for_instant_recording!
    const resInstantReady = evaluatePickupScan(
      ' 261126an0xtt7g ',
      orderRows,
      recordings,
      pickups,
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(resInstantReady.outcome, 'ready_for_instant_recording');
    assert.equal(resInstantReady.detectedType, 'nomorOrder');
    assert.equal(resInstantReady.nomorOrder, '261126AN0XTT7G');
    assert.equal(resInstantReady.nomorResi, '');
    if (resInstantReady.outcome === 'ready_for_instant_recording') {
      assert.equal(resInstantReady.jenisPickup, 'Instant');
      const fileName = buildPickupVideoFileName(now1, resInstantReady.nomorOrder, 'video/mp4', 'Andi');
      assert.equal(fileName, '261126AN0XTT7G_PICKUP_Andi.mp4');
      const instantRec = buildInstantPickupRecord({
        id: 'pkp-instant-1',
        nomorOrder: resInstantReady.nomorOrder,
        nomorResi: resInstantReady.nomorResi,
        namaPetugas: 'Andi',
        perangkat: 'HP-Gudang-01',
        nowDate: now1,
        durasiDetik: 14,
        fileName,
        videoUrl: '/api/pickups/video/pkp-instant-1',
      });
      assert.equal(instantRec.jenisPickup, 'Instant');
      assert.equal(instantRec.durasiDetik, 14);
      assert.equal(instantRec.durasiFormatted, '00:14');
      assert.equal(instantRec.videoUrl, '/api/pickups/video/pkp-instant-1');
      pickups.push(instantRec);
    }

    // 2c. Jalur B: Scan TikTok Sameday 18 digit yang sudah direkam (tanpa Resi) -> ready_for_instant_recording!
    const resTiktokReady = evaluatePickupScan(
      '587265943645882362',
      orderRows,
      recordings,
      pickups,
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(resTiktokReady.outcome, 'ready_for_instant_recording');
    assert.equal(resTiktokReady.detectedType, 'nomorOrder');
    if (resTiktokReady.outcome === 'ready_for_instant_recording') {
      const tiktokInstantRec = buildInstantPickupRecord({
        id: 'pkp-tiktok-1',
        nomorOrder: resTiktokReady.nomorOrder,
        nomorResi: resTiktokReady.nomorResi,
        namaPetugas: 'Andi',
        perangkat: 'HP-Gudang-01',
        nowDate: now1,
        durasiDetik: 9,
        fileName: 'PICKUP_INSTANT_20261122_150000_587265943645882362.webm',
        videoUrl: '/api/pickups/video/pkp-tiktok-1',
      });
      pickups.push(tiktokInstantRec);
    }

    // 3. Scan ulang Resi ATAU Order yang sudah di-pickup -> already_picked_up ("Sudah di-pickup")
    const dupByResi = evaluatePickupScan(
      'SPXID049281726',
      orderRows,
      recordings,
      pickups,
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(dupByResi.outcome, 'already_picked_up');
    assert.equal(dupByResi.message, 'Sudah di-pickup');
    assert.equal(dupByResi.detectedType, 'nomorResi');

    const dupByPairedOrder = evaluatePickupScan(
      '240812ABCDEF',
      orderRows,
      recordings,
      pickups,
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(dupByPairedOrder.outcome, 'already_picked_up');
    assert.equal(dupByPairedOrder.detectedType, 'nomorOrder');

    const dupInstantOrder = evaluatePickupScan(
      '261126AN0XTT7G',
      orderRows,
      recordings,
      pickups,
      'Andi',
      'HP-Gudang-01',
      now1
    );
    assert.equal(dupInstantOrder.outcome, 'already_picked_up');
    assert.equal(dupInstantOrder.message, 'Sudah di-pickup');
    assert.equal(dupInstantOrder.detectedType, 'nomorOrder');
    assert.equal(dupInstantOrder.scannedCode, '261126AN0XTT7G');

    // 4. Rekaman lokal terbaru (pending upload) via Nomor Order yang punya resi -> langsung Jalur A (Reguler)
    const now2 = new Date('2026-11-22T08:05:00.000Z'); // 15:05 WIB
    const resOkLocalByOrder = evaluatePickupScan(
      '261122LOCAL01',
      orderRows,
      recordings,
      pickups,
      'Andi',
      'HP-Gudang-01',
      now2
    );
    assert.equal(resOkLocalByOrder.outcome, 'success');
    assert.equal(resOkLocalByOrder.detectedType, 'nomorOrder');
    if (resOkLocalByOrder.outcome === 'success') {
      assert.equal(resOkLocalByOrder.pickupRecord.jenisPickup, 'Reguler');
      assert.equal(resOkLocalByOrder.pickupRecord.nomorOrder, '261122LOCAL01');
      assert.equal(resOkLocalByOrder.pickupRecord.nomorResi, 'JT9988776655');
      pickups.push(resOkLocalByOrder.pickupRecord);
    }

    // Tambahkan pickup kemarin
    pickups.push({
      id: 'pkp-yesterday',
      nomorResi: 'SPXID_YESTERDAY',
      nomorOrder: '261121YEST',
      waktuPickup: '21/11/2026 17:00',
      tanggalPickup: '21/11/2026',
      jamPickup: '17:00',
      timestampMs: new Date('2026-11-21T10:00:00.000Z').getTime(),
      namaPetugas: 'Budi',
      perangkat: 'HP-Gudang-01',
      jenisPickup: 'Reguler',
    });

    const todaysList = getTodaysPickupsList(pickups, now2);
    assert.equal(todaysList.length, 4);
    assert.equal(todaysList[0].nomorResi, 'JT9988776655'); // Terbaru (15:05)

    const allPickupsSorted = getSuccessfulPickupsList(pickups);
    assert.equal(allPickupsSorted.length, 5);
    assert.equal(allPickupsSorted[0].nomorResi, 'JT9988776655');
    assert.equal(allPickupsSorted[4].nomorResi, 'SPXID_YESTERDAY');

    // 5. Jeda 2 detik antar scan untuk barcode yang sama
    assert.equal(PICKUP_SCAN_COOLDOWN_SECONDS, 2);
    const lastScan = { code: 'SPXID049281726', timestamp: 10_000 };
    assert.equal(
      isWithinScanCooldown('SPXID049281726', lastScan, 11_500, PICKUP_SCAN_COOLDOWN_SECONDS),
      true
    );
    assert.equal(
      isWithinScanCooldown('SPXID049281726', lastScan, 12_100, PICKUP_SCAN_COOLDOWN_SECONDS),
      false
    );

    // 6. Status & Filter di Tab Data (mendukung Reguler DAN Instant/Sameday tanpa resi)
    const matchedPickupReguler = findPickupForOrderRow(orderRows[0], pickups);
    assert.ok(matchedPickupReguler);
    assert.equal(matchedPickupReguler.waktuPickup, '22/11/2026 15:00');
    assert.equal(matchedPickupReguler.jenisPickup, 'Reguler');

    const matchedPickupInstant = findPickupForOrderRow(orderRows[3], pickups);
    assert.ok(matchedPickupInstant);
    assert.equal(matchedPickupInstant.nomorOrder, '261126AN0XTT7G');
    assert.equal(matchedPickupInstant.jenisPickup, 'Instant');
    assert.ok(matchedPickupInstant.videoUrl);

    const matchedPickupTiktok = findPickupForOrderRow(orderRows[4], pickups);
    assert.ok(matchedPickupTiktok);
    assert.equal(matchedPickupTiktok.nomorOrder, '587265943645882362');
    assert.equal(matchedPickupTiktok.jenisPickup, 'Instant');

    assert.equal(findPickupForOrderRow(orderRows[1], pickups), null);
    assert.equal(findPickupForOrderRow(orderRows[2], pickups), null);

    assert.equal(filterOrderRowsByPickupStatus(orderRows, pickups, 'all').length, 5);
    const pickedRows = filterOrderRowsByPickupStatus(orderRows, pickups, 'picked_up');
    assert.equal(pickedRows.length, 3);

    const notPickedRows = filterOrderRowsByPickupStatus(orderRows, pickups, 'not_picked_up');
    assert.equal(notPickedRows.length, 2);
  });

  it('Deteksi otomatis sumber pesanan (Shopee, TikTok, Lainnya) dengan prioritas Nomor Order di atas Nomor Resi', () => {
    // 1. Nomor Order Shopee (14 karakter alfanumerik diawali 6 digit YYMMDD)
    assert.equal(detectOrderSource('261126AN0XTT7G', ''), 'Shopee');
    assert.equal(detectOrderSource('240812ABCDEFGH', 'JNAP-99283711'), 'Shopee');

    // 2. Nomor Resi Shopee (SPXID...)
    assert.equal(detectOrderSource('', 'SPXID049281726'), 'Shopee');
    assert.equal(detectOrderSource('240812ABCDEF', 'SPXID049281726'), 'Shopee');

    // 3. Nomor Order TikTok (17-19 digit angka)
    assert.equal(detectOrderSource('587265943645882362', ''), 'TikTok');
    assert.equal(detectOrderSource('587246078883497576', 'JX5910284912'), 'TikTok');

    // 4. Nomor Resi kurir TikTok saat Nomor Order kosong
    assert.equal(detectOrderSource('', 'JX5910284912'), 'TikTok');
    assert.equal(detectOrderSource('', 'LXAD-11223344'), 'TikTok');

    // 5. Konflik Order vs Resi: Nomor Order selalu menang
    assert.equal(detectOrderSource('587265943645882362', 'SPXID049281726'), 'TikTok');
    assert.equal(detectOrderSource('261126AN0XTT7G', 'JX5910284912'), 'Shopee');

    // 6. Tidak cocok pola keduanya -> Lainnya
    assert.equal(detectOrderSource('240812GHIJKL', 'JNAP-99283711'), 'Lainnya');
    assert.equal(detectOrderSource('', ''), 'Lainnya');

    // 7. resolveOrderRowSource menghormati sumber eksplisit atau mendeteksi otomatis
    assert.equal(
      resolveOrderRowSource({
        nomorOrder: '261126AN0XTT7G',
        nomorResi: '',
      }),
      'Shopee'
    );
  });

  it('Filter multi-kriteria Tab Data (pencarian + packer + tanggal tunggal/rentang + nomor resi + nomor order + sumber + status pickup)', () => {
    const sampleOrders: OrderRow[] = [
      {
        nomorOrder: '240812ABCDEF',
        nomorResi: 'SPXID049281726',
        namaPacker: 'Budi',
        tanggalPacking: '12/08/2025',
        jamPacking: '09:15',
        linkVideo: 'https://drive.google.com/v1',
        sumber: 'Shopee',
      },
      {
        nomorOrder: '587265943645882362',
        nomorResi: 'JX5910284912',
        namaPacker: 'Andi',
        tanggalPacking: '20/11/2026',
        jamPacking: '10:00',
        linkVideo: 'https://drive.google.com/v2',
        sumber: 'TikTok',
      },
      {
        nomorOrder: '261126AN0XTT7G',
        nomorResi: '',
        namaPacker: 'Andi',
        tanggalPacking: '26/11/2026',
        jamPacking: '11:05',
        linkVideo: 'https://drive.google.com/v3',
        sumber: 'Shopee',
      },
      {
        nomorOrder: '240812GHIJKL',
        nomorResi: 'JNAP-99283711',
        namaPacker: 'Siti',
        tanggalPacking: '25/11/2026',
        jamPacking: '14:20',
        linkVideo: 'https://drive.google.com/v4',
        sumber: 'Lainnya',
      },
    ];

    const samplePickups: PickupRecord[] = [
      {
        id: 'pkp-1',
        nomorResi: 'SPXID049281726',
        nomorOrder: '240812ABCDEF',
        waktuPickup: '12/08/2025 16:00',
        tanggalPickup: '12/08/2025',
        jamPickup: '16:00',
        timestampMs: 1,
        namaPetugas: 'Andi',
        perangkat: 'HP-Gudang-01',
        jenisPickup: 'Reguler',
        sumber: 'Shopee',
      },
    ];

    // Filter Sumber = Shopee
    const shopeeOnly = filterOrderRowsAdvanced(sampleOrders, samplePickups, {
      ...EMPTY_DATA_FILTER_CRITERIA,
      sumber: 'Shopee',
    });
    assert.equal(shopeeOnly.length, 2);

    // Kombinasi Sumber = Shopee + Packer = Andi
    const shopeeAndi = filterOrderRowsAdvanced(sampleOrders, samplePickups, {
      ...EMPTY_DATA_FILTER_CRITERIA,
      sumber: 'Shopee',
      packer: 'Andi',
    });
    assert.equal(shopeeAndi.length, 1);
    assert.equal(shopeeAndi[0].nomorOrder, '261126AN0XTT7G');

    // Filter rentang tanggal (20/11/2026 - 25/11/2026) -> 2 baris (20/11 dan 25/11)
    const rangeRows = filterOrderRowsAdvanced(sampleOrders, samplePickups, {
      ...EMPTY_DATA_FILTER_CRITERIA,
      dateFrom: '2026-11-20',
      dateTo: '2026-11-25',
    });
    assert.equal(rangeRows.length, 2);

    // Filter tanggal tunggal (hanya dateFrom diisi = 2026-11-26)
    const singleDateRows = filterOrderRowsAdvanced(sampleOrders, samplePickups, {
      ...EMPTY_DATA_FILTER_CRITERIA,
      dateFrom: '2026-11-26',
    });
    assert.equal(singleDateRows.length, 1);
    assert.equal(singleDateRows[0].nomorOrder, '261126AN0XTT7G');

    // Filter Nomor Resi + Status Pickup = picked_up
    const resiPicked = filterOrderRowsAdvanced(sampleOrders, samplePickups, {
      ...EMPTY_DATA_FILTER_CRITERIA,
      nomorResi: 'spxid049',
      pickupStatus: 'picked_up',
    });
    assert.equal(resiPicked.length, 1);
    assert.equal(resiPicked[0].nomorOrder, '240812ABCDEF');

    // Kombinasi pencarian umum + nomorOrder
    const orderSearch = filterOrderRowsAdvanced(sampleOrders, samplePickups, {
      ...EMPTY_DATA_FILTER_CRITERIA,
      searchTerm: 'jx5910',
      nomorOrder: '58726594',
    });
    assert.equal(orderSearch.length, 1);
    assert.equal(orderSearch[0].sumber, 'TikTok');
  });

  it('Deteksi baris baru dan perubahan status pickup dari sinkronisasi realtime untuk highlight singkat', () => {
    const row1: OrderRow = {
      nomorOrder: '240812ABCDEF',
      nomorResi: 'SPXID049281726',
      namaPacker: 'Budi',
      tanggalPacking: '12/08/2025',
      jamPacking: '09:15',
      linkVideo: 'https://drive.google.com/file/d/v1/view',
      perangkat: 'HP-Gudang-01',
      sumber: 'Shopee',
    };
    const row2: OrderRow = {
      nomorOrder: '261126AN0XTT7G',
      nomorResi: '',
      namaPacker: 'Andi',
      tanggalPacking: '14/08/2025',
      jamPacking: '14:05',
      linkVideo: 'https://drive.google.com/file/d/v2/view',
      perangkat: 'HP-Gudang-01',
      sumber: 'Shopee',
    };

    // Muatan awal (prevRows kosong) tidak menyorot semua baris
    assert.deepEqual(findRealtimeChangedOrderKeys([], [row1], [], []), []);

    // Snapshot identik tidak menghasilkan highlight
    assert.deepEqual(findRealtimeChangedOrderKeys([row1], [row1], [], []), []);

    // Baris packing baru masuk lewat realtime -> terdeteksi untuk disorot
    const addedKeys = findRealtimeChangedOrderKeys([row1], [row2, row1], [], []);
    assert.deepEqual(addedKeys, [getOrderRowStableKey(row2)]);

    // Pickup baru masuk untuk row1 -> row1 ikut disorot
    const newPickup: PickupRecord = {
      id: 'pkp-rt-1',
      nomorResi: 'SPXID049281726',
      nomorOrder: '240812ABCDEF',
      waktuPickup: '30/11/2026 19:50',
      tanggalPickup: '30/11/2026',
      jamPickup: '19:50',
      timestampMs: Date.now(),
      namaPetugas: 'Andi',
      perangkat: 'HP-Gudang-01',
      jenisPickup: 'Reguler',
    };
    const pickedKeys = findRealtimeChangedOrderKeys(
      [row1, row2],
      [row1, row2],
      [],
      [newPickup]
    );
    assert.deepEqual(pickedKeys, [getOrderRowStableKey(row1)]);
  });

  it('Deteksi ID pickup baru realtime & klasifikasi URL video langsung vs tautan eksternal', () => {
    const p1: PickupRecord = {
      id: 'pkp-1',
      nomorResi: 'SPXID049281726',
      nomorOrder: '240812ABCDEF',
      waktuPickup: '30/11/2026 19:50',
      tanggalPickup: '30/11/2026',
      jamPickup: '19:50',
      timestampMs: 1000,
      namaPetugas: 'Andi',
      perangkat: 'HP-Gudang-01',
      jenisPickup: 'Reguler',
    };
    const p2: PickupRecord = {
      ...p1,
      id: 'pkp-2',
      nomorResi: 'JNAP-99283711',
      nomorOrder: '240812GHIJKL',
      timestampMs: 2000,
    };

    // Muatan awal tanpa allowFromEmpty tidak menyorot
    assert.deepEqual(findRealtimeNewPickupIds([], [p1], false), []);
    // Update SSE live pertama dari list kosong tetap menyorot jika allowFromEmpty=true
    assert.deepEqual(findRealtimeNewPickupIds([], [p1], true), ['pkp-1']);
    // Tambahan pickup baru terdeteksi
    assert.deepEqual(findRealtimeNewPickupIds([p1], [p2, p1], true), ['pkp-2']);
    // Snapshot sama tidak menyorot
    assert.deepEqual(findRealtimeNewPickupIds([p1], [p1], true), []);

    // Klasifikasi URL video pemutar
    assert.equal(isDirectPlayableVideoUrl('blob:http://localhost:3000/abc'), true);
    assert.equal(isDirectPlayableVideoUrl('/uploads/2026-11-30/video.webm'), true);
    assert.equal(isDirectPlayableVideoUrl('https://cdn.example.com/a.mp4?token=1'), true);
    assert.equal(
      isDirectPlayableVideoUrl('https://drive.google.com/file/d/1Sample/view'),
      false
    );
    assert.equal(isDirectPlayableVideoUrl(''), false);
  });

  it('Panduan awal hanya muncul otomatis untuk username baru pertama kali masuk, tidak untuk akun lama', () => {
    // Semua akun yang sudah ada sebelumnya dianggap sudah selesai
    for (const existing of ['Andi', 'Budi', 'Dewi', 'Rizky', 'Siti', 'Hendra', ' andi ']) {
      assert.equal(isPreExistingOnboardedAccount(existing), true);
      assert.equal(shouldShowOnboardingTour(existing, false, false), false);
    }

    // Username baru pertama kali masuk -> muncul otomatis
    assert.equal(isPreExistingOnboardedAccount('Fajar'), false);
    assert.equal(shouldShowOnboardingTour('Fajar', false, false), true);

    // Setelah selesai di database (serverCompleted=true) -> tidak muncul lagi bahkan di perangkat baru (localCompleted=false)
    assert.equal(shouldShowOnboardingTour('Fajar', true, false), false);
    // Setelah selesai di cache lokal -> tidak muncul lagi
    assert.equal(shouldShowOnboardingTour('Fajar', false, true), false);
    // Tanpa username aktif -> tidak muncul
    assert.equal(shouldShowOnboardingTour('', false, false), false);
  });

  it('Menampilkan langsung label Nomor Order atau Nomor Resi sesuai hasil scanner pada kartu overlay rekaman', () => {
    // Hanya Resi terisi -> tampil Nomor Resi
    assert.deepEqual(
      getPrimaryRecordingIdentifier({
        nomorOrder: '',
        nomorResi: 'SPXID06837445884C',
        scannedCode: 'SPXID06837445884C',
      }),
      { label: 'Nomor Resi', value: 'SPXID06837445884C', colorTone: 'resi' }
    );

    // Hanya Order terisi (Resi "-") -> tampil Nomor Order
    assert.deepEqual(
      getPrimaryRecordingIdentifier({
        nomorOrder: '261212MM4XW3VR',
        nomorResi: '-',
        scannedCode: '261212MM4XW3VR',
      }),
      { label: 'Nomor Order', value: '261212MM4XW3VR', colorTone: 'order' }
    );

    // Keduanya terisi tapi user scan Resi -> tampil Nomor Resi
    assert.deepEqual(
      getPrimaryRecordingIdentifier({
        nomorOrder: '261212MM4XW3VR',
        nomorResi: 'SPXID06837445884C',
        scannedCode: 'spxid06837445884c',
      }),
      { label: 'Nomor Resi', value: 'SPXID06837445884C', colorTone: 'resi' }
    );

    // Keduanya terisi dan user scan Order -> tampil Nomor Order
    assert.deepEqual(
      getPrimaryRecordingIdentifier({
        nomorOrder: '261212MM4XW3VR',
        nomorResi: 'SPXID06837445884C',
        scannedCode: '261212MM4XW3VR',
      }),
      { label: 'Nomor Order', value: '261212MM4XW3VR', colorTone: 'order' }
    );

    // Hanya scannedCode (otomatis deteksi resi SPX tanpa label "Kode")
    assert.deepEqual(
      getPrimaryRecordingIdentifier({
        nomorOrder: '',
        nomorResi: '',
        scannedCode: 'SPXID06904542499C',
      }),
      { label: 'Nomor Resi', value: 'SPXID06904542499C', colorTone: 'resi' }
    );

    // Hanya scannedCode (otomatis deteksi Order Shopee tanpa label "Kode")
    assert.deepEqual(
      getPrimaryRecordingIdentifier({
        nomorOrder: '',
        nomorResi: '',
        scannedCode: '261126AN0XTT7G',
      }),
      { label: 'Nomor Order', value: '261126AN0XTT7G', colorTone: 'order' }
    );

    // Semua kosong -> null
    assert.equal(getPrimaryRecordingIdentifier({}), null);
  });

  it('Struktur Folder & Nama File Drive Baru: Tanggal (DD-MM-YYYY) -> No. Order #xxxx -> [No_Order]_PACKING_[PIC] & [No_Order]_PICKUP_[PIC]', async () => {
    const {
      getWibDateTimeParts,
      buildDriveOrderFolderName,
      buildDriveFolderPath,
      buildVideoFileName,
      buildPickupVideoFileName,
    } = await import('./packingLogic');

    // 2026-12-16T18:00:00Z == 2026-12-17 01:00 WIB -> dd/mm/yyyy = 17/12/2026
    const wib = getWibDateTimeParts(new Date('2026-12-16T18:00:00.000Z'));
    assert.equal(wib.dateFolderDDMMYYYY, '17/12/2026');
    assert.equal(wib.dateCompactFolder, '17/12/2026');

    // Folder order tidak pernah menggandakan tanda #
    assert.equal(buildDriveOrderFolderName('#261217ORD01', 'SPX111'), '#261217ORD01');
    assert.equal(buildDriveOrderFolderName('', 'SPXID06904542499C'), '#SPXID06904542499C');

    // Folder path lengkap dd/mm/yyyy/Proses Kirim/#xxxx dan dd/mm/yyyy/Retur/#xxxx
    assert.equal(
      buildDriveFolderPath('Rekaman_Packing_ECommerce', wib.dateFolderDDMMYYYY, '261217ORD01'),
      '/Rekaman_Packing_ECommerce/17/12/2026/Proses Kirim/#261217ORD01/'
    );
    assert.equal(
      buildDriveFolderPath('Rekaman_Packing_ECommerce', wib.dateFolderDDMMYYYY, '261217ORD01', undefined, 'Retur'),
      '/Rekaman_Packing_ECommerce/17/12/2026/Retur/#261217ORD01/'
    );

    // Nama file Packing & Pickup berada di dalam folder order yang sama
    assert.equal(
      buildVideoFileName(new Date(), '261217ORD01', 'SPXID123', 1, 'video/mp4', 'Budi Santoso'),
      '261217ORD01_PACKING_Budi_Santoso.mp4'
    );
    assert.equal(
      buildVideoFileName(new Date(), '261217ORD01', 'SPXID123', 2, 'video/webm', 'Budi Santoso'),
      '261217ORD01_PACKING_Budi_Santoso_v2.webm'
    );
    assert.equal(
      buildPickupVideoFileName(new Date(), '#261217ORD01', 'video/webm', 'Andi'),
      '261217ORD01_PICKUP_Andi.webm'
    );
  });

  it('ignores same shipping label during recording when stopByScanEnabled is false (claim-safe mode)', () => {
    const activeOrder: MatchedOrder = matchOrderByBarcode(
      '261224PHWBRNQ8',
      [],
      DEFAULT_POLA_NOMOR_ROWS
    );

    const sameLabelSafe = evaluateSecondScanWhileRecording(
      '261224PHWBRNQ8',
      activeOrder,
      [],
      DEFAULT_POLA_NOMOR_ROWS,
      { stopByScanEnabled: false }
    );
    assert.equal(sameLabelSafe.outcome, 'ignore_same_label');

    // Second barcode of opposite type (Resi after Order) still completes automatically
    const oppositeType = evaluateSecondScanWhileRecording(
      'SPXID067891234567',
      activeOrder,
      [],
      DEFAULT_POLA_NOMOR_ROWS,
      { stopByScanEnabled: false }
    );
    assert.equal(oppositeType.outcome, 'complete_second_number');

    // Different order still triggers busy warning
    const otherOrder = evaluateSecondScanWhileRecording(
      '261224OTHER999',
      activeOrder,
      [],
      DEFAULT_POLA_NOMOR_ROWS,
      { stopByScanEnabled: false }
    );
    assert.equal(otherOrder.outcome, 'reject_same_type_or_busy');

    // Legacy stopByScanEnabled=true still stops on same barcode
    const legacyStop = evaluateSecondScanWhileRecording(
      '261224PHWBRNQ8',
      activeOrder,
      [],
      DEFAULT_POLA_NOMOR_ROWS,
      { stopByScanEnabled: true }
    );
    assert.equal(legacyStop.outcome, 'stop_recording');
  });
});



