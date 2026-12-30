export interface PackingItemSpec {
  productName: string;
  color: string;
  qty: number;
  size?: string;
  notes?: string;
}

export type MismatchField =
  | 'product'
  | 'color'
  | 'size'
  | 'qty'
  | 'missing_item'
  | 'extra_item';

export interface PackingMismatchDetail {
  field: MismatchField;
  severity: 'critical' | 'warning';
  labelValue: string;
  detectedValue: string;
  message: string;
}

export type VerificationStatus = 'match' | 'mismatch' | 'unclear';

export interface PackingVerificationResult {
  status: VerificationStatus;
  summary: string;
  labelItems: PackingItemSpec[];
  detectedItems: PackingItemSpec[];
  mismatches: PackingMismatchDetail[];
  checkedAtIso: string;
  guidance?: string;
}

const COLOR_SYNONYM_GROUPS: string[][] = [
  ['hitam', 'black', 'blk', 'jet black', 'charcoal black', 'beauty black', 'eclipse black'],
  ['putih', 'white', 'wht', 'broken white', 'off white', 'bw'],
  ['merah', 'red', 'crimson', 'scarlet'],
  ['marun', 'maroon', 'merah marun', 'merah maroon', 'burgundy', 'wine'],
  ['biru', 'blue', 'royal blue', 'biru elektrik'],
  ['navy', 'biru dongker', 'dongker', 'dark blue', 'biru tua', 'midnight blue'],
  ['biru muda', 'light blue', 'sky blue', 'baby blue', 'biru langit'],
  ['hijau', 'green', 'hijau daun'],
  ['hijau army', 'army', 'olive', 'hijau zaitun', 'khaki green', 'sage', 'sage green'],
  ['hijau botol', 'dark green', 'emerald', 'hijau tua', 'forest green'],
  ['hijau mint', 'mint', 'tosca', 'toska', 'teal', 'turquoise'],
  ['kuning', 'yellow', 'mustard', 'lemon', 'gold', 'emas'],
  ['oranye', 'orange', 'oren', 'terracotta', 'terakota', 'coral'],
  ['ungu', 'purple', 'violet', 'lilac', 'lavender', 'plum'],
  ['pink', 'merah muda', 'rose', 'dusty pink', 'magenta', 'fuschia', 'fuchsia', 'salem', 'peach'],
  ['coklat', 'cokelat', 'brown', 'milo', 'mocca', 'moka', 'kopi', 'coffee', 'tan', 'caramel', 'choco', 'chocolate', 'espresso'],
  ['krem', 'cream', 'beige', 'khaki', 'ivory', 'nude', 'sand', 'oat', 'oatmeal', 'champagne', 'ecru'],
  ['abu', 'abu-abu', 'abu abu', 'grey', 'gray', 'silver', 'perak', 'dark grey', 'abu tua', 'abu muda', 'light grey', 'misty', 'charcoal'],
  ['transparan', 'bening', 'clear', 'transparent'],
];

const COLOR_CANONICAL_MAP = new Map<string, string>();
for (const group of COLOR_SYNONYM_GROUPS) {
  const canonical = group[0];
  for (const alias of group) {
    COLOR_CANONICAL_MAP.set(alias, canonical);
  }
}

