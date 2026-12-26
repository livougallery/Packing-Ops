import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeBase64Payload, DEFAULT_SETTINGS } from './storage';
import {
  buildDriveOrderFolderName,
  detectPickupPackageJenis,
  evaluatePickupScan,
  getWibDateTimeParts,
  isHighConfidenceShippingBarcode,
} from './packingLogic';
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

