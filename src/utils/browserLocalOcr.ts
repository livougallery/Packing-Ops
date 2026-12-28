import {
  evaluateLocalOcrPackingResult,
  parseShippingLabelOcrText,
  type LocalReadLabelOcrResult,
} from './localLabelOcr.ts';
import type {
  PackingItemSpec,
  PackingVerificationResult,
} from './packingVerification.ts';

type TesseractWorkerLike = {
  recognize: (image: string | HTMLCanvasElement) => Promise<{
    data: { text: string; confidence: number };
  }>;
  setParameters?: (params: Record<string, string>) => Promise<unknown>;
  terminate: () => Promise<unknown>;
};

const LOCAL_OCR_MODE_STORAGE_KEY = 'packbukti_local_ocr_until_v1';
let localOcrModeUntilMemoryMs = 0;

/**
 * Catat agar aplikasi langsung memakai OCR Lokal (Gratis) tanpa menunggu timeout/402 Gemini lagi
 * selama durasi tertentu (default 30 menit) — mempercepat cek stiker secara drastis!
 */
export function rememberLocalOcrMode(durationMs = 30 * 60_000): void {
  const until = Date.now() + Math.max(30_000, durationMs);
  localOcrModeUntilMemoryMs = Math.max(localOcrModeUntilMemoryMs, until);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(LOCAL_OCR_MODE_STORAGE_KEY, String(localOcrModeUntilMemoryMs));
    }
  } catch {
    // Abaikan jika sessionStorage tidak tersedia
  }
}

export function isLocalOcrPreferred(): boolean {
  const now = Date.now();
  if (now < localOcrModeUntilMemoryMs) return true;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = Number(window.sessionStorage.getItem(LOCAL_OCR_MODE_STORAGE_KEY) || '0');
      if (Number.isFinite(raw) && now < raw) {
        localOcrModeUntilMemoryMs = raw;
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

let sharedWorkerPromise: Promise<TesseractWorkerLike> | null = null;
let lastWorkerPsm: string | null = null;
let ocrQueueTail: Promise<unknown> = Promise.resolve();

async function getSharedTesseractWorker(): Promise<TesseractWorkerLike> {
  if (!sharedWorkerPromise) {
    sharedWorkerPromise = (async () => {
      const mod = await import('tesseract.js');
      const worker = (await mod.createWorker('eng')) as unknown as TesseractWorkerLike;
      if (typeof worker.setParameters === 'function') {
        await worker.setParameters({
          tessedit_pageseg_mode: '6',
          preserve_interword_spaces: '1',
        });
        lastWorkerPsm = '6';
      }
      return worker;
    })().catch((err) => {
      sharedWorkerPromise = null;
      lastWorkerPsm = null;
      throw err;
    });
  }
  return sharedWorkerPromise;
}

async function ensureWorkerPsm(
  worker: TesseractWorkerLike,
  psm: '3' | '6'
): Promise<void> {
  if (lastWorkerPsm === psm || typeof worker.setParameters !== 'function') return;
  try {
    await worker.setParameters({ tessedit_pageseg_mode: psm });
    lastWorkerPsm = psm;
  } catch {
    // Abaikan jika tidak didukung
  }
}

/**
 * Mulai memuat engine Tesseract WASM di latar belakang agar scan stiker berikutnya jauh lebih cepat.
 */
export function prewarmLocalOcrWorker(): void {
  if (typeof window === 'undefined') return;
  void getSharedTesseractWorker().catch(() => {
    // Abaikan error prewarm; akan dicoba lagi saat dibutuhkan
  });
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat frame gambar untuk OCR lokal.'));
    img.src = dataUrl;
  });
}

/**
 * Mendeteksi kotak stiker putih terang pada foto kemasan plastik/baju menggunakan analisis luminansi cepat,
 * lalu memotong & meningkatkan kontras secara lembut agar baik judul produk (tebal) maupun baris warna/ukuran (lebih tipis)
 * terbaca cepat & akurat.
 */