export function normalizeTextToken(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Ekstrak token ukuran (size) yang distandarkan dari teks varian/warna/ukuran,
 * misalnya: "Beauty Black / XL" -> "xl", "beauty black , one size" -> "onesize",
 * "S/M" -> "s/m", "All Size" -> "onesize", "XXL" / "2XL" -> "xxl".
 */
export function normalizeSizeName(raw: string): string {
  const text = String(raw || '')
    .toLowerCase()
    .replace(/[(),;|]+/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text === '-' || text === 'n/a' || text === 'tidak disebutkan') {
    return '';
  }

  // 1. One Size / All Size / Free Size
  if (/\b(one\s*-?\s*size|all\s*-?\s*size|free\s*-?\s*size|onesize|allsize|freesize|os)\b/i.test(text)) {
    return 'onesize';
  }

  // 2. Ukuran gabungan (S/M, M/L, L/XL, XS/S, XL/XXL, S-M, M-L, dst.)
  const comboMatch = text.match(
    /\b(xxs|xs|s|m|l|xl|xxl|2xl|3xl)\s*[/-]\s*(xs|s|m|l|xl|xxl|2xl|3xl)\b/i
  );
  if (comboMatch) {
    const normalizePart = (p: string) => {
      const lp = p.toLowerCase();
      if (lp === '2xl') return 'xxl';
      if (lp === '3xl') return 'xxxl';
      return lp;
    };
    return `${normalizePart(comboMatch[1])}/${normalizePart(comboMatch[2])}`;
  }

  // 3. Ukuran huruf standar (prioritas kata setelah pemisah / atau di akhir agar tidak salah tangkap kata biasa)
  const segments = text
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i].replace(/^(?:size|ukuran|uk|sz)\s*[:.-]?\s*/i, '').trim();
    if (/^(xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|2xl|3xl|4xl|5xl)$/i.test(seg)) {
      const lp = seg.toLowerCase();
      if (lp === '2xl') return 'xxl';
      if (lp === '3xl') return 'xxxl';
      return lp;
    }
    // Ukuran angka eksplisit pada segmen tersendiri (mis. "Beauty Black / 28" atau "Size 30")
    if (/^(2[4-9]|3[0-9]|4[0-6])$/.test(seg)) {
      return seg;
    }
  }

  // 4. Fallback pola eksplisit "size XL" / "ukuran M" / "uk 28" atau token ukuran multi-huruf di akhir teks
  const explicitMatch = text.match(
    /\b(?:size|ukuran|uk|sz)\s*[:.-]?\s*(xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|2xl|3xl|4xl|5xl|2[4-9]|3[0-9]|4[0-6])\b/i
  );
  if (explicitMatch) {
    const lp = explicitMatch[1].toLowerCase();
    if (lp === '2xl') return 'xxl';
    if (lp === '3xl') return 'xxxl';
    return lp;
  }

  const standaloneMultiChar = text.match(/\b(xxxs|xxs|xs|xl|xxl|xxxl|2xl|3xl|4xl|5xl)\b/i);
  if (standaloneMultiChar) {
    const lp = standaloneMultiChar[1].toLowerCase();
    if (lp === '2xl') return 'xxl';
    if (lp === '3xl') return 'xxxl';
    return lp;
  }

  return '';
}

export function extractItemSize(item: Partial<PackingItemSpec>): string {
  const candidates = [item.size, item.notes, item.color, item.productName];
  for (const cand of candidates) {
    if (!cand) continue;
    const found = normalizeSizeName(cand);
    if (found) return found;
  }
  return '';
}

export function formatSizeDisplay(normSize: string): string {
  if (!normSize) return '-';
  if (normSize === 'onesize') return 'One Size';
  return normSize.toUpperCase();
}

export function sizesMatch(
  labelItem: Partial<PackingItemSpec> | string,
  detectedItem: Partial<PackingItemSpec> | string
): boolean {
  const normLabel =
    typeof labelItem === 'string'
      ? normalizeSizeName(labelItem)
      : extractItemSize(labelItem);
  const normDetected =
    typeof detectedItem === 'string'
      ? normalizeSizeName(detectedItem)
      : extractItemSize(detectedItem);
  // Jika label pesanan tidak mencantumkan ukuran spesifik, jangan salahkan ukuran
  if (!normLabel) return true;
  if (!normDetected) return false;
  return normLabel === normDetected;
}

export function normalizeColorName(raw: string): string {
  const cleaned = normalizeTextToken(raw)
    .replace(/^warna\s+/i, '')
    .replace(/^color\s+/i, '')
    // Hapus segmen ukuran agar warna seperti "Beauty Black / XL" tetap murni "beauty black"
    .replace(
      /\s*[/-]\s*(?:one\s*size|all\s*size|free\s*size|onesize|allsize|freesize|xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|2xl|3xl|4xl|5xl|s\/m|m\/l|l\/xl|xs\/s|2[4-9]|3[0-9]|4[0-6])\b/gi,
      ''
    )
    .replace(/\b(?:one\s*size|all\s*size|free\s*size|onesize|allsize|freesize)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === '-' || cleaned === 'tidak disebutkan' || cleaned === 'n/a') {
    return '';
  }
  if (COLOR_CANONICAL_MAP.has(cleaned)) {
    return COLOR_CANONICAL_MAP.get(cleaned)!;
  }
  for (const [alias, canonical] of COLOR_CANONICAL_MAP.entries()) {
    if (
      cleaned === alias ||
      cleaned.includes(` ${alias}`) ||
      cleaned.includes(`${alias} `)
    ) {
      return canonical;
    }
  }
  return cleaned;
}

export function colorsMatch(labelColor: string, detectedColor: string): boolean {
  const normLabel = normalizeColorName(labelColor);
  const normDetected = normalizeColorName(detectedColor);
  // Jika label tidak mencantumkan warna spesifik, jangan salahkan warna
  if (!normLabel) return true;
  if (!normDetected) return false;
  return normLabel === normDetected;
}

