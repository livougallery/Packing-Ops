import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_SYNCED_SHEET_TABS,
  SHEET_TABS,
  EXPECTED_GAS_SCHEMA_VERSION,
  evaluateGasSchemaCompatibility,
  extractSpreadsheetId,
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
  serializeOnboardingToSheetValues,
  parseOnboardingFromSheetValues,
  mergePackingRowsInitial,
  computeSyncFingerprint,
} from './googleSheetsSync';

test('extractSpreadsheetId accepts valid Google Sheets URLs and raw IDs and blocks untrusted hosts/paths', () => {
  const validId = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
  assert.equal(
    extractSpreadsheetId(
      `https://docs.google.com/spreadsheets/d/${validId}/edit#gid=0`
    ),
    validId
  );
  assert.equal(
    extractSpreadsheetId(
      `https://docs.google.com/spreadsheets/d/${validId}/edit?usp=sharing`
    ),
    validId
  );
  assert.equal(extractSpreadsheetId(validId), validId);

  // Reject invalid / SSRF / path traversal inputs
  assert.equal(extractSpreadsheetId(''), null);
  assert.equal(extractSpreadsheetId('short123'), null);
  assert.equal(
    extractSpreadsheetId(`https://evil.example.com/spreadsheets/d/${validId}/edit`),
    null
  );
  assert.equal(
    extractSpreadsheetId(`http://docs.google.com/spreadsheets/d/${validId}/edit`),
    null
  );
  assert.equal(extractSpreadsheetId('../../../etc/passwd'), null);
  assert.equal(extractSpreadsheetId('javascript:alert(1)'), null);
});

test('packing rows round-trip preserves leading zeros, empty cells, and blocks unsafe video URLs', () => {
  const rows = [
    {
      nomorOrder: '001234567890123',
      nomorResi: 'SPXID049281726',
      namaPacker: 'Budi',
      tanggalPacking: '12/08/2025',
      jamPacking: '09:15',
      linkVideo: 'https://drive.google.com/file/d/abc123/view',
      perangkat: 'HP-Gudang-01',
      product: 'Kaos Polos (Hitam) ×1, Topi (Navy) ×2',
      ceklisProduk: '✓ Sesuai',
    },
    {
      nomorOrder: '261126AN0XTT7G',
      nomorResi: '',
      namaPacker: 'Andi',
      tanggalPacking: '14/08/2025',
      jamPacking: '14:05',
      linkVideo: 'javascript:alert(1)',
      perangkat: 'HP-Gudang-01',
      product: 'Celana Chino (Abu) ×1',
      ceklisProduk: '☐ Belum Dicek',
    },
  ];
  const values = serializePackingRowsToSheetValues(rows);
  assert.equal(values.length, 3);
  assert.equal(values[0][7], 'Product');
  assert.equal(values[0][8], 'Ceklis Produk');
  const parsed = parsePackingRowsFromSheetValues(values);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].nomorOrder, '001234567890123');
  assert.equal(parsed[0].linkVideo, 'https://drive.google.com/file/d/abc123/view');
  assert.equal(parsed[0].product, 'Kaos Polos (Hitam) ×1, Topi (Navy) ×2');
  assert.equal(parsed[0].ceklisProduk, '✓ Sesuai');
  assert.equal(parsed[1].nomorResi, '');
  assert.equal(parsed[1].linkVideo, ''); // unsafe javascript: URL stripped
  assert.equal(parsed[1].product, 'Celana Chino (Abu) ×1');
  assert.equal(parsed[1].ceklisProduk, '☐ Belum Dicek');
});

test('packers round-trip preserves 6-digit PINs with leading zero and status', () => {
  const packers = [
    {
      nama: 'Budi',
      pin: '012345',
      peran: 'Packer',
      status: 'Aktif' as const,
      tanggalDitambahkan: '01/08/2025 08:00',
      gagalBerturut: 0,
      terkunciSampai: '',
      fotoProfilId: '',
      fotoProfilDataUrl: 'data:image/jpeg;base64,abc',
      lockedUntilMs: 0,
    },
  ];
  const values = serializePackersToSheetValues(packers);
  const parsed = parsePackersFromSheetValues(values, packers);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].pin, '012345');
  assert.equal(parsed[0].fotoProfilDataUrl, 'data:image/jpeg;base64,abc');
});

