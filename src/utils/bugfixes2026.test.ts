import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeBase64Payload, DEFAULT_SETTINGS } from './storage';
import {
  buildDriveOrderFolderName,
  DEFAULT_POLA_NOMOR_ROWS,
  detectNumberTypeByPola,
  detectOrderSource,
  detectPickupPackageJenis,
  detectResiCourierInfo,
  EMPTY_DATA_FILTER_CRITERIA,
  evaluatePickupScan,
  evaluateSecondScanWhileRecording,
  filterOrderRowsAdvanced,
  formatPickupJenisForSheet,
  formatPickupJenisLabel,
  getWibDateTimeParts,
  isHighConfidenceShippingBarcode,
  matchOrderByBarcode,
  normalizePickupJenis,
  resolveEffectiveOrderSource,
  resolveOrderRowSource,
} from './packingLogic';
import { resolveReturOrderIdentity } from './returLogic';
import {
  doesResumableFolderPathMatchCategory,
  mergePickupRowsInitial,
  mergeReturRowsInitial,
  parsePackersFromSheetValues,
  parsePickupRowsFromSheetValues,
  serializePickupRowsToSheetValues,
} from './googleSheetsSync';
import { normalizePin6Digits } from './registration';
import {
  classifyGasAdminResult,
  parseGasResponseJson,
  verifyGasAdminActionResponse,
} from './gasSync';
import { matchPancakeOrderByCode } from './pancakePos';
import {
  isAnyCodeMatchingActiveLabel,
  createInitialSmartRescanState,
  evaluateSmartRescanCameraTick,
  DEFAULT_SMART_RESCAN_CONFIG,
} from './smartRescanStop';
import { getTargetCameraDimensions, getTargetVideoBitrate } from './hardware';
import { GOOGLE_APPS_SCRIPT_CODE } from './gasTemplate';
import {
  buildVideoWatermarkLines,
  formatVideoTimestampWib,
} from './videoTimestampStream';

test('sanitizeBase64Payload strips iOS Safari MIME with comma inside codecs', () => {
  const iosDataUrl =
    'data:video/mp4;codecs="avc1.42E01E,mp4a.40.2";base64,SGVsbG8gV29ybGQ=';
  assert.equal(sanitizeBase64Payload(iosDataUrl), 'SGVsbG8gV29ybGQ=');

  const standardDataUrl = 'data:video/webm;base64,QUJDREVGRw==';
  assert.equal(sanitizeBase64Payload(standardDataUrl), 'QUJDREVGRw==');

  const rawWithWhitespace = '  SGVs bG8=\r\n ';
  assert.equal(sanitizeBase64Payload(rawWithWhitespace), 'SGVsbG8=');

  // URL-safe base64 gets normalized to standard base64 with padding
  assert.equal(sanitizeBase64Payload('SGVs-G8_'), 'SGVs+G8/');
});

test('detectPickupPackageJenis classifies Shopee Instant 18-digit booking IDs and order-only scans as Instant', () => {
  // Image 4 real example: Shopee Instant 18-digit numeric booking ID
  assert.equal(detectPickupPackageJenis('340354865998080088'), 'Instant');
  assert.equal(detectPickupPackageJenis(''), 'Instant');
  assert.equal(detectPickupPackageJenis('GK-123456789'), 'Instant');
  assert.equal(detectPickupPackageJenis('GRABEXPRESS-998811'), 'Instant');
  assert.equal(
    detectPickupPackageJenis('261224Q7FE2HYF', {
      detectedType: 'nomorOrder',
      canonicalOrder: '261224Q7FE2HYF',
    }),
    'Instant'
  );

  // Regular shipping couriers remain Reguler
  assert.equal(detectPickupPackageJenis('SPXID06078691927C'), 'Reguler');
  assert.equal(detectPickupPackageJenis('JNAP-9928371122'), 'Reguler');
  assert.equal(detectPickupPackageJenis('JX1234567890'), 'Reguler');
});

test('evaluatePickupScan routes Shopee Instant order to Instant video path and SPXID to Reguler', () => {
  const orders = [
    {
      nomorOrder: '261224Q7FE2HYF',
      nomorResi: '340354865998080088',
      namaPacker: 'Andi',
      tanggalPacking: '25/12/2026',
      jamPacking: '10:00',
      perangkat: 'HP-Gudang-01',
      linkVideo: 'https://drive.google.com/file/d/abc/view',
    },
    {
      nomorOrder: '261224Q4HBAGVN',
      nomorResi: 'SPXID06078691927C',
      namaPacker: 'Andi',
      tanggalPacking: '25/12/2026',
      jamPacking: '10:05',
      perangkat: 'HP-Gudang-01',
      linkVideo: 'https://drive.google.com/file/d/def/view',
    },
  ];

  const instantRes = evaluatePickupScan(
    '261224Q7FE2HYF',
    orders,
    [],
    [],
    'Andi',
    'HP-Gudang-01'
  );
  assert.equal(instantRes.outcome, 'ready_for_instant_recording');
  if (instantRes.outcome === 'ready_for_instant_recording') {
    assert.equal(instantRes.jenisPickup, 'Instant');
    assert.equal(instantRes.nomorOrder, '261224Q7FE2HYF');
  }

  const regulerRes = evaluatePickupScan(
    'SPXID06078691927C',
    orders,
    [],
    [],
    'Andi',
    'HP-Gudang-01'
  );
  assert.equal(regulerRes.outcome, 'success');
  if (regulerRes.outcome === 'success') {
    assert.equal(regulerRes.jenisPickup, 'Reguler');
    assert.equal(regulerRes.nomorResi, 'SPXID06078691927C');
  }
});

test('isAnyCodeMatchingActiveLabel matches Shopee Instant multi-barcode frames reliably', () => {
  assert.equal(
    isAnyCodeMatchingActiveLabel(
      ['6BXU', '261224Q7FE2HYF'],
      ['261224Q7FE2HYF', '340354865998080088']
    ),
    true
  );
  assert.equal(
    isAnyCodeMatchingActiveLabel(['SPXID99999999999A'], ['261224Q7FE2HYF']),
    false
  );
});

