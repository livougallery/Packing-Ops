import { GoogleGenAI } from '@google/genai';
import {
  evaluatePackingComparison,
  sanitizePackingItem,
  type PackingItemSpec,
  type PackingVerificationResult,
} from '../utils/packingVerification.ts';

const GEMINI_VISION_MODEL = 'gemini-helium';
const GEMINI_REQUEST_TIMEOUT_MS = 18_000;

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

function getGeminiClient(): GoogleGenAI {
  const apiKey = String(
    process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || ''
  ).trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'GEMINI_API_KEY belum terpasang di server. Silakan periksa API key pada panel Settings > Secrets.'
    );
    (err as { statusCode?: number }).statusCode = 503;
    throw err;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function extractSafeGeminiErrorReason(err: unknown): {
  status: number;
  reason: string;
  shortMessage: string;
} {
  const errObj = err as {
    statusCode?: number;
    status?: number;
    body?: unknown;
    message?: unknown;
  };
  const bodyStr =
    typeof errObj?.body === 'string'
      ? errObj.body
      : errObj?.body
        ? JSON.stringify(errObj.body)
        : '';
  const rawMsg = [
    err instanceof Error ? err.message : String(err || ''),
    bodyStr,
  ]
    .filter(Boolean)
    .join(' ');
  const status = errObj?.statusCode || errObj?.status || 500;
  const reasonMatch = rawMsg.match(/"reason"\s*:\s*"([A-Z0-9_]+)"/i);
  const statusStrMatch = rawMsg.match(/"status"\s*:\s*"([A-Z0-9_]+)"/i);
  const reason = reasonMatch?.[1] || statusStrMatch?.[1] || '';
  const msgMatch = rawMsg.match(/"message"\s*:\s*"([^"]{1,180})"/i);
  const shortMessage = (msgMatch?.[1] || rawMsg.slice(0, 180)).replace(
    /AIza[0-9A-Za-z_-]{10,}|AQ\.[0-9A-Za-z._-]{10,}|__AISTUDIO_[0-9A-Za-z_-]+/g,
    '[REDACTED]'
  );
  return { status, reason, shortMessage };
}

function mapGeminiError(err: unknown): {
  statusCode: number;
  message: string;
  diagnosticCode?: string;
} {
  const { status, reason, shortMessage } = extractSafeGeminiErrorReason(err);
  const combined = `${reason} ${shortMessage}`;
  const diagnosticCode = [status ? `HTTP_${status}` : '', reason || '']
    .filter(Boolean)
    .join(':');

  console.error(
    `[PackBukti Gemini] Error ${diagnosticCode || status}: ${shortMessage}`
  );

  if (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED|ACCESS_TOKEN_TYPE_UNSUPPORTED|unauthorized/i.test(
      combined
    )
  ) {
    return {
      statusCode: 503,
      diagnosticCode,
      message:
        reason === 'ACCESS_TOKEN_TYPE_UNSUPPORTED'
          ? 'API key Gemini ditolak Google (ACCESS_TOKEN_TYPE_UNSUPPORTED). Buka Settings > Secrets lalu pilih API key Gemini baru.'
          : `Layanan AI verifikasi produk belum siap (${diagnosticCode || 'AUTH_ERROR'}: ${shortMessage}).`,
    };
  }
  if (
    status === 402 ||
    /prepayment|credits are depleted|payment required/i.test(combined)
  ) {
    return {
      statusCode: 402,
      diagnosticCode: diagnosticCode || 'HTTP_402',
      message:
        'Kunci Gemini AI sudah terhubung, tetapi saldo kredit (prepayment credits) pada project habis (HTTP 402). Silakan isi saldo atau kelola billing di aistudio.google.com/projects, atau pilih API key dari project lain di Settings > Secrets.',
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|429/i.test(combined)) {
    return {
      statusCode: 429,
      diagnosticCode,
      message:
        'Batas pemakaian pemeriksaan AI sedang penuh. Tunggu beberapa detik lalu coba lagi.',
    };
  }
  if (/timeout/i.test(combined)) {
    return {
      statusCode: 504,
      diagnosticCode,
      message:
        'Pembacaan gambar AI terlalu lama (timeout). Dekatkan label/barang ke kamera lalu coba lagi.',
    };
  }
  return {
    statusCode:
      status >= 400 && status < 600 && status !== 401 ? status : 502,
    diagnosticCode,
    message:
      shortMessage ||
      'Gagal menghubungi layanan analisis gambar. Periksa koneksi lalu coba lagi.',
  };
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(timeoutMessage);
      (err as { statusCode?: number }).statusCode = 504;
      reject(err);
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function generateWithRetry<T>(fn: () => Promise<T>): Promise<T> {
  const delays = [0, 500];
  let lastError: unknown = null;
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt] > 0) {
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
    try {
      return await withTimeout(
        fn(),
        GEMINI_REQUEST_TIMEOUT_MS,
        'Timeout membaca gambar label/barang.'
      );
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err || '');
      const status =
        (err as { status?: number; statusCode?: number })?.status ??
        (err as { statusCode?: number })?.statusCode ??
        0;
      const isTransient =
        status === 429 ||
        status === 503 ||
        status === 500 ||
        status === 504 ||
        /RESOURCE_EXHAUSTED|UNAVAILABLE|overloaded|timeout/i.test(msg);
      if (!isTransient || attempt === delays.length - 1) {
        throw err;
      }
    }
  }
  throw lastError;
}