async function buildStickerPreprocessedCanvases(
  imageDataUrl: string,
  mode: 'sticker' | 'shipping_label',
  fastSinglePass = false
): Promise<HTMLCanvasElement[]> {
  const img = await loadImageElement(imageDataUrl);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return [];

  // Skala kerja ringkas untuk stiker (680px -> 2x lebih cepat di HP) dan lebih tajam untuk label pengiriman (1400px)
  const maxDim = mode === 'shipping_label' ? 1400 : 680;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(64, Math.round(srcW * scale));
  const h = Math.max(64, Math.round(srcH * scale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = w;
  workCanvas.height = h;
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  if (!workCtx) return [];
  workCtx.drawImage(img, 0, 0, w, h);

  const enhanceCanvas = (
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    targetMinWidth: number,
    maxUpscale = 2.0
  ): HTMLCanvasElement => {
    const upScale =
      sw < targetMinWidth
        ? Math.min(maxUpscale, targetMinWidth / Math.max(1, sw))
        : 1;
    const cw = Math.max(32, Math.round(sw * upScale));
    const ch = Math.max(32, Math.round(sh * upScale));
    const out = document.createElement('canvas');
    out.width = cw;
    out.height = ch;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    if (!ctx) return out;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(workCanvas, sx, sy, sw, sh, 0, 0, cw, ch);

    const imgData = ctx.getImageData(0, 0, cw, ch);
    const d = imgData.data;

    let sumL = 0;
    let countL = 0;
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) {
      const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      hist[lum] += 1;
      sumL += lum;
      countL += 1;
    }
    const lowTarget = Math.max(1, Math.floor(countL * 0.03));
    const highTarget = Math.max(1, Math.floor(countL * 0.94));
    let acc = 0;
    let lowClip = 35;
    let highClip = 225;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc >= lowTarget) {
        lowClip = v;
        break;
      }
    }
    acc = 0;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc >= highTarget) {
        highClip = v;
        break;
      }
    }
    const span = Math.max(35, highClip - lowClip);
    const meanL = countL > 0 ? sumL / countL : 128;

    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      let stretched = ((lum - lowClip) / span) * 255;
      if (stretched < 0) stretched = 0;
      if (stretched > 255) stretched = 255;
      // Kurva kontras lembut: gelapkan teks tipis warna/ukuran (< 84% mean) tanpa menghapus goresan tipis jadi putih
      if (stretched < meanL * 0.84) {
        stretched = Math.max(0, stretched * 0.72);
      } else if (stretched > meanL * 1.06) {
        stretched = Math.min(255, stretched * 1.04 + 6);
      }
      const val = Math.round(stretched);
      d[i] = val;
      d[i + 1] = val;
      d[i + 2] = val;
      d[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return out;
  };

  if (mode === 'shipping_label') {
    const shippingCandidates: HTMLCanvasElement[] = [];
    const bottomY = Math.floor(h * 0.45);
    const bottomH = Math.max(64, h - bottomY);
    shippingCandidates.push(
      enhanceCanvas(0, bottomY, w, bottomH, 1450, 2.8)
    );

    const midBottomY = Math.floor(h * 0.28);
    const midBottomH = Math.max(64, h - midBottomY);
    shippingCandidates.push(
      enhanceCanvas(0, midBottomY, w, midBottomH, 1350, 2.5)
    );

    shippingCandidates.push(enhanceCanvas(0, 0, w, h, 1200, 2.0));
    return shippingCandidates;
  }

  // Cepat lewati frame gelap/tertutup (luminansi rata-rata < 14) agar hemat CPU
  const fullData = workCtx.getImageData(0, 0, w, h).data;
  let quickLumSum = 0;
  let quickSamples = 0;
  const stepPx = Math.max(4, Math.floor((w * h) / 600));
  for (let p = 0; p < w * h; p += stepPx) {
    const idx = p * 4;
    quickLumSum += 0.299 * fullData[idx] + 0.587 * fullData[idx + 1] + 0.114 * fullData[idx + 2];
    quickSamples += 1;
  }
  if (quickSamples > 0 && quickLumSum / quickSamples < 14) {
    return [];
  }

  // Deteksi kotak stiker putih terang di area tengah (grid 20x28 lebih cepat diproses)
  const gridCols = 20;
  const gridRows = 28;
  const cellW = w / gridCols;
  const cellH = h / gridRows;

  const cellBright = new Uint8Array(gridCols * gridRows);
  for (let r = 2; r < gridRows - 3; r += 1) {
    for (let c = 1; c < gridCols - 1; c += 1) {
      const x0 = Math.floor(c * cellW);
      const y0 = Math.floor(r * cellH);
      const x1 = Math.min(w, Math.floor((c + 1) * cellW));
      const y1 = Math.min(h, Math.floor((r + 1) * cellH));
      let brightPixels = 0;
      let totalPixels = 0;
      for (let y = y0; y < y1; y += 3) {
        for (let x = x0; x < x1; x += 3) {
          const idx = (y * w + x) * 4;
          const R = fullData[idx];
          const G = fullData[idx + 1];
          const B = fullData[idx + 2];
          const lum = 0.299 * R + 0.587 * G + 0.114 * B;
          const maxC = Math.max(R, G, B);
          const minC = Math.min(R, G, B);
          if (lum >= 128 && maxC - minC <= 58) {
            brightPixels += 1;
          }
          totalPixels += 1;
        }
      }
      if (totalPixels > 0 && brightPixels / totalPixels >= 0.44) {
        cellBright[r * gridCols + c] = 1;
      }
    }
  }

  const visited = new Uint8Array(gridCols * gridRows);
  let bestBlob: {
    minC: number;
    maxC: number;
    minR: number;
    maxR: number;
    score: number;
    area: number;
  } | null = null;

  for (let r = 2; r < gridRows - 3; r += 1) {
    for (let c = 1; c < gridCols - 1; c += 1) {
      const idx = r * gridCols + c;
      if (!cellBright[idx] || visited[idx]) continue;

      const queue: number[] = [idx];
      visited[idx] = 1;
      let minC = c;
      let maxC = c;
      let minR = r;
      let maxR = r;
      let area = 0;

      while (queue.length > 0) {
        const cur = queue.pop()!;
        const cr = Math.floor(cur / gridCols);
        const cc = cur % gridCols;
        area += 1;
        if (cc < minC) minC = cc;
        if (cc > maxC) maxC = cc;
        if (cr < minR) minR = cr;
        if (cr > maxR) maxR = cr;

        const neighbors = [
          [cr - 1, cc],
          [cr + 1, cc],
          [cr, cc - 1],
          [cr, cc + 1],
        ];
        for (const [nr, nc] of neighbors) {
          if (nr < 2 || nr >= gridRows - 3 || nc < 1 || nc >= gridCols - 1) continue;
          const nIdx = nr * gridCols + nc;
          if (cellBright[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }

      const bw = maxC - minC + 1;
      const bh = maxR - minR + 1;
      const fillRatio = area / Math.max(1, bw * bh);
      if (area >= 8 && bw >= 3 && bh >= 2 && fillRatio >= 0.42) {
        const centerDist = Math.abs((minC + maxC) / 2 - gridCols / 2) / gridCols;
        const score = area * (1.2 - centerDist * 0.5) * fillRatio;
        if (!bestBlob || score > bestBlob.score) {
          bestBlob = { minC, maxC, minR, maxR, score, area };
        }
      }
    }
  }

  const canvases: HTMLCanvasElement[] = [];

  if (bestBlob) {
    // Padding bawah lebih lebar (1.45 sel) agar baris ke-2 (Warna . Ukuran) & baris ke-3 (SKU) TIDAK pernah terpotong!
    const padX = Math.round(cellW * 0.9);
    const padYTop = Math.round(cellH * 0.85);
    const padYBottom = Math.round(cellH * 1.45);
    const sx = Math.max(0, Math.floor(bestBlob.minC * cellW) - padX);
    const sy = Math.max(0, Math.floor(bestBlob.minR * cellH) - padYTop);
    const ex = Math.min(w, Math.ceil((bestBlob.maxC + 1) * cellW) + padX);
    const ey = Math.min(h, Math.ceil((bestBlob.maxR + 1) * cellH) + padYBottom);
    const sw = ex - sx;
    const sh = ey - sy;
    if (sw >= 72 && sh >= 36) {
      canvases.push(enhanceCanvas(sx, sy, sw, sh, 480, 1.8));
    }
  }

  // Untuk autoCheck real-time yang super cepat: cukup 1 pass jika blob stiker sudah ditemukan!
  // Untuk cek manual atau jika belum menemukan blob terang: sertakan juga crop area tengah (520px).
  if (!fastSinglePass || canvases.length === 0) {
    const cx = Math.floor(w * 0.06);
    const cy = Math.floor(h * 0.14);
    const cw = Math.floor(w * 0.88);
    const ch = Math.floor(h * 0.72);
    canvases.push(enhanceCanvas(cx, cy, cw, ch, 520, 1.5));
  }

  return canvases;
}

function enqueueOcrTask<T>(task: () => Promise<T>): Promise<T> {
  const run = ocrQueueTail.then(task, task);
  ocrQueueTail = run.catch(() => undefined);
  return run;
}

/**
 * Verifikasi stiker produk dari frame kamera menggunakan OCR Lokal (Tesseract.js) 100% gratis & cepat di perangkat.
 */
export async function verifyPackedItemsWithLocalOcr(
  itemsImageDataUrl: string,
  knownLabelItems: PackingItemSpec[],
  options?: { autoCheck?: boolean }
): Promise<PackingVerificationResult & { ocrEngine: 'local-ocr'; elapsedMs: number }> {
  return enqueueOcrTask(async () => {
    const t0 = Date.now();
    const candidates = await buildStickerPreprocessedCanvases(
      itemsImageDataUrl,
      'sticker',
      Boolean(options?.autoCheck)
    );

    if (candidates.length === 0) {
      return {
        ...evaluateLocalOcrPackingResult('', knownLabelItems, {
          autoCheck: options?.autoCheck,
        }),
        ocrEngine: 'local-ocr' as const,
        elapsedMs: Date.now() - t0,
      };
    }

    const worker = await getSharedTesseractWorker();
    await ensureWorkerPsm(worker, '6');

    let bestResult: PackingVerificationResult | null = null;

    for (let i = 0; i < candidates.length; i += 1) {
      const canvas = candidates[i];
      const ocrOut = await worker.recognize(canvas);
      const rawText = String(ocrOut?.data?.text || '');
      const evalResult = evaluateLocalOcrPackingResult(rawText, knownLabelItems, {
        autoCheck: options?.autoCheck,
      });

      const hasBetterColor =
        evalResult.detectedItems.some((it) => it.color && it.color !== '-') &&
        !(bestResult?.detectedItems.some((it) => it.color && it.color !== '-'));

      if (!bestResult || evalResult.detectedItems.length > bestResult.detectedItems.length || hasBetterColor) {
        bestResult = evalResult;
      }

      // Langsung selesai begitu produk + warna terbaca jelas (atau pada autoCheck begitu produk terbaca)
      const gotColor = evalResult.detectedItems.some((it) => it.color && it.color !== '-');
      if (evalResult.detectedItems.length > 0 && (gotColor || options?.autoCheck)) {
        break;
      }
    }

    const finalResult =
      bestResult ||
      evaluateLocalOcrPackingResult('', knownLabelItems, {
        autoCheck: options?.autoCheck,
      });

    return {
      ...finalResult,
      ocrEngine: 'local-ocr' as const,
      elapsedMs: Date.now() - t0,
    };
  });
}

/**
 * Membaca daftar produk pada label pengiriman menggunakan OCR Lokal (Tesseract.js) 100% gratis di perangkat.
 */
export async function readShippingLabelWithLocalOcr(
  imageDataUrl: string
): Promise<LocalReadLabelOcrResult & { ocrEngine: 'local-ocr'; elapsedMs: number }> {
  return enqueueOcrTask(async () => {
    const t0 = Date.now();
    const worker = await getSharedTesseractWorker();
    await ensureWorkerPsm(worker, '6');
    const candidates = await buildStickerPreprocessedCanvases(
      imageDataUrl,
      'shipping_label',
      false
    );
    const targets: Array<HTMLCanvasElement | string> =
      candidates.length > 0 ? candidates : [imageDataUrl];

    let bestParsed: LocalReadLabelOcrResult = parseShippingLabelOcrText('');
    for (const target of targets) {
      const ocrOut = await worker.recognize(target);
      const parsed = parseShippingLabelOcrText(String(ocrOut?.data?.text || ''));
      if (parsed.items.length > 0) {
        bestParsed = parsed;
        break;
      }
      bestParsed = parsed;
    }

    return {
      ...bestParsed,
      ocrEngine: 'local-ocr' as const,
      elapsedMs: Date.now() - t0,
    };
  });
}