test('pickup, devices, and onboarding status round-trip cleanly', () => {
  const pickups = [
    {
      id: 'p1',
      nomorOrder: '261126AN0XTT7G',
      nomorResi: '',
      jenisPickup: 'Instant' as const,
      waktuPickup: '01/12/2026 10:15',
      tanggalPickup: '01/12/2026',
      jamPickup: '10:15',
      timestampMs: 1700000000000,
      namaPetugas: 'Andi',
      perangkat: 'HP-Gudang-01',
      videoUrl: '/api/pickup/video/sample.webm',
    },
  ];
  const parsedPickups = parsePickupRowsFromSheetValues(
    serializePickupRowsToSheetValues(pickups)
  );
  assert.equal(parsedPickups.length, 1);
  assert.equal(parsedPickups[0].jenisPickup, 'Instant');
  assert.equal(parsedPickups[0].videoUrl, '/api/pickup/video/sample.webm');

  const devices = [
    {
      namaPerangkat: 'HP-Gudang-01',
      aktif: 'Ya' as const,
      tanggalDitambahkan: '01/08/2025',
    },
  ];
  const parsedDevices = parseDevicesFromSheetValues(
    serializeDevicesToSheetValues(devices)
  );
  assert.deepEqual(parsedDevices, devices);

  const onboarding = { andi: true, budi: true, fajar: false };
  const parsedOnboarding = parseOnboardingFromSheetValues(
    serializeOnboardingToSheetValues(onboarding)
  );
  assert.deepEqual(parsedOnboarding, { andi: true, budi: true });
});

test('mergePackingRowsInitial preserves existing Sheet rows and appends non-duplicate app rows', () => {
  const sheetRows = [
    {
      nomorOrder: 'ORD-SHEET-1',
      nomorResi: 'SPX111',
      namaPacker: 'Siti',
      tanggalPacking: '01/12/2026',
      jamPacking: '09:00',
      linkVideo: '',
      perangkat: 'HP-Gudang-01',
    },
  ];
  const appRows = [
    {
      nomorOrder: 'ORD-SHEET-1',
      nomorResi: 'SPX111',
      namaPacker: 'Budi',
      tanggalPacking: '01/12/2026',
      jamPacking: '08:00',
      linkVideo: '',
      perangkat: 'HP-Gudang-01',
    },
    {
      nomorOrder: 'ORD-APP-2',
      nomorResi: 'SPX222',
      namaPacker: 'Andi',
      tanggalPacking: '01/12/2026',
      jamPacking: '10:00',
      linkVideo: '',
      perangkat: 'HP-Gudang-01',
    },
  ];
  const merged = mergePackingRowsInitial(sheetRows, appRows);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].namaPacker, 'Siti'); // Sheet row wins on conflict
  assert.equal(merged[1].nomorOrder, 'ORD-APP-2');
});

test('computeSyncFingerprint changes when data changes and stays stable otherwise', () => {
  const base = {
    orders: [],
    pickups: [],
    packers: [],
    devices: [],
    patterns: [],
    onboarding: { andi: true },
  };
  const fp1 = computeSyncFingerprint(base);
  const fp2 = computeSyncFingerprint({ ...base, onboarding: { andi: true } });
  const fp3 = computeSyncFingerprint({
    ...base,
    onboarding: { andi: true, fajar: true },
  });
  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fp3);
});