test('Smart Re-Scan Stop completes hold smoothly even with brief QR/focus dropout', () => {
  const cfg = DEFAULT_SMART_RESCAN_CONFIG;
  const start = 5_000_000;
  let state = createInitialSmartRescanState(start);

  // 1. Arm after initial absence from camera past minRecordingBeforeArmMs + minAbsenceBeforeArmMs
  state = evaluateSmartRescanCameraTick(state, false, start + 10_000, cfg).nextState;
  assert.equal(state.phase, 'armed');

  // 2. Show label at t=12_000
  let tick = evaluateSmartRescanCameraTick(state, true, start + 12_000, cfg);
  state = tick.nextState;
  assert.equal(tick.shouldTriggerStop, false);
  assert.equal(state.phase, 'holding');

  // 3. Brief 1100ms frame dropout (QR temporarily obscures 1D barcode) -> stays within 1800ms grace
  tick = evaluateSmartRescanCameraTick(state, false, start + 13_100, cfg);
  state = tick.nextState;
  assert.equal(state.phase, 'holding', 'Hold timer must not reset on brief dropout');

  // 4. Label detected again at t=13_900 (>= holdToStopMs=1800ms since 12_000) -> triggers stop!
  tick = evaluateSmartRescanCameraTick(state, true, start + 13_900, cfg);
  assert.equal(tick.shouldTriggerStop, true);
  assert.equal(tick.holdProgressPct, 100);
});

test('HQ default settings and bitrates favor 1080p Full HD', () => {
  assert.equal(DEFAULT_SETTINGS.videoResolution, '1080p');
  assert.deepEqual(getTargetCameraDimensions('1080p'), { width: 1920, height: 1080 });
  assert.ok(getTargetVideoBitrate('1080p', true) >= 3_500_000);
  assert.ok(getTargetVideoBitrate('1080p', false) >= 4_500_000);
});

