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

function mapGeminiError(err: unknown): { statusCode: number; message: string } {
  const rawMsg = err instanceof Error ? err.message : String(err || '');
  const status =
    (err as { statusCode?: number; status?: number })?.statusCode ||
    (err as { status?: number })?.status ||
    500;

  if (
    status === 403 ||
    /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMsg)
  ) {
    return {
      statusCode: status === 403 ? 403 : 400,
      message:
        'API key AI tidak valid atau belum memiliki izin. Periksa API key di Settings > Secrets.',
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|429/i.test(rawMsg)) {
    return {
      statusCode: 429,
      message:
        'Batas pemakaian pemeriksaan AI sedang penuh. Tunggu beberapa detik lalu coba lagi.',
    };
  }
  if (/timeout/i.test(rawMsg)) {
    return {
      statusCode: 504,
      message:
        'Pembacaan gambar AI terlalu lama (timeout). Dekatkan label/barang ke kamera lalu coba lagi.',
    };
  }
  return {
    statusCode: status >= 400 && status < 600 ? status : 502,
    message:
      rawMsg || 'Gagal menghubungi layanan analisis gambar. Periksa koneksi lalu coba lagi.',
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
              '1) productName (nama produk singkat & jelas tanpa noise promosi berlebihan), ' +
              '2) color (warna atau varian warna dalam Bahasa Indonesia, misalnya Hitam, Putih, Navy, Marun, Abu-abu, Krem; tulis "-" jika warna memang tidak tercantum), ' +
              '3) qty (jumlah pcs berupa bilangan bulat, default 1 jika tidak tercetak angka berbeda). ' +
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
                        'Warna produk pada label pengiriman (Bahasa Indonesia), atau "-" jika tidak tercantum.',
                    },
                    qty: {
                      type: 'integer',
                      description: 'Jumlah unit/pcs pada label pengiriman.',
                    },
                    notes: {
                      type: 'string',
                      description: 'Varian tambahan singkat seperti ukuran (opsional).',
                    },
                  },
                  required: ['productName', 'color', 'qty'],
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
          ? 'Label terbaca. Sistem akan otomatis mengecek barang saat dipacking.'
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
 * Memeriksa kesesuaian barang fisik yang sedang dipacking terhadap item di label pengiriman
 * (Nama Produk, Warna, dan Jumlah Pcs). Mendukung:
 * - Mode 2 langkah: labelItems sudah diketahui + itemsImageDataUrl (foto barang)
 * - Mode 2 foto sekaligus: labelImage + itemsImage
 * - Mode 1 frame gabungan: label pengiriman dan barang fisik terlihat bersamaan di 1 foto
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
      text: 'GAMBAR 1 — LABEL PENGIRIMAN (acuan pesanan yang harus dipacking):',
    });
    inputBlocks.push({
      type: 'image',
      mime_type: params.labelImage.mimeType,
      data: params.labelImage.base64Data,
    });
    inputBlocks.push({
      type: 'text',
      text: 'GAMBAR 2 — BARANG FISIK YANG SEDANG DIPACKING:',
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
      ? `Data item pada LABEL PENGIRIMAN yang harus dicocokkan adalah:\n${JSON.stringify(knownLabelItems, null, 2)}\n` +
        'Periksa foto barang fisik yang sedang dipacking dan cocokkan secara ketat dengan data label di atas:\n' +
        '1. NAMA / JENIS PRODUK: Apakah bentuk/jenis barang fisik benar-benar sesuai dengan nama produk di label?\n' +
        '2. WARNA: Apakah warna barang fisik sesuai dengan warna di label? (Perhatikan pencahayaan, bedakan dengan tegas misalnya Hitam vs Putih, Navy vs Hitam, Marun vs Merah terang).\n' +
        '3. JUMLAH (PCS): Hitung secara cermat berapa jumlah fisik unit/pcs barang yang terlihat di foto.\n' +
        'PENTING: Jika pada frame kamera BELUM terlihat barang dagangan fisik sama sekali (misalnya hanya terlihat meja kosong, kertas resi/label saja, kursi, atau tangan kosong), set isUnclear=true dan detectedItems=[].\n' +
        'Kembalikan labelItems persis sesuai data label di atas, dan detectedItems sesuai barang fisik yang benar-benar terlihat.'
      : 'Periksa gambar dengan teliti. Ekstrak daftar item pesanan dari LABEL PENGIRIMAN ke dalam labelItems (productName, color, qty), ' +
        'lalu identifikasi BARANG FISIK yang sedang dipacking di sampingnya ke dalam detectedItems (productName, color, qty). ' +
        'Cocokkan 3 hal secara ketat: Nama/Jenis Produk, Warna, dan Jumlah (Pcs). ' +
        'Jika label atau barang tidak terlihat jelas/tertutup penuh, set isUnclear=true dan beri guidance singkat dalam Bahasa Indonesia.';

  inputBlocks.push({ type: 'text', text: labelContextInstruction });

  try {
    const interaction = await generateWithRetry(() =>
      ai.interactions.create({
        model: GEMINI_VISION_MODEL,
        system_instruction:
          'Anda adalah inspektor QC gudang e-commerce yang sangat teliti mencegah salah kirim barang (wrong item, wrong color, wrong qty). ' +
          'Utamakan keamanan: jika warna berbeda, produk berbeda, atau jumlah pcs kurang/lebih, WAJIB laporkan perbedaan secara jujur dan jelas. ' +
          'Jika barang fisik sesuai dengan label, gunakan nama produk dan warna yang konsisten agar sistem dapat mencocokkannya dengan akurat. ' +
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
                  'True jika gambar terlalu buram, gelap, atau barang/label belum terlihat sehingga tidak bisa diverifikasi.',
              },
              labelItems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    productName: { type: 'string' },
                    color: { type: 'string' },
                    qty: { type: 'integer' },
                  },
                  required: ['productName', 'color', 'qty'],
                },
              },
              detectedItems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    productName: { type: 'string' },
                    color: { type: 'string' },
                    qty: { type: 'integer' },
                  },
                  required: ['productName', 'color', 'qty'],
                },
              },
              productMismatch: {
                type: 'boolean',
                description: 'True jika jenis/nama produk fisik berbeda dari label.',
              },
              colorMismatch: {
                type: 'boolean',
                description: 'True jika warna barang fisik berbeda dari label.',
              },
              qtyMismatch: {
                type: 'boolean',
                description: 'True jika jumlah pcs barang fisik berbeda dari label.',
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
