// ============================================================================
// Orientation-Aware Barcode Scan ROI & Scaling Utility
// Memastikan scan barcode di posisi HP LANDSCAPE sama cepat & tajamnya
// dengan posisi PORTRAIT:
// - Di landscape (1920x1080), bingkai panduan berada di area tengah layar (~56% lebar).
// - Crop ROI fokus pada area tengah pada resolusi ~1:1 (maxDim 1040-1280px)
//   agar garis tipis Code128 (SPXID / J&T / Shopee / TikTok) tidak buram akibat downscale.
// - Di portrait (1080x1920), rotasi 3 zona (atas, tengah-bawah, penuh) tetap super cepat.
// ============================================================================

export interface BarcodeScanCropRect {
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  scanW: number;
  scanH: number;
  isLandscape: boolean;
  zone: 'center-zoom' | 'wide-strip' | 'upper-strip' | 'lower-strip' | 'full';
}

export function computeBarcodeScanCropRect(
  videoWidth: number,
  videoHeight: number,
  frameIndex: number,
  mode: 'scan' | 'recording' = 'scan'
): BarcodeScanCropRect {
  const vw = Math.max(1, Math.round(videoWidth));
  const vh = Math.max(1, Math.round(videoHeight));
  const isLandscape = vw > vh;
  const phase = Math.abs(Math.trunc(frameIndex)) % 3;

  let srcX = 0;
  let srcY = 0;
  let srcW = vw;
  let srcH = vh;
  let maxDim = 960;
  let zone: BarcodeScanCropRect['zone'] = 'full';

  if (isLandscape) {
    if (mode === 'recording') {
      // Saat merekam di landscape (untuk Smart Re-Scan Stop):
      // utamakan area tengah 1:1, strip lebar tengah, dan full-frame 1280px
      if (phase === 0) {
        srcX = Math.round(vw * 0.20);
        srcY = Math.round(vh * 0.10);
        srcW = Math.round(vw * 0.60);
        srcH = Math.round(vh * 0.80);
        maxDim = 1120;
        zone = 'center-zoom';
      } else if (phase === 1) {
        srcX = Math.round(vw * 0.10);
        srcY = Math.round(vh * 0.14);
        srcW = Math.round(vw * 0.80);
        srcH = Math.round(vh * 0.72);
        maxDim = 1180;
        zone = 'wide-strip';
      } else {
        maxDim = 1280;
        zone = 'full';
      }
    } else {
      // Mode scan awal di landscape:
      // Phase 0: Zoom 1:1 tepat di bingkai panduan tengah (56% lebar x 78% tinggi) -> ~1075px -> 1040px (hampir tanpa downscale!)
      // Phase 1: Strip tengah lebar (76% lebar x 68% tinggi) untuk label lebar / agak miring
      // Phase 2: Full-frame 1280px agar barcode di pinggir layar tetap terbaca tajam
      if (phase === 0) {
        srcX = Math.round(vw * 0.22);
        srcY = Math.round(vh * 0.11);
        srcW = Math.round(vw * 0.56);
        srcH = Math.round(vh * 0.78);
        maxDim = 1040;
        zone = 'center-zoom';
      } else if (phase === 1) {
        srcX = Math.round(vw * 0.12);
        srcY = Math.round(vh * 0.16);
        srcW = Math.round(vw * 0.76);
        srcH = Math.round(vh * 0.68);
        maxDim = 1120;
        zone = 'wide-strip';
      } else {
        maxDim = 1280;
        zone = 'full';
      }
    }
  } else {
    // Portrait (atau persegi): rotasi 3 zona cepat
    if (mode === 'recording') {
      if (phase === 0) {
        srcX = Math.round(vw * 0.06);
        srcY = Math.round(vh * 0.16);
        srcW = Math.round(vw * 0.88);
        srcH = Math.round(vh * 0.64);
        maxDim = 960;
        zone = 'center-zoom';
      } else if (phase === 1) {
        srcX = Math.round(vw * 0.04);
        srcY = Math.round(vh * 0.06);
        srcW = Math.round(vw * 0.92);
        srcH = Math.round(vh * 0.58);
        maxDim = 960;
        zone = 'upper-strip';
      } else {
        maxDim = 1120;
        zone = 'full';
      }
    } else {
      if (phase === 0) {
        srcX = Math.round(vw * 0.06);
        srcY = Math.round(vh * 0.14);
        srcW = Math.round(vw * 0.88);
        srcH = Math.round(vh * 0.50);
        maxDim = 860;
        zone = 'upper-strip';
      } else if (phase === 1) {
        srcX = Math.round(vw * 0.08);
        srcY = Math.round(vh * 0.30);
        srcW = Math.round(vw * 0.84);
        srcH = Math.round(vh * 0.54);
        maxDim = 860;
        zone = 'lower-strip';
      } else {
        maxDim = 960;
        zone = 'full';
      }
    }
  }

  // Pastikan batas crop selalu valid di dalam dimensi video
  srcX = Math.max(0, Math.min(vw - 1, srcX));
  srcY = Math.max(0, Math.min(vh - 1, srcY));
  srcW = Math.max(1, Math.min(vw - srcX, srcW));
  srcH = Math.max(1, Math.min(vh - srcY, srcH));

  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const scanW = Math.max(160, Math.round(srcW * scale));
  const scanH = Math.max(160, Math.round(srcH * scale));

  return {
    srcX,
    srcY,
    srcW,
    srcH,
    scanW,
    scanH,
    isLandscape,
    zone,
  };
}

