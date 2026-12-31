import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldFallbackToLocalOcr,
  normalizeOcrWordTypos,
  parseProductStickerOcrText,
  parseShippingLabelOcrText,
  evaluateLocalOcrPackingResult,
} from './localLabelOcr.ts';

test('shouldFallbackToLocalOcr falls back on 402/429/503/403/5xx/network but never on 401 session expired', () => {
  assert.equal(shouldFallbackToLocalOcr(402, 'Your prepayment credits are depleted'), true);
  assert.equal(shouldFallbackToLocalOcr(429, 'RESOURCE_EXHAUSTED'), true);
  assert.equal(shouldFallbackToLocalOcr(503, 'GEMINI_API_KEY belum terpasang'), true);
  assert.equal(shouldFallbackToLocalOcr(403, 'PERMISSION_DENIED'), true);
  assert.equal(shouldFallbackToLocalOcr(500, 'Internal error'), true);
  assert.equal(shouldFallbackToLocalOcr(0, 'Network error'), true);
  assert.equal(shouldFallbackToLocalOcr(401, 'Sesi berakhir'), false);
});

test('normalizeOcrWordTypos repairs common thermal-sticker OCR slips', () => {
  assert.equal(
    normalizeOcrWordTypos('beauty bluck . 0ne slze'),
    'beauty black . one size'
  );
  assert.equal(normalizeOcrWordTypos('Ettea T-Shlrt'), 'Ettea T-Shirt');
});

test('parseProductStickerOcrText & evaluateLocalOcrPackingResult flag MISMATCH on real warehouse sticker OCR against wrong POS order', () => {
  // Teks mentah hasil OCR asli dari foto stiker pengguna (Ettea T-Shirt / beauty black . one size / LVU-TOP-13)
  const realRawOcrFromUserPhoto = `
    fe el~ 08.53 LEhm BJ
    Tunjukkan resi penuh - Scan ulang 2d saat selesai
    -Sn  Ettee T-Shirt
    Pt ip os beauty bluck . one size .
    gs 4 LVU-TOP-13 051126
    Nomor Resi SPXID06553134736C
    Product 0/1 dicek
    Row Pants (Beauty Black / S) x1
  `;

  // Kasus 1: Pesanan POS adalah Row Pants (Beauty Black / S) -> WAJIB MISMATCH (salah produk + salah ukuran)
  const wrongOrderResult = evaluateLocalOcrPackingResult(realRawOcrFromUserPhoto, [
    { productName: 'Row Pants', color: 'Beauty Black', size: 'S', qty: 1 },
  ]);
  assert.equal(wrongOrderResult.status, 'mismatch');
  assert.equal(wrongOrderResult.detectedItems.length, 1);
  assert.match(wrongOrderResult.detectedItems[0].productName, /Ette/i);
  assert.match(wrongOrderResult.detectedItems[0].color, /Beauty Black/i);
  assert.ok(wrongOrderResult.mismatches.some((m) => m.field === 'product'));
  assert.ok(wrongOrderResult.mismatches.some((m) => m.field === 'size'));

  // Kasus 2: Pesanan POS adalah Elodie Top (Black / S) -> WAJIB MISMATCH
  const wrongOrder2 = evaluateLocalOcrPackingResult(realRawOcrFromUserPhoto, [
    { productName: 'Elodie Top', color: 'Black', size: 'S', qty: 1 },
  ]);
  assert.equal(wrongOrder2.status, 'mismatch');
  assert.ok(wrongOrder2.mismatches.some((m) => m.field === 'product'));

  // Kasus 3: Pesanan POS memang Ettea T-Shirt (Beauty Black / One Size) -> WAJIB MATCH!
  const rightOrderResult = evaluateLocalOcrPackingResult(realRawOcrFromUserPhoto, [
    { productName: 'Ettea T-Shirt', color: 'Beauty Black', size: 'One Size', qty: 1 },
  ]);
  assert.equal(rightOrderResult.status, 'match');
  assert.equal(rightOrderResult.detectedItems[0].productName, 'Ettea T-Shirt');
  assert.equal(rightOrderResult.mismatches.length, 0);
});

