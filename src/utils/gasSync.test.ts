import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAlignedByteRanges,
  buildScanStartedPayload,
  DRIVE_RESUMABLE_CHUNK_GRANULARITY,
  isExternalGasUrl,
  parseGasResponseJson,
  parseUploadHttpResponse,
  recoverStuckRecordings,
  resolveEffectiveGasScriptUrl,
  sanitizeVideoMimeType,
  selectRetryableRecordings,
  upsertOrderRowRealtime,
} from './gasSync';
import {
  DEFAULT_POLA_NOMOR_ROWS,
  detectNumberTypeByPola,
  detectOrderSource,
  sanitizePolaNomorRows,
  type OrderRow,
  type PolaNomorRow,
  type RecordingRecord,
} from './packingLogic';

test('resolveEffectiveGasScriptUrl falls back to runtime env when client sends /api/gas-webapp', () => {
  const realGas = 'https://script.google.com/macros/s/AKfycb123456/exec';
  assert.equal(isExternalGasUrl('/api/gas-webapp'), false);
  assert.equal(isExternalGasUrl('http://localhost:3000/api/gas-webapp'), false);
  assert.equal(isExternalGasUrl(realGas), true);

  assert.equal(
    resolveEffectiveGasScriptUrl('/api/gas-webapp', [undefined, realGas]),
    realGas
  );
  assert.equal(
    resolveEffectiveGasScriptUrl('', [realGas]),
    realGas
  );
  assert.equal(
    resolveEffectiveGasScriptUrl(realGas, ['https://script.google.com/macros/s/OTHER/exec']),
    realGas
  );
  assert.equal(
    resolveEffectiveGasScriptUrl('/api/gas-webapp', ['', undefined]),
    ''
  );
});

test('parseGasResponseJson rejects HTML login/error pages instead of faking success', () => {
  const htmlLogin = '<!DOCTYPE html><html><body><a href="https://accounts.google.com/ServiceLogin">Sign in</a></body></html>';
  const resHtml = parseGasResponseJson(htmlLogin, true, 200);
  assert.equal(resHtml.ok, false);
  assert.match(resHtml.errorMessage || '', /HTML|Anyone/i);

  const okJson = parseGasResponseJson(
    JSON.stringify({ status: 'ok', fileId: 'abc123', fileUrl: 'https://drive.google.com/file/d/abc123/view' }),
    true,
    200
  );
  assert.equal(okJson.ok, true);
  assert.equal(okJson.data?.fileId, 'abc123');

  const errJson = parseGasResponseJson(
    JSON.stringify({ status: 'error', message: 'Folder Drive tidak ditemukan' }),
    true,
    200
  );
  assert.equal(errJson.ok, false);
  assert.equal(errJson.errorMessage, 'Folder Drive tidak ditemukan');
});

test('buildScanStartedPayload handles resi-only, order-only, and ignores empty codes', () => {
  assert.equal(buildScanStartedPayload({ nomorOrder: '-', nomorResi: '' }), null);

  const resiPayload = buildScanStartedPayload({
    nomorOrder: '',
    nomorResi: 'SPXID06191307710B',
    namaPacker: 'Andi',
    tanggalPacking: '14/12/2026',
    jamPacking: '10:05',
    perangkat: 'HP-Gudang-01',
  });
  assert.ok(resiPayload);
  assert.equal(resiPayload.nomorOrder, '');
  assert.equal(resiPayload.nomorResi, 'SPXID06191307710B');
  assert.equal(resiPayload.scannedCode, 'SPXID06191307710B');
});

test('upsertOrderRowRealtime inserts immediately on scan and updates linkVideo on upload without duplicates', () => {
  const initial: OrderRow[] = [];

  const afterScan = upsertOrderRowRealtime(initial, {
    nomorResi: 'SPXID99001122334Z',
    namaPacker: 'Andi',
    tanggalPacking: '14/12/2026',
    jamPacking: '10:15',
    linkVideo: '',
    perangkat: 'HP-Gudang-01',
  });
  assert.equal(afterScan.length, 1);
  assert.equal(afterScan[0].nomorResi, 'SPXID99001122334Z');
  assert.equal(afterScan[0].linkVideo, '');

  const afterUpload = upsertOrderRowRealtime(afterScan, {
    nomorResi: 'SPXID99001122334Z',
    namaPacker: 'Andi',
    tanggalPacking: '14/12/2026',
    jamPacking: '10:15',
    linkVideo: 'https://drive.google.com/file/d/REAL_ID/view',
    perangkat: 'HP-Gudang-01',
  });
  assert.equal(afterUpload.length, 1);
  assert.equal(
    afterUpload[0].linkVideo,
    'https://drive.google.com/file/d/REAL_ID/view'
  );
});

test('selectRetryableRecordings includes pending and failed items respecting retry limit and forceRetry', () => {
  const mk = (id: string, uploadStatus: RecordingRecord['uploadStatus'], retryCount: number): RecordingRecord => ({
    id,
    tanggal: '2026-12-14',
    jamMulai: '10:00:00',
    jamSelesai: '10:00:10',
    durasiDetik: 10,
    durasiFormatted: '00:10',
    namaPacker: 'Andi',
    nomorOrder: '',
    nomorResi: `SPX${id}`,
    scannedCode: `SPX${id}`,
    uploadStatus,
    driveFileUrl: '',
    driveFolderPath: '',
    fileName: `${id}.mp4`,
    perangkat: 'HP-01',
    version: 1,
    isManualInput: false,
    retryCount,
  });

  const list = [
    mk('1', 'pending', 0),
    mk('2', 'failed', 2),
    mk('3', 'failed', 5),
    mk('4', 'uploaded', 0),
  ];

  assert.deepEqual(
    selectRetryableRecordings(list, 5, false).map((r) => r.id),
    ['1', '2']
  );
  assert.deepEqual(
    selectRetryableRecordings(list, 5, true).map((r) => r.id),
    ['1', '2', '3']
  );
});

