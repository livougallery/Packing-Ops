import {
  evaluatePackingComparison,
  normalizeColorName,
  normalizeSizeName,
  productNamesMatch,
  sanitizePackingItem,
  type PackingItemSpec,
  type PackingVerificationResult,
} from './packingVerification.ts';

export interface ParsedStickerOcrResult {
  detectedItems: PackingItemSpec[];
  rawCleanedLines: string[];
  skuCode: string;
  isShippingLabelOnly: boolean;
  confidenceHint: 'high' | 'medium' | 'low';
}

export interface LocalReadLabelOcrResult {
  labelReadable: boolean;
  items: PackingItemSpec[];
  guidance: string;
}

/**
 * Menentukan apakah kegagalan panggilan Gemini AI (mis. 402 saldo habis, 429 limit penuh,
 * 503/403 kunci belum siap, atau error jaringan) sebaiknya otomatis beralih ke OCR Lokal (Gratis).
 * Error 401 (sesi login PackBukti berakhir) TIDAK boleh fallback agar user diminta login ulang.
 */
export function shouldFallbackToLocalOcr(
  httpStatus: number,
  errorMessage?: string
): boolean {
  if (httpStatus === 401) return false;
  if (
    httpStatus === 0 ||
    httpStatus === 402 ||
    httpStatus === 403 ||
    httpStatus === 429 ||
    httpStatus >= 500
  ) {
    return true;
  }
  const msg = String(errorMessage || '');
  return /prepayment|credits are depleted|GEMINI_API_KEY|API_KEY_INVALID|PERMISSION_DENIED|ACCESS_TOKEN_TYPE_UNSUPPORTED|RESOURCE_EXHAUSTED|timeout|fetch/i.test(
    msg
  );
}

/**
 * Perbaiki typo karakter OCR yang sangat umum pada cetakan thermal/inkjet stiker fashion.
 * Contoh: "beauty bluck . one size" -> "beauty black . one size", "t-shlrt" -> "t-shirt".
 */