function parseJsonResponseText<T>(rawText: string | undefined): T {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) return {} as T;
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced || '{}') as T;
  } catch {
    const objStart = unfenced.indexOf('{');
    const objEnd = unfenced.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      try {
        return JSON.parse(unfenced.slice(objStart, objEnd + 1)) as T;
      } catch {
        return {} as T;
      }
    }
    return {} as T;
  }
}

export interface ReadLabelResponse {
  labelReadable: boolean;
  items: PackingItemSpec[];
  guidance: string;
}

/**
 * Membaca daftar produk, warna/varian, dan jumlah (pcs) dari foto label pengiriman
 * (Shopee, TikTok Shop, Tokopedia, Lazada, atau resi gudang lainnya).
 */
export async function readShippingLabelWithGemini(
  mimeType: string,
  base64Data: string
): Promise<ReadLabelResponse> {
  const ai = getGeminiClient();

  try {
    const interaction = await generateWithRetry(() =>
      ai.interactions.create({
        model: GEMINI_VISION_MODEL,
        system_instruction:
          'Anda adalah sistem QC gudang e-commerce Indonesia yang cepat dan presisi untuk membaca label pengiriman (Shopee, TikTok Shop, Tokopedia, Lazada). ' +
          'Jangan pernah mengarang produk yang tidak tercetak di label. Jawab hanya dengan JSON sesuai skema.',
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: base64Data,
          },
          {
            type: 'text',
            text:
              'Bacalah label pengiriman e-commerce (Shopee, TikTok Shop, Tokopedia, Lazada, atau resi gudang) pada gambar ini secara teliti, termasuk teks kecil di tabel rincian produk di bagian bawah atau samping barcode. ' +
              'Ekstrak seluruh item pesanan yang tercetak di bagian daftar produk/SKU/variasi pada label: ' +
              '1) productName (nama produk singkat & jelas tanpa noise promosi berlebihan, misalnya "Row Pants", "Ettea T-Shirt"), ' +
              '2) color (warna atau varian warna seperti "Beauty Black", "Hitam", "Ivory", "Navy"; tulis "-" jika tidak tercantum), ' +
              '3) size (ukuran/size seperti "XL", "S/M", "M/L", "One Size", "All Size", "28"; tulis "-" jika tidak tercantum), ' +
              '4) qty (jumlah pcs berupa bilangan bulat, default 1 jika tidak tercetak angka berbeda). ' +
              'Jika gambar bukan label pengiriman, terlalu buram sehingga huruf tidak terbaca, atau memang tidak ada daftar produk pada label, set labelReadable=false dan isi guidance singkat dalam Bahasa Indonesia.',
          },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              labelReadable: {
                type: 'boolean',
                description:
                  'True jika daftar produk pada label pengiriman dapat terbaca dengan cukup jelas.',
              },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    productName: {
                      type: 'string',
                      description: 'Nama produk yang tertera pada label pengiriman.',
                    },
                    color: {
                      type: 'string',
                      description:
                        'Warna produk pada label pengiriman (mis. Beauty Black, Hitam, Ivory), atau "-" jika tidak tercantum.',
                    },
                    size: {
                      type: 'string',
                      description:
                        'Ukuran/size produk pada label pengiriman (mis. XL, S/M, One Size), atau "-" jika tidak tercantum.',
                    },
                    qty: {
                      type: 'integer',
                      description: 'Jumlah unit/pcs pada label pengiriman.',
                    },
                    notes: {
                      type: 'string',
                      description: 'SKU atau catatan varian singkat (opsional).',
                    },
                  },
                  required: ['productName', 'color', 'size', 'qty'],
                },
              },
              guidance: {
                type: 'string',
                description:
                  'Saran singkat maksimal 1 kalimat dalam Bahasa Indonesia jika label belum jelas.',
              },
            },
            required: ['labelReadable', 'items', 'guidance'],
          },
        },
        store: false,
      })
    );

    const parsed = parseJsonResponseText<{
      labelReadable?: boolean;
      items?: Array<Partial<PackingItemSpec>>;
      guidance?: string;
    }>(interaction.output_text);

    const items = Array.isArray(parsed.items)
      ? parsed.items
          .map((i) => sanitizePackingItem(i))
          .filter((i): i is PackingItemSpec => i !== null)
      : [];

    return {
      labelReadable: Boolean(parsed.labelReadable) && items.length > 0,
      items,
      guidance:
        String(parsed.guidance || '').trim() ||
        (items.length > 0
          ? 'Label terbaca. Tunjukkan label stiker produk ke kamera untuk dicek otomatis.'
          : 'Daftar produk pada label belum terbaca jelas. Dekatkan bagian rincian produk di label ke kamera.'),
    };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const wrapped = new Error(mapped.message);
    (wrapped as { statusCode?: number }).statusCode = mapped.statusCode;
    throw wrapped;
  }
}