const PRODUCT_STOPWORDS = new Set([
  'dan',
  'atau',
  'untuk',
  'dengan',
  'yang',
  'di',
  'ke',
  'dari',
  'pcs',
  'pc',
  'buah',
  'unit',
  'set',
  'paket',
  'ori',
  'original',
  'new',
  'promo',
  'murah',
  'cod',
  'size',
  'ukuran',
  'warna',
  'color',
  'varian',
  'variant',
  'xl',
  'xxl',
  'xxxl',
  'xs',
  's',
  'm',
  'l',
  'allsize',
  'onesize',
  'all',
  'one',
]);

function extractProductKeywords(raw: string): string[] {
  const tokens = normalizeTextToken(raw)
    .split(/[\s/-]+/)
    .filter((t) => t.length >= 2 && !PRODUCT_STOPWORDS.has(t));
  // Hapus token warna agar perbandingan fokus ke nama/jenis produk
  return tokens.filter((t) => !COLOR_CANONICAL_MAP.has(t));
}

const GENERIC_GARMENT_CATEGORY_WORDS = new Set([
  'pants',
  'pant',
  'trousers',
  'celana',
  'top',
  'atasan',
  'shirt',
  'tshirt',
  'tee',
  'kaos',
  'kaus',
  'kemeja',
  'blouse',
  'dress',
  'gamis',
  'skirt',
  'rok',
  'jacket',
  'jaket',
  'hoodie',
  'sweater',
  'cardigan',
  'blazer',
  'vest',
  'rompi',
  'shorts',
  'jeans',
  'culotte',
  'kulot',
  'tunic',
  'tunik',
  'scarf',
  'hijab',
  'bag',
  'tas',
  'shoes',
  'sepatu',
  'sandal',
  'hat',
  'topi',
  'satin',
  'cotton',
  'linen',
  'knit',
  'rib',
  'polos',
  'panjang',
  'pendek',
]);

export function productNamesMatch(
  labelProduct: string,
  detectedProduct: string
): boolean {
  const normA = normalizeTextToken(labelProduct);
  const normB = normalizeTextToken(detectedProduct);
  if (!normA) return true;
  if (!normB) return false;
  if (normA === normB || normA.includes(normB) || normB.includes(normA)) {
    return true;
  }
  const kwA = extractProductKeywords(labelProduct);
  const kwB = extractProductKeywords(detectedProduct);
  if (kwA.length === 0 || kwB.length === 0) {
    return normA === normB;
  }
  const setB = new Set(kwB);
  let overlap = 0;
  let distinctiveOverlap = 0;
  for (const w of kwA) {
    const matched =
      setB.has(w) ||
      kwB.some((b) => (b.length >= 4 && w.includes(b)) || (w.length >= 4 && b.includes(w)));
    if (matched) {
      overlap += 1;
      if (!GENERIC_GARMENT_CATEGORY_WORDS.has(w)) {
        distinctiveOverlap += 1;
      }
    }
  }
  const minLen = Math.min(kwA.length, kwB.length);
  // Hindari cocok palsu antara 2 style berbeda yang hanya sama jenis pakaian/bahannya (mis. "Row Pants" vs "Satin Pants", "Ettea T-Shirt" vs "Lea T-Shirt")
  if (minLen >= 2 && overlap < minLen && distinctiveOverlap === 0) {
    return false;
  }
  return overlap / minLen >= 0.5;
}

export function sanitizePackingItem(
  raw: Partial<PackingItemSpec> | null | undefined
): PackingItemSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const productName = String(raw.productName ?? '').trim();
  const color = String(raw.color ?? '').trim();
  const size = raw.size ? String(raw.size).trim() : undefined;
  const qtyNum = Number(raw.qty);
  const qty = Number.isFinite(qtyNum) && qtyNum >= 0 ? Math.round(qtyNum) : 0;
  if (!productName && !color && !size && qty <= 0) return null;
  const result: PackingItemSpec = {
    productName: productName || 'Produk tidak disebutkan',
    color: color || '-',
    qty: qty > 0 ? qty : 1,
  };
  if (size && size !== '-' && size.toLowerCase() !== 'n/a') {
    result.size = size;
  }
  if (raw.notes && String(raw.notes).trim()) {
    result.notes = String(raw.notes).trim();
  }
  return result;
}

/**
 * Evaluasi kesesuaian deterministik antara daftar item di label pengiriman
 * dan daftar barang/stiker produk yang terdeteksi saat packing.
 * Memeriksa 4 aspek utama: Nama Produk, Warna, Ukuran/Size, dan Jumlah (Pcs).
 */