export function normalizeOcrWordTypos(raw: string): string {
  return String(raw || '')
    .replace(/\bbl[uv0o]ck\b/gi, 'black')
    .replace(/\bbiack\b/gi, 'black')
    .replace(/\bblcak\b/gi, 'black')
    .replace(/\bblatk\b/gi, 'black')
    .replace(/\bblak\b/gi, 'black')
    .replace(/\bm[il1]dn[il1]g?ht\b/gi, 'midnight')
    .replace(/\bmidniqht\b/gi, 'midnight')
    .replace(/\becl[il1]pse\b/gi, 'eclipse')
    .replace(/\bespres[s5]?[o0]\b/gi, 'espresso')
    .replace(/\bbr[o0]wm\b/gi, 'brown')
    .replace(/\bbrw[o0]n\b/gi, 'brown')
    .replace(/\bbeaut[yv]\b/gi, 'beauty')
    .replace(/\bbeuty\b/gi, 'beauty')
    .replace(/\bwh1te\b/gi, 'white')
    .replace(/\bwnite\b/gi, 'white')
    .replace(/\bwhi[lt]e\b/gi, 'white')
    .replace(/\bwhte\b/gi, 'white')
    .replace(/\b[il1]inen\b/gi, 'linen')
    .replace(/\b[il1]v0ry\b/gi, 'ivory')
    .replace(/\blvory\b/gi, 'ivory')
    .replace(/\bcr3am\b/gi, 'cream')
    .replace(/\bcrearn\b/gi, 'cream')
    .replace(/\bbe[il1q]ge\b/gi, 'beige')
    .replace(/\bsaqe\b/gi, 'sage')
    .replace(/\bseawed\b/gi, 'seaweed')
    .replace(/\bch[o0]c[o0][il1a][ao]t[e3]?\b/gi, 'chocolate')
    .replace(/\bchoc[o0]lat\b/gi, 'chocolate')
    .replace(/\b0ne\s*-?\s*s[il1t5]ze\b/gi, 'one size')
    .replace(/\bone\s*-?\s*s[il1t5]ze\b/gi, 'one size')
    .replace(/\bones[il1]ze\b/gi, 'one size')
    .replace(/\ba[l1i][l1i]\s*-?\s*s[il1t5]ze\b/gi, 'all size')
    .replace(/\bfree\s*-?\s*s[il1t5]ze\b/gi, 'free size')
    .replace(/\b[l1i|]\s*[\\/]\s*x[l1i|]\b/gi, 'L/XL')
    .replace(/\b[s5]\s*[\\/]\s*(?:m|rn|nn|iv|n|w|h|v|ii|jm|im|al)\b/gi, 'S/M')
    .replace(/\b(?:m|rn)\s*[\\/]\s*[l1i|]\b/gi, 'M/L')
    .replace(/\bx[s5]\s*[\\/]\s*[s5]\b/gi, 'XS/S')
    .replace(/\bt[\s-]?sh[il1]rt\b/gi, 'T-Shirt')
    .replace(/\bp[ao]nts\b/gi, 'Pants')
    .replace(/\bdr3ss\b/gi, 'Dress')
    .replace(/\b[s5]car[ft1i]\b/gi, 'Scarf')
    .replace(/\bpashm[il1]na\b/gi, 'Pashmina')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

const KNOWN_COLOR_KEYWORDS = [
  'midnight black',
  'eclipse black',
  'beauty black',
  'jet black',
  'deep black',
  'linen white',
  'broken white',
  'dove white',
  'pearl white',
  'cream white',
  'natural white',
  'off white',
  'pure white',
  'warm white',
  'soft white',
  'warm ivory',
  'soft cream',
  'oat milk',
  'soft beige',
  'cashmere beige',
  'smoked espresso',
  'espresso brown',
  'dark espresso',
  'coffee brown',
  'choco brown',
  'mocca brown',
  'caramel brown',
  'warm brown',
  'soft brown',
  'ash brown',
  'dark chocolate',
  'deep cocoa',
  'dark choco',
  'dark brown',
  'light brown',
  'dark navy',
  'midnight blue',
  'light blue',
  'powder blue',
  'ice blue',
  'muted sage',
  'ash grey',
  'charcoal grey',
  'soft grey',
  'soft pink',
  'baby pink',
  'dusty pink',
  'dusty rose',
  'dark grey',
  'light grey',
  'dark green',
  'light green',
  'sage green',
  'navy blue',
  'sky blue',
  'baby blue',
  'royal blue',
  'hijau army',
  'hijau botol',
  'hijau mint',
  'biru muda',
  'biru tua',
  'biru dongker',
  'merah muda',
  'merah marun',
  'abu tua',
  'abu muda',
  'abu-abu',
  'linen',
  'onyx',
  'walnut',
  'chestnut',
  'hazel',
  'almond',
  'biscuit',
  'sandstone',
  'forest',
  'moss',
  'blush',
  'crimson',
  'ochre',
  'lemon',
  'pebble',
  'graphite',
  'heather',
  'black',
  'hitam',
  'white',
  'putih',
  'ivory',
  'cream',
  'krem',
  'cashmere',
  'beige',
  'khaki',
  'nude',
  'oatmeal',
  'oat',
  'sand',
  'champagne',
  'ecru',
  'vanilla',
  'pearl',
  'butter',
  'latte',
  'taupe',
  'camel',
  'navy',
  'dongker',
  'denim',
  'cobalt',
  'indigo',
  'blue',
  'biru',
  'red',
  'merah',
  'maroon',
  'marun',
  'burgundy',
  'wine',
  'berry',
  'brick',
  'rust',
  'pink',
  'rose',
  'mauve',
  'peach',
  'salem',
  'coral',
  'terracotta',
  'clay',
  'orange',
  'oren',
  'amber',
  'yellow',
  'kuning',
  'mustard',
  'gold',
  'green',
  'hijau',
  'sage',
  'olive',
  'army',
  'emerald',
  'seaweed',
  'matcha',
  'pistachio',
  'mint',
  'tosca',
  'teal',
  'purple',
  'ungu',
  'lilac',
  'lavender',
  'plum',
  'brown',
  'coklat',
  'cokelat',
  'cocoa',
  'milo',
  'mocha',
  'mocca',
  'moka',
  'mahogany',
  'coffee',
  'kopi',
  'caramel',
  'choco',
  'chocolate',
  'espresso',
  'tan',
  'grey',
  'gray',
  'abu',
  'ash',
  'slate',
  'stone',
  'silver',
  'charcoal',
  'misty',
];

const SHIPPING_LABEL_MARKERS = [
  /\bshopee\b/i,
  /\bspx(?:id)?\b/i,
  /\bgrabexpress\b/i,
  /\bgosend\b/i,
  /\blalamove\b/i,
  /\bpenerima\b/i,
  /\bpengirim\b/i,
  /\bcashless\b/i,
  /\bbatas\s+kirim\b/i,
  /\bno\.?\s*pesanan\b/i,
  /\bkode\s+pengambilan\b/i,
  /\bsame-?day\b/i,
  /\bpenjual\s+tidak\s+perlu\b/i,
  /\bberat\s*:/i,
  /\bcod\s*:/i,
];

const APP_HUD_NOISE_PATTERNS = [
  /\btunjukkan\s+resi\b/i,
  /\bscan\s+ulang\b/i,
  /\bnomor\s+resi\b/i,
  /\bnomor\s+order\b/i,
  /\b\d+\/\d+\s*dicek\b/i,
  /\bproduct\s+\d+\/\d+\b/i,
  /\brec\s+\d{2}:\d{2}\b/i,
  /\bhp-?gudang\b/i,
  /\bwib\b/i,
  /\bspxid[a-z0-9]{6,}\b/i,
];

export function isAppHudNoiseLine(line: string): boolean {
  const trimmed = String(line || '').trim();
  if (!trimmed) return true;
  if (APP_HUD_NOISE_PATTERNS.some((rx) => rx.test(trimmed))) return true;
  // Baris daftar product overlay HUD biasanya berakhiran "x1" / "×1" dengan tanda kurung varian
  if (/\([^)]+\)\s*[x×]\s*\d+\b/i.test(trimmed)) return true;
  return false;
}

export function isShippingLabelNoiseLine(line: string): boolean {
  const trimmed = String(line || '').trim();
  if (!trimmed) return true;
  if (SHIPPING_LABEL_MARKERS.some((rx) => rx.test(trimmed))) return true;
  if (/\b(?:kab\.|kota\s+jakarta|kec\.|kel\.|cluster|jalan\s+raya|banten|jawa\s+barat)\b/i.test(trimmed)) {
    return true;
  }
  // Nomor telepon / kode pesanan panjang murni
  if (/^\+?\d{10,}$/.test(trimmed.replace(/[\s-]+/g, ''))) return true;
  return false;
}

/**
 * Deteksi baris kode SKU pada stiker produk, misalnya "LVU-TOP-13 051126" atau "CSC-DRS-06-SWD".
 */
export function extractStickerSku(line: string): string {
  const match = String(line || '').match(
    /\b([A-Z]{2,5}-[A-Z0-9]{2,6}(?:-[A-Z0-9]{1,6})+)\b/
  );
  return match ? match[1] : '';
}

export function isStickerSkuLine(line: string): boolean {
  const sku = extractStickerSku(line);
  if (!sku) return false;
  const remainder = String(line || '')
    .replace(sku, '')
    .replace(/\b\d{4,8}\b/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '')
    .trim();
  // Jika sisanya hanya noise pendek (<= 5 karakter), baris ini memang baris SKU/batch
  return remainder.length <= 5;
}