/**
 * Memeriksa kesesuaian stiker label produk / barang fisik yang ditunjukkan ke kamera
 * terhadap item pesanan pada label pengiriman / POS Pancake (Nama Produk, Warna, Ukuran, dan Jumlah Pcs).
 */
export async function verifyPackedItemsWithGemini(params: {
  itemsImage: { mimeType: string; base64Data: string };
  labelImage?: { mimeType: string; base64Data: string } | null;
  knownLabelItems?: PackingItemSpec[];
  autoCheck?: boolean;
}): Promise<PackingVerificationResult> {
  const ai = getGeminiClient();
  const knownLabelItems = Array.isArray(params.knownLabelItems)
    ? params.knownLabelItems
        .map((i) => sanitizePackingItem(i))
        .filter((i): i is PackingItemSpec => i !== null)
    : [];

  type InteractionInputContent =
    | { type: 'image'; mime_type: string; data: string }
    | { type: 'text'; text: string };

  const inputBlocks: InteractionInputContent[] = [];

  if (params.labelImage) {
    inputBlocks.push({
      type: 'text',
      text: 'GAMBAR 1 — LABEL PENGIRIMAN CETAK (acuan pesanan yang harus dipacking):',
    });
    inputBlocks.push({
      type: 'image',
      mime_type: params.labelImage.mimeType,
      data: params.labelImage.base64Data,
    });
    inputBlocks.push({
      type: 'text',
      text: 'GAMBAR 2 — STIKER LABEL PRODUK / BARANG YANG DITUNJUKKAN KE KAMERA:',
    });
    inputBlocks.push({
      type: 'image',
      mime_type: params.itemsImage.mimeType,
      data: params.itemsImage.base64Data,
    });
  } else {
    inputBlocks.push({
      type: 'image',
      mime_type: params.itemsImage.mimeType,
      data: params.itemsImage.base64Data,
    });
  }

  const labelContextInstruction =
    knownLabelItems.length > 0
      ? `Data pesanan dari LABEL PENGIRIMAN / POS yang harus dicocokkan adalah:\n${JSON.stringify(knownLabelItems, null, 2)}\n` +
        'TUGAS UTAMA ANDA — BACA STIKER LABEL PRODUK / HANGTAG PADA KEMASAN BARANG:\n' +
        '1. PRIORITAS BACA TEKS STIKER PRODUK: Di gudang fashion/e-commerce, packer sering menunjukkan plastik/kemasan produk yang ditempeli stiker putih persegi panjang bertuliskan 3 baris: Baris 1 = Nama Produk (misal "Ettea T-Shirt", "Elodie Top", "Row Pants", "Gena Pants"), Baris 2 = Warna & Ukuran dipisah titik/koma/garis miring (misal "beauty black . one size", "beauty black , S"), Baris 3 = Kode SKU (misal "LVU-TOP-13"). Selama teks nama produk pada stiker putih di foreground TERBACA (meski ada bayangan, lipatan plastik, atau stiker lain di belakang), WAJIB set isUnclear=false dan isi detectedItems dengan teks stiker tersebut!\n' +
        '2. FOKUS HANYA PADA 1 PRODUK / STIKER UTAMA DI DEPAN (FOREGROUND): Jika ada plastik/stiker lain yang buram atau mengintip di belakang/pinggir (background), ABAIKAN sepenuhnya dan JANGAN set isUnclear=true karenanya! Hanya laporkan 1 stiker/barang utama yang paling dekat & fokus di depan kamera.\n' +
        '3. COCOKKAN 4 HAL SECARA KETAT:\n' +
        '   - NAMA PRODUK: Salin persis nama produk yang tercetak di stiker (misal stiker "Ettea T-Shirt" vs pesanan "Elodie Top" atau "Row Pants" -> WAJIB isUnclear=false, productMismatch=true!).\n' +
        '   - WARNA: Salin warna yang tercetak di stiker (misal "beauty black", "ivory", "hitam") atau warna fisik barang jika tidak ada stiker.\n' +
        '   - UKURAN / SIZE: Salin persis ukuran pada stiker (misal "one size", "S", "XL", "S/M", "M/L", "All Size"; tulis "-" jika tidak terlihat). Jika pesanan "S" atau "XL" tetapi stiker tertulis "one size" -> WAJIB sizeMismatch=true!\n' +
        '   - JUMLAH (PCS): Hitung jumlah barang/stiker utama yang ditunjukkan (default 1 untuk 1 plastik/stiker yang dipegang).\n' +
        '4. PENTING — ABAIKAN RESI PENGIRIMAN SAAT CEK BARANG: Set isUnclear=true dan detectedItems=[] HANYA jika kamera saat ini tidak menampilkan stiker produk/barang sama sekali (hanya kertas resi ekspedisi SPX/J&T/Shopee/alamat penerima, meja kosong, lakban, atau tangan kosong).\n' +
        'Kembalikan labelItems persis sesuai data pesanan di atas, dan detectedItems sesuai teks stiker produk / barang utama yang benar-benar terlihat.'
      : 'Periksa gambar dengan teliti. Ekstrak daftar item pesanan dari LABEL PENGIRIMAN ke dalam labelItems (productName, color, size, qty), ' +
        'lalu baca STIKER LABEL PRODUK / barang utama di depan kamera ke dalam detectedItems (productName, color, size, qty). ' +
        'Abaikan plastik/stiker buram di latar belakang. Cocokkan 4 hal: Nama Produk, Warna, Ukuran/Size, dan Jumlah (Pcs). ' +
        'Jika label atau barang tidak terlihat jelas, set isUnclear=true dan beri guidance singkat dalam Bahasa Indonesia.';

  inputBlocks.push({ type: 'text', text: labelContextInstruction });

  try {
    const interaction = await generateWithRetry(() =>
      ai.interactions.create({
        model: GEMINI_VISION_MODEL,
        system_instruction:
          'Anda adalah inspektor QC gudang e-commerce yang sangat teliti membaca stiker label produk pada kemasan plastik/baju dan mencocokkannya dengan label pengiriman untuk mencegah salah kirim (salah produk, salah warna, salah ukuran/size, atau salah qty). ' +
          'JANGAN PERNAH menebak cocok jika teks pada stiker jelas berbeda! Salin persis teks nama produk, warna, dan ukuran yang tercetak pada stiker di foreground, dan abaikan stiker buram di background. ' +
          'Jawab HANYA dalam JSON sesuai skema.',
        input: inputBlocks,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              isUnclear: {
                type: 'boolean',
                description:
                  'True jika gambar terlalu buram, gelap, hanya menampilkan kertas resi/meja kosong, atau belum ada stiker produk/barang yang ditunjukkan.',
              },
              labelItems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    productName: { type: 'string' },
                    color: { type: 'string' },
                    size: { type: 'string' },
                    qty: { type: 'integer' },
                  },
                  required: ['productName', 'color', 'size', 'qty'],
                },
              },
              detectedItems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    productName: { type: 'string' },
                    color: { type: 'string' },
                    size: { type: 'string' },
                    qty: { type: 'integer' },
                  },
                  required: ['productName', 'color', 'size', 'qty'],
                },
              },
              productMismatch: {
                type: 'boolean',
                description: 'True jika nama/jenis produk pada stiker/barang berbeda dari pesanan.',
              },
              colorMismatch: {
                type: 'boolean',
                description: 'True jika warna produk pada stiker/barang berbeda dari pesanan.',
              },
              sizeMismatch: {
                type: 'boolean',
                description: 'True jika ukuran/size pada stiker produk berbeda dari pesanan (mis. XL vs One Size).',
              },
              qtyMismatch: {
                type: 'boolean',
                description: 'True jika jumlah pcs barang jelas berbeda dari pesanan.',
              },
              guidance: {
                type: 'string',
                description: 'Penjelasan/saran singkat 1 kalimat dalam Bahasa Indonesia.',
              },
            },
            required: [
              'isUnclear',
              'labelItems',
              'detectedItems',
              'productMismatch',
              'colorMismatch',
              'sizeMismatch',
              'qtyMismatch',
              'guidance',
            ],
          },
        },
        store: false,
      })
    );

    const parsed = parseJsonResponseText<{
      isUnclear?: boolean;
      labelItems?: Array<Partial<PackingItemSpec>>;
      detectedItems?: Array<Partial<PackingItemSpec>>;
      productMismatch?: boolean;
      colorMismatch?: boolean;
      sizeMismatch?: boolean;
      qtyMismatch?: boolean;
      guidance?: string;
    }>(interaction.output_text);

    const effectiveLabelItems =
      knownLabelItems.length > 0
        ? knownLabelItems
        : Array.isArray(parsed.labelItems)
          ? parsed.labelItems
              .map((i) => sanitizePackingItem(i))
              .filter((i): i is PackingItemSpec => i !== null)
          : [];

    const detectedItems = Array.isArray(parsed.detectedItems)
      ? parsed.detectedItems
          .map((i) => sanitizePackingItem(i))
          .filter((i): i is PackingItemSpec => i !== null)
      : [];

    return evaluatePackingComparison(effectiveLabelItems, detectedItems, {
      aiProductMismatchHint: Boolean(parsed.productMismatch),
      aiColorMismatchHint: Boolean(parsed.colorMismatch),
      aiSizeMismatchHint: Boolean(parsed.sizeMismatch),
      aiQtyMismatchHint: Boolean(parsed.qtyMismatch),
      aiGuidance: String(parsed.guidance || '').trim() || undefined,
      isUnclear: Boolean(parsed.isUnclear),
      autoCheck: Boolean(params.autoCheck),
    });
  } catch (err) {
    const mapped = mapGeminiError(err);
    const wrapped = new Error(mapped.message);
    (wrapped as { statusCode?: number }).statusCode = mapped.statusCode;
    throw wrapped;
  }
}