export function evaluatePackingComparison(
  rawLabelItems: PackingItemSpec[],
  rawDetectedItems: PackingItemSpec[],
  options?: {
    aiProductMismatchHint?: boolean;
    aiColorMismatchHint?: boolean;
    aiSizeMismatchHint?: boolean;
    aiQtyMismatchHint?: boolean;
    aiGuidance?: string;
    isUnclear?: boolean;
    autoCheck?: boolean;
  }
): PackingVerificationResult {
  const checkedAtIso = new Date().toISOString();
  const labelItems = rawLabelItems
    .map((item) => sanitizePackingItem(item))
    .filter((i): i is PackingItemSpec => i !== null);
  const detectedItems = rawDetectedItems
    .map((item) => sanitizePackingItem(item))
    .filter((i): i is PackingItemSpec => i !== null);

  // Jika AI sudah berhasil membaca stiker/barang di kamera (detectedItems.length > 0),
  // tetap lanjutkan evaluasi perbandingan walau AI menandai isUnclear (mis. karena ada plastik lain buram di background).
  if (labelItems.length === 0 || (options?.isUnclear && detectedItems.length === 0)) {
    return {
      status: 'unclear',
      summary:
        labelItems.length === 0
          ? 'Detail produk pada label belum terbaca jelas.'
          : 'Tunjukkan label produk ke kamera untuk dicek otomatis.',
      labelItems,
      detectedItems,
      mismatches: [],
      checkedAtIso,
      guidance:
        options?.aiGuidance ||
        'Arahkan label stiker produk atau barang ke kamera agar sistem mencocokkannya otomatis.',
    };
  }

  if (detectedItems.length === 0) {
    // Saat pemantauan otomatis berjalan di latar belakang, meja kosong / hanya resi belum dianggap salah barang
    if (options?.autoCheck) {
      return {
        status: 'unclear',
        summary: 'Menunggu label produk / barang ditunjukkan ke kamera.',
        labelItems,
        detectedItems,
        mismatches: [],
        checkedAtIso,
        guidance:
          options?.aiGuidance ||
          'Tunjukkan label stiker produk yang akan dipacking di depan kamera untuk dicek otomatis.',
      };
    }

    return {
      status: 'mismatch',
      summary: 'Barang / label produk tidak terlihat di area kamera.',
      labelItems,
      detectedItems,
      mismatches: labelItems.map((item) => ({
        field: 'missing_item',
        severity: 'critical',
        labelValue: `${formatSingleLabelItem(item)}`,
        detectedValue: 'Tidak ditemukan (0 pcs)',
        message: `Barang "${item.productName}" (${item.color}) sebanyak ${item.qty} pcs belum terlihat di depan kamera.`,
      })),
      checkedAtIso,
      guidance:
        options?.aiGuidance ||
        'Tunjukkan seluruh produk/stiker label yang akan dipacking di depan kamera sebelum dibungkus.',
    };
  }

  const mismatches: PackingMismatchDetail[] = [];
  const usedDetectedIndices = new Set<number>();

  // Jika hanya 1 item label dan 1 item terdeteksi, bandingkan langsung keempat atributnya
  if (labelItems.length === 1 && detectedItems.length === 1) {
    const label = labelItems[0];
    const detected = detectedItems[0];

    const nameOk =
      !options?.aiProductMismatchHint &&
      productNamesMatch(label.productName, detected.productName);
    const colorOk =
      !options?.aiColorMismatchHint &&
      colorsMatch(label.color, detected.color);
    const labelSize = extractItemSize(label);
    const detectedSize = extractItemSize(detected);
    const sizeOk =
      !options?.aiSizeMismatchHint && sizesMatch(label, detected);
    // Saat autoCheck menunjukkan 1 stiker produk untuk pesanan qty > 1 (mis. 2 pcs item sama),
    // jangan langsung alarm kurang pcs jika produk, warna, dan ukuran stiker cocok.
    const qtyOk =
      !options?.aiQtyMismatchHint &&
      (label.qty === detected.qty ||
        (Boolean(options?.autoCheck) && detected.qty === 1 && label.qty > 1 && nameOk && colorOk && sizeOk));

    if (!nameOk) {
      mismatches.push({
        field: 'product',
        severity: 'critical',
        labelValue: label.productName,
        detectedValue: detected.productName,
        message: `Produk berbeda: pesanan "${label.productName}", di kamera terbaca "${detected.productName}".`,
      });
    }
    if (!colorOk) {
      mismatches.push({
        field: 'color',
        severity: 'critical',
        labelValue: label.color,
        detectedValue: detected.color,
        message: `Warna berbeda: pesanan "${label.color}", di kamera terbaca "${detected.color}".`,
      });
    }
    if (!sizeOk && (labelSize || options?.aiSizeMismatchHint)) {
      mismatches.push({
        field: 'size',
        severity: 'critical',
        labelValue: formatSizeDisplay(labelSize),
        detectedValue: formatSizeDisplay(detectedSize),
        message: `Ukuran berbeda: pesanan ${formatSizeDisplay(labelSize)}, di kamera terbaca ${formatSizeDisplay(detectedSize)}.`,
      });
    }
    if (!qtyOk) {
      const diff = detected.qty - label.qty;
      const diffText =
        diff < 0 ? `kurang ${Math.abs(diff)} pcs` : `lebih ${diff} pcs`;
      mismatches.push({
        field: 'qty',
        severity: 'critical',
        labelValue: `${label.qty} pcs`,
        detectedValue: `${detected.qty} pcs`,
        message: `Jumlah (pcs) tidak sesuai: pesanan ${label.qty} pcs, terdeteksi ${detected.qty} pcs (${diffText}).`,
      });
    }
  } else if (options?.autoCheck && labelItems.length > 1 && detectedItems.length < labelItems.length) {
    // Mode cek otomatis per-stiker untuk order multi-produk:
    // Packer biasanya menunjukkan 1 plastik/stiker produk per satu waktu ke kamera.
    // Jika stiker yang ditunjukkan cocok dengan salah satu item pesanan -> tandai cocok (parsial) tanpa alarm merah.
    // Jika stiker yang ditunjukkan TIDAK cocok dengan item mana pun (salah produk/warna/ukuran) -> langsung alarm merah!
    let matchedCount = 0;
    for (const det of detectedItems) {
      const detSize = extractItemSize(det);
      const exactMatch = labelItems.find((lbl) => {
        if (!productNamesMatch(lbl.productName, det.productName)) return false;
        if (!colorsMatch(lbl.color, det.color)) return false;
        if (sizesMatch(lbl, det)) return true;
        // Untuk item One Size, jika nama produk + warna sudah persis cocok dan tidak ada ukuran bertentangan yang terbaca,
        // pastikan tidak ada item lain di order dengan produk+warna sama tetapi ukuran berbeda
        if (!detSize && extractItemSize(lbl) === 'onesize') {
          const hasOtherSizeSameVariant = labelItems.some(
            (other) =>
              other !== lbl &&
              productNamesMatch(other.productName, lbl.productName) &&
              colorsMatch(other.color, lbl.color) &&
              extractItemSize(other) !== 'onesize'
          );
          return !hasOtherSizeSameVariant;
        }
        return false;
      });
      if (exactMatch) {
        if (det.qty > exactMatch.qty) {
          const diff = det.qty - exactMatch.qty;
          mismatches.push({
            field: 'qty',
            severity: 'critical',
            labelValue: `${exactMatch.productName}: ${exactMatch.qty} pcs`,
            detectedValue: `${det.qty} pcs`,
            message: `Jumlah "${exactMatch.productName}" berlebih: pesanan ${exactMatch.qty} pcs, terdeteksi ${det.qty} pcs (lebih ${diff} pcs).`,
          });
        } else {
          matchedCount += 1;
        }
        continue;
      }

      // Cek apakah nama produk cocok tapi warna atau ukurannya salah — pilih kandidat paling mirip
      const sameProductCandidates = labelItems.filter((lbl) =>
        productNamesMatch(lbl.productName, det.productName)
      );
      const sameProduct =
        sameProductCandidates.sort((a, b) => {
          const scoreA =
            (colorsMatch(a.color, det.color) ? 2 : 0) + (sizesMatch(a, det) ? 1 : 0);
          const scoreB =
            (colorsMatch(b.color, det.color) ? 2 : 0) + (sizesMatch(b, det) ? 1 : 0);
          return scoreB - scoreA;
        })[0] || null;
      if (sameProduct) {
        if (!colorsMatch(sameProduct.color, det.color)) {
          mismatches.push({
            field: 'color',
            severity: 'critical',
            labelValue: `${sameProduct.productName}: ${sameProduct.color}`,
            detectedValue: `${det.productName}: ${det.color}`,
            message: `Warna "${sameProduct.productName}" berbeda: pesanan "${sameProduct.color}", di kamera terbaca "${det.color}".`,
          });
        }
        if (!sizesMatch(sameProduct, det)) {
          const lblSize = formatSizeDisplay(extractItemSize(sameProduct));
          const detSizeFmt = formatSizeDisplay(detSize);
          mismatches.push({
            field: 'size',
            severity: 'critical',
            labelValue: `${sameProduct.productName}: ${lblSize}`,
            detectedValue: `${det.productName}: ${detSizeFmt}`,
            message: `Ukuran "${sameProduct.productName}" berbeda: pesanan ${lblSize}, di kamera terbaca ${detSizeFmt}.`,
          });
        }
      } else {
        mismatches.push({
          field: 'product',
          severity: 'critical',
          labelValue: labelItems.map((i) => i.productName).join(' / '),
          detectedValue: formatSingleLabelItem(det),
          message: `Produk tidak ada di pesanan: di kamera terbaca "${formatSingleLabelItem(det)}".`,
        });
      }
    }

    if (mismatches.length === 0 && matchedCount > 0) {
      return {
        status: 'unclear',
        summary: `${matchedCount}/${labelItems.length} produk cocok · Tunjukkan produk berikutnya`,
        labelItems,
        detectedItems,
        mismatches: [],
        checkedAtIso,
        guidance: 'Produk terdeteksi cocok. Tunjukkan label produk berikutnya ke kamera.',
      };
    }
  } else {
    // Multi-item lengkap: pasangkan tiap item label dengan item terdeteksi paling mirip
    for (const label of labelItems) {
      let bestIdx = -1;
      let bestScore = -1;

      detectedItems.forEach((det, idx) => {
        if (usedDetectedIndices.has(idx)) return;
        let score = 0;
        if (productNamesMatch(label.productName, det.productName)) score += 4;
        if (colorsMatch(label.color, det.color)) score += 3;
        if (extractItemSize(label) && extractItemSize(det) && sizesMatch(label, det)) {
          score += 2;
        }
        if (label.qty === det.qty) score += 1;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      });

      if (bestIdx === -1 || bestScore === 0) {
        mismatches.push({
          field: 'missing_item',
          severity: 'critical',
          labelValue: formatSingleLabelItem(label),
          detectedValue: 'Tidak ditemukan',
          message: `Item "${label.productName}" (${label.color}) ×${label.qty} belum ditemukan di barang yang dipacking.`,
        });
        continue;
      }

      usedDetectedIndices.add(bestIdx);
      const det = detectedItems[bestIdx];

      if (!productNamesMatch(label.productName, det.productName)) {
        mismatches.push({
          field: 'product',
          severity: 'critical',
          labelValue: label.productName,
          detectedValue: det.productName,
          message: `Produk berbeda: pesanan "${label.productName}", barang terdeteksi "${det.productName}".`,
        });
      }
      if (!colorsMatch(label.color, det.color)) {
        mismatches.push({
          field: 'color',
          severity: 'critical',
          labelValue: `${label.productName}: ${label.color}`,
          detectedValue: `${det.productName}: ${det.color}`,
          message: `Warna "${label.productName}" berbeda: pesanan "${label.color}", terdeteksi "${det.color}".`,
        });
      }
      if (!sizesMatch(label, det)) {
        const lblSize = formatSizeDisplay(extractItemSize(label));
        const detSize = formatSizeDisplay(extractItemSize(det));
        mismatches.push({
          field: 'size',
          severity: 'critical',
          labelValue: `${label.productName}: ${lblSize}`,
          detectedValue: `${det.productName}: ${detSize}`,
          message: `Ukuran "${label.productName}" berbeda: pesanan ${lblSize}, terdeteksi ${detSize}.`,
        });
      }
      if (label.qty !== det.qty) {
        const diff = det.qty - label.qty;
        const diffText =
          diff < 0 ? `kurang ${Math.abs(diff)} pcs` : `lebih ${diff} pcs`;
        mismatches.push({
          field: 'qty',
          severity: 'critical',
          labelValue: `${label.productName}: ${label.qty} pcs`,
          detectedValue: `${det.qty} pcs`,
          message: `Jumlah "${label.productName}" tidak sesuai: pesanan ${label.qty} pcs, terdeteksi ${det.qty} pcs (${diffText}).`,
        });
      }
    }

    // Cek apakah ada barang ekstra yang tidak ada di label
    detectedItems.forEach((det, idx) => {
      if (usedDetectedIndices.has(idx)) return;
      mismatches.push({
        field: 'extra_item',
        severity: 'warning',
        labelValue: 'Tidak ada di label',
        detectedValue: formatSingleLabelItem(det),
        message: `Ada barang tambahan tidak tercantum di pesanan: "${formatSingleLabelItem(det)}".`,
      });
    });
  }

  const totalLabelPcs = labelItems.reduce((sum, i) => sum + i.qty, 0);
  const totalDetectedPcs = detectedItems.reduce((sum, i) => sum + i.qty, 0);

  if (mismatches.length === 0) {
    return {
      status: 'match',
      summary: `Sesuai label (${labelItems.length} jenis produk, total ${totalLabelPcs} pcs cocok).`,
      labelItems,
      detectedItems,
      mismatches: [],
      checkedAtIso,
      guidance: 'Produk, warna, ukuran, dan jumlah pcs sudah sesuai. Aman untuk dilanjutkan packing.',
    };
  }

  const mismatchFields = Array.from(
    new Set(
      mismatches.map((m) => {
        if (m.field === 'product') return 'Nama Produk';
        if (m.field === 'color') return 'Warna';
        if (m.field === 'size') return 'Ukuran';
        if (m.field === 'qty') return 'Jumlah (Pcs)';
        if (m.field === 'missing_item') return 'Barang Kurang';
        return 'Barang Tambahan';
      })
    )
  );

  return {
    status: 'mismatch',
    summary: `${mismatchFields.join(', ')} tidak sesuai! (Pesanan ${totalLabelPcs} pcs vs Kamera ${totalDetectedPcs} pcs)`,
    labelItems,
    detectedItems,
    mismatches,
    checkedAtIso,
    guidance:
      options?.aiGuidance ||
      'Hentikan pengemasan sejenak dan periksa kembali nama produk, warna, ukuran, dan jumlah pcs sebelum paket disegel.',
  };
}

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BASE64_LENGTH = 8_000_000; // ~6 MB decoded