test('parseProductStickerOcrText ignores plain shipping label frames so it never triggers false product mismatch', () => {
  const shippingLabelOnlyOcr = `
    Shopee Same-day GrabExpress
    No. Pesanan: 261225R6AU5QNY
    Kode Pengambilan: 8YGA
    Penerima: Daniar
    Pengirim: cassca.id
    KAB. TANGERANG PANONGAN
    CASHLESS Penjual tidak perlu bayar ongkir ke Kurir
    Berat: 500 gr COD: Rp0
    Batas Kirim: 28-12-2026
  `;

  const parsed = parseProductStickerOcrText(shippingLabelOnlyOcr, [
    { productName: 'Row Pants', color: 'Beauty Black', size: 'S', qty: 1 },
  ]);
  assert.equal(parsed.isShippingLabelOnly, true);
  assert.equal(parsed.detectedItems.length, 0);

  const evalRes = evaluateLocalOcrPackingResult(shippingLabelOnlyOcr, [
    { productName: 'Row Pants', color: 'Beauty Black', size: 'S', qty: 1 },
  ]);
  assert.equal(evalRes.status, 'unclear');
});

test('parseShippingLabelOcrText extracts product row from Shopee shipping label table', () => {
  const labelOcr = `
    Shopee Same-day GrabExpress
    No. Pesanan: 261225R6AU5QNY
    # Nama Produk SKU Variasi Qty
    1 CASSCA - Carriere Knit Dress CSC-DRS-06-SWD Seaweed 1
    Pesan: 261225R6AU5QNY
  `;
  const parsed = parseShippingLabelOcrText(labelOcr);
  assert.equal(parsed.labelReadable, true);
  assert.equal(parsed.items.length, 1);
  assert.match(parsed.items[0].productName, /Carriere Knit Dress/i);
  assert.match(parsed.items[0].color, /Seaweed/i);
  assert.equal(parsed.items[0].qty, 1);
});

test('parseShippingLabelOcrText handles wrapped SKU continuation and missing header row', () => {
  const wrappedSkuOcr = `
    # Nama Produk SKU Variasi Qty
    1 CASSCA - Carriere Knit Dress CSC-DRS-06-S Seaweed 1
    WD
    Pesan: 261225R6AU5QNY
  `;
  const parsedWrapped = parseShippingLabelOcrText(wrappedSkuOcr);
  assert.equal(parsedWrapped.labelReadable, true);
  assert.equal(parsedWrapped.items.length, 1);
  assert.match(parsedWrapped.items[0].productName, /Carriere Knit Dress/i);
  assert.match(parsedWrapped.items[0].color, /Seaweed/i);

  const headerlessOcr = `
    No. Pesanan: 261225R6AU5QNY
    1 CASSCA - Carriere Knit Dress CSC-DRS-06-SWD Seaweed 1
    Pesan: 261225R6AU5QNY
  `;
  const parsedHeaderless = parseShippingLabelOcrText(headerlessOcr);
  assert.equal(parsedHeaderless.labelReadable, true);
  assert.equal(parsedHeaderless.items.length, 1);
  assert.match(parsedHeaderless.items[0].productName, /Carriere Knit Dress/i);
  assert.match(parsedHeaderless.items[0].color, /Seaweed/i);
});

test('evaluateLocalOcrPackingResult accurately matches and mismatches Cashmere Beige POS product (Rowe Tee)', () => {
  const matchingStickerOcr = `
    Rowe Tee
    Cashmere Beige . One Size
    CSC-TEE-12 201226
  `;
  const expected = [
    { productName: 'Rowe Tee', color: 'Cashmere Beige', size: 'One Size', qty: 1 },
  ];
  const matchRes = evaluateLocalOcrPackingResult(matchingStickerOcr, expected);
  assert.equal(matchRes.status, 'match');
  assert.equal(matchRes.mismatches.length, 0);

  const wrongColorStickerOcr = `
    Rowe Tee
    Beauty Black . One Size
    CSC-TEE-12 201226
  `;
  const mismatchRes = evaluateLocalOcrPackingResult(wrongColorStickerOcr, expected);
  assert.equal(mismatchRes.status, 'mismatch');
  assert.ok(mismatchRes.mismatches.some((m) => m.field === 'color'));
});