test('GAS template includes safe base64 decode, Drive sharing helper, unified dd/mm/yyyy/#order folder, and permanent Pancake ScriptProperties', () => {
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('function safeBase64DecodeInGas'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('function ensureDriveFileAccessibleInGas'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('1YBW-p8zSw0J8BpaWIY_1r8AvpqqC0ygl'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('livougallery@gmail.com'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('savePancakeConfig'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('getPancakeConfig'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('PACKBUKTI_PANCAKE_CONFIG'));
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes('function resolveUnifiedOrderFolderInGas'),
    'GAS must include resolveUnifiedOrderFolderInGas to merge Packing, Pickup, and Retur inside existing #<orderNumber> folder'
  );
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes('function lookupOrderAndPackingDateInGas'),
    'GAS must resolve nomorOrder and original tanggalPacking from Data Packing when scanning Resi'
  );
  assert.ok(
    !GOOGLE_APPS_SCRIPT_CODE.includes('getOrCreateSubFolder(dateFolder, "Retur")'),
    'Retur photos & videos must save directly into dd/mm/yyyy/#<nomorOrder> without a separate Retur subfolder'
  );
  assert.ok(
    !GOOGLE_APPS_SCRIPT_CODE.includes('Utilities.base64Decode(String(payload') &&
      !GOOGLE_APPS_SCRIPT_CODE.includes('Utilities.base64Decode(String(data'),
    'All payload base64 decoding should go through safeBase64DecodeInGas'
  );
});

test('detectPickupPackageJenis strictly treats ALL pure-digit resi as Instant and alphabetic-prefix resi as Reguler', () => {
  assert.equal(detectPickupPackageJenis('3403548659980'), 'Instant');
  assert.equal(detectPickupPackageJenis('340354865998080088'), 'Instant');
  assert.equal(detectPickupPackageJenis('1234567890'), 'Instant');
  assert.equal(detectPickupPackageJenis('SPXID06330541061C'), 'Reguler');
  assert.equal(detectPickupPackageJenis('JX5910284912'), 'Reguler');
  assert.equal(detectPickupPackageJenis('JNAP-99283711'), 'Reguler');
  assert.equal(detectPickupPackageJenis('SCP-1234567890'), 'Reguler');
});

test('Unified Drive folder path uses dd/mm/yyyy date folder and #<nomorOrder> order folder', () => {
  const sampleDate = new Date('2026-12-26T04:30:00.000Z'); // 11:30 WIB on 26/12/2026
  const wib = getWibDateTimeParts(sampleDate);
  assert.equal(wib.dateFolderDDMMYYYY, '26/12/2026');
  assert.equal(
    buildDriveOrderFolderName('261226UQ187W', 'SPXID06244026401C'),
    '#261226UQ187W'
  );
  assert.equal(
    buildDriveOrderFolderName('#261226UQ187W', 'SPXID06244026401C'),
    '#261226UQ187W'
  );
  assert.equal(
    buildDriveOrderFolderName('', 'SPXID06244026401C'),
    '#SPXID06244026401C'
  );
});

test('isHighConfidenceShippingBarcode enables instant 1-frame lock for real shipping/order/Instant barcodes', () => {
  assert.equal(isHighConfidenceShippingBarcode('SPXID06330541061C'), true);
  assert.equal(isHighConfidenceShippingBarcode('261224Q7FE2HYF'), true);
  assert.equal(isHighConfidenceShippingBarcode('340354865998080088'), true);
  assert.equal(isHighConfidenceShippingBarcode('3403548659980'), true);
  assert.equal(isHighConfidenceShippingBarcode('6BXU'), false);
  assert.equal(isHighConfidenceShippingBarcode('abc 123'), false);
});

test('videoTimestampStream formats WIB timestamp and watermark lines accurately', () => {
  const sampleDate = new Date('2026-12-26T04:38:09.000Z'); // 11:38:09 WIB
  assert.equal(formatVideoTimestampWib(sampleDate), '26/12/2026 11:38:09 WIB');
  const lines = buildVideoWatermarkLines({
    nowDate: sampleDate,
    modeLabel: 'PACKING',
    identifier: '#261226UQ187W',
    officerName: 'Andi',
  });
  assert.equal(lines.primaryLine, '26/12/2026 11:38:09 WIB');
  assert.equal(lines.secondaryLine, 'PACKING · #261226UQ187W · Andi');
});

test('Instant & Sameday courier resi patterns (Grab Shopee IN-2-, Blitz-ID BEMAWB-, Anteraja Sameday TSA-, Grab TikTok SD-2-) classify accurately and require pickup video', () => {
  const cases = [
    {
      resi: 'IN-2-0ITLIO8M72QIE6S7GJ87',
      order: '261231B2QYAU64',
      expectedService: 'Instant',
      expectedCourier: 'Grab',
      expectedSource: 'Shopee',
      expectedBadge: 'Instant · Grab Shopee',
      expectedSheet: 'Instant (Grab Shopee)',
    },
    {
      resi: 'IN-1-99887766AABBCCDD',
      order: '',
      expectedService: 'Instant',
      expectedCourier: 'Grab',
      expectedSource: 'Shopee',
      expectedBadge: 'Instant · Grab Shopee',
      expectedSheet: 'Instant (Grab Shopee)',
    },
    {
      resi: 'BEMAWB-00002754359',
      order: '588127920791324527',
      expectedService: 'Sameday',
      expectedCourier: 'Blitz-ID',
      expectedSource: 'TikTok',
      expectedBadge: 'Sameday · Blitz-ID',
      expectedSheet: 'Sameday (Blitz-ID)',
    },
    {
      resi: 'BEMAWB00002754359',
      order: '',
      expectedService: 'Sameday',
      expectedCourier: 'Blitz-ID',
      expectedSource: 'Lainnya',
      expectedBadge: 'Sameday · Blitz-ID',
      expectedSheet: 'Sameday (Blitz-ID)',
    },
    {
      resi: 'TSA-80871680909',
      order: '',
      expectedService: 'Sameday',
      expectedCourier: 'Anteraja Sameday',
      expectedSource: 'Lainnya',
      expectedBadge: 'Sameday · Anteraja Sameday',
      expectedSheet: 'Sameday (Anteraja Sameday)',
    },
    {
      resi: 'TSA80871680909',
      order: '',
      expectedService: 'Sameday',
      expectedCourier: 'Anteraja Sameday',
      expectedSource: 'Lainnya',
      expectedBadge: 'Sameday · Anteraja Sameday',
      expectedSheet: 'Sameday (Anteraja Sameday)',
    },
    {
      resi: 'SD-2-0HY7IN3PMVOXX6QTO9P7',
      order: '',
      expectedService: 'Instant',
      expectedCourier: 'Grab',
      expectedSource: 'TikTok',
      expectedBadge: 'Instant · Grab TikTok',
      expectedSheet: 'Instant (Grab TikTok)',
    },
    {
      resi: 'SD-1-88776655XYZABC12',
      order: '',
      expectedService: 'Instant',
      expectedCourier: 'Grab',
      expectedSource: 'TikTok',
      expectedBadge: 'Instant · Grab TikTok',
      expectedSheet: 'Instant (Grab TikTok)',
    },
  ] as const;

  for (const c of cases) {
    const info = detectResiCourierInfo(c.resi, c.order);
    assert.ok(info, `Expected courier info for ${c.resi}`);
    assert.equal(info.serviceType, c.expectedService);
    assert.equal(info.courierName, c.expectedCourier);
    assert.equal(info.badgeLabel, c.expectedBadge);
    assert.equal(info.sheetJenisLabel, c.expectedSheet);
    assert.equal(info.isVideoRequiredPickup, true);

    assert.equal(detectOrderSource(c.order, c.resi), c.expectedSource);
    assert.equal(detectPickupPackageJenis(c.resi), 'Instant');
    assert.equal(isHighConfidenceShippingBarcode(c.resi), true);
    assert.equal(
      detectNumberTypeByPola(c.resi, DEFAULT_POLA_NOMOR_ROWS),
      'nomorResi'
    );
    // Must still be detected as nomorResi even if legacy Sheet Pola Nomor has no matching row
    assert.equal(detectNumberTypeByPola(c.resi, []), 'nomorResi');
    assert.equal(
      formatPickupJenisLabel(c.resi, c.order, 'Instant'),
      c.expectedBadge
    );
    assert.equal(
      formatPickupJenisForSheet(c.resi, c.order, 'Instant'),
      c.expectedSheet
    );

    const evalRes = evaluatePickupScan(
      c.resi,
      [
        {
          nomorOrder: c.order,
          nomorResi: c.resi,
          namaPacker: 'Andi',
          tanggalPacking: '31/12/2026',
          jamPacking: '14:00',
          perangkat: 'HP-Gudang-01',
          linkVideo: 'https://drive.google.com/file/d/vid123/view',
        },
      ],
      [],
      [],
      'Andi',
      'HP-Gudang-01'
    );
    assert.equal(
      evalRes.outcome,
      'ready_for_instant_recording',
      `Pickup scan for ${c.resi} must trigger video recording instead of Reguler`
    );
  }

  // Round-trip Google Sheets serialization/parsing keeps Instant/Sameday labels & Instant pickupJenis
  const serialized = serializePickupRowsToSheetValues(
    cases.map((c, idx) => ({
      id: `p_${idx}`,
      nomorOrder: c.order,
      nomorResi: c.resi,
      jenisPickup: 'Instant' as const,
      waktuPickup: '31/12/2026 14:15',
      tanggalPickup: '31/12/2026',
      jamPickup: '14:15',
      timestampMs: Date.now(),
      namaPetugas: 'Andi',
      perangkat: 'HP-Gudang-01',
      videoUrl: 'https://drive.google.com/file/d/pkp1/view',
    }))
  );
  assert.equal(serialized[1][2], 'Instant (Grab Shopee)');
  assert.equal(serialized[2][2], 'Instant (Grab Shopee)');
  assert.equal(serialized[3][2], 'Sameday (Blitz-ID)');
  assert.equal(serialized[4][2], 'Sameday (Blitz-ID)');
  assert.equal(serialized[5][2], 'Sameday (Anteraja Sameday)');
  assert.equal(serialized[6][2], 'Sameday (Anteraja Sameday)');
  assert.equal(serialized[7][2], 'Instant (Grab TikTok)');
  assert.equal(serialized[8][2], 'Instant (Grab TikTok)');

  const parsed = parsePickupRowsFromSheetValues(serialized);
  assert.equal(parsed.length, cases.length);
  for (let i = 0; i < cases.length; i++) {
    assert.equal(parsed[i].jenisPickup, 'Instant');
    assert.equal(parsed[i].sumber, cases[i].expectedSource);
  }
});

test('normalizePickupJenis & resolveEffectiveOrderSource prevent Instant/Sameday downgrade and upgrade stale Lainnya', () => {
  assert.equal(
    normalizePickupJenis('Instant (Grab Shopee)', 'IN-2-0ITLIO8M72QIE6S7GJ87'),
    'Instant'
  );
  assert.equal(
    normalizePickupJenis('Sameday (Blitz-ID)', 'BEMAWB-00002754359'),
    'Instant'
  );
  assert.equal(
    normalizePickupJenis('Sameday (Anteraja Sameday)', 'TSA-80871680909'),
    'Instant'
  );
  assert.equal(
    normalizePickupJenis('Instant (Grab TikTok)', 'SD-2-0HY7IN3PMVOXX6QTO9P7'),
    'Instant'
  );
  // Data lama yg keliru tersimpan sbg Reguler tetap terdeteksi Instant/Sameday dari resi
  assert.equal(
    normalizePickupJenis('Reguler', 'IN-2-0ITLIO8M7256JZ3JWLA7'),
    'Instant'
  );
  assert.equal(
    normalizePickupJenis('Reguler', 'BEMAWB-00002754359'),
    'Instant'
  );
  // Resi reguler asli tetap Reguler
  assert.equal(
    normalizePickupJenis('Reguler', 'SPXID06482173922A'),
    'Reguler'
  );
  assert.equal(
    normalizePickupJenis('Reguler', 'JX9827162534'),
    'Reguler'
  );

  // Stale 'Lainnya' di-upgrade ke Shopee / TikTok berdasarkan resi/order
  assert.equal(
    resolveEffectiveOrderSource('Lainnya', '', 'IN-2-0ITLIO8M72QIE6S7GJ87'),
    'Shopee'
  );
  assert.equal(
    resolveEffectiveOrderSource('Lainnya', '', 'SD-2-0HY7IN3PMVOXX6QTO9P7'),
    'TikTok'
  );
  assert.equal(
    resolveEffectiveOrderSource('Shopee', '', 'BEMAWB-00002754359'),
    'Shopee'
  );
});

test('mergePickupRowsInitial deduplicates order-only vs resi-only rows and preserves videoUrl', () => {
  const sheetRows = [
    {
      id: 'sheet-1',
      nomorOrder: '261231B2QYAU64',
      nomorResi: 'IN-2-0ITLIO8M7256JZ3JWLA7',
      jenisPickup: 'Instant' as const,
      waktuPickup: '31/12/2026 14:03',
      tanggalPickup: '31/12/2026',
      jamPickup: '14:03',
      timestampMs: 1000,
      namaPetugas: 'Andi',
      perangkat: 'HP-01',
      videoUrl: undefined,
    },
  ];
  const localRows = [
    {
      id: 'local-1',
      nomorOrder: '',
      nomorResi: 'IN-2-0ITLIO8M7256JZ3JWLA7',
      jenisPickup: 'Instant' as const,
      waktuPickup: '31/12/2026 14:03',
      tanggalPickup: '31/12/2026',
      jamPickup: '14:03',
      timestampMs: 1000,
      namaPetugas: 'Andi',
      perangkat: 'HP-01',
      videoUrl: '/api/pickups/video/local-1',
      durasiDetik: 14,
      durasiFormatted: '00:14',
    },
  ];

  const merged = mergePickupRowsInitial(sheetRows, localRows);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].nomorOrder, '261231B2QYAU64');
  assert.equal(merged[0].nomorResi, 'IN-2-0ITLIO8M7256JZ3JWLA7');
  assert.equal(merged[0].videoUrl, '/api/pickups/video/local-1');
  assert.equal(merged[0].durasiFormatted, '00:14');
  assert.equal(merged[0].jenisPickup, 'Instant');
  assert.equal(merged[0].sumber, 'Shopee');
});

test('filterOrderRowsAdvanced matches courier names (Grab, Blitz-ID, Anteraja, Sameday) and product names', () => {
  const rows = [
    {
      nomorOrder: '261231B2QYAU64',
      nomorResi: 'IN-2-0ITLIO8M7256JZ3JWLA7',
      namaPacker: 'Andi',
      tanggalPacking: '31/12/2026',
      jamPacking: '13:00',
      linkVideo: 'https://drive.google.com/file/d/v1/view',
      perangkat: 'HP-01',
      product: 'LIVOU - Rowe Knit Tee (Eclipse Black)',
      sumber: 'Shopee' as const,
    },
    {
      nomorOrder: '588127920791324527',
      nomorResi: 'BEMAWB-00002754359',
      namaPacker: 'Budi',
      tanggalPacking: '31/12/2026',
      jamPacking: '13:05',
      linkVideo: 'https://drive.google.com/file/d/v2/view',
      perangkat: 'HP-01',
      product: 'CSSCA - Carriere Dress',
      sumber: 'TikTok' as const,
    },
    {
      nomorOrder: '588127920791399999',
      nomorResi: 'TSA-80871680909',
      namaPacker: 'Budi',
      tanggalPacking: '31/12/2026',
      jamPacking: '13:10',
      linkVideo: 'https://drive.google.com/file/d/v3/view',
      perangkat: 'HP-01',
      product: 'Nara Dress Ivory',
      sumber: 'TikTok' as const,
    },
  ];

  const grabResults = filterOrderRowsAdvanced(rows, [], {
    ...EMPTY_DATA_FILTER_CRITERIA,
    searchTerm: 'Grab',
  });
  assert.equal(grabResults.length, 1);
  assert.equal(grabResults[0].nomorResi, 'IN-2-0ITLIO8M7256JZ3JWLA7');

  const blitzResults = filterOrderRowsAdvanced(rows, [], {
    ...EMPTY_DATA_FILTER_CRITERIA,
    searchTerm: 'Blitz-ID',
  });
  assert.equal(blitzResults.length, 1);
  assert.equal(blitzResults[0].nomorResi, 'BEMAWB-00002754359');

  const samedayResults = filterOrderRowsAdvanced(rows, [], {
    ...EMPTY_DATA_FILTER_CRITERIA,
    searchTerm: 'Sameday',
  });
  assert.equal(samedayResults.length, 2);

  const productResults = filterOrderRowsAdvanced(rows, [], {
    ...EMPTY_DATA_FILTER_CRITERIA,
    searchTerm: 'Carriere Dress',
  });
  assert.equal(productResults.length, 1);
  assert.equal(productResults[0].nomorOrder, '588127920791324527');
});

test('matchPancakeOrderByCode matches partner.tracking_number and hyphen-insensitive Instant/Sameday resi', () => {
  const orders = [
    {
      id: 'ord-1',
      display_id: '588127920791324527',
      partner: { tracking_number: 'BEMAWB00002754359' },
      items: [{ variation_info: { name: 'Carriere Dress' }, quantity: 1 }],
    },
    {
      id: 'ord-2',
      display_id: '261231B2QYAU64',
      partner_info: { tracking_number: 'IN-2-0ITLIO8M72QIE6S7GJ87' },
      items: [{ variation_info: { name: 'Rowe Knit Tee' }, quantity: 1 }],
    },
  ];

  const matchedBlitz = matchPancakeOrderByCode(orders, ['BEMAWB-00002754359']);
  assert.ok(matchedBlitz);
  assert.equal(matchedBlitz.nomorOrder, '588127920791324527');

  const matchedGrabNoHyphen = matchPancakeOrderByCode(orders, ['IN20ITLIO8M72QIE6S7GJ87']);
  assert.ok(matchedGrabNoHyphen);
  assert.equal(matchedGrabNoHyphen.nomorOrder, '261231B2QYAU64');
});

test('GOOGLE_APPS_SCRIPT_CODE parses as valid JavaScript with properly escaped Instant/Sameday regexes', () => {
  assert.doesNotThrow(() => {
    // Parse-only check: memverifikasi tidak ada syntax error atau escaping regex rusak di template Apps Script
    // eslint-disable-next-line no-new-func
    new Function(GOOGLE_APPS_SCRIPT_CODE);
  });
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^IN-\\d+-[A-Za-z0-9-]+$/i'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^SD-\\d+-[A-Za-z0-9-]+$/i'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^BEMAWB-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$/i'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^TSA-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$/i'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^34\\d{11,20}$/'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^GK-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$/i'));
});