export function parseAndValidateImageDataUrl(
  rawDataUrl: unknown
): { valid: true; mimeType: string; base64Data: string } | { valid: false; error: string } {
  if (typeof rawDataUrl !== 'string' || !rawDataUrl.trim()) {
    return { valid: false, error: 'Gambar tidak ditemukan.' };
  }
  const trimmed = rawDataUrl.trim();
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    return {
      valid: false,
      error: 'Format gambar tidak valid. Gunakan foto JPEG, PNG, atau WebP.',
    };
  }
  const mimeType = match[1].toLowerCase();
  const base64Data = match[2].replace(/\s+/g, '');
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    return {
      valid: false,
      error: 'Jenis gambar harus JPEG, PNG, atau WebP.',
    };
  }
  if (base64Data.length < 32 || base64Data.length > MAX_IMAGE_BASE64_LENGTH) {
    return {
      valid: false,
      error: 'Ukuran gambar terlalu kecil atau melebihi batas maksimal 6 MB.',
    };
  }
  return { valid: true, mimeType, base64Data };
}

/**
 * Format 1 item produk dari label secara ringkas: "Nama Produk (Warna / Ukuran) ×1".
 */
export function formatSingleLabelItem(item: PackingItemSpec): string {
  const name = String(item.productName || '').trim() || 'Produk';
  const color = String(item.color || '').trim();
  const hasColor = Boolean(
    color && color !== '-' && color.toLowerCase() !== 'n/a'
  );
  const rawSize = String(item.size || '').trim();
  const hasSize = Boolean(
    rawSize && rawSize !== '-' && rawSize.toLowerCase() !== 'n/a'
  );
  const colorAlreadyHasSize = hasColor && Boolean(normalizeSizeName(color));
  const variantLabel = hasColor
    ? hasSize && !colorAlreadyHasSize
      ? `${color} / ${rawSize}`
      : color
    : hasSize
      ? rawSize
      : '';
  const qty = Math.max(1, Math.round(Number(item.qty) || 1));
  return variantLabel ? `${name} (${variantLabel}) ×${qty}` : `${name} ×${qty}`;
}