/**
 * Menentukan apakah frame saat ini perlu menjalankan Pass 2 (deep pass: tryHarder + tryDownscale + semua 12 format).
 * Menjalankan deep pass di SETIAP frame kosong membuat worker macet 300–600ms di iPhone/HP dan membuang frame fokus baru.
 * Dengan pola 1 dari 4 frame (fastMode) atau 1 dari 3 frame (recording), 75% frame selesai ~15–35ms (respons instan)
 * sementara label buram/kecil tetap tertangkap otomatis setiap ~140ms.
 */
export function shouldRunDeepBarcodePass(
  frameId: number,
  fastMode: boolean = true
): boolean {
  const safeId = Math.max(1, Math.abs(Math.trunc(frameId)));
  const stride = fastMode ? 4 : 3;
  return safeId % stride === 0;
}

/**
 * Memberi skor prioritas pada kandidat barcode yang terbaca dalam 1 frame.
 * Memastikan barcode pengiriman/order (SPXID, IN-, SD-, BEMAWB, TSA, GK-, 34..., 26..., 58..., JX, JN, dll.)
 * SELALU dipilih dibanding QR sortir pendek (seperti 8WFZ / 6BXU) atau URL web acak pada label yang sama.
 */
export function scoreBarcodeCandidate(
  rawCode: string,
  format?: string,
  polaMatchType?: 'nomorOrder' | 'nomorResi' | 'unknown'
): number {
  const clean = String(rawCode || '').trim();
  if (!clean) return -1000;

  let score = 0;
  const fmt = String(format || '').toLowerCase();

  if (
    fmt.includes('code128') ||
    fmt.includes('code_128') ||
    fmt.includes('code39') ||
    fmt.includes('code_39') ||
    fmt.includes('code93') ||
    fmt.includes('code_93') ||
    fmt.includes('itf') ||
    fmt.includes('codabar')
  ) {
    score += 40;
  }

  if (/^https?:\/\//i.test(clean) || /\s/.test(clean)) {
    score -= 60;
  }

  if (polaMatchType === 'nomorResi' || polaMatchType === 'nomorOrder') {
    score += 45;
  }

  if (clean.length >= 8 && clean.length <= 36 && /^[A-Za-z0-9._#-]+$/.test(clean)) {
    score += 30;
  } else if (clean.length < 6) {
    score -= 35;
  }

  if (
    /^(SPXID|SPX|JX|JP|JT|JN|ID|TKP|SCP|CM|AN|GK|RTN|RET)[A-Z0-9-]{6,}$/i.test(clean) ||
    /^(IN-\d+-|SD-\d+-|BEMAWB-?|TSA-?)[A-Z0-9-]{5,}$/i.test(clean) ||
    /^34\d{11,20}$/.test(clean) ||
    /^2[0-9]{5}[A-Z0-9]{6,}$/i.test(clean) ||
    /^5[0-9]{14,}$/.test(clean) ||
    /^[0-9]{12,24}$/.test(clean)
  ) {
    score += 35;
  }

  return score;
}

export function pickBestShippingBarcode(
  candidates: ReadonlyArray<string | { code: string; format?: string }>,
  resolvePolaType?: (code: string) => 'nomorOrder' | 'nomorResi' | 'unknown'
): string | null {
  let bestCode: string | null = null;
  let bestScore = -Infinity;

  for (const item of candidates) {
    const raw = typeof item === 'string' ? item : item?.code;
    const format = typeof item === 'string' ? undefined : item?.format;
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const polaType = resolvePolaType ? resolvePolaType(clean) : undefined;
    const score = scoreBarcodeCandidate(clean, format, polaType);
    if (score > bestScore) {
      bestScore = score;
      bestCode = clean;
    }
  }

  return bestCode;
}

