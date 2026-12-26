import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeColorName,
  colorsMatch,
  productNamesMatch,
  evaluatePackingComparison,
  parseAndValidateImageDataUrl,
  formatSingleLabelItem,
  formatLabelItemsCompact,
  getMatchedLabelItemIndices,
  buildMismatchSignature,
  parseProductListText,
  formatProductChecklistStatus,
} from './packingVerification';

test('normalizeColorName maps Indonesian and English color synonyms consistently', () => {
  assert.equal(normalizeColorName('Hitam'), normalizeColorName('Black'));
  assert.equal(normalizeColorName('Biru Dongker'), normalizeColorName('Navy'));
  assert.equal(normalizeColorName('Merah Marun'), normalizeColorName('Maroon'));
  assert.equal(normalizeColorName('Abu-abu'), normalizeColorName('Grey'));
  assert.equal(colorsMatch('Hitam', 'Jet Black'), true);
  assert.equal(colorsMatch('Hitam', 'Putih'), false);
});

test('evaluatePackingComparison returns match when product, color, and qty align', () => {
  const result = evaluatePackingComparison(
    [{ productName: 'Kaos Polos Oversize Cotton', color: 'Hitam', qty: 2 }],
    [{ productName: 'Kaos Polos Oversize', color: 'Black', qty: 2 }]
  );
  assert.equal(result.status, 'match');
  assert.equal(result.mismatches.length, 0);
});

test('evaluatePackingComparison flags product, color, and qty mismatches clearly', () => {
  const result = evaluatePackingComparison(
    [{ productName: 'Kaos Polos Oversize', color: 'Hitam', qty: 3 }],
    [{ productName: 'Hoodie Fleece', color: 'Putih', qty: 2 }]
  );
  assert.equal(result.status, 'mismatch');
  const fields = result.mismatches.map((m) => m.field);
  assert.deepEqual(fields, ['product', 'color', 'qty']);
  assert.match(result.mismatches[2].message, /kurang 1 pcs/i);
});

test('evaluatePackingComparison flags extra pcs and missing items on multi-item labels', () => {
  const result = evaluatePackingComparison(
    [
      { productName: 'Kaos Polos', color: 'Hitam', qty: 1 },
      { productName: 'Topi Baseball', color: 'Navy', qty: 2 },
    ],
    [
      { productName: 'Kaos Polos', color: 'Hitam', qty: 2 },
      { productName: 'Celana Pendek', color: 'Krem', qty: 1 },
    ]
  );
  assert.equal(result.status, 'mismatch');
  assert.ok(result.mismatches.some((m) => m.field === 'qty' && /lebih 1 pcs/i.test(m.message)));
  assert.ok(result.mismatches.some((m) => m.field === 'missing_item'));
  assert.ok(result.mismatches.some((m) => m.field === 'extra_item'));
});

test('evaluatePackingComparison returns unclear when label items cannot be read', () => {
  const result = evaluatePackingComparison([], []);
  assert.equal(result.status, 'unclear');
  assert.equal(result.mismatches.length, 0);
});

test('evaluatePackingComparison suppresses false mismatch on empty desk during autoCheck', () => {
  const autoRes = evaluatePackingComparison(
    [{ productName: 'LIVOU - Lume Satin Pants', color: 'Hitam', qty: 1 }],
    [],
    { autoCheck: true }
  );
  assert.equal(autoRes.status, 'unclear');
  assert.equal(autoRes.mismatches.length, 0);

  const manualRes = evaluatePackingComparison(
    [{ productName: 'LIVOU - Lume Satin Pants', color: 'Hitam', qty: 1 }],
    [],
    { autoCheck: false }
  );
  assert.equal(manualRes.status, 'mismatch');
});

test('formatLabelItemsCompact formats single and multi-item labels cleanly', () => {
  assert.equal(
    formatLabelItemsCompact([
      { productName: 'LIVOU - Lume Satin Pants', color: 'Hitam', qty: 1 },
    ]),
    'LIVOU - Lume Satin Pants (Hitam) ×1'
  );
  assert.equal(
    formatLabelItemsCompact([
      { productName: 'Kaos Polos', color: '-', qty: 2 },
      { productName: 'Topi', color: 'Navy', qty: 1 },
    ]),
    'Kaos Polos ×2, Topi (Navy) ×1'
  );
});