/**
 * Format ringkas daftar produk dari label untuk ditampilkan menyatu di kotak Order/Resi.
 */
export function formatLabelItemsCompact(items: PackingItemSpec[]): string {
  if (!Array.isArray(items) || items.length === 0) return '';
  return items.map((item) => formatSingleLabelItem(item)).join(', ');
}

/**
 * Menentukan indeks produk pada label yang sudah terverifikasi/cocok saat pemantauan kamera.
 * Mendukung pencocokan parsial per item (misalnya item 1 sudah cocok sebelum item 2 ditampilkan)
 * serta kuantitas gabungan (mis. 2 baris ×1 cocok dengan 1 deteksi ×2).
 */
export function getMatchedLabelItemIndices(
  labelItems: PackingItemSpec[],
  result: PackingVerificationResult | null | undefined
): number[] {
  if (!Array.isArray(labelItems) || labelItems.length === 0 || !result) {
    return [];
  }
  if (result.status === 'match') {
    return labelItems.map((_, idx) => idx);
  }
  if (!Array.isArray(result.detectedItems) || result.detectedItems.length === 0) {
    return [];
  }

  const remainingDetectedQty = result.detectedItems.map((det) =>
    Math.max(1, Math.round(Number(det.qty) || 1))
  );
  const matchedIndices: number[] = [];

  labelItems.forEach((label, labelIdx) => {
    const needQty = Math.max(1, Math.round(Number(label.qty) || 1));
    let matchedDetIdx = -1;
    for (let detIdx = 0; detIdx < result.detectedItems.length; detIdx += 1) {
      if (remainingDetectedQty[detIdx] < needQty) continue;
      const det = result.detectedItems[detIdx];
      if (
        productNamesMatch(label.productName, det.productName) &&
        colorsMatch(label.color, det.color) &&
        sizesMatch(label, det)
      ) {
        matchedDetIdx = detIdx;
        break;
      }
    }
    if (matchedDetIdx !== -1) {
      remainingDetectedQty[matchedDetIdx] -= needQty;
      matchedIndices.push(labelIdx);
    }
  });

  return matchedIndices;
}

