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
 * Mendeteksi kotak stiker putih terang pada foto kemasan plastik/baju menggunakan thumbnail cepat (360px),
 * lalu memotong langsung dari gambar ASLI resolusi penuh (agar stiker yang dipegang jauh tetap tajam!)
 * dan meningkatkan kontras + ketajaman lembut agar teks miring (italic) warna/ukuran terbaca akurat.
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

  const enhanceFullResCrop = (
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    targetWidth: number,
    maxUpscale = 3.2,
    darkerInk = false
  ): HTMLCanvasElement => {
    const safeSw = Math.max(16, Math.min(srcW - sx, sw));
    const safeSh = Math.max(16, Math.min(srcH - sy, sh));
    const rawScale = targetWidth / safeSw;
    const scaleFactor = Math.min(maxUpscale, Math.max(0.2, rawScale));
    const cw = Math.max(48, Math.min(1500, Math.round(safeSw * scaleFactor)));
    const ch = Math.max(32, Math.min(1500, Math.round(safeSh * scaleFactor)));

    const out = document.createElement('canvas');
    out.width = cw;
    out.height = ch;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    if (!ctx) return out;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Potong LANGSUNG dari gambar asli resolusi penuh (img), bukan dari canvas kecil yang sudah buram!
    ctx.drawImage(img, sx, sy, safeSw, safeSh, 0, 0, cw, ch);

    const imgData = ctx.getImageData(0, 0, cw, ch);
    const d = imgData.data;

    let sumL = 0;
    let countL = 0;
    const hist = new Uint32Array(256);
    const lumBuf = new Float32Array(cw * ch);
    const roiX0 = Math.floor(cw * 0.14);
    const roiX1 = Math.max(roiX0 + 1, Math.ceil(cw * 0.86));
    const roiY0 = Math.floor(ch * 0.12);
    const roiY1 = Math.max(roiY0 + 1, Math.ceil(ch * 0.88));

    for (let y = 0; y < ch; y += 1) {
      const inY = y >= roiY0 && y < roiY1;
      for (let x = 0; x < cw; x += 1) {
        const p = y * cw + x;
        const i = p * 4;
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        lumBuf[p] = lum;
        if (inY && x >= roiX0 && x < roiX1) {
          hist[Math.min(255, Math.max(0, Math.round(lum)))] += 1;
          sumL += lum;
          countL += 1;
        }
      }
    }

    const lowTarget = Math.max(1, Math.floor(countL * 0.03));
    const highTarget = Math.max(1, Math.floor(countL * 0.92));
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
    const span = Math.max(28, highClip - lowClip);
    const meanL = countL > 0 ? sumL / countL : 128;
    // Ambang tinta relatif terhadap rentang yang sudah diregangkan (0..255),
    // sehingga background gelap di tepi tidak pernah menaikkan/menurunkan ambang huruf stiker
    const stretchedMean = Math.min(220, Math.max(115, ((meanL - lowClip) / span) * 255));

    // Penajaman ringan (unsharp mask 5-titik) agar goresan huruf miring (italic) dari jarak jauh lebih tegas
    const sharpenStrength = darkerInk ? 0.62 : 0.42;
    const inkCut = darkerInk ? stretchedMean * 0.92 : stretchedMean * 0.86;
    const inkMul = darkerInk ? 0.52 : 0.68;

    for (let y = 0; y < ch; y += 1) {
      const rowOffset = y * cw;
      const upOffset = Math.max(0, y - 1) * cw;
      const downOffset = Math.min(ch - 1, y + 1) * cw;
      for (let x = 0; x < cw; x += 1) {
        const p = rowOffset + x;
        const cLum = lumBuf[p];
        const avgNeighbor =
          (lumBuf[upOffset + x] +
            lumBuf[downOffset + x] +
            lumBuf[rowOffset + Math.max(0, x - 1)] +
            lumBuf[rowOffset + Math.min(cw - 1, x + 1)]) *
          0.25;
        const sharpened = cLum + (cLum - avgNeighbor) * sharpenStrength;

        let stretched = ((sharpened - lowClip) / span) * 255;
        if (stretched < 0) stretched = 0;
        if (stretched > 255) stretched = 255;

        if (stretched < inkCut) {
          stretched = Math.max(0, stretched * inkMul);
        } else if (stretched > stretchedMean * 1.03) {
          stretched = Math.min(255, stretched * 1.05 + 8);
        }
        const val = Math.round(stretched);
        const i = p * 4;
        d[i] = val;
        d[i + 1] = val;
        d[i + 2] = val;
        d[i + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    return out;
  };

  if (mode === 'shipping_label') {
    const shippingCandidates: HTMLCanvasElement[] = [];
    const bottomY = Math.floor(srcH * 0.45);
    const bottomH = Math.max(64, srcH - bottomY);
    shippingCandidates.push(
      enhanceFullResCrop(0, bottomY, srcW, bottomH, 1400, 2.8, false)
    );

    const midBottomY = Math.floor(srcH * 0.28);
    const midBottomH = Math.max(64, srcH - midBottomY);
    shippingCandidates.push(
      enhanceFullResCrop(0, midBottomY, srcW, midBottomH, 1300, 2.5, false)
    );

    shippingCandidates.push(enhanceFullResCrop(0, 0, srcW, srcH, 1200, 2.0, false));
    return shippingCandidates;
  }

  // Thumbnail super-ringan (360px) HANYA untuk mencari koordinat kotak stiker putih (<2ms!)
  const detMaxDim = 360;
  const detScale = Math.min(1, detMaxDim / Math.max(srcW, srcH));
  const dw = Math.max(64, Math.round(srcW * detScale));
  const dh = Math.max(64, Math.round(srcH * detScale));

  const detCanvas = document.createElement('canvas');
  detCanvas.width = dw;
  detCanvas.height = dh;
  const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });
  if (!detCtx) return [];
  detCtx.drawImage(img, 0, 0, dw, dh);

  const detData = detCtx.getImageData(0, 0, dw, dh).data;

  // Cepat lewati frame gelap/tertutup (luminansi rata-rata < 14) agar hemat CPU
  let quickLumSum = 0;
  let quickSamples = 0;
  const stepPx = Math.max(3, Math.floor((dw * dh) / 500));
  for (let p = 0; p < dw * dh; p += stepPx) {
    const idx = p * 4;
    quickLumSum += 0.299 * detData[idx] + 0.587 * detData[idx + 1] + 0.114 * detData[idx + 2];
    quickSamples += 1;
  }
  if (quickSamples > 0 && quickLumSum / quickSamples < 14) {
    return [];
  }

  // Grid lebih rapat (24x32) agar stiker yang dipegang jauh dari kamera tetap terdeteksi
  const gridCols = 24;
  const gridRows = 32;
  const cellW = dw / gridCols;
  const cellH = dh / gridRows;

  const cellBright = new Uint8Array(gridCols * gridRows);
  // Pindai seluruh frame dari tepi ke tepi agar stiker di pojok kanan/bawah saat landscape (seperti stiker pouch) tetap terbaca!
  for (let r = 0; r < gridRows; r += 1) {
    for (let c = 0; c < gridCols; c += 1) {
      const x0 = Math.floor(c * cellW);
      const y0 = Math.floor(r * cellH);
      const x1 = Math.min(dw, Math.floor((c + 1) * cellW));
      const y1 = Math.min(dh, Math.floor((r + 1) * cellH));
      let brightPixels = 0;
      let totalPixels = 0;
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const idx = (y * dw + x) * 4;
          const R = detData[idx];
          const G = detData[idx + 1];
          const B = detData[idx + 2];
          const lum = 0.299 * R + 0.587 * G + 0.114 * B;
          const maxC = Math.max(R, G, B);
          const minC = Math.min(R, G, B);
          if (lum >= 115 && maxC - minC <= 72) {
            brightPixels += 1;
          }
          totalPixels += 1;
        }
      }
      if (totalPixels > 0 && brightPixels / totalPixels >= 0.34) {
        cellBright[r * gridCols + c] = 1;
      }
    }
  }

  const visited = new Uint8Array(gridCols * gridRows);
  const blobs: Array<{
    minC: number;
    maxC: number;
    minR: number;
    maxR: number;
    score: number;
    area: number;
  }> = [];

  for (let r = 0; r < gridRows; r += 1) {
    for (let c = 0; c < gridCols; c += 1) {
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
          if (nr < 0 || nr >= gridRows || nc < 0 || nc >= gridCols) continue;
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
      // Terima juga blob kecil (area >= 4, bw >= 2, bh >= 1) untuk stiker jarak jauh!
      // Dan abaikan blob yang hampir memenuhi seluruh frame (> 78% area) yang biasanya background terang
      const isWholeBackground = area > gridCols * gridRows * 0.78;
      if (!isWholeBackground && area >= 4 && bw >= 2 && bh >= 1 && fillRatio >= 0.34) {
        const centerDist = Math.abs((minC + maxC) / 2 - gridCols / 2) / gridCols;
        const aspect = bw / Math.max(1, bh);
        // Stiker baju umumnya berbentuk persegi panjang mendatar (aspect ~ 0.9 - 4.2)
        const stickerAspectBonus = aspect >= 0.9 && aspect <= 4.2 ? 1.25 : 0.85;
        const score = area * (1.2 - centerDist * 0.3) * fillRatio * stickerAspectBonus;
        blobs.push({ minC, maxC, minR, maxR, score, area });
      }
    }
  }

  blobs.sort((a, b) => b.score - a.score);
  const canvases: HTMLCanvasElement[] = [];

  const pushBlobCanvas = (
    blob: (typeof blobs)[number],
    includeDarkPass: boolean
  ) => {
    const srcCellW = srcW / gridCols;
    const srcCellH = srcH / gridRows;
    const isFarSmallBlob = blob.area <= 24;
    const padX = Math.round(srcCellW * (isFarSmallBlob ? 0.45 : 0.8));
    const padYTop = Math.round(srcCellH * (isFarSmallBlob ? 0.45 : 0.8));
    const padYBottom = Math.round(srcCellH * (isFarSmallBlob ? 0.65 : 1.35));
    const sx = Math.max(0, Math.floor(blob.minC * srcCellW) - padX);
    const sy = Math.max(0, Math.floor(blob.minR * srcCellH) - padYTop);
    const ex = Math.min(srcW, Math.ceil((blob.maxC + 1) * srcCellW) + padX);
    const ey = Math.min(srcH, Math.ceil((blob.maxR + 1) * srcCellH) + padYBottom);
    const sw = ex - sx;
    const sh = ey - sy;
    if (sw >= 36 && sh >= 20) {
      const targetW1 = isFarSmallBlob ? 780 : 660;
      const maxUp = isFarSmallBlob ? 4.4 : 3.2;
      canvases.push(enhanceFullResCrop(sx, sy, sw, sh, targetW1, maxUp, false));
      if (includeDarkPass) {
        canvases.push(
          enhanceFullResCrop(
            sx,
            sy,
            sw,
            sh,
            isFarSmallBlob ? 860 : 720,
            maxUp + 0.4,
            true
          )
        );
      }
    }
  };

  if (blobs[0]) {
    // Pass 1: blob utama (kontras lembut; tambah dark pass hanya saat cek manual atau jika hanya ada 1 blob)
    pushBlobCanvas(blobs[0], !fastSinglePass || blobs.length === 1);
  }
  if (blobs[1]) {
    // Pass 2: blob ke-2 (sering kali blob ke-1 adalah pantulan plastik buram, sedangkan blob ke-2 adalah stiker asli!)
    pushBlobCanvas(blobs[1], false);
  }

  // Pass cadangan full-frame (960px): SELALU disertakan sebagai jaring pengaman agar stiker di sudut kanan/bawah
  // atau teks yang tercetak langsung pada pouch buram (seperti "Airie Scarf / espresso brown . all size") tetap terbaca!
  canvases.push(enhanceFullResCrop(0, 0, srcW, srcH, 960, 1.8, false));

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
): Promise<
  PackingVerificationResult & { ocrEngine: 'local-ocr'; elapsedMs: number; rawOcrText?: string }