test('buildMismatchSignature produces stable signature for alarm deduplication', () => {
  const r1 = evaluatePackingComparison(
    [{ productName: 'Satin Pants', color: 'Hitam', qty: 1 }],
    [{ productName: 'Satin Pants', color: 'Putih', qty: 1 }]
  );
  const r2 = evaluatePackingComparison(
    [{ productName: 'Satin Pants', color: 'Hitam', qty: 1 }],
    [{ productName: 'Satin Pants', color: 'Putih', qty: 1 }]
  );
  const r3 = evaluatePackingComparison(
    [{ productName: 'Satin Pants', color: 'Hitam', qty: 1 }],
    [{ productName: 'Satin Pants', color: 'Hitam', qty: 1 }]
  );
  assert.ok(buildMismatchSignature(r1).length > 0);
  assert.equal(buildMismatchSignature(r1), buildMismatchSignature(r2));
  assert.equal(buildMismatchSignature(r3), '');
});

test('productNamesMatch handles marketplace title noise while catching distinct products', () => {
  assert.equal(
    productNamesMatch('PROMO Kaos Polos Oversize Cotton Combed 24s XL', 'Kaos Polos Oversize'),
    true
  );
  assert.equal(
    productNamesMatch('Kemeja Flanel Lengan Panjang', 'Celana Chino Panjang'),
    false
  );
});

test('parseAndValidateImageDataUrl validates MIME types and rejects unsafe payloads', () => {
  const validPng = `data:image/png;base64,${'A'.repeat(64)}`;
  const ok = parseAndValidateImageDataUrl(validPng);
  assert.equal(ok.valid, true);

  const badMime = parseAndValidateImageDataUrl(`data:image/svg+xml;base64,${'A'.repeat(64)}`);
  assert.equal(badMime.valid, false);

  const badScheme = parseAndValidateImageDataUrl('javascript:alert(1)');
  assert.equal(badScheme.valid, false);
});

test('getMatchedLabelItemIndices tracks per-product checkmarks for partial, duplicate, and full matches', () => {
  const twoProducts = [
    { productName: 'LIVOU - Gena Pants', color: 'Hitam', qty: 1 },
    { productName: 'CASSCA - Soera Satin Top', color: 'Ivory', qty: 1 },
  ];

  // Format per item
  assert.equal(
    formatSingleLabelItem(twoProducts[0]),
    'LIVOU - Gena Pants (Hitam) ×1'
  );

  // Partial scan: only item 1 seen so far -> only index 0 gets checked
  const partialResult = evaluatePackingComparison(twoProducts, [
    { productName: 'Gena Pants', color: 'Black', qty: 1 },
  ]);
  assert.deepEqual(getMatchedLabelItemIndices(twoProducts, partialResult), [0]);

  // Full match -> both indices 0 and 1 get checked
  const fullResult = evaluatePackingComparison(twoProducts, [
    { productName: 'Gena Pants', color: 'Hitam', qty: 1 },
    { productName: 'Soera Satin Top', color: 'Cream', qty: 1 },
  ]);
  assert.equal(fullResult.status, 'match');
  assert.deepEqual(getMatchedLabelItemIndices(twoProducts, fullResult), [0, 1]);

  // Duplicate label rows (2x qty 1) matched by combined qty 2 detection
  const duplicateRows = [
    { productName: 'LIVOU - Gena Pants', color: 'Hitam', qty: 1 },
    { productName: 'LIVOU - Gena Pants', color: 'Hitam', qty: 1 },
  ];
  const combinedDetected = evaluatePackingComparison(duplicateRows, [
    { productName: 'Gena Pants', color: 'Hitam', qty: 2 },
  ]);
  assert.deepEqual(
    getMatchedLabelItemIndices(duplicateRows, combinedDetected),
    [0, 1]
  );

  // Null result -> none checked
  assert.deepEqual(getMatchedLabelItemIndices(twoProducts, null), []);
});

test('parseProductListText & formatProductChecklistStatus parse and summarize product rows cleanly', () => {
  const parsed = parseProductListText('Kaos Polos (Hitam) ×2, 1x Celana Chino (Abu); Topi Polos');
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], { productName: 'Kaos Polos', color: 'Hitam', qty: 2 });
  assert.deepEqual(parsed[1], { productName: 'Celana Chino', color: 'Abu', qty: 1 });
  assert.deepEqual(parsed[2], { productName: 'Topi Polos', color: '', qty: 1 });

  assert.equal(formatProductChecklistStatus(parsed, []), '☐ Belum Dicek');
  assert.equal(formatProductChecklistStatus(parsed, [0, 1]), '✓ 2/3');
  assert.equal(formatProductChecklistStatus(parsed, [0, 1, 2]), '✓ Sesuai');
  assert.equal(
    formatProductChecklistStatus(parsed, [], {
      status: 'mismatch',
      summary: 'Beda warna',
      labelItems: parsed,
      detectedItems: [],
      mismatches: [],
      checkedAtIso: '2026-12-17T00:00:00Z',
    }),
    '✗ Tidak Sesuai'
  );
  assert.equal(formatProductChecklistStatus([], []), '');
});