const NON_COLOR_OCR_NOISE_WORDS = new Set([
  'pre',
  'pro',
  'pos',
  'pcs',
  'qty',
  'sku',
  'tag',
  'top',
  'set',
  'new',
  'the',
  'and',
  'for',
  'for',
  'with',
  'item',
  'size',
  'code',
  'made',
  'pack',
  'rec',
  'wib',
  'cek',
  'ok',
]);

/**
 * Cek apakah sebuah baris mengandung info Warna dan/atau Ukuran khas baris ke-2 stiker produk,
 * misalnya: "beauty black . one size", "midnight black . S/M", "black / S", "Seaweed, M/L".
 */
export function extractColorAndSizeFromStickerLine(
  rawLine: string,
  knownLabelItems?: PackingItemSpec[]
): {
  matched: boolean;
  color: string;
  size: string;
} {
  const normalized = normalizeOcrWordTypos(rawLine);
  if (!normalized || isAppHudNoiseLine(normalized) || isShippingLabelNoiseLine(normalized)) {
    return { matched: false, color: '', size: '' };
  }

  const lower = normalized.toLowerCase();

  // 1. Cari ukuran (size) terlebih dahulu
  // Perhatikan format stiker titik/koma: "beauty black . one size" atau "midnight black . S/M"
  let size = normalizeSizeName(normalized);
  if (!size) {
    // Coba pecah berdasarkan pemisah titik/koma/garis miring untuk ukuran 1 huruf di segmen akhir
    const dotParts = normalized
      .split(/[.,/|•·-]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (dotParts.length >= 2) {
      const lastPart = dotParts[dotParts.length - 1];
      const maybeSize = normalizeSizeName(lastPart);
      if (maybeSize) {
        size = maybeSize;
      }
    }
  }

  // 2. Prioritaskan frasa warna dari pesanan POS (jika tersedia) agar warna 2-kata khusus toko terbaca utuh
  let color = '';
  const posColors: string[] = [];
  if (Array.isArray(knownLabelItems)) {
    for (const item of knownLabelItems) {
      const rawColor = String(item.color || '')
        .split('/')[0]
        .trim()
        .toLowerCase();
      if (rawColor && rawColor !== '-' && rawColor.length >= 3 && !posColors.includes(rawColor)) {
        posColors.push(rawColor);
      }
    }
    posColors.sort((a, b) => b.length - a.length);
  }

  const allColorKeywords = [...posColors, ...KNOWN_COLOR_KEYWORDS];
  for (const kw of allColorKeywords) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`\\b${escaped}\\b`, 'i');
    if (rx.test(lower)) {
      color = kw;
      break;
    }
  }

  // 2b. Toleransi typo OCR pada frasa warna 2-kata (mis. "midnignt black" -> "midnight black") & 1-kata
  if (!color) {
    const lineWords = lower
      .replace(/[^a-z\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);

    // Cek frasa 2-kata dari POS & kamus warna
    const twoWordColors = allColorKeywords.filter((kw) => kw.split(/\s+/).length === 2);
    for (let wi = 0; wi < lineWords.length - 1 && !color; wi += 1) {
      const w1 = lineWords[wi];
      const w2 = lineWords[wi + 1];
      for (const phrase of twoWordColors) {
        const [p1, p2] = phrase.split(/\s+/);
        const d1 = p1.length >= 7 ? 2 : 1;
        const d2 = p2.length >= 7 ? 2 : 1;
        if (
          Math.abs(w1.length - p1.length) <= d1 &&
          Math.abs(w2.length - p2.length) <= d2 &&
          w1[0] === p1[0] &&
          w2[0] === p2[0] &&
          levenshteinDistance(w1, p1) <= d1 &&
          levenshteinDistance(w2, p2) <= d2
        ) {
          color = phrase;
          break;
        }
      }
    }

    if (!color) {
      const singleWordColors = KNOWN_COLOR_KEYWORDS.filter(
        (kw) => !kw.includes(' ') && kw.length >= 5
      );
      const matchedColors: string[] = [];
      for (const w of lineWords) {
        if (w.length < 5) continue;
        for (const kw of singleWordColors) {
          const maxDist = kw.length >= 8 ? 2 : 1;
          if (
            Math.abs(w.length - kw.length) <= maxDist &&
            w[0] === kw[0] &&
            levenshteinDistance(w, kw) <= maxDist
          ) {
            matchedColors.push(kw);
            break;
          }
        }
        if (matchedColors.length >= 2) break;
      }
      if (matchedColors.length > 0) {
        color = matchedColors.join(' ');
      }
    }
  }

  // Jika belum ketemu keyword warna baku tetapi ada format eksplisit "<warna> . <size>" atau "<warna> / <size>"
  if (!color && size && /[.,/|•·]/.test(normalized)) {
    const sepParts = normalized
      .split(/[.,/|•·]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (sepParts.length >= 2) {
      const candidateColor = sepParts[sepParts.length - 2]
        .replace(/^[^a-zA-Z]+/, '')
        .replace(/[^a-zA-Z\s-]+$/, '')
        .trim();
      const words = candidateColor.split(/\s+/).filter(Boolean);
      const meaningful = words.filter(
        (w) => w.length >= 4 && !NON_COLOR_OCR_NOISE_WORDS.has(w.toLowerCase())
      );
      if (meaningful.length >= 1 && meaningful.length <= 3) {
        color = meaningful.slice(-2).join(' ').toLowerCase();
      }
    }
  }

  // Validasi bahwa baris ini memang baris varian (punya warna+size, atau warna jelas, atau "one size"/"all size")
  const hasStrongSize =
    size === 'onesize' ||
    /^(xxs|xs|xl|xxl|xxxl|s\/m|m\/l|l\/xl|xs\/s)$/i.test(size) ||
    (Boolean(size) && /[.,/|•·]/.test(normalized));
  const matched =
    (Boolean(color) && Boolean(size)) ||
    (Boolean(color) && !GARMENT_PRODUCT_KEYWORD_REGEX.test(lower)) ||
    hasStrongSize;

  return {
    matched,
    color: color ? color.replace(/\b\w/g, (c) => c.toUpperCase()) : '',
    size,
  };
}

const GARMENT_PRODUCT_KEYWORD_REGEX =
  /\b(?:t-?shirt|tee|shirt|pants|dress|top|blouse|skirt|jacket|hoodie|cardigan|knit|vest|shorts|outer|sweater|tunic|scarf|pashmina|hijab|shawl|bergo|khimar|voal|viscose|paris|mukena|abaya|gamis|blazer|culotte|kulot|romper|jumpsuit|bag|tas|pouch|belt|hat|topi|set|celana|baju|kaos|kemeja|jaket|rok)\b/i;

/**
 * Validasi ketat agar teks sampah OCR dari lipatan plastik/bayangan (seperti "eae ee ERR")
 * TIDAK pernah dianggap nama produk asli dan memicu alarm merah "PRODUK SALAH!" palsu.
 */
export function isPlausibleStickerProductName(
  cleanedName: string,
  knownLabelItems?: PackingItemSpec[]
): boolean {
  const trimmed = String(cleanedName || '').trim();
  if (!trimmed || trimmed.length < 4) return false;

  // Jika cocok langsung dengan salah satu nama produk pesanan POS -> selalu valid
  if (
    Array.isArray(knownLabelItems) &&
    knownLabelItems.some((lbl) => productNamesMatch(lbl.productName, trimmed))
  ) {
    return true;
  }

  const words = trimmed
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z-]/g, ''))
    .filter(Boolean);
  if (words.length === 0) return false;

  const isReadableWord = (w: string): boolean => {
    const pure = w.replace(/-/g, '').toLowerCase();
    if (pure.length < 3) return false;
    // Tolak pengulangan huruf yang sama terus-menerus (mis. "eee", "aaa", "lll")
    if (new Set(pure.split('')).size <= 1) return false;
    const vowels = (pure.match(/[aeiouy]/g) || []).length;
    const consonants = pure.length - vowels;
    // Kata nyata minimal punya vokal DAN konsonan (kecuali singkatan garment seperti "tshirt")
    if (vowels === 0 || consonants === 0) return false;
    // Kata 3 huruf seperti "eae" / "err" rawan sampah OCR bila bukan kata fashion dikenal
    if (pure.length === 3) {
      return /^(top|tee|set|bag|tas|hat|rok|cap|bra|obi|tie)$/i.test(pure);
    }
    // Tolak rasio huruf acak yang tidak wajar (mis. 5 huruf tapi hanya 1 konsonan atau 4 konsonan berurutan aneh)
    if (/[bcdfghjklmnpqrstvwxz]{5,}/i.test(pure)) return false;
    if (/[aeiou]{4,}/i.test(pure)) return false;
    return true;
  };

  const readableWords = words.filter(isReadableWord);
  const longReadableWords = readableWords.filter((w) => w.replace(/-/g, '').length >= 4);

  // Wajib punya minimal 1 kata nyata >= 4 huruf (mis. "Airie", "Scarf", "Rhea", "Pants", "Dress")
  if (longReadableWords.length === 0) return false;

  // Tolak frasa yang mayoritas katanya sampah pendek/tidak terbaca (mis. "eae ee ERR")
  if (readableWords.length / words.length < 0.5) return false;

  return true;
}

