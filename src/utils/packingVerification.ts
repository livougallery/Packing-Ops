export interface PackingItemSpec {
  productName: string;
  color: string;
  qty: number;
  notes?: string;
}

export type MismatchField =
  | 'product'
  | 'color'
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
  ['hitam', 'black', 'blk', 'jet black', 'charcoal black'],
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
  ['coklat', 'cokelat', 'brown', 'milo', 'mocca', 'moka', 'kopi', 'coffee', 'tan', 'caramel', 'choco', 'chocolate'],
  ['krem', 'cream', 'beige', 'khaki', 'ivory', 'nude', 'sand', 'oat', 'oatmeal'],
  ['abu', 'abu-abu', 'abu abu', 'grey', 'gray', 'silver', 'perak', 'dark grey', 'abu tua', 'abu muda', 'light grey', 'misty'],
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

export function normalizeColorName(raw: string): string {
  const cleaned = normalizeTextToken(raw)
    .replace(/^warna\s+/i, '')
    .replace(/^color\s+/i, '')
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
  'all',
]);

function extractProductKeywords(raw: string): string[] {
  const tokens = normalizeTextToken(raw)
    .split(/[\s/-]+/)
    .filter((t) => t.length >= 2 && !PRODUCT_STOPWORDS.has(t));
  // Hapus token warna agar perbandingan fokus ke nama/jenis produk
  return tokens.filter((t) => !COLOR_CANONICAL_MAP.has(t));
}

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
  for (const w of kwA) {
    if (
      setB.has(w) ||
      kwB.some((b) => (b.length >= 4 && w.includes(b)) || (w.length >= 4 && b.includes(w)))
    ) {
      overlap += 1;
    }
  }
  const minLen = Math.min(kwA.length, kwB.length);
  return overlap / minLen >= 0.5;
}

export function sanitizePackingItem(
  raw: Partial<PackingItemSpec> | null | undefined
): PackingItemSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const productName = String(raw.productName ?? '').trim();
  const color = String(raw.color ?? '').trim();
  const qtyNum = Number(raw.qty);
  const qty = Number.isFinite(qtyNum) && qtyNum >= 0 ? Math.round(qtyNum) : 0;
  if (!productName && !color && qty <= 0) return null;
  return {
    productName: productName || 'Produk tidak disebutkan',
    color: color || '-',
    qty: qty > 0 ? qty : 1,
    notes: raw.notes ? String(raw.notes).trim() : undefined,
  };
}

/**
 * Evaluasi kesesuaian deterministik antara daftar item di label pengiriman
 * dan daftar barang fisik yang terdeteksi saat packing.
 * Memeriksa 3 aspek utama: Nama Produk, Warna, dan Jumlah (Pcs).
 */