test('parseProductStickerOcrText strips trailing 2-letter artifacts and extracts Linen White / fuzzy / custom colors below title', () => {
  const noisySticker = `
    Erte T-Shirt Ji
    beuty biack . one slze
    LVU-TOP-13 051126
  `;
  const parsed = parseProductStickerOcrText(noisySticker);
  assert.equal(parsed.detectedItems.length, 1);
  assert.equal(parsed.detectedItems[0].productName, 'Erte T-Shirt');
  assert.match(parsed.detectedItems[0].color, /Beauty Black/i);
  assert.match(parsed.detectedItems[0].size || '', /ONESIZE/i);

  const linenSticker = `
    Rhea Top
    iinen whte . l / xl
  `;
  const parsedLinen = parseProductStickerOcrText(linenSticker);
  assert.equal(parsedLinen.detectedItems.length, 1);
  assert.match(parsedLinen.detectedItems[0].color, /Linen White/i);
  assert.match(parsedLinen.detectedItems[0].size || '', /L\/XL/i);

  const customColorSticker = `
    Mila Dress
    Eucalyptus . M
  `;
  const parsedCustom = parseProductStickerOcrText(customColorSticker);
  assert.equal(parsedCustom.detectedItems.length, 1);
  assert.match(parsedCustom.detectedItems[0].color, /Eucalyptus/i);
});

test('evaluateLocalOcrPackingResult: Carriere Dress matching product with unreadable italic line 2 returns unclear instead of false red mismatch', () => {
  const known = [
    {
      productName: 'Carriere Dress',
      color: 'Chocolate',
      size: 'One Size',
      qty: 1,
    },
  ];

  // Kasus 1: Hanya baris judul "Carriere Dress" yang terbaca di frame jauh (baris 2 italic terlewat -> color='-')
  const partialResult = evaluateLocalOcrPackingResult('Carriere Dress\nCSC-DRS-06 061126', known, {
    autoCheck: true,
  });
  assert.equal(partialResult.status, 'unclear');

  // Kasus 2: Baris ke-2 italic terbaca dengan typo kecil "chocoiate . one slze" -> langsung MATCH!
  const italicTypoResult = evaluateLocalOcrPackingResult(
    'Carriere Dress\nchocoiate . one slze\nCSC-DRS-06 061126',
    known,
    { autoCheck: true }
  );
  assert.equal(italicTypoResult.status, 'match');

  // Kasus 3: Produk berbeda (Rhea Top) tetap langsung MISMATCH walaupun warna tidak terbaca
  const wrongProductResult = evaluateLocalOcrPackingResult(
    'Rhea Top\nCSC-TOP-02',
    known,
    { autoCheck: true }
  );
  assert.equal(wrongProductResult.status, 'mismatch');

  // Kasus 4: Nama produk sama tapi warna berbeda terbaca (Seaweed vs Chocolate) -> tetap langsung MISMATCH!
  const wrongColorResult = evaluateLocalOcrPackingResult(
    'Carriere Dress\nSeaweed . one size\nCSC-DRS-06',
    known,
    { autoCheck: true }
  );
  assert.equal(wrongColorResult.status, 'mismatch');
});

test('Rhea Top / Midnight Black / S/M membaca warna+ukuran italic dengan akurat dan memblokir noise Pre', () => {
  const knownLXL = [
    { productName: 'Rhea Top', color: 'Midnight Black', size: 'L/XL', qty: 1 },
  ];
  const knownSM = [
    { productName: 'Rhea Top', color: 'Midnight Black', size: 'S/M', qty: 1 },
  ];

  const italicMismatch = evaluateLocalOcrPackingResult(
    'Rhea Top\nmidnight black . S/n\nCSC-TOP-12 091126',
    knownLXL,
    { autoCheck: true }
  );
  assert.equal(italicMismatch.status, 'mismatch');
  assert.equal(italicMismatch.detectedItems[0]?.productName, 'Rhea Top');
  assert.equal(italicMismatch.detectedItems[0]?.color, 'Midnight Black');
  assert.equal(italicMismatch.detectedItems[0]?.size, 'S/M');

  const italicMatch = evaluateLocalOcrPackingResult(
    'Rhea Top\nmidnight black . S/n\nCSC-TOP-12 091126',
    knownSM,
    { autoCheck: true }
  );
  assert.equal(italicMatch.status, 'match');

  const noiseParsed = parseProductStickerOcrText(
    'Rhea Top\nPre . —\nCSC-TOP-12 091126',
    knownLXL
  );
  assert.equal(noiseParsed.detectedItems[0]?.productName, 'Rhea Top');
  assert.notEqual(noiseParsed.detectedItems[0]?.color.toLowerCase(), 'pre');

  const missingSizeResult = evaluateLocalOcrPackingResult(
    'Rhea Top\nmidnight black\nCSC-TOP-12 091126',
    knownLXL,
    { autoCheck: true }
  );
  assert.equal(missingSizeResult.status, 'unclear');
});