test('extracts sizes cleanly and flags wrong product or wrong size on printed product stickers', () => {
  // Kasus nyata dari foto pengguna: Pesanan "Row Pants (Beauty Black / XL) ×1",
  // stiker di kamera terbaca "Ettea T-Shirt | beauty black, one size"
  const wrongProductAndSize = evaluatePackingComparison(
    [{ productName: 'Row Pants', color: 'Beauty Black / XL', qty: 1 }],
    [{ productName: 'Ettea T-Shirt', color: 'beauty black', size: 'one size', qty: 1 }],
    { autoCheck: true }
  );
  assert.equal(wrongProductAndSize.status, 'mismatch');
  assert.ok(wrongProductAndSize.mismatches.some((m) => m.field === 'product'));
  assert.ok(wrongProductAndSize.mismatches.some((m) => m.field === 'size'));

  // Produk dan warna sama, tetapi ukuran salah (XL vs S/M) -> wajib mismatch!
  const wrongSizeOnly = evaluatePackingComparison(
    [{ productName: 'Row Pants', color: 'Beauty Black / XL', qty: 1 }],
    [{ productName: 'Row Pants', color: 'beauty black', size: 'S/M', qty: 1 }],
    { autoCheck: true }
  );
  assert.equal(wrongSizeOnly.status, 'mismatch');
  assert.deepEqual(
    wrongSizeOnly.mismatches.map((m) => m.field),
    ['size']
  );

  // Produk, warna, dan ukuran cocok -> match!
  const exactMatch = evaluatePackingComparison(
    [{ productName: 'Row Pants', color: 'Beauty Black / XL', qty: 1 }],
    [{ productName: 'Row Pants', color: 'beauty black', size: 'XL', qty: 1 }],
    { autoCheck: true }
  );
  assert.equal(exactMatch.status, 'match');
  assert.equal(exactMatch.mismatches.length, 0);

  // Multi-item autoCheck: tunjukkan 1 stiker yang benar -> ceklis parsial TANPA alarm merah palsu
  const multiLabel = [
    { productName: 'Row Pants', color: 'Beauty Black / XL', qty: 1 },
    { productName: 'Ettea T-Shirt', color: 'Beauty Black / One Size', qty: 1 },
  ];
  const partialStickerOk = evaluatePackingComparison(
    multiLabel,
    [{ productName: 'Ettea T-Shirt', color: 'beauty black', size: 'one size', qty: 1 }],
    { autoCheck: true }
  );
  assert.equal(partialStickerOk.status, 'unclear');
  assert.equal(partialStickerOk.mismatches.length, 0);
  assert.deepEqual(getMatchedLabelItemIndices(multiLabel, partialStickerOk), [1]);

  // Multi-item autoCheck: tunjukkan stiker produk yang SALAH -> langsung mismatch merah!
  const partialStickerWrong = evaluatePackingComparison(
    multiLabel,
    [{ productName: 'Satin Pants', color: 'Ivory', size: 'S/M', qty: 1 }],
    { autoCheck: true }
  );
  assert.equal(partialStickerWrong.status, 'mismatch');
  assert.ok(partialStickerWrong.mismatches.some((m) => m.field === 'product'));

  // Kasus nyata stiker di depan kamera (Ettea T-Shirt / beauty black . one size) vs POS (Elodie Top Black / S)
  // Walau AI mengirim isUnclear=true karena ada plastik/stiker buram di background, mismatch WAJIB tetap menyala!
  const stackedBagMismatch = evaluatePackingComparison(
    [{ productName: 'Elodie Top', color: 'Black / S', qty: 1 }],
    [{ productName: 'Ettea T-Shirt', color: 'beauty black', size: 'one size', qty: 1 }],
    { autoCheck: true, isUnclear: true }
  );
  assert.equal(stackedBagMismatch.status, 'mismatch');
  assert.ok(stackedBagMismatch.mismatches.some((m) => m.field === 'product'));
  assert.ok(stackedBagMismatch.mismatches.some((m) => m.field === 'size'));
  assert.ok(buildMismatchSignature(stackedBagMismatch).length > 0);
});

