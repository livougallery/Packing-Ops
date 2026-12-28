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

let sharedWorkerPromise: Promise<TesseractWorkerLike> | null = null;
let ocrQueueTail: Promise<unknown> = Promise.resolve();

async function getSharedTesseractWorker(): Promise<TesseractWorkerLike> {
  if (!sharedWorkerPromise) {
    sharedWorkerPromise = (async () => {
      const mod = await import('tesseract.js');
      const worker = await mod.createWorker('eng');
      return worker as unknown as TesseractWorkerLike;
    })().catch((err) => {
      sharedWorkerPromise = null;
      throw err;
    });
  }
  return sharedWorkerPromise;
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
 * lalu memotong & meningkatkan kontras (grayscale + stretch kontras) agar teks stiker terbaca super tajam & cepat.
 */
async function buildStickerPreprocessedCanvases(
  imageDataUrl: string,
  mode: 'sticker' | 'shipping_label'
): Promise<HTMLCanvasElement[]> {
  const img = await loadImageElement(imageDataUrl);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return [];

  // 1. Buat canvas sumber resolusi cukup tinggi untuk tabel produk kecil pada label pengiriman
  const maxDim = mode === 'shipping_label' ? 1400 : 960;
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
    maxUpscale = 2.2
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

    // Hitung rentang luminansi (persentil kasar 5%..95% via sampling) untuk contrast stretch lembut
    let sumL = 0;
    let countL = 0;
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) {
      const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      hist[lum] += 1;
      sumL += lum;
      countL += 1;
    }
    const lowTarget = Math.max(1, Math.floor(countL * 0.04));
    const highTarget = Math.max(1, Math.floor(countL * 0.92));
    let acc = 0;
    let lowClip = 40;
    let highClip = 215;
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
      // Contrast stretching ke 0..255 + penajaman teks gelap di atas stiker terang
      let stretched = ((lum - lowClip) / span) * 255;
      if (stretched < 0) stretched = 0;
      if (stretched > 255) stretched = 255;
      // Kurva S lembut agar huruf hitam pekat & latar putih bersih tanpa memutus huruf tipis
      if (stretched < meanL * 0.72) {
        stretched = Math.max(0, stretched * 0.62);
      } else if (stretched > meanL * 0.96) {
        stretched = Math.min(255, stretched * 1.08 + 12);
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
    // Pada label pengiriman Shopee / TikTok / Tokopedia, tabel "# Nama Produk / SKU / Variasi / Qty"
    // dicetak kecil di bagian bawah (45%-55% bawah label). Potong & perbesar area tersebut terlebih dahulu!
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

  // Deteksi kotak stiker putih terang di area tengah (menghindari tepi HUD atas/bawah bila ada)
  const gridCols = 24;
  const gridRows = 32;
  const cellW = w / gridCols;
  const cellH = h / gridRows;
  const fullData = workCtx.getImageData(0, 0, w, h).data;

  const cellBright = new Uint8Array(gridCols * gridRows);
  for (let r = 2; r < gridRows - 3; r += 1) {
    for (let c = 1; c < gridCols - 1; c += 1) {
      const x0 = Math.floor(c * cellW);
      const y0 = Math.floor(r * cellH);
      const x1 = Math.min(w, Math.floor((c + 1) * cellW));
      const y1 = Math.min(h, Math.floor((r + 1) * cellH));
      let brightPixels = 0;
      let totalPixels = 0;
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const idx = (y * w + x) * 4;
          const R = fullData[idx];
          const G = fullData[idx + 1];
          const B = fullData[idx + 2];
          const lum = 0.299 * R + 0.587 * G + 0.114 * B;
          const maxC = Math.max(R, G, B);
          const minC = Math.min(R, G, B);
          // Kertas stiker putih/krem: cukup terang (lum >= 132) & saturasi rendah agar tetap terdeteksi di cahaya redup
          if (lum >= 132 && maxC - minC <= 55) {
            brightPixels += 1;
          }
          totalPixels += 1;
        }
      }
      if (totalPixels > 0 && brightPixels / totalPixels >= 0.48) {
        cellBright[r * gridCols + c] = 1;
      }
    }
  }

  // Cari connected component (blob stiker terang) terbesar di area tengah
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
      // Stiker produk biasanya berbentuk persegi panjang padat dengan lebar >= 4 sel
      if (area >= 12 && bw >= 4 && bh >= 2 && fillRatio >= 0.45) {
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
    const padX = Math.round(cellW * 0.7);
    const padY = Math.round(cellH * 0.6);
    const sx = Math.max(0, Math.floor(bestBlob.minC * cellW) - padX);
    const sy = Math.max(0, Math.floor(bestBlob.minR * cellH) - padY);
    const ex = Math.min(w, Math.ceil((bestBlob.maxC + 1) * cellW) + padX);
    const ey = Math.min(h, Math.ceil((bestBlob.maxR + 1) * cellH) + padY);
    const sw = ex - sx;
    const sh = ey - sy;
    if (sw >= 80 && sh >= 40) {
      canvases.push(enhanceCanvas(sx, sy, sw, sh, 640));
    }
  }

  // Cadangan area tengah (menghindari tepi status bar/HUD bawah) jika blob belum cukup
  const cx = Math.floor(w * 0.06);
  const cy = Math.floor(h * 0.14);
  const cw = Math.floor(w * 0.88);
  const ch = Math.floor(h * 0.72);
  canvases.push(enhanceCanvas(cx, cy, cw, ch, 680));

  return canvases;
}

function enqueueOcrTask<T>(task: () => Promise<T>): Promise<T> {
  const run = ocrQueueTail.then(task, task);
  ocrQueueTail = run.catch(() => undefined);
  return run;
}

/**
 * Verifikasi stiker produk dari frame kamera menggunakan OCR Lokal (Tesseract.js) 100% gratis di perangkat.
 */
export async function verifyPackedItemsWithLocalOcr(
  itemsImageDataUrl: string,
  knownLabelItems: PackingItemSpec[],
  options?: { autoCheck?: boolean }
): Promise<PackingVerificationResult & { ocrEngine: 'local-ocr'; elapsedMs: number }> {
  return enqueueOcrTask(async () => {
    const t0 = Date.now();
    const worker = await getSharedTesseractWorker();
    const candidates = await buildStickerPreprocessedCanvases(
      itemsImageDataUrl,
      'sticker'
    );

    let bestResult: PackingVerificationResult | null = null;

    for (let i = 0; i < candidates.length; i += 1) {
      const canvas = candidates[i];
      const ocrOut = await worker.recognize(canvas);
      const rawText = String(ocrOut?.data?.text || '');
      const evalResult = evaluateLocalOcrPackingResult(rawText, knownLabelItems, {
        autoCheck: options?.autoCheck,
      });

      bestResult = evalResult;
      // Jika sudah berhasil membaca stiker (match atau mismatch jelas), langsung selesai tanpa jalankan kandidat ke-2!
      if (evalResult.detectedItems.length > 0) {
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
    const candidates = await buildStickerPreprocessedCanvases(
      imageDataUrl,
      'shipping_label'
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