test('Order multi-produk (2 item): Lune Top Eclipse Black (One Size) tidak dianggap Produk Salah saat dicek satu per satu', () => {
  const twoItems = [
    { productName: 'Rhea Top', color: 'Linen White', size: 'S/M', qty: 1 },
    { productName: 'Lune Top', color: 'Eclipse Black', size: 'One Size', qty: 1 },
  ];

  // Kasus tepat seperti Gambar ke-2: kamera membaca Lune Top + Eclipse Black tanpa teks "One Size"
  const luneResult = evaluateLocalOcrPackingResult(
    'Lune Top\neclipse black\nCSC-TOP-08 051126',
    twoItems,
    { autoCheck: true }
  );
  assert.notEqual(luneResult.status, 'mismatch');
  assert.equal(luneResult.mismatches.length, 0);
  assert.equal(luneResult.detectedItems[0]?.productName, 'Lune Top');
  assert.equal(luneResult.detectedItems[0]?.color, 'Eclipse Black');
  assert.equal(luneResult.detectedItems[0]?.size, 'One Size');

  // Kasus item ke-1 (Rhea Top) warna benar tapi ukuran belum terbaca -> 'unclear' (BUKAN mismatch "Lune Top: -")
  const rheaUnreadSize = evaluateLocalOcrPackingResult(
    'Rhea Top\nlinen white\nCSC-TOP-12 091126',
    twoItems,
    { autoCheck: true }
  );
  assert.equal(rheaUnreadSize.status, 'unclear');

  // Kasus item benar-benar SALAH ukuran (L/XL padahal pesanan S/M) -> tetap langsung MISMATCH!
  const rheaWrongSize = evaluateLocalOcrPackingResult(
    'Rhea Top\nlinen white . L/XL\nCSC-TOP-12 091126',
    twoItems,
    { autoCheck: true }
  );
  assert.equal(rheaWrongSize.status, 'mismatch');
});

test('Airie Scarf (espresso brown . all size) cocok dengan POS Airie Scarf Pashmina Viscose dan menolak noise OCR eae ee ERR (Green)', () => {
  const posOrder = [
    {
      productName: 'Airie Scarf Pashmina Viscose',
      color: 'Espresso Brown',
      qty: 1,
    },
  ];

  // 1. Stiker asli dari foto pengguna: "Airie Scarf" / "espresso brown . all size" -> WAJIB MATCH!
  const exactMatch = evaluateLocalOcrPackingResult(
    'Airie Scarf\nespresso brown . all size',
    posOrder,
    { autoCheck: true, ocrConfidence: 78 }
  );
  assert.equal(exactMatch.status, 'match');
  assert.equal(exactMatch.mismatches.length, 0);
  assert.match(exactMatch.detectedItems[0]?.productName || '', /Airie Scarf/i);
  assert.match(exactMatch.detectedItems[0]?.color || '', /Espresso Brown/i);

  // 2. Typo tipis dari cetakan pouch: "Alrie Scart" / "espreso browm . ali size" -> tetap MATCH!
  const typoMatch = evaluateLocalOcrPackingResult(
    'Alrie Scart\nespreso browm . ali size',
    posOrder,
    { autoCheck: true, ocrConfidence: 65 }
  );
  assert.equal(typoMatch.status, 'match');

  // 3. Sampah OCR dari pantulan plastik buram seperti di screenshot: "eae ee ERR\nGreen" -> WAJIB UNCLEAR (BUKAN PRODUK SALAH!)
  const garbageResult = evaluateLocalOcrPackingResult(
    'eae ee ERR\nGreen',
    posOrder,
    { autoCheck: true, ocrConfidence: 34 }
  );
  assert.equal(garbageResult.status, 'unclear');
  assert.equal(garbageResult.detectedItems.length, 0);

  // 4. Confidence rendah pada teks acak tanpa anchor stiker -> WAJIB UNCLEAR (tidak memicu alarm merah palsu)
  const lowConfNoise = evaluateLocalOcrPackingResult(
    'Dull Plastic\nGreen',
    posOrder,
    { autoCheck: true, ocrConfidence: 28 }
  );
  assert.equal(lowConfNoise.status, 'unclear');

  // 5. Produk berbeda yang benar-benar jelas terbaca (Rhea Top / Midnight Black . S/M) -> tetap langsung MISMATCH!
  const realWrongProduct = evaluateLocalOcrPackingResult(
    'Rhea Top\nMidnight Black . S/M\nCSC-TOP-12',
    posOrder,
    { autoCheck: true, ocrConfidence: 82 }
  );
  assert.equal(realWrongProduct.status, 'mismatch');
  assert.ok(realWrongProduct.mismatches.some((m) => m.field === 'product'));
});