test('ALL_SYNCED_SHEET_TABS includes Data Pickup & Data Retur and parses 8-col/9-col pickup & retur sheets accurately', () => {
  assert.ok(ALL_SYNCED_SHEET_TABS.includes(SHEET_TABS.DATA_PICKUP));
  assert.ok(ALL_SYNCED_SHEET_TABS.includes(SHEET_TABS.DATA_RETUR));

  // Legacy 8-col Apps Script Data Pickup layout (Link Video before Perangkat)
  const legacy8Col = [
    [
      'Nomor Order',
      'Nomor Resi',
      'Jenis Pickup',
      'Nama Petugas',
      'Tanggal Pickup',
      'Jam Pickup',
      'Link Video',
      'Perangkat',
    ],
    [
      '261217PKP001',
      'SPXID12345',
      'Instant',
      'Andi',
      '17/12/2026',
      '14:20',
      'https://drive.google.com/file/d/pkp1/view',
      'HP-Gudang-01',
    ],
  ];
  const parsedLegacy = parsePickupRowsFromSheetValues(legacy8Col);
  assert.equal(parsedLegacy.length, 1);
  assert.equal(parsedLegacy[0].namaPetugas, 'Andi');
  assert.equal(parsedLegacy[0].perangkat, 'HP-Gudang-01');
  assert.equal(parsedLegacy[0].videoUrl, 'https://drive.google.com/file/d/pkp1/view');

  // Data Retur round-trip
  const returs = [
    {
      id: 'ret-1',
      nomorOrder: '261217RET001',
      nomorResi: 'SPXID99999',
      scannedCode: '261217RET001',
      sumber: 'Shopee' as const,
      kondisi: 'Barang Rusak',
      catatan: 'Segel robek',
      photos: [
        {
          id: 'p1',
          fileName: 'f1.jpg',
          url: 'https://drive.google.com/file/d/f1/view',
          capturedAt: '17/12/2026 11:00',
        },
      ],
      videoUrl: 'https://drive.google.com/file/d/v1/view',
      videoFileName: 'v1.mp4',
      videoDurationSeconds: 12,
      namaPetugas: 'Budi',
      perangkat: 'HP-Gudang-01',
      tanggalRetur: '17/12/2026',
      jamRetur: '11:00',
      timestampMs: 1700000000000,
      uploadStatus: 'synced' as const,
    },
  ];
  const parsedReturs = parseReturRowsFromSheetValues(
    serializeReturRowsToSheetValues(returs)
  );
  assert.equal(parsedReturs.length, 1);
  assert.equal(parsedReturs[0].nomorOrder, '261217RET001');
  assert.equal(parsedReturs[0].kondisi, 'Barang Rusak');
  assert.equal(parsedReturs[0].videoUrl, 'https://drive.google.com/file/d/v1/view');
  assert.equal(parsedReturs[0].photos.length, 1);
});

test('mergePackingRowsInitial backfills blank linkVideo, jamPacking, product, and ceklisProduk from appRows', () => {
  const sheetRows = [
    {
      nomorOrder: '2612175MXJ5PR5',
      nomorResi: '',
      namaPacker: 'Andi',
      tanggalPacking: '17/12/2026',
      jamPacking: '',
      linkVideo: '',
      perangkat: 'HP-Gudang-01',
      product: '',
      ceklisProduk: '',
    },
  ];
  const appRows = [
    {
      nomorOrder: '2612175MXJ5PR5',
      nomorResi: '',
      namaPacker: 'Andi',
      tanggalPacking: '17/12/2026',
      jamPacking: '16:50',
      linkVideo: 'https://drive.google.com/file/d/abc999/view',
      perangkat: 'HP-Gudang-01',
      product: 'Kaos Polos ×1',
      ceklisProduk: '✓ Sesuai',
    },
  ];
  const merged = mergePackingRowsInitial(sheetRows, appRows);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].linkVideo, 'https://drive.google.com/file/d/abc999/view');
  assert.equal(merged[0].jamPacking, '16:50');
  assert.equal(merged[0].product, 'Kaos Polos ×1');
  assert.equal(merged[0].ceklisProduk, '✓ Sesuai');
});

test('evaluateGasSchemaCompatibility detects legacy GAS deployments vs current v9 schema', () => {
  // Forbidden or non-ok payload is ignored (checked = false)
  const forbidden = evaluateGasSchemaCompatibility({
    status: 'forbidden',
    message: 'Token invalid',
  });
  assert.equal(forbidden.checked, false);
  assert.equal(forbidden.outdated, false);

  // Legacy GAS response without schemaVersion -> flagged outdated
  const legacy = evaluateGasSchemaCompatibility(
    {
      status: 'ok',
      service: 'PackBukti Google Apps Script API',
      timestamp: '17/12/2026 16:50',
    },
    '17/12/2026 17:00'
  );
  assert.equal(legacy.checked, true);
  assert.equal(legacy.outdated, true);
  assert.ok(legacy.missingFeatures.length >= 2);
  assert.ok(legacy.summaryMessage.includes(EXPECTED_GAS_SCHEMA_VERSION));

  // Partial 7-column GAS -> flagged outdated
  const partial7Col = evaluateGasSchemaCompatibility({
    status: 'ok',
    schemaVersion: EXPECTED_GAS_SCHEMA_VERSION,
    packingColumns: 7,
    tabs: ['Data Packing'],
  });
  assert.equal(partial7Col.checked, true);
  assert.equal(partial7Col.outdated, true);

  // Current v9 GAS -> checked & compatible
  const current = evaluateGasSchemaCompatibility({
    status: 'ok',
    schemaVersion: EXPECTED_GAS_SCHEMA_VERSION,
    packingColumns: 9,
    tabs: ['Data Packing', 'Data Pickup', 'Data Retur'],
  });
  assert.equal(current.checked, true);
  assert.equal(current.outdated, false);
  assert.equal(current.missingFeatures.length, 0);
});


