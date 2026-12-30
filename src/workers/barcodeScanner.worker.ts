// ============================================================================
// [AWAL FILE BARU src/workers/barcodeScanner.worker.ts]
// Web Worker Pemindai Barcode Lintas Browser (Utama untuk Safari iPhone & PWA):
// - Berjalan di luar main thread agar preview kamera dan rekaman video tetap mulus
//   dan tidak membuat iPhone panas.
// - Strategi 2-pass super cepat (Fast Pass ~20ms -> Deep Pass jika belum terbaca)
//   agar scan barcode 1D/QR di iPhone terasa instan.
// - Memprioritaskan zxing-wasm (C++ WebAssembly) dengan file .wasm lokal (/wasm/zxing_reader.wasm).
// - Otomatis jatuh ke @zxing/library JS jika WASM gagal dimuat.
// ============================================================================

import {
  prepareZXingModule,
  readBarcodes,
  type ReaderOptions,
} from 'zxing-wasm/reader';
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from '@zxing/library';

export interface ScanFrameWorkerRequest {
  id: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
  /** True saat mode scan awal (bukan multi-barcode smart stop) untuk respons super cepat */
  fastMode?: boolean;
}

export interface ScanFrameWorkerResponse {
  id: number;
  code: string | null;
  codes?: string[];
  format?: string;
  engine: 'worker-wasm' | 'worker-js';
}

const SUPPORTED_WASM_FORMATS: ReaderOptions['formats'] = [
  'Code128',
  'Code39',
  'Code93',
  'Codabar',
  'ITF',
  'EAN13',
  'EAN8',
  'UPCA',
  'UPCE',
  'QRCode',
  'DataMatrix',
  'PDF417',
];

// Pass 1: Super cepat (~20-45ms di iPhone/Android) — tryRotate: true langsung aktif agar barcode
// pada posisi HP LANDSCAPE maupun label miring/vertikal 90° langsung terbaca di Pass 1 tanpa menunggu Pass 2!
const WASM_FAST_OPTIONS: ReaderOptions = {
  formats: SUPPORTED_WASM_FORMATS,
  tryHarder: false,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 2,
};

// Pass 2: Deep pass (dipanggil hanya jika Pass 1 kosong) — mendukung barcode sangat kecil/buram/miring
const WASM_DEEP_OPTIONS: ReaderOptions = {
  formats: SUPPORTED_WASM_FORMATS,
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 4,
};

// Mode multi-barcode (untuk Smart Re-Scan Stop pada label Shopee Instant yang punya 1D + QR sekaligus)
// tryRotate: true aktif di Pass 1 agar rescan selesai di posisi HP landscape tetap secepat portrait.
const WASM_MULTI_FAST_OPTIONS: ReaderOptions = {
  formats: SUPPORTED_WASM_FORMATS,
  tryHarder: false,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 4,
};

let wasmDisabled = false;
let wasmConfigured = false;
let jsReader: MultiFormatReader | null = null;

function ensureWasmConfigured(): void {
  if (wasmConfigured) return;
  wasmConfigured = true;
  try {
    const origin =
      typeof self !== 'undefined' && self.location ? self.location.origin : '';
    prepareZXingModule({
      overrides: {
        locateFile: (path: string, prefix: string) => {
          if (path.endsWith('.wasm') && origin) {
            return `${origin}/wasm/zxing_reader.wasm`;
          }
          return prefix + path;
        },
      },
    });
  } catch {
    wasmDisabled = true;
  }
}

function getJsFallbackReader(): MultiFormatReader {
  if (!jsReader) {
    jsReader = new MultiFormatReader();
    const hints = new Map();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.CODE_128,
      BarcodeFormat.CODE_39,
      BarcodeFormat.CODE_93,
      BarcodeFormat.CODABAR,
      BarcodeFormat.ITF,
      BarcodeFormat.EAN_13,
      BarcodeFormat.EAN_8,
      BarcodeFormat.UPC_A,
      BarcodeFormat.UPC_E,
      BarcodeFormat.QR_CODE,
      BarcodeFormat.DATA_MATRIX,
      BarcodeFormat.PDF_417,
    ]);
    hints.set(DecodeHintType.TRY_HARDER, true);
    jsReader.setHints(hints);
  }
  return jsReader;
}

