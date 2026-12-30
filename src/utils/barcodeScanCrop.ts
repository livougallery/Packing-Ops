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
