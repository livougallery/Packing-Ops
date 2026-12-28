import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_POLA_NOMOR_ROWS,
  buildTodaysSuccessfulPackagesList,
  type OrderRow,
} from './packingLogic';
import {
  RETUR_INITIAL_PHOTO_TARGET,
  buildReturPhotoFileName,
  buildReturVideoFileName,
  countReturPhotosByStage,
  extractGoogleDriveFileId,
  filterReturRecords,
  findReturForOrderRow,
  getInitialReturCaptureStage,
  getNextReturCaptureStage,
  getTodaysRetursList,
  isSameReturPackage,
  resolveReturOrderIdentity,
  toDisplayableDriveImageUrl,
  toFallbackDriveImageUrl,
  upsertReturRecord,
  validateReturSubmission,
  type ReturRecord,
} from './returLogic';

test('resolveReturOrderIdentity auto-detects Nomor Resi & Nomor Order and enriches from Data Packing', () => {
  const packingRows: OrderRow[] = [
    {
      nomorOrder: '261126AN0XTT7G',
      nomorResi: 'SPXID06904542499C',
      namaPacker: 'Andi',
      tanggalPacking: '15/12/2026',
      jamPacking: '10:00',
      linkVideo: 'https://drive.google.com/file/d/abc/view',
      perangkat: 'HP-Gudang-01',
      sumber: 'Shopee',
    },
  ];

  // Scan resi yang sudah ada di Data Packing -> pasangan nomorOrder ikut terisi otomatis
  const matched = resolveReturOrderIdentity(
    'SPXID06904542499C',
    packingRows,
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.ok(matched);
  assert.equal(matched.detectedLabel, 'Nomor Resi');
  assert.equal(matched.nomorOrder, '261126AN0XTT7G');
  assert.equal(matched.nomorResi, 'SPXID06904542499C');
  assert.equal(matched.sumber, 'Shopee');

  // Scan resi baru (belum ada di Data Packing) -> terdeteksi sebagai Nomor Resi
  const freshResi = resolveReturOrderIdentity(
    'SPXID99887766554A',
    packingRows,
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.ok(freshResi);
  assert.equal(freshResi.detectedLabel, 'Nomor Resi');
  assert.equal(freshResi.nomorResi, 'SPXID99887766554A');
  assert.equal(freshResi.nomorOrder, '');

  // Scan order baru (Shopee format) -> terdeteksi sebagai Nomor Order
  const freshOrder = resolveReturOrderIdentity(
    '261215AB9XYZ8K',
    packingRows,
    DEFAULT_POLA_NOMOR_ROWS
  );
  assert.ok(freshOrder);
  assert.equal(freshOrder.detectedLabel, 'Nomor Order');
  assert.equal(freshOrder.nomorOrder, '261215AB9XYZ8K');
  assert.equal(freshOrder.nomorResi, '');
});

test('validateReturSubmission requires order/resi, media, and mandatory Kondisi Barang', () => {
  const noId = validateReturSubmission({
    nomorOrder: '',
    nomorResi: '',
    photoCount: 1,
    hasVideo: true,
    kondisi: 'Barang Rusak',
  });
  assert.equal(noId.valid, false);

  const noMedia = validateReturSubmission({
    nomorOrder: '',
    nomorResi: 'SPXID06904542499C',
    photoCount: 0,
    hasVideo: false,
    kondisi: 'Barang Rusak',
  });
  assert.equal(noMedia.valid, false);

  const missingKondisi = validateReturSubmission({
    nomorOrder: '261126AN0XTT7G',
    nomorResi: 'SPXID06904542499C',
    photoCount: 2,
    hasVideo: true,
    kondisi: '',
  });
  assert.equal(missingKondisi.valid, false);
  assert.match(missingKondisi.error || '', /Kondisi Barang/i);

  const lainnyaWithoutNotes = validateReturSubmission({
    nomorOrder: '261126AN0XTT7G',
    nomorResi: 'SPXID06904542499C',
    photoCount: 2,
    hasVideo: true,
    kondisi: 'Lainnya',
    catatan: '',
  });
  assert.equal(lainnyaWithoutNotes.valid, false);

  const photoOnly = validateReturSubmission({
    nomorOrder: '',
    nomorResi: 'SPXID06904542499C',
    photoCount: 2,
    hasVideo: false,
    kondisi: 'Kemasan Sobek',
  });
  assert.equal(photoOnly.valid, true);
  assert.equal(photoOnly.isCompletePair, false);

  const bothPhotoAndVideo = validateReturSubmission({
    nomorOrder: '261126AN0XTT7G',
    nomorResi: 'SPXID06904542499C',
    photoCount: 2,
    hasVideo: true,
    kondisi: 'Barang Baik / Lengkap',
  });
  assert.equal(bothPhotoAndVideo.valid, true);
  assert.equal(bothPhotoAndVideo.isCompletePair, true);
});

test('upsertReturRecord merges additional photos and video into the same Order/Resi without duplicating rows', () => {
  const initial: ReturRecord = {
    id: 'ret_1',
    nomorOrder: '',
    nomorResi: 'SPXID06904542499C',
    scannedCode: 'SPXID06904542499C',
    sumber: 'Shopee',
    kondisi: 'Barang Rusak',
    catatan: 'Dus penyok',
    photos: [
      {
        id: 'ph_1',
        fileName: 'Retur_Foto_1.jpg',
        url: '/api/returs/media/ph_1.jpg',
        capturedAt: '15/12/2026 10:15',
      },
    ],
    videoUrl: '',
    videoFileName: '',
    videoDurationSeconds: 0,
    namaPetugas: 'Andi',
    perangkat: 'HP-Gudang-01',
    tanggalRetur: '15/12/2026',
    jamRetur: '10:15',
    timestampMs: 1000,
    uploadStatus: 'synced',
  };

  // Tambahkan video + foto ke-2 untuk nomor resi yang sama
  const update: ReturRecord = {
    ...initial,
    id: 'ret_2',
    nomorOrder: '261126AN0XTT7G',
    photos: [
      {
        id: 'ph_2',
        fileName: 'Retur_Foto_2.jpg',
        url: '/api/returs/media/ph_2.jpg',
        capturedAt: '15/12/2026 10:17',
      },
    ],
    videoUrl: '/api/returs/media/vid_1.webm',
    videoFileName: 'Retur_Video_SPXID06904542499C.webm',
    videoDurationSeconds: 18,
    timestampMs: 2000,
  };

  const list = upsertReturRecord([initial], update);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'ret_1');
  assert.equal(list[0].nomorOrder, '261126AN0XTT7G');
  assert.equal(list[0].nomorResi, 'SPXID06904542499C');
  assert.equal(list[0].photos.length, 2);
  assert.equal(list[0].videoUrl, '/api/returs/media/vid_1.webm');
  assert.equal(list[0].videoDurationSeconds, 18);

  assert.equal(
    isSameReturPackage(
      { nomorOrder: '261126AN0XTT7G', nomorResi: '', scannedCode: '' },
      list[0]
    ),
    true
  );

  const found = findReturForOrderRow(
    { nomorOrder: '261126AN0XTT7G', nomorResi: '' },
    list
  );
  assert.ok(found);
  assert.equal(found.id, 'ret_1');
});

test('filterReturRecords and filename builders work reliably', () => {
  const d = new Date('2026-12-15T03:05:00.000Z'); // 10:05 WIB
  const photoName = buildReturPhotoFileName(d, 'SPXID06904542499C', 1);
  const videoName = buildReturVideoFileName(d, 'SPXID06904542499C', 'video/mp4');
  assert.match(photoName, /^Retur_Foto_1_20261215_1005_SPXID06904542499C\.jpg$/);
  assert.match(videoName, /^Retur_Video_20261215_1005_SPXID06904542499C\.mp4$/);

  const records: ReturRecord[] = [
    {
      id: 'r1',
      nomorOrder: '261215ORD00001',
      nomorResi: 'SPXID111',
      scannedCode: 'SPXID111',
      sumber: 'Shopee',
      kondisi: 'Barang Rusak',
      catatan: 'Pecah bagian sudut',
      photos: [
        { id: 'p1', fileName: 'a.jpg', url: '/a.jpg', capturedAt: '15/12/2026 10:00' },
      ],
      videoUrl: '/v1.mp4',
      videoFileName: 'v1.mp4',
      videoDurationSeconds: 12,
      namaPetugas: 'Andi',
      perangkat: 'HP-Gudang-01',
      tanggalRetur: '15/12/2026',
      jamRetur: '10:00',
      timestampMs: 2000,
      uploadStatus: 'synced',
    },
    {
      id: 'r2',
      nomorOrder: '261215ORD00002',
      nomorResi: 'SPXID222',
      scannedCode: 'SPXID222',
      sumber: 'TikTok',
      kondisi: 'Kurang Barang',
      catatan: 'Kurang 1 pcs',
      photos: [
        { id: 'p2', fileName: 'b.jpg', url: '/b.jpg', capturedAt: '15/12/2026 09:00' },
      ],
      videoUrl: '',
      videoFileName: '',
      videoDurationSeconds: 0,
      namaPetugas: 'Budi',
      perangkat: 'HP-Gudang-01',
      tanggalRetur: '15/12/2026',
      jamRetur: '09:00',
      timestampMs: 1000,
      uploadStatus: 'synced',
    },
  ];

  assert.equal(filterReturRecords(records, '', 'complete').length, 1);
  assert.equal(filterReturRecords(records, '', 'missing_video').length, 1);
  assert.equal(filterReturRecords(records, 'kurang', 'all')[0]?.id, 'r2');
});

test('staged retur workflow progresses 3x initial photos -> unboxing video -> after photos -> summary', () => {
  assert.equal(RETUR_INITIAL_PHOTO_TARGET, 3);

  // Fresh scan always starts at initial_photos
  assert.equal(
    getInitialReturCaptureStage({ photos: [], hasVideo: false, isEditingExisting: false }),
    'initial_photos'
  );
  // Existing saved record opens at summary
  assert.equal(
    getInitialReturCaptureStage({
      photos: [{ stage: 'before' }, { stage: 'before' }, { stage: 'before' }],
      hasVideo: true,
      isEditingExisting: true,
    }),
    'summary'
  );

  // Stay in initial_photos while < 3 before photos
  assert.equal(
    getNextReturCaptureStage('initial_photos', {
      beforeCount: 2,
      afterCount: 0,
      hasVideo: false,
    }),
    'initial_photos'
  );
  // Reach 3 initial photos -> auto-advance to unboxing_video
  assert.equal(
    getNextReturCaptureStage('initial_photos', {
      beforeCount: 3,
      afterCount: 0,
      hasVideo: false,
    }),
    'unboxing_video'
  );
  // Complete unboxing video -> auto-advance to after_photos
  assert.equal(
    getNextReturCaptureStage('unboxing_video', {
      beforeCount: 3,
      afterCount: 0,
      hasVideo: true,
    }),
    'after_photos'
  );
  // Complete >=1 after photo -> ready for summary
  assert.equal(
    getNextReturCaptureStage('after_photos', {
      beforeCount: 3,
      afterCount: 1,
      hasVideo: true,
    }),
    'summary'
  );

  const counts = countReturPhotosByStage([
    { stage: 'before' },
    { stage: 'before' },
    { stage: 'before' },
    { stage: 'after' },
    {},
  ]);
  assert.deepEqual(counts, { before: 3, after: 1, untagged: 1, total: 5 });
});

test('getTodaysRetursList and buildTodaysSuccessfulPackagesList show only today WIB rows', () => {
  // 2026-12-28 03:00:00Z = 2026-12-28 10:00:00 WIB -> 28/12/2026
  const refNow = new Date('2026-12-28T03:00:00Z');

  const returs: ReturRecord[] = [
    {
      id: 'ret_today',
      nomorOrder: '261228TODAY01',
      nomorResi: 'SPXID06832250618C',
      scannedCode: 'SPXID06832250618C',
      sumber: 'Shopee',
      kondisi: 'Barang Rusak',
      catatan: '',
      photos: [],
      videoUrl: '',
      videoFileName: '',
      videoDurationSeconds: 0,
      namaPetugas: 'Andi',
      perangkat: 'HP-Gudang-01',
      tanggalRetur: '28/12/2026',
      jamRetur: '09:58',
      timestampMs: refNow.getTime() - 60_000,
      uploadStatus: 'synced',
    },
    {
      id: 'ret_yesterday',
      nomorOrder: '261226OLD01',
      nomorResi: 'SPXID06244026401C',
      scannedCode: 'SPXID06244026401C',
      sumber: 'Shopee',
      kondisi: 'Salah Kirim',
      catatan: '',
      photos: [],
      videoUrl: '',
      videoFileName: '',
      videoDurationSeconds: 0,
      namaPetugas: 'Andi',
      perangkat: 'HP-Gudang-01',
      tanggalRetur: '26/12/2026',
      jamRetur: '11:38',
      timestampMs: refNow.getTime() - 48 * 3600_000,
      uploadStatus: 'synced',
    },
  ];
  const todaysReturs = getTodaysRetursList(returs, refNow);
  assert.equal(todaysReturs.length, 1);
  assert.equal(todaysReturs[0].id, 'ret_today');

  const orderRows: OrderRow[] = [
    {
      nomorOrder: '2612187CMQX4W8',
      nomorResi: '',
      namaPacker: 'Andi',
      tanggalPacking: '28/12/2026',
      jamPacking: '10:14',
      linkVideo: 'https://drive.google.com/file/d/abc123456789/view',
    },
    {
      nomorOrder: '261224QXQSXUDE',
      nomorResi: '3406001280030720880',
      namaPacker: 'Andi',
      tanggalPacking: '26/12/2026',
      jamPacking: '14:11',
      linkVideo: 'https://drive.google.com/file/d/def123456789/view',
    },
  ];
  const todaysPackages = buildTodaysSuccessfulPackagesList(
    orderRows,
    [],
    'Andi',
    'Admin',
    refNow
  );
  assert.equal(todaysPackages.length, 1);
  assert.equal(todaysPackages[0].nomorOrder, '2612187CMQX4W8');
});

test('Drive photo URL converters transform /file/d/<ID>/view into loadable image thumbnails', () => {
  const viewUrl =
    'https://drive.google.com/file/d/1LoMEJ0s-2Wmd8T-tynYkiiiKLW4gFoWB/view?usp=drivesdk';
  assert.equal(
    extractGoogleDriveFileId(viewUrl),
    '1LoMEJ0s-2Wmd8T-tynYkiiiKLW4gFoWB'
  );
  assert.equal(
    toDisplayableDriveImageUrl(viewUrl, 320),
    'https://drive.google.com/thumbnail?id=1LoMEJ0s-2Wmd8T-tynYkiiiKLW4gFoWB&sz=w320'
  );
  assert.equal(
    toFallbackDriveImageUrl(viewUrl, 320),
    'https://lh3.googleusercontent.com/d/1LoMEJ0s-2Wmd8T-tynYkiiiKLW4gFoWB=w320'
  );
  assert.equal(
    toDisplayableDriveImageUrl('data:image/jpeg;base64,/9j/4AAQ'),
    'data:image/jpeg;base64,/9j/4AAQ'
  );
});