export function evaluatePackingComparison(
  rawLabelItems: PackingItemSpec[],
  rawDetectedItems: PackingItemSpec[],
  options?: {
    aiProductMismatchHint?: boolean;
    aiColorMismatchHint?: boolean;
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

  if (options?.isUnclear || labelItems.length === 0) {
    return {
      status: 'unclear',
      summary:
        labelItems.length === 0
          ? 'Detail produk pada label belum terbaca jelas.'
          : 'Menunggu barang terlihat jelas di depan kamera.',
      labelItems,
      detectedItems,
      mismatches: [],
      checkedAtIso,
      guidance:
        options?.aiGuidance ||
        'Letakkan barang di depan kamera agar sistem dapat mencocokkannya secara otomatis.',
    };
  }

  if (detectedItems.length === 0) {
    // Saat pemantauan otomatis berjalan di latar belakang, meja kosong / hanya label belum dianggap salah barang
    if (options?.autoCheck) {
      return {
        status: 'unclear',
        summary: 'Menunggu barang diletakkan di depan kamera.',
        labelItems,
        detectedItems,
        mismatches: [],
        checkedAtIso,
        guidance:
          options?.aiGuidance ||
          'Tunjukkan barang yang akan dipacking di depan kamera untuk dicek otomatis.',
      };
    }

    return {
      status: 'mismatch',
      summary: 'Barang fisik tidak terlihat di area kamera.',
      labelItems,
      detectedItems,
      mismatches: labelItems.map((item) => ({
        field: 'missing_item',
        severity: 'critical',
        labelValue: `${item.productName} (${item.color}) × ${item.qty} pcs`,
        detectedValue: 'Tidak ditemukan (0 pcs)',
        message: `Barang "${item.productName}" warna ${item.color} (${item.qty} pcs) belum terlihat di depan kamera.`,
      })),
      checkedAtIso,
      guidance:
        options?.aiGuidance ||
        'Letakkan seluruh barang yang akan dipacking di depan kamera sebelum dibungkus.',
    };
  }

  const mismatches: PackingMismatchDetail[] = [];
  const usedDetectedIndices = new Set<number>();

  // Jika hanya 1 item label dan 1 item terdeteksi, bandingkan langsung ketiga atributnya
  if (labelItems.length === 1 && detectedItems.length === 1) {
    const label = labelItems[0];
    const detected = detectedItems[0];

    const nameOk =
      !options?.aiProductMismatchHint &&
      productNamesMatch(label.productName, detected.productName);
    const colorOk =
      !options?.aiColorMismatchHint &&
      colorsMatch(label.color, detected.color);
    const qtyOk = !options?.aiQtyMismatchHint && label.qty === detected.qty;

    if (!nameOk) {
      mismatches.push({
        field: 'product',
        severity: 'critical',
        labelValue: label.productName,
        detectedValue: detected.productName,
        message: `Nama produk berbeda: di label "${label.productName}", barang terdeteksi "${detected.productName}".`,
      });
    }
    if (!colorOk) {
      mismatches.push({
        field: 'color',
        severity: 'critical',
        labelValue: label.color,
        detectedValue: detected.color,
        message: `Warna berbeda: di label "${label.color}", barang terdeteksi "${detected.color}".`,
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
        message: `Jumlah (pcs) tidak sesuai: di label ${label.qty} pcs, terdeteksi ${detected.qty} pcs (${diffText}).`,
      });
    }
  } else {
    // Multi-item: pasangkan tiap item label dengan item terdeteksi paling mirip
    for (const label of labelItems) {
      let bestIdx = -1;
      let bestScore = -1;

      detectedItems.forEach((det, idx) => {
        if (usedDetectedIndices.has(idx)) return;
        let score = 0;
        if (productNamesMatch(label.productName, det.productName)) score += 4;
        if (colorsMatch(label.color, det.color)) score += 3;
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
          labelValue: `${label.productName} (${label.color}) × ${label.qty} pcs`,
          detectedValue: 'Tidak ditemukan',
          message: `Item "${label.productName}" warna ${label.color} (${label.qty} pcs) tidak ditemukan di barang yang dipacking.`,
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
          message: `Produk berbeda: di label "${label.productName}", barang terdeteksi "${det.productName}".`,
        });
      }
      if (!colorsMatch(label.color, det.color)) {
        mismatches.push({
          field: 'color',
          severity: 'critical',
          labelValue: `${label.productName}: ${label.color}`,
          detectedValue: `${det.productName}: ${det.color}`,
          message: `Warna "${label.productName}" berbeda: di label "${label.color}", terdeteksi "${det.color}".`,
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
          message: `Jumlah "${label.productName}" tidak sesuai: di label ${label.qty} pcs, terdeteksi ${det.qty} pcs (${diffText}).`,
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
        detectedValue: `${det.productName} (${det.color}) × ${det.qty} pcs`,
        message: `Ada barang tambahan tidak tercantum di label: "${det.productName}" (${det.color}) sebanyak ${det.qty} pcs.`,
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
      guidance: 'Produk, warna, dan jumlah pcs sudah sesuai. Aman untuk dilanjutkan packing.',
    };
  }

  const mismatchFields = Array.from(
    new Set(
      mismatches.map((m) => {
        if (m.field === 'product') return 'Nama Produk';
        if (m.field === 'color') return 'Warna';
        if (m.field === 'qty') return 'Jumlah (Pcs)';
        if (m.field === 'missing_item') return 'Barang Kurang';
        return 'Barang Tambahan';
      })
    )
  );

  return {
    status: 'mismatch',
    summary: `${mismatchFields.join(', ')} tidak sesuai! (Label ${totalLabelPcs} pcs vs Barang ${totalDetectedPcs} pcs)`,
    labelItems,
    detectedItems,
    mismatches,
    checkedAtIso,
    guidance:
      options?.aiGuidance ||
      'Hentikan pengemasan sejenak dan periksa kembali produk, warna, dan jumlah pcs sebelum paket disegel.',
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
 * Format 1 item produk dari label secara ringkas: "Nama Produk (Warna) ×1".
 */
export function formatSingleLabelItem(item: PackingItemSpec): string {
  const name = String(item.productName || '').trim() || 'Produk';
  const color = String(item.color || '').trim();
  const hasColor = Boolean(
    color && color !== '-' && color.toLowerCase() !== 'n/a'
  );
  const qty = Math.max(1, Math.round(Number(item.qty) || 1));
  return hasColor ? `${name} (${color}) ×${qty}` : `${name} ×${qty}`;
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
        colorsMatch(label.color, det.color)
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
  if (!result || result.status !== 'mismatch' || !result.mismatches.length) {
    return '';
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
