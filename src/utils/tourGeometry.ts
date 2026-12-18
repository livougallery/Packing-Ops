export type TourTabId = 'scanner' | 'pickup' | 'orders';

export type TourPlacement = 'top' | 'bottom' | 'left' | 'right';

export interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface SpotlightTourStepDef {
  id: string;
  tab: TourTabId;
  /** CSS selectors checked in priority order; first visible non-zero rect wins */
  targetSelectors: string[];
  text: string;
  preferredDesktop: TourPlacement[];
  preferredMobile: TourPlacement[];
  isFinal?: boolean;
  /** Extra spotlight padding around target rect */
  spotlightPadding?: number;
  /** Border radius class for spotlight cutout ring */
  spotlightRadiusPx?: number;
}

export const SPOTLIGHT_TOUR_STEPS: SpotlightTourStepDef[] = [
  {
    id: 'tab-rekam',
    tab: 'scanner',
    targetSelectors: [
      '[data-testid="nav-tab-scanner"]',
      '[data-testid="sidebar-tab-scanner"]',
    ],
    text: 'Di sini kamu merekam bukti packing. Tekan untuk membuka.',
    preferredDesktop: ['right', 'bottom', 'top'],
    preferredMobile: ['top', 'bottom'],
    spotlightPadding: 5,
    spotlightRadiusPx: 14,
  },
  {
    id: 'area-kamera',
    tab: 'scanner',
    targetSelectors: ['[data-testid="camera-viewfinder-container"]'],
    text: 'Arahkan ke barcode Nomor Order atau Resi, rekaman langsung mulai otomatis.',
    preferredDesktop: ['right', 'bottom', 'top', 'left'],
    preferredMobile: ['bottom', 'top'],
    spotlightPadding: 6,
    spotlightRadiusPx: 20,
  },
  {
    id: 'tombol-manual',
    tab: 'scanner',
    targetSelectors: [
      '[data-testid="standby-manual-mode-btn"]',
      '[data-testid="error-manual-btn"]',
    ],
    text: 'Pakai ini kalau barcode rusak atau sulit dibaca.',
    preferredDesktop: ['top', 'bottom', 'right', 'left'],
    preferredMobile: ['top', 'bottom'],
    spotlightPadding: 6,
    spotlightRadiusPx: 14,
  },
  {
    id: 'tab-pickup',
    tab: 'pickup',
    targetSelectors: [
      '[data-testid="nav-tab-pickup"]',
      '[data-testid="sidebar-tab-pickup"]',
    ],
    text: 'Untuk serah terima paket ke kurir. Resi reguler cukup scan, paket instant akan direkam.',
    preferredDesktop: ['right', 'bottom', 'top'],
    preferredMobile: ['top', 'bottom'],
    spotlightPadding: 5,
    spotlightRadiusPx: 14,
  },
  {
    id: 'tab-data',
    tab: 'orders',
    targetSelectors: [
      '[data-testid="nav-tab-orders"]',
      '[data-testid="sidebar-tab-orders"]',
    ],
    text: 'Lihat semua riwayat packing dan pickup, lengkap dengan video.',
    preferredDesktop: ['right', 'bottom', 'top'],
    preferredMobile: ['top', 'bottom'],
    spotlightPadding: 5,
    spotlightRadiusPx: 14,
  },
  {
    id: 'data-search-filter',
    tab: 'orders',
    targetSelectors: ['[data-testid="data-search-filter-group"]'],
    text: 'Cari berdasarkan resi atau order, atau filter nama packer dan tanggal.',
    preferredDesktop: ['bottom', 'right', 'top'],
    preferredMobile: ['bottom', 'top'],
    spotlightPadding: 6,
    spotlightRadiusPx: 14,
  },
  {
    id: 'menu-pengguna',
    tab: 'orders',
    targetSelectors: ['[data-testid="user-avatar-btn"]'],
    text: 'Ganti mode terang/gelap, segarkan data, atau keluar dari sini.',
    preferredDesktop: ['bottom', 'left', 'top'],
    preferredMobile: ['bottom', 'left'],
    spotlightPadding: 6,
    spotlightRadiusPx: 999,
    isFinal: true,
  },
];

export interface SpotlightBubbleLayout {
  spotlight: RectBox;
  bubbleLeft: number;
  bubbleTop: number;
  placement: TourPlacement;
  /** Offset along the bubble edge where the arrow tip points toward target */
  arrowOffset: number;
  intersectsSpotlight: boolean;
}

const clamp = (value: number, min: number, max: number): number => {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
};

export function rectsIntersect(a: RectBox, b: RectBox): boolean {
  return !(
    a.left + a.width <= b.left ||
    b.left + b.width <= a.left ||
    a.top + a.height <= b.top ||
    b.top + b.height <= a.top
  );
}

/**
 * Menghitung posisi spotlight dan bubble penjelasan secara murni (tanpa DOM)
 * agar bubble selalu berada di dalam viewport, menunjuk langsung ke elemen
 * yang disorot, dan tidak menutupi elemen tersebut.
 */
