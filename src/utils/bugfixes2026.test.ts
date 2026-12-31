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
  filterOrderRowsAdvanced,
  formatPickupJenisForSheet,
  formatPickupJenisLabel,
  getWibDateTimeParts,
  isHighConfidenceShippingBarcode,
  normalizePickupJenis,
  resolveEffectiveOrderSource,
} from './packingLogic';
import {
  mergePickupRowsInitial,
  parsePickupRowsFromSheetValues,
  serializePickupRowsToSheetValues,
} from './googleSheetsSync';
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
      expectedBadge: 'Instant · Grab',
      expectedSheet: 'Instant (Grab Shopee)',
    },
    {
      resi: 'IN-2-0ITLIO8M7256JZ3JWLA7',
      order: '',
      expectedService: 'Instant',
      expectedCourier: 'Grab',
      expectedSource: 'Shopee',
      expectedBadge: 'Instant · Grab',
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
      resi: 'TSA-80871680909',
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
      expectedBadge: 'Instant · Grab',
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
  assert.equal(serialized[3][2], 'Sameday (Blitz-ID)');
  assert.equal(serialized[4][2], 'Sameday (Anteraja Sameday)');
  assert.equal(serialized[5][2], 'Instant (Grab TikTok)');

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
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^IN-\\d+-[A-Za-z0-9]+$/i'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^SD-\\d+-[A-Za-z0-9]+$/i'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^BEMAWB-[A-Za-z0-9]+$/i'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('/^TSA-[A-Za-z0-9]+$/i'));
});