export interface CourierHandoffCheckResult {
  handoffDetected: boolean;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

/**
 * Mendeteksi secara visual apakah paket Instant sudah diserahkan / diterima oleh kurir
 * (ojek online / GoSend / Grab / Shopee Instant / Lalamove) agar video bukti pickup
 * dapat berhenti dan tersimpan otomatis.
 */
export async function detectCourierHandoffWithGemini(
  mimeType: string,
  base64Data: string
): Promise<CourierHandoffCheckResult> {
  const ai = getGeminiClient();

  try {
    const interaction = await generateWithRetry(() =>
      ai.interactions.create({
        model: GEMINI_VISION_MODEL,
        system_instruction:
          'Anda adalah sistem pemantau serah-terima paket gudang ke kurir Instant/Sameday di Indonesia (GoSend, GrabExpress, SPX Instant, Lalamove). ' +
          'Tugas Anda menentukan apakah pada frame kamera ini paket SUDAH diserahkan atau sedang diterima oleh kurir. ' +
          'Jangan beri false positive saat petugas masih berjalan di dalam gudang, masih memegang paket sendiri, atau hanya memfilmkan label/lantai/pintu kosong. ' +
          'Jawab HANYA dalam JSON sesuai skema.',
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: base64Data,
          },
          {
            type: 'text',
            text:
              'Perhatikan gambar kamera dari petugas gudang yang sedang merekam penyerahan paket Instant ke kurir. ' +
              'Set handoffDetected=true (dengan confidence="high" atau "medium") HANYA jika terlihat jelas tanda serah terima ke kurir, misalnya: ' +
              '1) Tangan kurir / orang penerima di luar sedang menerima atau memegang paket, ATAU ' +
              '2) Kurir berjaket/berhelm (Gojek, Grab, Shopee, Lalamove, atau pengendara motor) sedang menerima/memasukkan paket ke tas/motor, ATAU ' +
              '3) Paket sudah berada di tangan kurir / diletakkan di atas motor/tas kurir. ' +
              'Jika belum bertemu kurir, hanya melihat jalan/meja/paket di tangan petugas sendiri, atau gambar terlalu buram, set handoffDetected=false dan confidence="low".',
          },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              handoffDetected: {
                type: 'boolean',
                description:
                  'True hanya jika paket jelas sedang diserahkan ke atau sudah diterima oleh kurir.',
              },
              confidence: {
                type: 'string',
                enum: ['high', 'medium', 'low'],
                description: 'Tingkat keyakinan deteksi serah terima kurir.',
              },
              reason: {
                type: 'string',
                description:
                  'Penjelasan sangat singkat (maks 1 kalimat) dalam Bahasa Indonesia.',
              },
            },
            required: ['handoffDetected', 'confidence', 'reason'],
          },
        },
        store: false,
      })
    );

    const parsed = parseJsonResponseText<{
      handoffDetected?: boolean;
      confidence?: string;
      reason?: string;
    }>(interaction.output_text);

    const conf: 'high' | 'medium' | 'low' =
      parsed.confidence === 'high'
        ? 'high'
        : parsed.confidence === 'medium'
        ? 'medium'
        : 'low';

    return {
      handoffDetected: Boolean(parsed.handoffDetected) && conf !== 'low',
      confidence: conf,
      reason:
        String(parsed.reason || '').trim() ||
        (parsed.handoffDetected
          ? 'Penyerahan paket ke kurir terdeteksi.'
          : 'Menunggu penyerahan paket ke kurir.'),
    };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const wrapped = new Error(mapped.message);
    (wrapped as { statusCode?: number }).statusCode = mapped.statusCode;
    throw wrapped;
  }
}