export function computeSpotlightBubbleLayout(
  target: RectBox,
  viewport: ViewportSize,
  bubbleSize: { width: number; height: number },
  preferredOrder: TourPlacement[] = ['bottom', 'top', 'right', 'left'],
  options?: {
    padding?: number;
    gap?: number;
    margin?: number;
  }
): SpotlightBubbleLayout {
  const padding = options?.padding ?? 6;
  const gap = options?.gap ?? 14;
  const margin = options?.margin ?? 12;

  const spotLeft = clamp(target.left - padding, 4, viewport.width - 8);
  const spotTop = clamp(target.top - padding, 4, viewport.height - 8);
  const spotRight = clamp(
    target.left + target.width + padding,
    spotLeft + 4,
    viewport.width - 4
  );
  const spotBottom = clamp(
    target.top + target.height + padding,
    spotTop + 4,
    viewport.height - 4
  );

  const spotlight: RectBox = {
    left: spotLeft,
    top: spotTop,
    width: Math.max(4, spotRight - spotLeft),
    height: Math.max(4, spotBottom - spotTop),
  };

  const spotCenterX = spotlight.left + spotlight.width / 2;
  const spotCenterY = spotlight.top + spotlight.height / 2;

  const bW = Math.min(bubbleSize.width, Math.max(200, viewport.width - margin * 2));
  const bH = bubbleSize.height;

  const allFallback: TourPlacement[] = ['bottom', 'top', 'right', 'left'];
  const order: TourPlacement[] = [];
  for (const p of [...preferredOrder, ...allFallback]) {
    if (!order.includes(p)) order.push(p);
  }

  const buildCandidate = (
    placement: TourPlacement
  ): {
    bubbleLeft: number;
    bubbleTop: number;
    fitsViewport: boolean;
    intersects: boolean;
    availableSpace: number;
  } => {
    let bubbleLeft = margin;
    let bubbleTop = margin;
    let availableSpace = 0;

    if (placement === 'bottom') {
      bubbleTop = spotlight.top + spotlight.height + gap;
      bubbleLeft = clamp(
        spotCenterX - bW / 2,
        margin,
        viewport.width - bW - margin
      );
      availableSpace = viewport.height - margin - (spotlight.top + spotlight.height + gap);
    } else if (placement === 'top') {
      bubbleTop = spotlight.top - gap - bH;
      bubbleLeft = clamp(
        spotCenterX - bW / 2,
        margin,
        viewport.width - bW - margin
      );
      availableSpace = spotlight.top - gap - margin;
    } else if (placement === 'right') {
      bubbleLeft = spotlight.left + spotlight.width + gap;
      bubbleTop = clamp(
        spotCenterY - bH / 2,
        margin,
        viewport.height - bH - margin
      );
      availableSpace = viewport.width - margin - (spotlight.left + spotlight.width + gap);
    } else {
      bubbleLeft = spotlight.left - gap - bW;
      bubbleTop = clamp(
        spotCenterY - bH / 2,
        margin,
        viewport.height - bH - margin
      );
      availableSpace = spotlight.left - gap - margin;
    }

    const fitsViewport =
      bubbleLeft >= margin - 0.5 &&
      bubbleTop >= margin - 0.5 &&
      bubbleLeft + bW <= viewport.width - margin + 0.5 &&
      bubbleTop + bH <= viewport.height - margin + 0.5;

    const bubbleRect: RectBox = {
      left: bubbleLeft,
      top: bubbleTop,
      width: bW,
      height: bH,
    };
    const intersects = rectsIntersect(bubbleRect, spotlight);

    return {
      bubbleLeft,
      bubbleTop,
      fitsViewport,
      intersects,
      availableSpace,
    };
  };

  let chosenPlacement: TourPlacement = order[0];
  let chosen = buildCandidate(order[0]);

  let foundIdeal = false;
  for (const placement of order) {
    const candidate = buildCandidate(placement);
    if (candidate.fitsViewport && !candidate.intersects) {
      chosenPlacement = placement;
      chosen = candidate;
      foundIdeal = true;
      break;
    }
  }

  if (!foundIdeal) {
    // Pilih sisi dengan ruang bebas terbesar dan clamp agar tetap dalam viewport
    let bestScore = -Infinity;
    for (const placement of order) {
      const candidate = buildCandidate(placement);
      const score = candidate.availableSpace - (candidate.intersects ? 500 : 0);
      if (score > bestScore) {
        bestScore = score;
        chosenPlacement = placement;
        chosen = candidate;
      }
    }
  }

  const finalLeft = clamp(chosen.bubbleLeft, margin, viewport.width - bW - margin);
  const finalTop = clamp(chosen.bubbleTop, margin, viewport.height - bH - margin);

  const arrowPadding = 22;
  const arrowOffset =
    chosenPlacement === 'top' || chosenPlacement === 'bottom'
      ? clamp(spotCenterX - finalLeft, arrowPadding, bW - arrowPadding)
      : clamp(spotCenterY - finalTop, arrowPadding, bH - arrowPadding);

  const finalRect: RectBox = {
    left: finalLeft,
    top: finalTop,
    width: bW,
    height: bH,
  };

  return {
    spotlight,
    bubbleLeft: Math.round(finalLeft),
    bubbleTop: Math.round(finalTop),
    placement: chosenPlacement,
    arrowOffset: Math.round(arrowOffset),
    intersectsSpotlight: rectsIntersect(finalRect, spotlight),
  };
}