test('Shopee Instant (3410239596419072880), Gojek (GK-11-902358489), and Reguler Shopee/TikTok classification', () => {
  // 1. Resi Instant milik Shopee (3410239596419072880 & variasi mirip 34...)
  for (const shopeeInstResi of [
    '3410239596419072880',
    '3410239595338752880',
    '3403143721736192126',
    '340354865998080088',
  ]) {
    assert.equal(detectNumberTypeByPola(shopeeInstResi, DEFAULT_POLA_NOMOR_ROWS), 'nomorResi');
    assert.equal(detectOrderSource('', shopeeInstResi), 'Shopee');
    assert.equal(detectOrderSource(shopeeInstResi, ''), 'Shopee');
    assert.equal(detectPickupPackageJenis(shopeeInstResi), 'Instant');
    const info = detectResiCourierInfo(shopeeInstResi);
    assert.ok(info);
    assert.equal(info.serviceType, 'Instant');
    assert.equal(info.courierName, 'Shopee Instant');
    assert.equal(info.badgeLabel, 'Instant · Shopee');
    assert.equal(info.sheetJenisLabel, 'Instant (Shopee)');
    assert.equal(formatPickupJenisLabel(shopeeInstResi, '', 'Instant'), 'Instant · Shopee');
    assert.equal(formatPickupJenisForSheet(shopeeInstResi, '', 'Instant'), 'Instant (Shopee)');
    assert.equal(isHighConfidenceShippingBarcode(shopeeInstResi), true);
  }

  // 2. Resi Instant milik Gojek (GK-11-902358489 & variasi mirip GK-...)
  for (const gojekResi of ['GK-11-902358489', 'GK-12-8877665544', 'GK-110492817']) {
    assert.equal(detectNumberTypeByPola(gojekResi, DEFAULT_POLA_NOMOR_ROWS), 'nomorResi');
    assert.equal(detectPickupPackageJenis(gojekResi), 'Instant');
    const info = detectResiCourierInfo(gojekResi);
    assert.ok(info);
    assert.equal(info.serviceType, 'Instant');
    assert.equal(info.courierName, 'Gojek');
    assert.equal(info.badgeLabel, 'Instant · Gojek');
    assert.equal(info.sheetJenisLabel, 'Instant (Gojek)');
    assert.equal(formatPickupJenisLabel(gojekResi, '', 'Instant'), 'Instant · Gojek');
    assert.equal(formatPickupJenisForSheet(gojekResi, '', 'Instant'), 'Instant (Gojek)');
    assert.equal(isHighConfidenceShippingBarcode(gojekResi), true);
  }

  // 3. Evaluasi Pickup Scan memicu video untuk Shopee Instant & Gojek
  const packedRows = [
    {
      nomorOrder: '261231SHOPEE01',
      nomorResi: '3410239596419072880',
      namaPacker: 'Andi',
      tanggalPacking: '31/12/2026',
      jamPacking: '14:00',
      linkVideo: 'https://drive.google.com/file/d/v-sp-inst/view',
      perangkat: 'HP-01',
    },
    {
      nomorOrder: '261231GOJEK001',
      nomorResi: 'GK-11-902358489',
      namaPacker: 'Andi',
      tanggalPacking: '31/12/2026',
      jamPacking: '14:05',
      linkVideo: 'https://drive.google.com/file/d/v-gk/view',
      perangkat: 'HP-01',
    },
    {
      nomorOrder: '261231REGSP001',
      nomorResi: 'SPXID06482173922A',
      namaPacker: 'Andi',
      tanggalPacking: '31/12/2026',
      jamPacking: '14:10',
      linkVideo: 'https://drive.google.com/file/d/v-reg-sp/view',
      perangkat: 'HP-01',
    },
    {
      nomorOrder: '588127920791324527',
      nomorResi: 'JX5910284912',
      namaPacker: 'Andi',
      tanggalPacking: '31/12/2026',
      jamPacking: '14:15',
      linkVideo: 'https://drive.google.com/file/d/v-reg-tt/view',
      perangkat: 'HP-01',
    },
  ];

  const evalShopeeInst = evaluatePickupScan(
    '3410239596419072880',
    packedRows,
    [],
    [],
    'Andi',
    'HP-01',
    new Date(),
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.equal(evalShopeeInst.outcome, 'ready_for_instant_recording');

  const evalGojek = evaluatePickupScan(
    'GK-11-902358489',
    packedRows,
    [],
    [],
    'Andi',
    'HP-01',
    new Date(),
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.equal(evalGojek.outcome, 'ready_for_instant_recording');

  // 4. Paket tanpa kode khusus -> Reguler Shopee & Reguler TikTok (tanpa video)
  const evalRegShopee = evaluatePickupScan(
    'SPXID06482173922A',
    packedRows,
    [],
    [],
    'Andi',
    'HP-01',
    new Date(),
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.equal(evalRegShopee.outcome, 'success');
  assert.equal(
    formatPickupJenisLabel('SPXID06482173922A', '261231REGSP001', 'Reguler'),
    'Reguler · Shopee'
  );
  assert.equal(
    formatPickupJenisForSheet('SPXID06482173922A', '261231REGSP001', 'Reguler'),
    'Reguler Shopee'
  );

  const evalRegTiktok = evaluatePickupScan(
    'JX5910284912',
    packedRows,
    [],
    [],
    'Andi',
    'HP-01',
    new Date(),
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.equal(evalRegTiktok.outcome, 'success');
  assert.equal(
    formatPickupJenisLabel('JX5910284912', '588127920791324527', 'Reguler'),
    'Reguler · TikTok'
  );
  assert.equal(
    formatPickupJenisForSheet('JX5910284912', '588127920791324527', 'Reguler'),
    'Reguler TikTok'
  );

  // 5. Round-trip Sheet serialize + parse & Tab Data search
  const serialized = serializePickupRowsToSheetValues([
    {
      id: 'p1',
      nomorOrder: '261231SHOPEE01',
      nomorResi: '3410239596419072880',
      jenisPickup: 'Instant',
      waktuPickup: '31/12/2026 14:20',
      tanggalPickup: '31/12/2026',
      jamPickup: '14:20',
      timestampMs: 1000,
      namaPetugas: 'Andi',
      perangkat: 'HP-01',
    },
    {
      id: 'p2',
      nomorOrder: '261231GOJEK001',
      nomorResi: 'GK-11-902358489',
      jenisPickup: 'Instant',
      waktuPickup: '31/12/2026 14:21',
      tanggalPickup: '31/12/2026',
      jamPickup: '14:21',
      timestampMs: 2000,
      namaPetugas: 'Andi',
      perangkat: 'HP-01',
    },
    {
      id: 'p3',
      nomorOrder: '261231REGSP001',
      nomorResi: 'SPXID06482173922A',
      jenisPickup: 'Reguler',
      waktuPickup: '31/12/2026 14:22',
      tanggalPickup: '31/12/2026',
      jamPickup: '14:22',
      timestampMs: 3000,
      namaPetugas: 'Andi',
      perangkat: 'HP-01',
    },
    {
      id: 'p4',
      nomorOrder: '588127920791324527',
      nomorResi: 'JX5910284912',
      jenisPickup: 'Reguler',
      waktuPickup: '31/12/2026 14:23',
      tanggalPickup: '31/12/2026',
      jamPickup: '14:23',
      timestampMs: 4000,
      namaPetugas: 'Andi',
      perangkat: 'HP-01',
    },
  ]);
  assert.equal(serialized[1][2], 'Instant (Shopee)');
  assert.equal(serialized[2][2], 'Instant (Gojek)');
  assert.equal(serialized[3][2], 'Reguler Shopee');
  assert.equal(serialized[4][2], 'Reguler TikTok');

  const parsed = parsePickupRowsFromSheetValues(serialized);
  assert.equal(parsed[0].jenisPickup, 'Instant');
  assert.equal(parsed[0].sumber, 'Shopee');
  assert.equal(parsed[1].jenisPickup, 'Instant');
  assert.equal(parsed[2].jenisPickup, 'Reguler');
  assert.equal(parsed[2].sumber, 'Shopee');
  assert.equal(parsed[3].jenisPickup, 'Reguler');
  assert.equal(parsed[3].sumber, 'TikTok');

  // Search di Tab Data untuk Gojek, Reguler Shopee, dan Reguler TikTok
  assert.equal(
    filterOrderRowsAdvanced(packedRows, [], {
      ...EMPTY_DATA_FILTER_CRITERIA,
      searchTerm: 'Gojek',
    }).length,
    1
  );
  assert.equal(
    filterOrderRowsAdvanced(packedRows, [], {
      ...EMPTY_DATA_FILTER_CRITERIA,
      searchTerm: 'Reguler Shopee',
    }).length,
    1
  );
  assert.equal(
    filterOrderRowsAdvanced(packedRows, [], {
      ...EMPTY_DATA_FILTER_CRITERIA,
      searchTerm: 'Reguler TikTok',
    }).length,
    1
  );
});

test('Legacy Lainnya source upgrades cleanly in Data & Retur views, and Instant resi pairs bidirectionally during recording', () => {
  const legacyShopeeInstRow = {
    nomorOrder: '',
    nomorResi: '3410239596419072880',
    namaPacker: 'Andi',
    tanggalPacking: '31/12/2026',
    jamPacking: '14:30',
    linkVideo: 'https://drive.google.com/file/d/v-leg-sp/view',
    perangkat: 'HP-01',
    sumber: 'Lainnya' as const,
  };
  const legacyGrabShopeeRow = {
    ...legacyShopeeInstRow,
    nomorResi: 'IN-2-0ITLIO8M72QIE6S7GJ87',
  };
  const legacyGrabTiktokRow = {
    ...legacyShopeeInstRow,
    nomorResi: 'SD-2-0HY7IN3PMVOXX6QTO9P7',
  };
  const trulyUnknownRow = {
    ...legacyShopeeInstRow,
    nomorOrder: 'CUSTOM-001',
    nomorResi: 'CUSTOM-RESI-001',
  };

  assert.equal(resolveOrderRowSource(legacyShopeeInstRow), 'Shopee');
  assert.equal(resolveOrderRowSource(legacyGrabShopeeRow), 'Shopee');
  assert.equal(resolveOrderRowSource(legacyGrabTiktokRow), 'TikTok');
  assert.equal(resolveOrderRowSource(trulyUnknownRow), 'Lainnya');

  // Filter sumber Shopee / TikTok menemukan baris lama yang sebelumnya tersimpan sebagai Lainnya
  const shopeeFiltered = filterOrderRowsAdvanced(
    [legacyShopeeInstRow, legacyGrabShopeeRow, legacyGrabTiktokRow, trulyUnknownRow],
    [],
    { ...EMPTY_DATA_FILTER_CRITERIA, sumber: 'Shopee' }
  );
  assert.equal(shopeeFiltered.length, 2);

  const tiktokFiltered = filterOrderRowsAdvanced(
    [legacyShopeeInstRow, legacyGrabShopeeRow, legacyGrabTiktokRow, trulyUnknownRow],
    [],
    { ...EMPTY_DATA_FILTER_CRITERIA, sumber: 'TikTok' }
  );
  assert.equal(tiktokFiltered.length, 1);
  assert.equal(tiktokFiltered[0].nomorResi, 'SD-2-0HY7IN3PMVOXX6QTO9P7');

  // Retur identity upgrade dari baris Data Packing lama yang masih 'Lainnya'
  const returMatchedShopee = resolveReturOrderIdentity(
    '3410239596419072880',
    [legacyShopeeInstRow],
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.ok(returMatchedShopee);
  assert.equal(returMatchedShopee.sumber, 'Shopee');
  assert.equal(returMatchedShopee.detectedLabel, 'Nomor Resi');

  const returMatchedTiktok = resolveReturOrderIdentity(
    'SD-2-0HY7IN3PMVOXX6QTO9P7',
    [legacyGrabTiktokRow],
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.ok(returMatchedTiktok);
  assert.equal(returMatchedTiktok.sumber, 'TikTok');
  assert.equal(returMatchedTiktok.detectedLabel, 'Nomor Resi');

  // Direct Retur scan tanpa baris Data Packing tetap mengenali 34... dan GK-... sebagai Nomor Resi (bukan Nomor Order)
  const directShopeeInst = resolveReturOrderIdentity(
    '3410239596419072880',
    [],
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.ok(directShopeeInst);
  assert.equal(directShopeeInst.detectedLabel, 'Nomor Resi');
  assert.equal(directShopeeInst.nomorResi, '3410239596419072880');
  assert.equal(directShopeeInst.nomorOrder, '');
  assert.equal(directShopeeInst.sumber, 'Shopee');

  const directGojek = resolveReturOrderIdentity(
    'GK-11-902358489',
    [],
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.ok(directGojek);
  assert.equal(directGojek.detectedLabel, 'Nomor Resi');
  assert.equal(directGojek.nomorResi, 'GK-11-902358489');
  assert.equal(directGojek.nomorOrder, '');

  // Pairing dua arah saat rekaman berlangsung: Order dulu lalu Resi, dan Resi dulu lalu Order
  const orderFirst = matchOrderByBarcode('261231B2QYAU64', [], DEFAULT_POLA_NOMOR_ROWS);
  assert.equal(orderFirst.needsTypeSelection, false);
  const pairResiSecond = evaluateSecondScanWhileRecording(
    '3410239596419072880',
    orderFirst,
    [],
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.equal(pairResiSecond.outcome, 'complete_second_number');
  if (pairResiSecond.outcome === 'complete_second_number') {
    assert.equal(pairResiSecond.completedColumn, 'nomorResi');
    assert.equal(pairResiSecond.updatedOrder.nomorOrder, '261231B2QYAU64');
    assert.equal(pairResiSecond.updatedOrder.nomorResi, '3410239596419072880');
  }

  const resiFirst = matchOrderByBarcode('3410239596419072880', [], DEFAULT_POLA_NOMOR_ROWS);
  assert.equal(resiFirst.needsTypeSelection, false);
  const pairOrderSecond = evaluateSecondScanWhileRecording(
    '261231B2QYAU64',
    resiFirst,
    [],
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.equal(pairOrderSecond.outcome, 'complete_second_number');
  if (pairOrderSecond.outcome === 'complete_second_number') {
    assert.equal(pairOrderSecond.completedColumn, 'nomorOrder');
    assert.equal(pairOrderSecond.updatedOrder.nomorOrder, '261231B2QYAU64');
    assert.equal(pairOrderSecond.updatedOrder.nomorResi, '3410239596419072880');
  }

  // Gojek resi dulu lalu Order Shopee
  const gojekFirst = matchOrderByBarcode('GK-11-902358489', [], DEFAULT_POLA_NOMOR_ROWS);
  assert.equal(gojekFirst.needsTypeSelection, false);
  const pairOrderAfterGojek = evaluateSecondScanWhileRecording(
    '261231B2QYAU64',
    gojekFirst,
    [],
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.equal(pairOrderAfterGojek.outcome, 'complete_second_number');
});

test('mergeReturRowsInitial preserves local server videoUrl when Sheet video is blank and upgrades to Google Drive URL once synced', () => {
  const sheetRowMissingVideo = {
    id: 'ret_sheet_12_JX4526814285',
    nomorOrder: '',
    nomorResi: 'JX4526814285',
    scannedCode: 'JX4526814285',
    sumber: 'TikTok' as const,
    kondisi: 'Barang Baik / Lengkap',
    catatan: '',
    photos: [
      { id: 'p1', fileName: 'f1.jpg', url: 'https://drive.google.com/file/d/1/view', capturedAt: '02/01/2027 13:35' },
      { id: 'p2', fileName: 'f2.jpg', url: 'https://drive.google.com/file/d/2/view', capturedAt: '02/01/2027 13:35' },
      { id: 'p3', fileName: 'f3.jpg', url: 'https://drive.google.com/file/d/3/view', capturedAt: '02/01/2027 13:35' },
      { id: 'p4', fileName: 'f4.jpg', url: 'https://drive.google.com/file/d/4/view', capturedAt: '02/01/2027 13:35' },
    ],
    videoUrl: '',
    videoFileName: '',
    videoDurationSeconds: 0,
    namaPetugas: 'Andi',
    perangkat: 'HP-Gudang-01',
    tanggalRetur: '02/01/2027',
    jamRetur: '13:35',
    timestampMs: 1000,
    uploadStatus: 'synced' as const,
  };

  const localRowWithVideo = {
    ...sheetRowMissingVideo,
    id: 'ret_1767335700_abc1',
    videoUrl: '/api/returs/media/ret_1767335700_abc1_vid.mp4',
    videoFileName: 'Retur_Video_JX4526814285.mp4',
    videoDurationSeconds: 43,
    timestampMs: 2000,
  };

  // 1. Saat Sheet belum punya Link Video, video lokal di server tetap dipertahankan agar bisa diputar & di-auto-sync ke Drive!
  const mergedBeforeDriveSync = mergeReturRowsInitial([sheetRowMissingVideo], [localRowWithVideo]);
  assert.equal(mergedBeforeDriveSync.length, 1);
  assert.equal(mergedBeforeDriveSync[0].id, 'ret_1767335700_abc1');
  assert.equal(mergedBeforeDriveSync[0].videoUrl, '/api/returs/media/ret_1767335700_abc1_vid.mp4');
  assert.equal(mergedBeforeDriveSync[0].videoDurationSeconds, 43);
  assert.equal(mergedBeforeDriveSync[0].photos.length, 4);

  // 2. Setelah Drive sync berhasil, link https://drive.google.com/... selalu menang menggantikan /api/returs/media/...
  const sheetRowWithDriveVideo = {
    ...sheetRowMissingVideo,
    videoUrl: 'https://drive.google.com/file/d/driveReturVid99/view?usp=drivesdk',
  };
  const mergedAfterDriveSync = mergeReturRowsInitial([sheetRowWithDriveVideo], [localRowWithVideo]);
  assert.equal(mergedAfterDriveSync.length, 1);
  assert.equal(
    mergedAfterDriveSync[0].videoUrl,
    'https://drive.google.com/file/d/driveReturVid99/view?usp=drivesdk'
  );

  // 3. Template GAS tetap valid JS dan mendukung categoryFolder, lookupOrderAndPackingDateInGas, videoFileId, dan moveTo folder Retur/Pickup
  assert.doesNotThrow(() => {
    // eslint-disable-next-line no-new-func
    new Function(GOOGLE_APPS_SCRIPT_CODE);
  });
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('metaInit.categoryFolder'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('rData.videoFileId'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('pData.videoFileId'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('preReturVidFile.moveTo(itemFolder)'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('prePickupFile.moveTo(prePickupResolved.orderFolder)'));
});

test('doesResumableFolderPathMatchCategory rejects old GAS Proses Kirim path for Retur uploads so video lands inside Retur/#Order folder', () => {
  // Old GAS deployment returned /Proses Kirim/ even when categoryFolder='Retur' was sent
  assert.equal(
    doesResumableFolderPathMatchCategory(
      '/Rekaman_Packing_ECommerce/02/01/2027/Proses Kirim/#SPXID06551941904C/',
      'Retur'
    ),
    false
  );
  // Missing folderPath for Retur also triggers safe fallback
  assert.equal(doesResumableFolderPathMatchCategory('', 'Retur'), false);
  // Updated GAS v12 returns /Retur/ -> matches!
  assert.equal(
    doesResumableFolderPathMatchCategory(
      '/Rekaman_Packing_ECommerce/02/01/2027/Retur/#SPXID06551941904C/',
      'Retur'
    ),
    true
  );
  // Proses Kirim & Pickup accept /Proses Kirim/
  assert.equal(
    doesResumableFolderPathMatchCategory(
      '/Rekaman_Packing_ECommerce/02/01/2027/Proses Kirim/#261231B2QYAU64/',
      'Pickup'
    ),
    true
  );
  assert.equal(
    doesResumableFolderPathMatchCategory(
      '/Rekaman_Packing_ECommerce/02/01/2027/Proses Kirim/#261231B2QYAU64/',
      'Proses Kirim'
    ),
    true
  );
});

test('normalizePin6Digits and parsePackersFromSheetValues preserve leading zeros and strip Google Sheets formatting quirks', () => {
  // Leading zero stripped by Sheets number column
  assert.equal(normalizePin6Digits(12345), '012345');
  assert.equal(normalizePin6Digits(456), '000456');
  assert.equal(normalizePin6Digits('012345'), '012345');
  // Apostrophe / spaces / Indonesian dot separator / float .0 / zero-width chars
  assert.equal(normalizePin6Digits("'012345"), '012345');
  assert.equal(normalizePin6Digits('123.456'), '123456');
  assert.equal(normalizePin6Digits('123 456'), '123456');
  assert.equal(normalizePin6Digits('123456.0'), '123456');
  assert.equal(normalizePin6Digits('123456,00'), '123456');
  assert.equal(normalizePin6Digits('\u200B098765\u00A0'), '098765');
  assert.equal(normalizePin6Digits(''), '');

  // parsePackersFromSheetValues keeps 6-digit leading-zero PIN intact
  const parsed = parsePackersFromSheetValues([
    ['Nama Packer', 'PIN', 'Peran', 'Status', 'Tanggal Ditambahkan', 'Gagal Berturut', 'Terkunci Sampai', 'Foto Profil'],
    ['Nabila', 51298, 'Packer', 'Aktif', '02/01/2027 10:00', 0, '', ''],
    ['Budi', "'012345", 'Packer', 'Aktif', '02/01/2027 10:00', 0, '', ''],
  ]);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].nama, 'Nabila');
  assert.equal(parsed[0].pin, '051298');
  assert.equal(parsed[1].pin, '012345');

  // GAS template compiles cleanly and includes normalizePin6DigitsInGas + lockout reset on PIN update
  assert.doesNotThrow(() => {
    // eslint-disable-next-line no-new-func
    new Function(GOOGLE_APPS_SCRIPT_CODE);
  });
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('function normalizePin6DigitsInGas'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('const displayData = dataRange.getDisplayValues();'));
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes('sheetPacker.getRange(i + 1, cols.gagal).setValue(0);')
  );
});

test('classifyGasAdminResult strictly surfaces forbidden, error, HTML, and unknown GAS responses instead of treating them as success', () => {
  // 1. Forbidden response: parseGasResponseJson sets ok:false, classifyGasAdminResult MUST return kind:'forbidden'
  const forbiddenParsed = parseGasResponseJson(
    JSON.stringify({ status: 'forbidden', message: 'Akses khusus admin' }),
    true,
    200
  );
  assert.equal(forbiddenParsed.ok, false);
  const forbiddenClassified = classifyGasAdminResult(forbiddenParsed);
  assert.equal(forbiddenClassified.kind, 'forbidden');
  assert.equal(forbiddenClassified.message, 'Akses khusus admin');

  // 2. Error response: parseGasResponseJson sets ok:false, classifyGasAdminResult MUST return kind:'error'
  const errorParsed = parseGasResponseJson(
    JSON.stringify({ status: 'error', message: 'Nama anggota tidak ditemukan.' }),
    true,
    200
  );
  assert.equal(errorParsed.ok, false);
  const errorClassified = classifyGasAdminResult(errorParsed);
  assert.equal(errorClassified.kind, 'error');
  assert.equal(errorClassified.message, 'Nama anggota tidak ditemukan.');

  // 3. HTML login/error page MUST be classified as invalid (never ok)
  const htmlParsed = parseGasResponseJson('<!doctype html><html><body>ServiceLogin</body></html>', true, 200);
  const htmlClassified = classifyGasAdminResult(htmlParsed);
  assert.equal(htmlClassified.kind, 'invalid');

  // 4. JSON missing status:'ok' MUST be classified as invalid
  const missingStatusParsed = parseGasResponseJson(JSON.stringify({ nama: 'Nabila' }), true, 200);
  const missingStatusClassified = classifyGasAdminResult(missingStatusParsed);
  assert.equal(missingStatusClassified.kind, 'invalid');

  // 5. Valid status:'ok' response succeeds with payload data
  const okParsed = parseGasResponseJson(
    JSON.stringify({ status: 'ok', nama: 'Nabila', pin: '290606' }),
    true,
    200
  );
  const okClassified = classifyGasAdminResult(okParsed);
  assert.equal(okClassified.kind, 'ok');
  if (okClassified.kind === 'ok') {
    assert.equal(okClassified.data.nama, 'Nabila');
    assert.equal(okClassified.data.pin, '290606');
  }
});

test('verifyGasAdminActionResponse rejects outdated GAS uploadRecording fallthroughs and verifies PIN update confirmation', () => {
  // Outdated GAS falling through to uploadRecording returns status:'ok' with fileUrl/packingColumns/updatedOrderRows
  const fallthroughResp = {
    status: 'ok',
    fileUrl: 'https://drive.google.com/drive/folders/abc',
    packingColumns: 9,
    updatedOrderRows: 0,
    appendedNewRow: false,
  };
  const checkUpdateFallback = verifyGasAdminActionResponse('adminUpdatePackerPin', fallthroughResp, {
    pin: '290606',
  });
  assert.equal(checkUpdateFallback.verified, false);
  assert.equal(checkUpdateFallback.outdatedGas, true);

  const checkGetPinFallback = verifyGasAdminActionResponse('adminGetPackerPin', fallthroughResp);
  assert.equal(checkGetPinFallback.verified, false);
  assert.equal(checkGetPinFallback.outdatedGas, true);

  // Mismatched or missing PIN in adminUpdatePackerPin response is rejected
  const missingPinResp = verifyGasAdminActionResponse(
    'adminUpdatePackerPin',
    { status: 'ok', nama: 'Nabila' },
    { pin: '290606' }
  );
  assert.equal(missingPinResp.verified, false);

  // Valid adminUpdatePackerPin confirmation passes
  const validUpdateResp = verifyGasAdminActionResponse(
    'adminUpdatePackerPin',
    { status: 'ok', nama: 'Nabila', pin: '290606' },
    { pin: '290606' }
  );
  assert.equal(validUpdateResp.verified, true);

  // GAS template itself now guards against unknown actions falling through to uploadRecording
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes(
      'if (action !== "uploadRecording" && action !== "upload")'
    )
  );
});