> {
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
    let bestRawText = '';
    let bestCompleteness = -1;

    const scoreCompleteness = (res: PackingVerificationResult): number => {
      let score = 0;
      if (res.status === 'match') score += 100;
      else if (res.status === 'mismatch') score += 50;
      for (const it of res.detectedItems) {
        if (it.productName) score += 10;
        if (it.color && it.color !== '-') score += 15;
        if (it.size && it.size.trim()) score += 20;
      }
      return score;
    };

    for (let i = 0; i < candidates.length; i += 1) {
      const canvas = candidates[i];
      const ocrOut = await worker.recognize(canvas);
      const rawText = String(ocrOut?.data?.text || '');
      const confidence =
        typeof ocrOut?.data?.confidence === 'number'
          ? ocrOut.data.confidence
          : undefined;
      const evalResult = evaluateLocalOcrPackingResult(rawText, knownLabelItems, {
        autoCheck: options?.autoCheck,
        ocrConfidence: confidence,
      });

      const completeness = scoreCompleteness(evalResult);
      if (!bestResult || completeness > bestCompleteness) {
        bestResult = evalResult;
        bestRawText = rawText;
        bestCompleteness = completeness;
      }

      // Langsung berhenti begitu stiker COCOK (match) agar respons super cepat!
      // Jika hasil masih mismatch/unclear, lanjutkan periksa kandidat blob ke-2 & full-frame
      // agar pantulan plastik buram di Pass 1 tidak pernah menutupi stiker asli di sudut frame.
      if (evalResult.status === 'match') {
        break;
      }
      if (options?.autoCheck && i >= 2) {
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
      rawOcrText: bestRawText,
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