/**
 * Bersihkan baris nama produk stiker dari artefak tepi OCR (mis. "-Sn  Ettee T-Shirt Ji" -> "Ettea T-Shirt")
 * dengan koreksi typo konservatif (maksimal 1 huruf pada kata panjang >= 5) terhadap daftar pesanan jika tersedia.
 */
export function cleanStickerProductNameLine(
  rawLine: string,
  knownLabelItems?: PackingItemSpec[]
): string {
  const fixed = normalizeOcrWordTypos(rawLine)
    // Hapus simbol non-huruf di awal/akhir baris
    .replace(/^[^a-zA-Z0-9]+/, '')
    .replace(/[^a-zA-Z0-9)]+$/, '')
    .trim();

  if (!fixed) return '';

  const rawTokens = fixed.split(/\s+/).filter(Boolean);
  // Buang noise artefak di depan baris (mis. "-Sn", "fe", "el", "gs", "4") sebelum kata produk sebenarnya
  let startIdx = 0;
  while (startIdx < rawTokens.length - 1) {
    const tok = rawTokens[startIdx];
    const alphaOnly = tok.replace(/[^a-zA-Z]/g, '');
    const isShortGarbage =
      alphaOnly.length <= 2 && !/^(t|v|a)$/i.test(alphaOnly);
    const hasWeirdPunct = /^[^a-zA-Z0-9]|[^a-zA-Z0-9'-]$/.test(tok);
    const isPureDigits = /^\d+$/.test(tok);
    if (isShortGarbage || hasWeirdPunct || isPureDigits) {
      startIdx += 1;
    } else {
      break;
    }
  }

  let endIdx = rawTokens.length;
  while (endIdx > startIdx + 1) {
    const tok = rawTokens[endIdx - 1];
    const alphaOnly = tok.replace(/[^a-zA-Z]/g, '');
    // Buang artefak 1-2 huruf di ujung baris (mis. "Erte T-Shirt Ji" -> "Erte T-Shirt")
    const isTrailingGarbage =
      alphaOnly.length <= 1 ||
      (alphaOnly.length === 2 && !/^(xs|xl|os|v2|ii|no)$/i.test(alphaOnly)) ||
      /^\d+$/.test(tok);
    if (isTrailingGarbage) {
      endIdx -= 1;
    } else {
      break;
    }
  }

  const keptTokens = rawTokens
    .slice(startIdx, endIdx)
    .map((tok) => tok.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9'-]+$/g, ''))
    .filter((tok) => /[a-zA-Z]{2,}/.test(tok));

  if (keptTokens.length === 0) return '';

  // Koreksi 1-karakter OCR slip yang konservatif terhadap daftar kata pesanan POS (mis. "Ettee" -> "Ettea", "Alrie" -> "Airie")
  const knownVocab: string[] = [];
  if (Array.isArray(knownLabelItems)) {
    for (const item of knownLabelItems) {
      for (const word of String(item.productName || '').split(/\s+/)) {
        const cleanW = word.replace(/[^a-zA-Z-]/g, '');
        if (cleanW.length >= 4) {
          knownVocab.push(cleanW);
        }
      }
    }
  }

  const correctedTokens = keptTokens.map((tok) => {
    if (tok.length < 4 || knownVocab.length === 0) return tok;
    const lowerTok = tok.toLowerCase();
    for (const target of knownVocab) {
      const lowerTarget = target.toLowerCase();
      if (lowerTok === lowerTarget) return target;
      if (
        lowerTarget.length >= 5 &&
        Math.abs(lowerTok.length - lowerTarget.length) <= 1 &&
        lowerTok[0] === lowerTarget[0] &&
        levenshteinDistance(lowerTok, lowerTarget) === 1
      ) {
        return target;
      }
      if (
        lowerTarget.length === 4 &&
        lowerTok.length === 4 &&
        lowerTok[0] === lowerTarget[0] &&
        lowerTok[3] === lowerTarget[3] &&
        levenshteinDistance(lowerTok, lowerTarget) === 1
      ) {
        return target;
      }
    }
    return tok;
  });

  const joined = correctedTokens.join(' ').trim();
  // Pastikan ada minimal 1 kata alfabet >= 3 huruf agar tidak menangkap sampah OCR
  if (!/[a-zA-Z]{3,}/.test(joined)) return '';
  return joined;
}

function isLikelyProductTitleCandidate(
  line: string,
  knownLabelItems?: PackingItemSpec[]
): boolean {
  const cleaned = cleanStickerProductNameLine(line, knownLabelItems);
  if (!cleaned || cleaned.length < 4 || cleaned.length > 65) return false;
  if (isAppHudNoiseLine(line) || isShippingLabelNoiseLine(line)) return false;
  if (isStickerSkuLine(line)) return false;
  const words = cleaned.split(/\s+/).filter((w) => /[a-zA-Z]{2,}/.test(w));
  if (words.length === 0 || words.length > 7) return false;
  if (words.length === 1 && NON_COLOR_OCR_NOISE_WORDS.has(words[0].toLowerCase())) {
    return false;
  }
  // Hindari baris yang penuh huruf acak / rasio simbol terlalu tinggi
  const alphaCount = (line.match(/[a-zA-Z]/g) || []).length;
  const nonSpaceCount = line.replace(/\s+/g, '').length;
  if (nonSpaceCount > 0 && alphaCount / nonSpaceCount < 0.45) return false;
  // Tolak baris sampah OCR seperti "eae ee ERR"
  if (!isPlausibleStickerProductName(cleaned, knownLabelItems)) return false;
  return true;
}

/**
 * Mengurai teks mentah OCR dari foto kamera menjadi item produk stiker yang terdeteksi.
 * Dirancang khusus untuk stiker label produk gudang 3 baris (Nama Produk / Warna . Ukuran / SKU),
 * sambil tetap aman terhadap resi pengiriman (tidak memicu salah produk saat resi terlihat).
 */
export function parseProductStickerOcrText(
  rawOcrText: string,
  knownLabelItems?: PackingItemSpec[]
): ParsedStickerOcrResult {
  const rawLines = String(rawOcrText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Hitung berapa banyak penanda resi pengiriman muncul
  let shippingMarkerHits = 0;
  for (const line of rawLines) {
    if (SHIPPING_LABEL_MARKERS.some((rx) => rx.test(line))) {
      shippingMarkerHits += 1;
    }
  }

  // Saring baris HUD aplikasi & baris murni sampah pendek
  const candidateLines = rawLines.filter((line) => !isAppHudNoiseLine(line));

  // Cari anchor baris Warna + Ukuran dan/atau baris SKU stiker
  let variantLineIdx = -1;
  let variantInfo: { matched: boolean; color: string; size: string } = {
    matched: false,
    color: '',
    size: '',
  };
  let skuLineIdx = -1;
  let skuCode = '';

  for (let i = 0; i < candidateLines.length; i += 1) {
    const line = candidateLines[i];
    if (isShippingLabelNoiseLine(line)) continue;

    if (skuLineIdx === -1 && isStickerSkuLine(line)) {
      skuLineIdx = i;
      skuCode = extractStickerSku(line);
    }

    const parsedVar = extractColorAndSizeFromStickerLine(line, knownLabelItems);
    if (parsedVar.matched) {
      // Prioritaskan baris yang memiliki warna DAN ukuran sekaligus (paling akurat!)
      const isStronger =
        !variantInfo.matched ||
        (Boolean(parsedVar.color) &&
          Boolean(parsedVar.size) &&
          !(Boolean(variantInfo.color) && Boolean(variantInfo.size)));
      if (isStronger) {
        variantLineIdx = i;
        variantInfo = parsedVar;
      }
    }
  }

  // Jika gambar jelas merupakan kertas resi pengiriman penuh (banyak penanda Shopee/SPX/Penerima/CASHLESS)
  // dan tidak memiliki pola stiker produk 3 baris (warna+ukuran + SKU), anggap bukan stiker produk.
  const hasStrongStickerAnchor =
    (variantLineIdx >= 0 && Boolean(variantInfo.color) && Boolean(variantInfo.size)) ||
    (skuLineIdx >= 0 && variantLineIdx >= 0);
  if (shippingMarkerHits >= 2 && !hasStrongStickerAnchor) {
    return {
      detectedItems: [],
      rawCleanedLines: candidateLines,
      skuCode: '',
      isShippingLabelOnly: true,
      confidenceHint: 'low',
    };
  }

  // Cari baris Nama Produk tepat di atas baris Warna/Ukuran (atau di atas baris SKU)
  let productName = '';
  let productNameIdx = -1;
  const searchAboveIdx =
    variantLineIdx > 0
      ? variantLineIdx
      : skuLineIdx > 0
      ? skuLineIdx
      : -1;

  if (searchAboveIdx > 0) {
    let bestTitleScore = -1;
    for (let j = searchAboveIdx - 1; j >= Math.max(0, searchAboveIdx - 3); j -= 1) {
      const line = candidateLines[j];
      if (!isLikelyProductTitleCandidate(line, knownLabelItems)) continue;
      const varCheck = extractColorAndSizeFromStickerLine(line, knownLabelItems);
      if (varCheck.matched && varCheck.color && varCheck.size) continue;
      const cleaned = cleanStickerProductNameLine(line, knownLabelItems);
      if (!cleaned) continue;
      const words = cleaned.split(/\s+/).filter(Boolean);
      let score = 10;
      if (words.length >= 2) score += 20;
      if (GARMENT_PRODUCT_KEYWORD_REGEX.test(cleaned)) {
        score += 30;
      }
      if (
        Array.isArray(knownLabelItems) &&
        knownLabelItems.some((lbl) => productNamesMatch(lbl.productName, cleaned))
      ) {
        score += 40;
      }
      // Prefer baris lebih dekat bila skor setara
      score -= (searchAboveIdx - 1 - j) * 2;
      if (score > bestTitleScore) {
        bestTitleScore = score;
        productName = cleaned;
        productNameIdx = j;
      }
    }
  }

  // Fallback: jika tidak ada anchor baris 2, cek apakah ada baris yang cocok langsung dengan nama produk pesanan atau pola nama fashion
  if (!productName && shippingMarkerHits === 0) {
    for (let i = 0; i < candidateLines.length; i += 1) {
      const line = candidateLines[i];
      if (!isLikelyProductTitleCandidate(line, knownLabelItems)) continue;
      const cleaned = cleanStickerProductNameLine(line, knownLabelItems);
      if (
        cleaned &&
        (GARMENT_PRODUCT_KEYWORD_REGEX.test(cleaned) ||
          (Array.isArray(knownLabelItems) &&
            knownLabelItems.some((lbl) => productNamesMatch(lbl.productName, cleaned))))
      ) {
        productName = cleaned;
        productNameIdx = i;
        break;
      }
    }
  }

  // Jika nama produk ditemukan tetapi warna/ukuran masih kosong, periksa baris tepat di bawah nama produk
  // (pada stiker gudang 3 baris, baris ke-2 tepat di bawah judul produk selalu berisi Warna . Ukuran!)
  if (productName && productNameIdx >= 0 && (!variantInfo.color || !variantInfo.size)) {
    for (
      let k = productNameIdx + 1;
      k <= Math.min(candidateLines.length - 1, productNameIdx + 2);
      k += 1
    ) {
      const nextLine = candidateLines[k];
      if (
        !nextLine ||
        isAppHudNoiseLine(nextLine) ||
        isShippingLabelNoiseLine(nextLine) ||
        isStickerSkuLine(nextLine)
      ) {
        continue;
      }
      const nextParsed = extractColorAndSizeFromStickerLine(nextLine, knownLabelItems);
      if (nextParsed.color && !variantInfo.color) {
        variantInfo = { ...variantInfo, matched: true, color: nextParsed.color };
      }
      if (nextParsed.size && !variantInfo.size) {
        variantInfo = { ...variantInfo, matched: true, size: nextParsed.size };
      }
      // Cadangan bila warna adalah nama warna khusus toko yang belum masuk kamus,
      // namun wajib punya ukuran + pemisah eksplisit dan bukan kata sampah OCR seperti "Pre"
      if (!variantInfo.color && variantInfo.size && /[.,/|•·]/.test(nextLine)) {
        const cleanedBelow = normalizeOcrWordTypos(nextLine);
        const segs = cleanedBelow
          .split(/[.,/|•·]+/)
          .map((s) =>
            s
              .replace(/^[^a-zA-Z]+|[^a-zA-Z\s-]+$/g, '')
              .trim()
          )
          .filter(Boolean);
        const firstAlphaSeg = segs.find((seg) => {
          const ws = seg
            .split(/\s+/)
            .filter((w) => w.length >= 4 && !NON_COLOR_OCR_NOISE_WORDS.has(w.toLowerCase()));
          return ws.length >= 1 && ws.length <= 3 && !normalizeSizeName(seg);
        });
        if (firstAlphaSeg) {
          const words = firstAlphaSeg
            .split(/\s+/)
            .filter((w) => w.length >= 4 && !NON_COLOR_OCR_NOISE_WORDS.has(w.toLowerCase()))
            .slice(-2);
          if (words.length > 0) {
            variantInfo = {
              ...variantInfo,
              matched: true,
              color: words
                .join(' ')
                .replace(/\b\w/g, (c) => c.toUpperCase()),
            };
          }
        }
      }
      if (variantInfo.color) break;
    }
  }

  if (!productName) {
    return {
      detectedItems: [],
      rawCleanedLines: candidateLines,
      skuCode,
      isShippingLabelOnly: shippingMarkerHits >= 2,
      confidenceHint: 'low',
    };
  }

  const item = sanitizePackingItem({
    productName,
    color: variantInfo.color || '-',
    size: variantInfo.size ? variantInfo.size.toUpperCase() : '',
    qty: 1,
    notes: skuCode || undefined,
  });

  if (!item) {
    return {
      detectedItems: [],
      rawCleanedLines: candidateLines,
      skuCode,
      isShippingLabelOnly: false,
      confidenceHint: 'low',
    };
  }

  return {
    detectedItems: [item],
    rawCleanedLines: candidateLines,
    skuCode,
    isShippingLabelOnly: false,
    confidenceHint:
      hasStrongStickerAnchor && productName
        ? 'high'
        : variantInfo.matched || skuCode
        ? 'medium'
        : 'low',
  };
}

/**
 * Mengurai tabel produk pada label pengiriman e-commerce (mis. Shopee: "# Nama Produk SKU Variasi Qty")
 * menggunakan OCR lokal sebagai cadangan saat Gemini AI tidak tersedia.
 */
export function parseShippingLabelOcrText(rawOcrText: string): LocalReadLabelOcrResult {
  const lines = String(rawOcrText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const items: PackingItemSpec[] = [];

  const parseProductRowCandidate = (line: string): PackingItemSpec | null => {
    const trimmed = String(line || '').trim();
    if (!trimmed) return null;
    if (/^(?:pesan|catatan|note|total|no\.?\s*pesanan|penerima|pengirim)\s*[:.]?/i.test(trimmed)) {
      return null;
    }
    if (isShippingLabelNoiseLine(trimmed) || isAppHudNoiseLine(trimmed)) {
      return null;
    }
    // Abaikan pecahan baris SKU pendek (mis. "WD" dari "CSC-DRS-06-S" + "\nWD")
    if (/^[A-Z0-9-]{1,4}$/.test(trimmed)) {
      return null;
    }
    // Abaikan baris murni kode SKU tanpa nama produk
    if (isStickerSkuLine(trimmed)) {
      return null;
    }

    // Pola baris item Shopee/TikTok/Tokopedia:
    // "1 CASSCA - Carriere Knit Dress CSC-DRS-06-SWD Seaweed 1"
    // atau "1 CASSCA - Carriere Knit Dress CSC-DRS-06-S Seaweed 1"
    const rowMatch = trimmed.match(/^(?:\d+[.)]?\s+)?(.+?)(?:\s+(\d{1,2}))?$/);
    if (!rowMatch) return null;
    const body = normalizeOcrWordTypos(rowMatch[1] || '');
    const trailingQty = rowMatch[2] ? parseInt(rowMatch[2], 10) : 1;
    const qty =
      Number.isFinite(trailingQty) && trailingQty >= 1 && trailingQty <= 99
        ? trailingQty
        : 1;

    const sku = extractStickerSku(body);
    let bodyWithoutSku = sku
      ? body.replace(sku, ' ').replace(/\s+/g, ' ').trim()
      : body;
    // Hapus juga sisa pola SKU terpotong (mis. "CSC-DRS-06-S")
    bodyWithoutSku = bodyWithoutSku
      .replace(/\b[A-Z]{2,5}-[A-Z0-9]{2,6}(?:-[A-Z0-9]{1,6})+\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const varInfo = extractColorAndSizeFromStickerLine(bodyWithoutSku);

    let productName = bodyWithoutSku;
    if (varInfo.color) {
      const rxColor = new RegExp(
        `\\b${varInfo.color.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
        'i'
      );
      productName = productName.replace(rxColor, ' ').replace(/\s+/g, ' ').trim();
    }
    if (varInfo.size) {
      const rxSize =
        varInfo.size.toLowerCase() === 'onesize'
          ? /\b(?:one\s*-?\s*size|all\s*-?\s*size|free\s*-?\s*size|os)\b/i
          : new RegExp(
              `\\b${varInfo.size.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
              'i'
            );
      productName = productName.replace(rxSize, ' ').replace(/\s+/g, ' ').trim();
    }
    productName = cleanStickerProductNameLine(productName);
    if (!productName || productName.length < 4) return null;
    // Pastikan nama produk bukan kata pendek 1 kata non-fashion tanpa warna/SKU
    const words = productName.split(/\s+/).filter((w) => /[a-zA-Z]{2,}/.test(w));
    if (words.length === 1 && !sku && !varInfo.color) return null;

    return sanitizePackingItem({
      productName,
      color: varInfo.color || '-',
      size: varInfo.size || '',
      qty,
      notes: sku || undefined,
    });
  };

  // 1. Cari header tabel produk: "Nama Produk" / "Product" / "SKU" / "Variasi" / "Qty"
  const headerIdx = lines.findIndex((l) =>
    /\b(?:nama\s+produk|product\s+name|variasi|sku)\b/i.test(l)
  );

  if (headerIdx >= 0) {
    for (let i = headerIdx + 1; i < Math.min(lines.length, headerIdx + 14); i += 1) {
      const line = lines[i];
      if (/^(?:pesan|catatan|note|total|no\.?\s*pesanan)\s*:/i.test(line)) break;
      const item = parseProductRowCandidate(line);
      if (item) {
        items.push(item);
      }
    }
  }

  // 2. Fallback bila OCR melewatkan baris header kecil "# Nama Produk SKU Variasi Qty":
  // Cari baris yang memiliki pola produk nyata (berisi kode SKU atau nama item fashion + nomor urut/warna)
  if (items.length === 0) {
    for (const line of lines) {
      if (isShippingLabelNoiseLine(line) || isAppHudNoiseLine(line)) continue;
      const hasSku = Boolean(extractStickerSku(line));
      const hasFashionWord = GARMENT_PRODUCT_KEYWORD_REGEX.test(line);
      if (!hasSku && !hasFashionWord) continue;
      const item = parseProductRowCandidate(line);
      if (item) {
        items.push(item);
      }
    }
  }

  return {
    labelReadable: items.length > 0,
    items,
    guidance:
      items.length > 0
        ? 'Terbaca via OCR Lokal (Gratis). Tunjukkan stiker produk ke kamera untuk dicek otomatis.'
        : 'Rincian produk pada label belum terbaca oleh OCR Lokal. Dekatkan label atau ketuk isi manual.',
  };
}

/**
 * Evaluasi kecocokan hasil OCR lokal stiker produk terhadap item pesanan (POS / label pengiriman).
 * Menggunakan evaluator ketat yang sama persis dengan Gemini AI (cek Nama Produk, Warna, Ukuran, Qty).
 */
export function evaluateLocalOcrPackingResult(
  rawOcrText: string,
  knownLabelItems: PackingItemSpec[],
  options?: { autoCheck?: boolean; ocrConfidence?: number }
): PackingVerificationResult {
  const parsed = parseProductStickerOcrText(rawOcrText, knownLabelItems);

  if (parsed.detectedItems.length === 0) {
    return evaluatePackingComparison(knownLabelItems, [], {
      isUnclear: true,
      autoCheck: Boolean(options?.autoCheck),
      aiGuidance: parsed.isShippingLabelOnly
        ? 'OCR Lokal (Gratis): Terdeteksi resi pengiriman — tunjukkan stiker label produk ke kamera.'
        : 'OCR Lokal (Gratis): Arahkan stiker label produk lebih dekat dan tegak ke kamera.',
    });
  }

  // Untuk produk One Size: bila nama produk DAN warna sudah persis cocok dengan item One Size di POS
  // dan kamera belum membaca teks ukuran ("one size" sering tipis/miring di tepi stiker),
  // lengkapi ukuran sebagai "One Size" selama tidak ada varian ukuran lain untuk produk+warna tsb.
  const enrichedDetectedItems = parsed.detectedItems.map((det) => {
    const hasSize = Boolean(det.size && det.size.trim());
    const hasColor = Boolean(det.color && det.color.trim() && det.color.trim() !== '-');
    if (hasSize || !hasColor || knownLabelItems.length === 0) return det;

    const matchingSameVariant = knownLabelItems.filter(
      (lbl) =>
        productNamesMatch(lbl.productName, det.productName) &&
        normalizeColorName(lbl.color) === normalizeColorName(det.color)
    );
    if (
      matchingSameVariant.length > 0 &&
      matchingSameVariant.every(
        (lbl) =>
          normalizeSizeName(lbl.size || lbl.color || lbl.notes || '') === 'onesize'
      )
    ) {
      return { ...det, size: 'One Size' };
    }
    return det;
  });

  const comparison = evaluatePackingComparison(knownLabelItems, enrichedDetectedItems, {
    isUnclear: false,
    autoCheck: Boolean(options?.autoCheck),
  });

  // Pengaman Anti-Alarm Palsu pada OCR Lokal:
  // 1) Jika nama produk yang terbaca adalah sampah OCR (bukan nama produk wajar) atau confidence OCR sangat rendah
  //    tanpa pola stiker kuat (warna+ukuran atau SKU), jangan memicu "PRODUK SALAH!" palsu — tetap "unclear".
  if (comparison.status === 'mismatch' && knownLabelItems.length > 0) {
    const hasProductMismatch = comparison.mismatches.some((m) => m.field === 'product');
    if (hasProductMismatch) {
      const hasPlausibleDetectedName = enrichedDetectedItems.every((det) =>
        isPlausibleStickerProductName(det.productName, knownLabelItems)
      );
      const lowOcrConfWithoutStrongAnchor =
        typeof options?.ocrConfidence === 'number' &&
        Number.isFinite(options.ocrConfidence) &&
        options.ocrConfidence < 48 &&
        parsed.confidenceHint !== 'high';
      const weakAutoCheckAnchor =
        Boolean(options?.autoCheck) &&
        parsed.confidenceHint === 'low' &&
        !enrichedDetectedItems.some((det) =>
          GARMENT_PRODUCT_KEYWORD_REGEX.test(det.productName)
        );
      if (
        !hasPlausibleDetectedName ||
        lowOcrConfWithoutStrongAnchor ||
        weakAutoCheckAnchor
      ) {
        return evaluatePackingComparison(knownLabelItems, [], {
          isUnclear: true,
          autoCheck: Boolean(options?.autoCheck),
          aiGuidance:
            'Label produk belum terbaca tajam — arahkan stiker produk lebih jelas ke kamera.',
        });
      }
    }

    // 2) Jika NAMA PRODUK sudah COCOK dengan pesanan POS dan SEMUA mismatch
    // hanya disebabkan kolom warna/ukuran yang belum terbaca ('-' atau '<NamaProduk>: -'),
    // anggap 'unclear' agar kamera lanjut memfokuskan bacaan tanpa memicu alarm merah palsu!
    const allNamesMatchPos = enrichedDetectedItems.every((det) =>
      knownLabelItems.some((lbl) => productNamesMatch(lbl.productName, det.productName))
    );
    const isUnreadDetectedValue = (val: string | undefined): boolean => {
      const trimmed = String(val || '').trim();
      if (!trimmed || trimmed === '-') return true;
      // Pada pesanan multi-produk, formatnya bisa "<Nama Produk>: -"
      return /:\s*-$/.test(trimmed);
    };
    const allMismatchesAreUnread =
      comparison.mismatches.length > 0 &&
      comparison.mismatches.every(
        (m) =>
          (m.field === 'color' || m.field === 'size') &&
          isUnreadDetectedValue(m.detectedValue)
      );
    if (allNamesMatchPos && allMismatchesAreUnread) {
      return evaluatePackingComparison(knownLabelItems, [], {
        isUnclear: true,
        autoCheck: Boolean(options?.autoCheck),
        aiGuidance:
          'Nama produk sudah cocok — kamera sedang memfokuskan bacaan warna & ukuran pada stiker.',
      });
    }
  }

  // Pastikan perbandingan warna dan ukuran pada OCR lokal tetap bersih
  if (comparison.status === 'match') {
    return {
      ...comparison,
      guidance: 'Diverifikasi oleh OCR Lokal (Gratis) di perangkat.',
    };
  }
  if (comparison.status === 'mismatch') {
    return {
      ...comparison,
      guidance:
        comparison.guidance ||
        'Terdeteksi oleh OCR Lokal (Gratis): periksa kembali nama produk, warna, dan ukuran barang.',
    };
  }
  return comparison;
}
