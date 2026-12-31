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
import {
  scoreBarcodeCandidate,
  shouldRunDeepBarcodePass,
} from '../utils/barcodeScanCrop';

export interface ScanFrameWorkerRequest {
  id: number;
  width: number;
  height: number;
  buffer?: ArrayBuffer;
  /** True saat mode scan awal (bukan multi-barcode smart stop) untuk respons super cepat */
  fastMode?: boolean;
  /** True untuk pre-warm WASM lebih awal saat kamera baru mulai dibuka */
  warmup?: boolean;
}

export interface ScanFrameWorkerResponse {
  id: number;
  code: string | null;
  codes?: string[];
  format?: string;
  engine: 'worker-wasm' | 'worker-js';
  warmedUp?: boolean;
}

// 8 format inti label pengiriman & e-commerce untuk Pass 1 super cepat (~15-35ms)
const FAST_SHIPPING_WASM_FORMATS: ReaderOptions['formats'] = [
  'Code128',
  'Code39',
  'Code93',
  'Codabar',
  'ITF',
  'EAN13',
  'UPCA',
  'QRCode',
];

// Semua 12 format (termasuk DataMatrix, PDF417, EAN8, UPCE) untuk Pass 2 deep pass berkala
const ALL_SUPPORTED_WASM_FORMATS: ReaderOptions['formats'] = [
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

// Pass 1: Super cepat (~15-35ms di iPhone/Android) — tryRotate: true langsung aktif untuk landscape/miring,
// tryDownscale: false karena ROI sudah dicrop proporsional di main thread (memotong waktu decode 2x-3x!)
const WASM_FAST_OPTIONS: ReaderOptions = {
  formats: FAST_SHIPPING_WASM_FORMATS,
  tryHarder: false,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: false,
  maxNumberOfSymbols: 2,
};

// Pass 2: Deep pass (hanya dipanggil tiap 1 dari 4 frame kosong agar worker tidak membuang frame fokus baru!)
const WASM_DEEP_OPTIONS: ReaderOptions = {
  formats: ALL_SUPPORTED_WASM_FORMATS,
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 4,
};

// Mode multi-barcode (untuk Smart Re-Scan Stop pada label Shopee Instant yang punya 1D + QR sekaligus)
const WASM_MULTI_FAST_OPTIONS: ReaderOptions = {
  formats: FAST_SHIPPING_WASM_FORMATS,
  tryHarder: false,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: false,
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
      fireImmediately: true,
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

// Mulai download & kompilasi WASM segera saat worker dibuat (paralel dengan getUserMedia!)
ensureWasmConfigured();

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

self.onmessage = async (event: MessageEvent<ScanFrameWorkerRequest>) => {
  const reqId = event?.data?.id ?? 0;
  try {
    const { id, width, height, buffer, fastMode, warmup } = event.data;
    if (warmup) {
      ensureWasmConfigured();
      self.postMessage({
        id,
        code: null,
        codes: [],
        engine: wasmDisabled ? 'worker-js' : 'worker-wasm',
        warmedUp: true,
      } satisfies ScanFrameWorkerResponse);
      return;
    }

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

        // Pass 1: Ultra-cepat (~15-35ms) untuk kunci instan pada frame fokus pertama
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

        // Pass 2: Deep pass (tryHarder + tryDownscale + 12 format) hanya tiap 1 dari 4 frame kosong
        // agar worker tidak memblokir frame-frame kamera baru yang jauh lebih tajam!
        if (
          validResults.length === 0 &&
          shouldRunDeepBarcodePass(id, Boolean(fastMode))
        ) {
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
              scoreBarcodeCandidate(b.text, b.format) -
              scoreBarcodeCandidate(a.text, a.format)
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
