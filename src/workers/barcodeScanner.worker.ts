// ============================================================================
// [AWAL FILE BARU src/workers/barcodeScanner.worker.ts]
// Web Worker Pemindai Barcode Lintas Browser (Utama untuk Safari iPhone & PWA):
// - Berjalan di luar main thread agar preview kamera dan rekaman video tetap mulus
//   dan tidak membuat iPhone panas.
// - Memprioritaskan zxing-wasm (C++ WebAssembly) dengan file .wasm lokal (/wasm/zxing_reader.wasm).
// - Otomatis jatuh ke @zxing/library JS jika WASM gagal dimuat.
// - Mendukung semua format barcode pengiriman & QR: Code 128, Code 39, Code 93,
//   Codabar, ITF, EAN-13, EAN-8, UPC-A, UPC-E, QR Code, Data Matrix, PDF417.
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
}

export interface ScanFrameWorkerResponse {
  id: number;
  code: string | null;
  format?: string;
  engine: 'worker-wasm' | 'worker-js';
}

const WASM_READER_OPTIONS: ReaderOptions = {
  formats: [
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
  ],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  maxNumberOfSymbols: 2,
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
    const result = reader.decode(bitmap);
    const text = result?.getText()?.trim();
    if (text) {
      return {
        code: text,
        format: String(result.getBarcodeFormat()),
      };
    }
  } catch {
    // Tidak ada barcode terbaca pada frame ini
  }
  return null;
}

self.onmessage = async (event: MessageEvent<ScanFrameWorkerRequest>) => {
  const { id, width, height, buffer } = event.data;
  if (!buffer || width <= 0 || height <= 0) {
    self.postMessage({
      id,
      code: null,
      engine: wasmDisabled ? 'worker-js' : 'worker-wasm',
    } satisfies ScanFrameWorkerResponse);
    return;
  }

  const rgba = new Uint8ClampedArray(buffer);

  if (!wasmDisabled && typeof ImageData !== 'undefined') {
    try {
      ensureWasmConfigured();
      const imageData = new ImageData(rgba, width, height);
      const results = await readBarcodes(imageData, WASM_READER_OPTIONS);
      if (results && results.length > 0) {
        const firstValid = results.find(
          (r) =>
            r &&
            r.isValid !== false &&
            typeof r.text === 'string' &&
            r.text.trim()
        );
        if (firstValid) {
          self.postMessage({
            id,
            code: firstValid.text.trim(),
            format: firstValid.format,
            engine: 'worker-wasm',
          } satisfies ScanFrameWorkerResponse);
          return;
        }
      }
      self.postMessage({
        id,
        code: null,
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
    format: jsMatch?.format,
    engine: 'worker-js',
  } satisfies ScanFrameWorkerResponse);
};
