import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  SPOTLIGHT_TOUR_STEPS,
  TourTabId,
  RectBox,
  SpotlightBubbleLayout,
  computeSpotlightBubbleLayout,
} from '../utils/tourGeometry';

interface SpotlightTourProps {
  onRequestTab: (tab: TourTabId) => void;
  onComplete: () => void;
}

const DEFAULT_BUBBLE_WIDTH = 296;
const DEFAULT_BUBBLE_HEIGHT = 126;

function findVisibleTargetElement(selectors: string[]): HTMLElement | null {
  for (const selector of selectors) {
    const candidates = document.querySelectorAll<HTMLElement>(selector);
    for (const el of Array.from(candidates)) {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        parseFloat(style.opacity || '1') > 0
      ) {
        return el;
      }
    }
  }
  return null;
}

export const SpotlightTour: React.FC<SpotlightTourProps> = ({
  onRequestTab,
  onComplete,
}) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? window.innerHeight : 768,
  }));
  const [bubbleDims, setBubbleDims] = useState({
    width: DEFAULT_BUBBLE_WIDTH,
    height: DEFAULT_BUBBLE_HEIGHT,
  });

  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const currentStep = SPOTLIGHT_TOUR_STEPS[stepIndex];
  const totalSteps = SPOTLIGHT_TOUR_STEPS.length;
  const isFinalStep = Boolean(currentStep.isFinal || stepIndex === totalSteps - 1);

  // Pastikan tab yang relevan aktif saat berpindah langkah
  useEffect(() => {
    onRequestTab(currentStep.tab);
  }, [currentStep.tab, onRequestTab]);

  // Ukur posisi elemen target saat langkah berubah, viewport berubah, atau scroll
  const measureTarget = useCallback(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setViewport({ width: vw, height: vh });

    const el = findVisibleTargetElement(currentStep.targetSelectors);
    if (el) {
      const rect = el.getBoundingClientRect();
      setTargetRect({
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
      });
    } else {
      setTargetRect(null);
    }
  }, [currentStep.targetSelectors]);

  useEffect(() => {
    measureTarget();
    // Beri beberapa frame agar transisi tab / layout selesai sebelum dikunci
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      measureTarget();
      raf2 = window.requestAnimationFrame(() => {
        measureTarget();
      });
    });
    const t1 = window.setTimeout(measureTarget, 120);
    const t2 = window.setTimeout(measureTarget, 320);

    const handleResizeOrScroll = () => measureTarget();
    window.addEventListener('resize', handleResizeOrScroll);
    window.addEventListener('scroll', handleResizeOrScroll, true);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => measureTarget());
      const el = findVisibleTargetElement(currentStep.targetSelectors);
      if (el) resizeObserver.observe(el);
      resizeObserver.observe(document.body);
    }

    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', handleResizeOrScroll);
      window.removeEventListener('scroll', handleResizeOrScroll, true);
      if (resizeObserver) resizeObserver.disconnect();
    };
  }, [currentStep, measureTarget]);

  // Ukur ukuran asli bubble agar panah & batas viewport presisi
  useLayoutEffect(() => {
    if (!bubbleRef.current) return;
    const rect = bubbleRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setBubbleDims((prev) =>
        Math.abs(prev.width - rect.width) > 2 ||
        Math.abs(prev.height - rect.height) > 2
          ? { width: Math.round(rect.width), height: Math.round(rect.height) }
          : prev
      );
    }
  }, [stepIndex, viewport.width]);

  const handleNext = useCallback(() => {
    if (isFinalStep) {
      onComplete();
      return;
    }
    setStepIndex((prev) => Math.min(totalSteps - 1, prev + 1));
  }, [isFinalStep, onComplete, totalSteps]);

  const handleSkip = useCallback(() => {
    onComplete();
  }, [onComplete]);

  const blockOutsideInteraction = (e: React.MouseEvent | React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const isDesktop = viewport.width >= 1024;
  const preferredOrder = isDesktop
    ? currentStep.preferredDesktop
    : currentStep.preferredMobile;

  // Fallback jika target sesaat belum ditemukan (kotak tengah kecil agar tidak berkedip)
  const effectiveTarget: RectBox = targetRect ?? {
    left: Math.round(viewport.width / 2 - 40),
    top: Math.round(viewport.height / 2 - 20),
    width: 80,
    height: 40,
  };

  const layout: SpotlightBubbleLayout = computeSpotlightBubbleLayout(
    effectiveTarget,
    viewport,
    {
      width: Math.min(DEFAULT_BUBBLE_WIDTH, viewport.width - 24),
      height: bubbleDims.height,
    },
    preferredOrder,
    {
      padding: currentStep.spotlightPadding ?? 6,
      gap: 14,
      margin: 12,
    }
  );

  const { spotlight } = layout;
  const spotlightRadius = currentStep.spotlightRadiusPx ?? 14;
  const effectiveRadius = Math.min(
    spotlightRadius,
    spotlight.width / 2,
    spotlight.height / 2
  );

  // Gaya panah kecil menunjuk langsung ke elemen yang disorot
  const arrowStyle: React.CSSProperties = {};
  let arrowEdgeClasses = '';
  if (layout.placement === 'bottom') {
    arrowStyle.left = `${layout.arrowOffset - 6}px`;
    arrowStyle.top = '-6px';
    arrowEdgeClasses = 'border-t border-l';
  } else if (layout.placement === 'top') {
    arrowStyle.left = `${layout.arrowOffset - 6}px`;
    arrowStyle.bottom = '-6px';
    arrowEdgeClasses = 'border-b border-r';
  } else if (layout.placement === 'right') {
    arrowStyle.top = `${layout.arrowOffset - 6}px`;
    arrowStyle.left = '-6px';
    arrowEdgeClasses = 'border-b border-l';
  } else {
    arrowStyle.top = `${layout.arrowOffset - 6}px`;
    arrowStyle.right = '-6px';
    arrowEdgeClasses = 'border-t border-r';
  }

  return (
    <div
      data-testid="spotlight-tour-overlay"
      data-tour-step={currentStep.id}
      role="dialog"
      aria-modal="true"
      aria-label={`Panduan PackBukti langkah ${stepIndex + 1} dari ${totalSteps}`}
      className="fixed inset-0 z-[70] pointer-events-none select-none"
    >
      {/* Overlay Gelap Penuh dengan Cutout Presisi (SVG Mask) — klik di luar spotlight diblokir */}
      <div
        data-testid="tour-backdrop"
        onClick={blockOutsideInteraction}
        onPointerDown={blockOutsideInteraction}
        className="fixed inset-0 z-[70] pointer-events-auto"
      >
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${viewport.width} ${viewport.height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          className="block w-full h-full"
        >
          <defs>
            <mask id="packbukti-spotlight-mask">
              <rect
                x={0}
                y={0}
                width={viewport.width}
                height={viewport.height}
                fill="white"
              />
              <rect
                x={spotlight.left}
                y={spotlight.top}
                width={Math.max(0, spotlight.width)}
                height={Math.max(0, spotlight.height)}
                rx={effectiveRadius}
                ry={effectiveRadius}
                fill="black"
              />
            </mask>
          </defs>
          <rect
            x={0}
            y={0}
            width={viewport.width}
            height={viewport.height}
            mask="url(#packbukti-spotlight-mask)"
            className="fill-neutral-950/72 dark:fill-black/80"
          />
        </svg>
      </div>

      {/* Area Spotlight dengan Border Oranye Berdenyut Halus (Bisa diklik untuk lanjut tanpa menjalankan aksi sungguhan) */}
      <button
        type="button"
        data-testid="tour-spotlight-target"
        aria-label={
          isFinalStep
            ? 'Selesaikan panduan'
            : 'Tekan elemen yang disorot untuk lanjut ke langkah berikutnya'
        }
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          handleNext();
        }}
        style={{
          top: `${spotlight.top}px`,
          left: `${spotlight.left}px`,
          width: `${spotlight.width}px`,
          height: `${spotlight.height}px`,
          borderRadius: `${effectiveRadius}px`,
        }}
        className="fixed z-[72] pointer-events-auto bg-transparent border-2 border-orange-500 tour-spotlight-pulse cursor-pointer focus:outline-none transition-all duration-200 ease-out"
      />

      {/* Bubble Penjelasan Singkat dengan Panah */}
      <div
        ref={bubbleRef}
        data-testid="tour-bubble"
        data-placement={layout.placement}
        style={{
          left: `${layout.bubbleLeft}px`,
          top: `${layout.bubbleTop}px`,
          width: `${Math.min(DEFAULT_BUBBLE_WIDTH, viewport.width - 24)}px`,
        }}
        className="fixed z-[75] pointer-events-auto rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100 shadow-2xl p-3.5 transition-all duration-200 ease-out"
      >
        {/* Panah menunjuk ke elemen yang disorot */}
        <span
          aria-hidden="true"
          data-testid="tour-bubble-arrow"
          style={arrowStyle}
          className={`absolute w-3 h-3 rotate-45 bg-white dark:bg-neutral-900 border-neutral-200 dark:border-neutral-700 ${arrowEdgeClasses}`}
        />

        {/* Teks penjelasan singkat (maksimal 2 kalimat) */}
        <p
          data-testid="tour-bubble-text"
          className="relative z-10 text-[13px] leading-snug font-medium text-neutral-800 dark:text-neutral-100"
        >
          {currentStep.text}
        </p>

        {/* Baris bawah: Progres kecil (mis. 2/7) + Lewati + Lanjut / Selesai */}
        <div className="relative z-10 mt-3 pt-2.5 border-t border-neutral-100 dark:border-neutral-800 flex items-center justify-between gap-2">
          <span
            data-testid="tour-progress"
            className="text-[11px] font-mono font-bold text-neutral-400 dark:text-neutral-500 tabular-nums"
          >
            {stepIndex + 1}/{totalSteps}
          </span>

          <div className="flex items-center gap-1.5">
            {!isFinalStep && (
              <button
                type="button"
                data-testid="tour-skip-btn"
                onClick={handleSkip}
                className="h-8 px-2.5 rounded-lg text-xs font-semibold text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                Lewati
              </button>
            )}
            <button
              type="button"
              data-testid="tour-next-btn"
              onClick={handleNext}
              className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-600 active:scale-[0.98] text-white text-xs font-bold shadow-xs transition-all cursor-pointer"
            >
              {isFinalStep ? 'Selesai' : 'Lanjut'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