/**
 * Membuat tanda tangan stabil untuk daftar mismatch agar bunyi alarm tidak berulang terus
 * untuk perbedaan yang sama persis selama pemantauan otomatis berlangsung.
 */
export function buildMismatchSignature(
  result: PackingVerificationResult | null | undefined
): string {
  if (!result || result.status !== 'mismatch') {
    return '';
  }
  if (!result.mismatches.length) {
    return normalizeTextToken(result.summary) || 'mismatch';
  }
  return result.mismatches
    .map((m) => `${m.field}:${normalizeTextToken(m.labelValue)}=>${normalizeTextToken(m.detectedValue)}`)
    .sort()
    .join('|');
}

/**
 * Mengurai string daftar produk ringkas (dari tab Data Packing, POS Pancake, atau ketikan admin)
 * menjadi array PackingItemSpec[].
 * Mendukung format:
 * - "Kaos Polos (Hitam) ×2, Topi (Navy) ×1"
 * - "2x Kaos Polos (Hitam); 1x Topi"
 * - Baris terpisah newline / semicolon / koma
 */
export function parseProductListText(rawText: string): PackingItemSpec[] {
  const cleaned = String(rawText || '').trim();
  if (!cleaned || cleaned === '-') return [];

  const chunks = cleaned
    .split(/[\n;|]+|,(?=\s*(?:\d+\s*[x×]\s+|\S.*?[×x]\s*\d+|\S))/i)
    .map((part) => part.trim())
    .filter(Boolean);

  const items: PackingItemSpec[] = [];
  for (const chunk of chunks) {
    let working = chunk.replace(/^[\-\*\u2022]\s*/, '').trim();
    if (!working) continue;

    let qty = 1;
    // Cek qty di awal: "2x Kaos Polos" atau "2 x Kaos Polos"
    const prefixQty = working.match(/^(\d+)\s*[x×]\s+(.+)$/i);
    if (prefixQty) {
      qty = Math.max(1, parseInt(prefixQty[1], 10) || 1);
      working = prefixQty[2].trim();
    } else {
      // Cek qty di akhir: "Kaos Polos (Hitam) ×2" atau "Kaos Polos x 2"
      const suffixQty = working.match(/^(.+?)\s*[×x]\s*(\d+)\s*(?:pcs?|buah|unit)?$/i);
      if (suffixQty) {
        working = suffixQty[1].trim();
        qty = Math.max(1, parseInt(suffixQty[2], 10) || 1);
      }
    }

    let color = '';
    // Ekstrak varian/warna di dalam kurung terakhir: "Kaos Polos (Hitam)"
    const parenMatch = working.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
    if (parenMatch) {
      working = parenMatch[1].trim();
      color = parenMatch[2].trim();
    }

    const productName = working.trim();
    if (!productName) continue;

    items.push({
      productName,
      color,
      qty,
    });
  }

  return items;
}

/**
 * Menghasilkan teks status ceklis produk untuk tab "Data Packing" di app & Google Sheet.
 */
export function formatProductChecklistStatus(
  items: PackingItemSpec[],
  verifiedIndices: number[],
  qcResult?: PackingVerificationResult | null
): string {
  const total = Array.isArray(items) ? items.length : 0;
  const checkedCount = Array.isArray(verifiedIndices)
    ? new Set(verifiedIndices.filter((idx) => idx >= 0 && idx < total)).size
    : 0;

  if (total === 0) {
    if (qcResult?.status === 'match') return '✓ Sesuai';
    if (qcResult?.status === 'mismatch') return '✗ Tidak Sesuai';
    return '';
  }

  if (qcResult?.status === 'match' || checkedCount >= total) {
    return '✓ Sesuai';
  }
  if (qcResult?.status === 'mismatch') {
    return '✗ Tidak Sesuai';
  }
  if (checkedCount > 0) {
    return `✓ ${checkedCount}/${total}`;
  }
  return '☐ Belum Dicek';
}