test('sanitizeVideoMimeType strips iOS/Android codec parameters cleanly', () => {
  assert.equal(
    sanitizeVideoMimeType('video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'clip.mp4'),
    'video/mp4'
  );
  assert.equal(
    sanitizeVideoMimeType('video/webm;codecs=vp8,opus', 'clip.webm'),
    'video/webm'
  );
  assert.equal(sanitizeVideoMimeType('', 'packing_123.mp4'), 'video/mp4');
  assert.equal(sanitizeVideoMimeType('', 'packing_123.webm'), 'video/webm');
});

test('buildAlignedByteRanges guarantees every non-final chunk is a multiple of 256 KiB', () => {
  // 5.2 MB video with unaligned requested chunk size (1,500,000)
  const totalBytes = 5_200_000;
  const ranges = buildAlignedByteRanges(totalBytes, 1_500_000);
  assert.ok(ranges.length >= 2);
  assert.equal(ranges[0].start, 0);
  assert.equal(ranges[ranges.length - 1].end, totalBytes - 1);

  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    const len = r.end - r.start + 1;
    if (i > 0) {
      assert.equal(r.start, ranges[i - 1].end + 1);
    }
    if (i < ranges.length - 1) {
      assert.equal(len % DRIVE_RESUMABLE_CHUNK_GRANULARITY, 0);
    } else {
      assert.ok(len > 0);
    }
  }
});

test('sanitizePolaNomorRows heals corrupted GAS rows where format equals namaPola', () => {
  // Exact payload returned by older GAS readPolaNomorRows where findColumnIndexByHeader matched "Nama Pola"
  const corruptedFromGas: PolaNomorRow[] = DEFAULT_POLA_NOMOR_ROWS.map((row) => ({
    ...row,
    format: row.namaPola,
  }));

  // Before sanitizing, real barcodes fail to detect
  assert.equal(detectNumberTypeByPola('SPXID049281726', corruptedFromGas), 'unknown');
  assert.equal(detectNumberTypeByPola('261126AN0XTT7G', corruptedFromGas), 'unknown');

  const healed = sanitizePolaNomorRows(corruptedFromGas);
  assert.equal(detectNumberTypeByPola('SPXID049281726', healed), 'nomorResi');
  assert.equal(detectNumberTypeByPola('JX5910284912', healed), 'nomorResi');
  assert.equal(detectNumberTypeByPola('261126AN0XTT7G', healed), 'nomorOrder');
  assert.equal(detectNumberTypeByPola('587265943645882362', healed), 'nomorOrder');
});

test('recoverStuckRecordings converts zombie uploading to pending and auto-classifies awaitingTypeSelection', () => {
  const mk = (overrides: Partial<RecordingRecord>): RecordingRecord => ({
    id: 'r1',
    tanggal: '2026-12-14',
    jamMulai: '10:00:00',
    jamSelesai: '10:00:10',
    durasiDetik: 10,
    durasiFormatted: '00:10',
    namaPacker: 'Andi',
    nomorOrder: '',
    nomorResi: '',
    scannedCode: 'SPXID049281726',
    uploadStatus: 'uploading',
    awaitingTypeSelection: false,
    driveFileUrl: '',
    driveFolderPath: '',
    fileName: 'clip.mp4',
    perangkat: 'HP-Gudang-01',
    version: 1,
    isManualInput: false,
    retryCount: 0,
    ...overrides,
  });

  const zombie = mk({ id: 'z1', nomorResi: 'SPXID111222333', uploadStatus: 'uploading' });
  const inFlight = mk({ id: 'active1', nomorResi: 'SPXID444555666', uploadStatus: 'uploading' });
  const trappedUploaded = mk({
    id: 'trap1',
    scannedCode: '261126AN0XTT7G',
    uploadStatus: 'uploaded',
    driveFileUrl: 'https://drive.google.com/file/d/VID1/view',
    awaitingTypeSelection: true,
  });

  const res = recoverStuckRecordings(
    [zombie, inFlight, trappedUploaded],
    DEFAULT_POLA_NOMOR_ROWS,
    new Set(['active1']),
    detectNumberTypeByPola,
    detectOrderSource
  );

  assert.equal(res.changed, true);
  assert.equal(res.recordings[0].uploadStatus, 'pending');
  assert.equal(res.recordings[1].uploadStatus, 'uploading');
  assert.equal(res.recordings[2].awaitingTypeSelection, false);
  assert.equal(res.recordings[2].nomorOrder, '261126AN0XTT7G');
  assert.equal(res.recordings[2].sumber, 'Shopee');
  assert.equal(res.reclassifiedUploaded.length, 1);
  assert.equal(res.reclassifiedUploaded[0].id, 'trap1');
});

test('parseUploadHttpResponse handles valid JSON, error JSON, and proxy HTML errors cleanly', () => {
  const ok = parseUploadHttpResponse(
    JSON.stringify({ status: 'ok', fileUrl: 'https://drive.google.com/file/d/X/view' }),
    true,
    200
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.data?.fileUrl, 'https://drive.google.com/file/d/X/view');

  const html413 = parseUploadHttpResponse('<html>413 Request Entity Too Large</html>', false, 413);
  assert.equal(html413.ok, false);
  assert.match(html413.errorMessage || '', /413/);

  const html502 = parseUploadHttpResponse('<html>502 Bad Gateway</html>', false, 502);
  assert.equal(html502.ok, false);
  assert.match(html502.errorMessage || '', /502/);
});