function decodeWithJsFallback(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { code: string; format: string } | null {
  try {
    const pixelCount = width * height;
    const luminances = new Uint8ClampedArray(pixelCount);
    for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
      luminances[i] =
        (rgba[p] * 306 + rgba[p + 1] * 601 + rgba[p + 2] * 117) >> 10;
    }
    const reader = getJsFallbackReader();
    const source = new RGBLuminanceSource(luminances, width, height);
    const bitmap = new BinaryBitmap(new HybridBinarizer(source));
    try {
      const result = reader.decode(bitmap);
      const text = result?.getText()?.trim();
      if (text) {
        return {
          code: text,
          format: String(result.getBarcodeFormat()),
        };
      }
    } catch {
      // Coba rotasi 90° untuk barcode vertikal / posisi HP landscape
      if (bitmap.isRotateSupported()) {
        const rotatedBitmap = bitmap.rotateCounterClockwise();
        const rotatedResult = reader.decode(rotatedBitmap);
        const rotatedText = rotatedResult?.getText()?.trim();
        if (rotatedText) {
          return {
            code: rotatedText,
            format: String(rotatedResult.getBarcodeFormat()),
          };
        }
      }
    }
  } catch {
    // Tidak ada barcode terbaca pada frame ini
  }
  return null;
}

function scoreShippingBarcodeCandidate(text: string, format?: string): number {
  const clean = text.trim();
  if (!clean) return -100;
  let score = 0;
  const fmt = String(format || '').toLowerCase();
  // Prioritaskan barcode 1D pengiriman (Code128/Code39/Code93/ITF) dibanding QR kecil
  if (
    fmt.includes('code128') ||
    fmt.includes('code_128') ||
    fmt.includes('code39') ||
    fmt.includes('code93') ||
    fmt.includes('itf') ||
    fmt.includes('codabar')
  ) {
    score += 40;
  }
  // Hindari URL web acak atau kode sortir super pendek (<= 5 karakter) bila ada kode resi/order
  if (/^https?:\/\//i.test(clean)) {
    score -= 35;
  }
  if (clean.length >= 8 && clean.length <= 32 && /^[A-Za-z0-9._#-]+$/.test(clean)) {
    score += 30;
  } else if (clean.length < 6) {
    score -= 20;
  }
  if (/^(SPXID|JX|JP|JT|ID|JN|SCP|RTN|RET|2[0-9]{5}[A-Z0-9]{6,}|5[0-9]{14,}|[0-9]{12,24})/i.test(clean)) {
    score += 25;
  }
  return score;
}

self.onmessage = async (event: MessageEvent<ScanFrameWorkerRequest>) => {
  const reqId = event?.data?.id ?? 0;
  try {
    const { id, width, height, buffer, fastMode } = event.data;
    if (!buffer || width <= 0 || height <= 0) {
      self.postMessage({
        id,
        code: null,
        codes: [],
        engine: wasmDisabled ? 'worker-js' : 'worker-wasm',
      } satisfies ScanFrameWorkerResponse);
      return;
    }

    const rgba = new Uint8ClampedArray(buffer);

    if (!wasmDisabled && typeof ImageData !== 'undefined') {
      try {
        ensureWasmConfigured();
        const imageData = new ImageData(rgba, width, height);

        // Pass 1: Ultra-cepat untuk kunci instan
        let results = await readBarcodes(
          imageData,
          fastMode ? WASM_FAST_OPTIONS : WASM_MULTI_FAST_OPTIONS
        );

        let validResults = (results || []).filter(
          (r) =>
            r &&
            r.isValid !== false &&
            typeof r.text === 'string' &&
            r.text.trim().length > 0
        );

        // Pass 2: Deep pass (rotasi + tryHarder) hanya bila Pass 1 belum menemukan barcode
        if (validResults.length === 0) {
          results = await readBarcodes(imageData, WASM_DEEP_OPTIONS);
          validResults = (results || []).filter(
            (r) =>
              r &&
              r.isValid !== false &&
              typeof r.text === 'string' &&
              r.text.trim().length > 0
          );
        }

        if (validResults.length > 0) {
          const sorted = [...validResults].sort(
            (a, b) =>
              scoreShippingBarcodeCandidate(b.text, b.format) -
              scoreShippingBarcodeCandidate(a.text, a.format)
          );
          const uniqueCodes = Array.from(
            new Set(sorted.map((r) => r.text.trim()).filter(Boolean))
          );
          const primary = sorted[0];
          self.postMessage({
            id,
            code: primary.text.trim(),
            codes: uniqueCodes,
            format: primary.format,
            engine: 'worker-wasm',
          } satisfies ScanFrameWorkerResponse);
          return;
        }

        self.postMessage({
          id,
          code: null,
          codes: [],
          engine: 'worker-wasm',
        } satisfies ScanFrameWorkerResponse);
        return;
      } catch {
        wasmDisabled = true;
      }
    }

    const jsMatch = decodeWithJsFallback(rgba, width, height);
    self.postMessage({
      id,
      code: jsMatch ? jsMatch.code : null,
      codes: jsMatch ? [jsMatch.code] : [],
      format: jsMatch?.format,
      engine: 'worker-js',
    } satisfies ScanFrameWorkerResponse);
  } catch {
    self.postMessage({
      id: reqId,
      code: null,
      codes: [],
      engine: 'worker-js',
    } satisfies ScanFrameWorkerResponse);
  }
};
